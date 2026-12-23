// Local historical bar fetcher for trade-bot strategy research & backtesting.
// Supports either Tiingo API (--source tiingo, requires local TIINGO_API_KEY)
// or read-only remote D1 export (--source d1-remote).
import { DEFAULT_BAR_LIMIT } from './d1-maintenance.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const DAY_MS = 86_400_000;
const CHUNK_DAYS = 18;
const DAILY_WARMUP_DAYS = 180;
const SYMBOL_RE = /^[A-Z][A-Z0-9.-]{0,9}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const root = resolve(import.meta.dirname, '..');
const repoRoot = resolve(root, '..', '..');
const args = process.argv.slice(2);

function getArgValue(flag) {
  const idx = args.indexOf(flag);
  if (idx < 0 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

function utcDateStr(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function parseEnvKey(filePath, keyName) {
  if (!existsSync(filePath)) return null;
  const content = readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (key !== keyName) continue;
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    return val || null;
  }
  return null;
}

function resolveTiingoKey() {
  if (process.env.TIINGO_API_KEY && process.env.TIINGO_API_KEY.trim()) {
    return process.env.TIINGO_API_KEY.trim();
  }
  return (
    parseEnvKey(join(root, '.dev.vars'), 'TIINGO_API_KEY') ??
    parseEnvKey(join(repoRoot, '.env'), 'TIINGO_API_KEY')
  );
}

function d1Query(sql) {
  const res = spawnSync(
    'pnpm',
    ['exec', 'wrangler', 'd1', 'execute', 'trade-bot', '--remote', '--json', '--command', sql],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    },
  );
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`wrangler d1 execute failed (${res.status}): ${(res.stderr || res.stdout).slice(-1000)}`);
  }
  const parsed = JSON.parse(res.stdout);
  return parsed[0]?.results ?? [];
}

function buildSummary({ symbol, source, outPath, startDate, endDate, bars5m, bars1d }) {
  const first5mUtc = bars5m.length > 0 ? new Date(bars5m[0].ts).toISOString() : null;
  const last5mUtc = bars5m.length > 0 ? new Date(bars5m[bars5m.length - 1].ts).toISOString() : null;
  const estimatedBytes = bars5m.length * 110 + bars1d.length * 110 + Math.round(bars5m.length * 0.015) * 600;
  const estimatedD1SizeMb = Number((estimatedBytes / (1024 * 1024)).toFixed(2));
  const totalRows = bars5m.length + bars1d.length;
  const estimatedUploadRuns = Math.ceil(totalRows / DEFAULT_BAR_LIMIT);
  return {
    ok: true,
    symbol,
    source,
    outPath,
    startDate,
    endDate,
    bars5mCount: bars5m.length,
    bars1dCount: bars1d.length,
    first5mUtc,
    last5mUtc,
    estimatedD1SizeMb,
    estimatedUploadRuns,
    estimatedRowsWritten: 2 * totalRows,
  };
}

const source = (getArgValue('--source') ?? 'tiingo').trim().toLowerCase();
const symbol = (getArgValue('--symbol') ?? 'QQQ').trim().toUpperCase();
const startDate = (getArgValue('--start') ?? '2026-01-01').trim();
const endDate = (getArgValue('--end') ?? utcDateStr(Date.now() + DAY_MS)).trim();
const defaultFileName = source === 'd1-remote' ? `${symbol}-d1-snapshot.json` : `${symbol}-history.json`;
const outPath = resolve(getArgValue('--out') ?? join(root, '.local-trade-bot', defaultFileName));

if (source !== 'tiingo' && source !== 'd1-remote') {
  console.error('Invalid --source. Use "tiingo" or "d1-remote".');
  process.exit(1);
}
if (!SYMBOL_RE.test(symbol)) {
  console.error(`Invalid --symbol: ${symbol}`);
  process.exit(1);
}
if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
  console.error('Invalid --start or --end. Expected YYYY-MM-DD.');
  process.exit(1);
}

mkdirSync(dirname(outPath), { recursive: true });

