// One-time historical signal backfill for trade-bot D1.
// Bundles worker/signals.ts + worker/indicators.ts via esbuild (shipped with wrangler) so replay logic is 100% identical to production.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const EVAL_LOOKBACK_MS = 7 * DAY_MS;
const EVAL_CHUNK_MS = 7 * DAY_MS;

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const isRemote = args.includes('--remote');
const isLocal = args.includes('--local');
const isDryRun = args.includes('--dry-run');
const replaceBackfill = args.includes('--replace-backfill');
const persistIdx = args.indexOf('--persist-to');
const persistDir = persistIdx >= 0 ? args[persistIdx + 1] : null;
const symIdx = args.indexOf('--symbol');
const explicitSymbol = symIdx >= 0 ? args[symIdx + 1]?.trim().toUpperCase() : null;

if (isRemote === isLocal) {
  console.error('Usage: node scripts/backfill-signals.mjs <--local --persist-to <dir> | --remote> [--symbol QQQ] [--dry-run]');
  process.exit(1);
}
if (isLocal && !persistDir) {
  console.error('--local requires --persist-to <dir>');
  process.exit(1);
}

const wranglerBaseArgs = isRemote
  ? ['exec', 'wrangler', 'd1', 'execute', 'trade-bot', '--remote']
  : ['exec', 'wrangler', 'd1', 'execute', 'trade-bot', '--local', '--persist-to', persistDir];

function d1Query(sql) {
  const res = spawnSync('pnpm', [...wranglerBaseArgs, '--json', '--command', sql], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`wrangler d1 execute failed (${res.status}): ${(res.stderr || res.stdout).slice(-1000)}`);
  }
  const parsed = JSON.parse(res.stdout);
  return parsed[0]?.results ?? [];
}

function d1ExecuteFile(filePath) {
  const res = spawnSync('pnpm', [...wranglerBaseArgs, '--file', filePath], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`wrangler d1 execute --file failed (${res.status}): ${(res.stderr || res.stdout).slice(-1000)}`);
  }
}

function sqlVal(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  return `'${String(value).replace(/'/g, "''")}'`;
}

function findFirstBarAtOrAfter(bars, targetTs) {
  let lo = 0;
  let hi = bars.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].ts >= targetTs) {
      found = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return found >= 0 ? bars[found] : null;
}

const require = createRequire(import.meta.url);
const runtimeRequire = createRequire(require.resolve('wrangler'));
const { build } = runtimeRequire('esbuild');

const tmpDir = mkdtempSync(join(tmpdir(), 'trade-bot-backfill-'));
try {
  const entryPath = join(tmpDir, 'entry.ts');
  const outPath = join(tmpDir, 'bundle.mjs');
  writeFileSync(
    entryPath,
    `export { emptyEvalState, evaluateMarket, signedReturnPct } from ${JSON.stringify(resolve(root, 'worker/signals.ts'))};\n` +
      `export { resampleBars } from ${JSON.stringify(resolve(root, 'worker/indicators.ts'))};\n`,
  );
  await build({
    entryPoints: [entryPath],
    bundle: true,
    outfile: outPath,
    format: 'esm',
    platform: 'node',
    target: 'node22',
  });
  const { emptyEvalState, evaluateMarket, resampleBars, signedReturnPct } = await import(pathToFileURL(outPath).href);

  const symbols = explicitSymbol
    ? [explicitSymbol]
    : d1Query('SELECT symbol FROM tickers WHERE enabled = 1 ORDER BY symbol ASC').map((r) => r.symbol);

  if (symbols.length === 0) {
    console.log(JSON.stringify({ ok: true, message: 'No enabled tickers found.', tickers: [] }));
    process.exit(0);
  }

  const now = Date.now();
  const summary = [];

  for (const symbol of symbols) {
    if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) throw new Error(`Invalid symbol: ${symbol}`);
    const bars5m = d1Query(
      `SELECT ts, open, high, low, close, volume FROM bars_5m WHERE symbol = ${sqlVal(symbol)} ORDER BY ts ASC`,
    );
    const bars1d = d1Query(
      `SELECT date, open, high, low, close, volume FROM bars_1d WHERE symbol = ${sqlVal(symbol)} ORDER BY date ASC`,
    );
    const stateRow = d1Query(
      `SELECT last_5m_ts, last_15m_ts, last_1h_ts, cooldowns_json FROM ticker_state WHERE symbol = ${sqlVal(symbol)}`,
    )[0];

    if (bars5m.length < 450) {
      summary.push({ symbol, bars5m: bars5m.length, skipped: 'insufficient_bars', generated: 0 });
      continue;
    }

    // Find earliest causal warm-up prefix satisfying >=25 15m bars and >=15 1H bars.
    let warmIdx = -1;
    for (let i = 360; i < bars5m.length; i++) {
      const slice = bars5m.slice(0, i);
      const r15 = resampleBars(slice, 15).completedBars;
      const r60 = resampleBars(slice, 60).completedBars;
      if (r15.length >= 25 && r60.length >= 15) {
        warmIdx = i;
        break;
      }
    }
    if (warmIdx < 0 || warmIdx >= bars5m.length) {
      summary.push({ symbol, bars5m: bars5m.length, skipped: 'insufficient_warmup', generated: 0 });
      continue;
    }

    const warmRes = evaluateMarket({
      symbol,
      bars5m: bars5m.slice(0, warmIdx),
      bars1d,
      snapshot: null,
      prevState: emptyEvalState(),
    });
    let cursorState = { ...warmRes.nextState, cooldowns: {} };

    const allSignals = [];
    const lastTs = bars5m[bars5m.length - 1].ts;
    while (cursorState.last5mTs < lastTs) {
      const sinceTs = cursorState.last5mTs - EVAL_LOOKBACK_MS;
      const nextBar = findFirstBarAtOrAfter(bars5m, cursorState.last5mTs + 1);
      if (!nextBar) break;
      const chunkEndTs = Math.min(lastTs, nextBar.ts + EVAL_CHUNK_MS);
      const chunkBars = bars5m.filter((b) => b.ts >= sinceTs && b.ts <= chunkEndTs);
      const { signals, nextState } = evaluateMarket({
        symbol,
        bars5m: chunkBars,
        bars1d,
        snapshot: null,
        prevState: cursorState,
      });
      allSignals.push(...signals);
      if (nextState.last5mTs <= cursorState.last5mTs) break;
      cursorState = nextState;
    }

    // Deduplicate by (symbol, ts, kind) keeping first occurrence.
    const seen = new Set();
    const deduped = [];
    for (const sig of allSignals) {
      const key = `${sig.symbol}|${sig.ts}|${sig.kind}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(sig);
    }

    const byKind = {};
    const stmts = [];
    if (replaceBackfill) {
      stmts.push(
        `DELETE FROM signals WHERE symbol = ${sqlVal(symbol)} AND delivery_status = 'backfill';`,
      );
    }
    for (const sig of deduped) {
      byKind[sig.kind] = (byKind[sig.kind] ?? 0) + 1;
      const dir = sig.direction === -1 ? -1 : 1;
      const b1 = findFirstBarAtOrAfter(bars5m, sig.ts + HOUR_MS);
      const b4 = findFirstBarAtOrAfter(bars5m, sig.ts + 4 * HOUR_MS);
      const b12 = findFirstBarAtOrAfter(bars5m, sig.ts + 12 * HOUR_MS);
      const b24 = findFirstBarAtOrAfter(bars5m, sig.ts + 24 * HOUR_MS);
      const p1 = b1 ? b1.close : null;
      const r1 = p1 !== null ? signedReturnPct(sig.price, p1, dir) : null;
      const p4 = b4 ? b4.close : null;
      const r4 = p4 !== null ? signedReturnPct(sig.price, p4, dir) : null;
      const p12 = b12 ? b12.close : null;
      const r12 = p12 !== null ? signedReturnPct(sig.price, p12, dir) : null;
      const p24 = b24 ? b24.close : null;
      const r24 = p24 !== null ? signedReturnPct(sig.price, p24, dir) : null;
      const eval24 = p24 !== null ? 1 : 0;

      stmts.push(
        `INSERT OR IGNORE INTO signals (` +
          `symbol, ts, kind, direction, session, price, reason, details_json, delivery_status, ` +
          `price_1h, ret_1h_pct, price_4h, ret_4h_pct, price_12h, ret_12h_pct, price_24h, ret_24h_pct, evaluated_24h, created_at` +
          `) VALUES (` +
          `${sqlVal(sig.symbol)}, ${sqlVal(sig.ts)}, ${sqlVal(sig.kind)}, ${sqlVal(dir)}, ${sqlVal(sig.session)}, ` +
          `${sqlVal(sig.price)}, ${sqlVal(sig.reason)}, ${sqlVal(JSON.stringify(sig.metrics))}, 'backfill', ` +
          `${sqlVal(p1)}, ${sqlVal(r1)}, ${sqlVal(p4)}, ${sqlVal(r4)}, ${sqlVal(p12)}, ${sqlVal(r12)}, ${sqlVal(p24)}, ${sqlVal(r24)}, ${eval24}, ${sqlVal(now)}` +
          `);`,
      );
    }

    // Merge newer cooldown timestamps monotonically, and guard openPosition updates on an unchanged live cursor.
    if (stateRow) {
      const cooldownEntries = Object.entries(cursorState.cooldowns).filter(
        ([k, v]) => /^[A-Z0-9_]+$/.test(k) && typeof v === 'number' && Number.isFinite(v),
      );
      if (cooldownEntries.length > 0) {
        let expr = "COALESCE(NULLIF(cooldowns_json, ''), '{}')";
        for (const [k, v] of cooldownEntries) {
          const path = `$.${k}`;
          expr = `json_set(${expr}, ${sqlVal(path)}, MAX(COALESCE(CAST(json_extract(${expr}, ${sqlVal(path)}) AS INTEGER), 0), ${sqlVal(Math.round(v))}))`;
        }
        stmts.push(`UPDATE ticker_state SET cooldowns_json = ${expr} WHERE symbol = ${sqlVal(symbol)};`);
      }
      if (replaceBackfill) {
        const openPosJson = cursorState.openPosition ? JSON.stringify(cursorState.openPosition) : null;
        const baseMetrics = "COALESCE(NULLIF(metrics_json, ''), '{}')";
        const metricsExpr = openPosJson
          ? `json_set(${baseMetrics}, '$.openPosition', json(${sqlVal(openPosJson)}))`
          : `json_set(${baseMetrics}, '$.openPosition', NULL)`;
        const snap5 = Number(stateRow.last_5m_ts ?? 0);
        const snap15 = Number(stateRow.last_15m_ts ?? 0);
        const snap1h = Number(stateRow.last_1h_ts ?? 0);
        // Only overwrite openPosition when no concurrent live tick has advanced the evaluation cursor.
        stmts.push(
          `UPDATE ticker_state SET metrics_json = ${metricsExpr} ` +
            `WHERE symbol = ${sqlVal(symbol)} AND last_5m_ts = ${sqlVal(snap5)} ` +
            `AND last_15m_ts = ${sqlVal(snap15)} AND last_1h_ts = ${sqlVal(snap1h)};`,
        );
      }
    }

    if (!isDryRun && stmts.length > 0) {
      const sqlFile = join(tmpDir, `backfill-${symbol}.sql`);
      writeFileSync(sqlFile, stmts.join('\n') + '\n');
      d1ExecuteFile(sqlFile);
    }

    summary.push({
      symbol,
      bars5m: bars5m.length,
      bars1d: bars1d.length,
      warmIdx,
      generated: deduped.length,
      replaceBackfill,
      openPosition: cursorState.openPosition ?? null,
      byKind,
      applied: !isDryRun,
    });
  }

  console.log(JSON.stringify({ ok: true, mode: isRemote ? 'remote' : 'local', dryRun: isDryRun, summary }, null, 2));
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