if (source === 'd1-remote') {
  const bars5m = d1Query(
    `SELECT ts, open, high, low, close, volume FROM bars_5m WHERE symbol = '${symbol}' ORDER BY ts ASC`,
  );
  const bars1d = d1Query(
    `SELECT date, open, high, low, close, volume FROM bars_1d WHERE symbol = '${symbol}' ORDER BY date ASC`,
  );
  const payload = {
    symbol,
    source,
    fetchedAt: new Date().toISOString(),
    startDate: bars5m.length > 0 ? utcDateStr(bars5m[0].ts) : startDate,
    endDate: bars5m.length > 0 ? utcDateStr(bars5m[bars5m.length - 1].ts) : endDate,
    bars5m,
    bars1d,
  };
  writeFileSync(outPath, JSON.stringify(payload));
  console.log(JSON.stringify(buildSummary({ ...payload, outPath }), null, 2));
  process.exit(0);
}

const apiKey = resolveTiingoKey();
if (!apiKey) {
  console.error(
    'Missing TIINGO_API_KEY. Production stores it in Cloudflare Secrets Store (write-only). ' +
      'To fetch 2026 YTD history locally, add TIINGO_API_KEY=<your-key> to repo root .env or apps/trade-bot/.dev.vars (both are gitignored).',
  );
  process.exit(1);
}

const require = createRequire(import.meta.url);
const runtimeRequire = createRequire(require.resolve('wrangler'));
const { build } = runtimeRequire('esbuild');

const tmpDir = mkdtempSync(join(tmpdir(), 'trade-bot-fetch-'));
try {
  const entryPath = join(tmpDir, 'entry.ts');
  const bundlePath = join(tmpDir, 'tiingo.mjs');
  writeFileSync(
    entryPath,
    `export { fetchDailyEod, fetchIntraday5m, TiingoError } from ${JSON.stringify(resolve(root, 'worker/tiingo.ts'))};\n`,
  );
  await build({
    entryPoints: [entryPath],
    bundle: true,
    outfile: bundlePath,
    format: 'esm',
    platform: 'node',
    target: 'node22',
  });
  const { fetchDailyEod, fetchIntraday5m, TiingoError } = await import(pathToFileURL(bundlePath).href);

  const baseUrl = process.env.TIINGO_BASE_URL || 'https://api.tiingo.com';
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new Error(`Invalid date range: ${startDate} .. ${endDate}`);
  }

  async function withRetry(fn, label) {
    try {
      return await fn();
    } catch (err) {
      const retryable =
        err instanceof TiingoError &&
        (err.code === 'network' || err.code === 'timeout' || err.status === 429 || (err.status ?? 0) >= 500);
      if (!retryable) throw err;
      console.error(`[retry] ${label}: ${err.message}, waiting 1500ms...`);
      await sleep(1500);
      return fn();
    }
  }

  const dailyStartDate = utcDateStr(startMs - DAILY_WARMUP_DAYS * DAY_MS);
  const bars1d = await withRetry(
    () => fetchDailyEod(baseUrl, apiKey, symbol, dailyStartDate),
    `daily ${symbol} from ${dailyStartDate}`,
  );

  const byTs = new Map();
  let cursorMs = startMs;
  let chunkIdx = 0;
  while (cursorMs < endMs) {
    const nextMs = Math.min(cursorMs + CHUNK_DAYS * DAY_MS, endMs);
    const wStart = utcDateStr(cursorMs);
    const wEnd = utcDateStr(nextMs);
    if (chunkIdx > 0) await sleep(300);
    const bars = await withRetry(
      () => fetchIntraday5m(baseUrl, apiKey, symbol, wStart, wEnd),
      `5m ${symbol} ${wStart}..${wEnd}`,
    );
    for (const b of bars) {
      if (b.ts >= startMs && b.ts <= endMs) {
        byTs.set(b.ts, b);
      }
    }
    console.error(`[fetch] ${symbol} ${wStart}..${wEnd}: ${bars.length} bars (total unique: ${byTs.size})`);
    cursorMs = nextMs;
    chunkIdx++;
  }

  const bars5m = [...byTs.values()].sort((a, b) => a.ts - b.ts);
  const payload = {
    symbol,
    source,
    fetchedAt: new Date().toISOString(),
    startDate,
    endDate,
    bars5m,
    bars1d,
  };
  writeFileSync(outPath, JSON.stringify(payload));
  console.log(JSON.stringify(buildSummary({ ...payload, outPath }), null, 2));
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
