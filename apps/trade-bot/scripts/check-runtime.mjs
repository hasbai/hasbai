// Disposable workerd: real D1 database, Secrets Store binding contract, mocked Tiingo + Telegram, outcome backfill & restart dedupe.
import assert from 'node:assert/strict';
import { accountWrites, reserveWrites } from './d1-maintenance.mjs';
import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const runtimeRequire = createRequire(require.resolve('wrangler'));
const { Miniflare, convertV4MiniflareOptions } = runtimeRequire('miniflare');
const { build } = runtimeRequire('esbuild');

const root = resolve(import.meta.dirname, '..');
const persist = mkdtempSync(join(tmpdir(), 'trade-bot-runtime-'));
const migrationDir = resolve(root, 'migrations');
const migrationSqls = readdirSync(migrationDir)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => readFileSync(join(migrationDir, name), 'utf8'));

const nowAligned = Math.floor(Date.now() / 3_600_000) * 3_600_000;
// End phase 1 30 hours ago so phase 3 can supply future bars >= 24h after phase 2 signals
const phase1End = nowAligned - 30 * 3_600_000;
const baseStart = phase1End - 239 * 5 * 60_000;

function makeBars(count, priceFn, volFn, startMs = baseStart) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const close = priceFn(i);
    const open = i === 0 ? close : priceFn(i - 1);
    out.push({
      date: new Date(startMs + i * 5 * 60_000).toISOString(),
      open,
      high: Math.max(open, close) + 0.12,
      low: Math.min(open, close) - 0.12,
      close,
      volume: volFn(i),
    });
  }
  return out;
}

const phase1Bars = makeBars(240, (i) => 640 + i * 0.06, () => 2000);
const lastPhase1 = phase1Bars[phase1Bars.length - 1];
const phase2Extra = [];
let prevClose = lastPhase1.close;
for (let i = 1; i <= 12; i++) {
  const close = prevClose - (i === 1 ? 4.0 : 1.1);
  phase2Extra.push({
    date: new Date(Date.parse(lastPhase1.date) + i * 5 * 60_000).toISOString(),
    open: prevClose,
    high: prevClose + 0.1,
    low: close - 0.1,
    close,
    volume: i === 1 ? 15000 : 6000,
  });
  prevClose = close;
}
const phase2All = [...phase1Bars, ...phase2Extra];
const lastPhase2 = phase2Extra[phase2Extra.length - 1];
// Phase 3 appends 29 hours of steadily lower bars so 1h/4h/12h/24h outcomes are all filled
const phase3Extra = makeBars(
  29 * 12,
  (i) => prevClose - (i + 1) * 0.02,
  () => 2000,
  Date.parse(lastPhase2.date) + 5 * 60_000,
);
const phase3All = [...phase2All, ...phase3Extra];

let activeBars = phase1Bars;

const dailyBars = Array.from({ length: 65 }, (_, i) => ({
  date: new Date(Date.now() - (65 - i) * 86_400_000).toISOString(),
  open: 620 + i * 0.3,
  high: 624 + i * 0.3,
  low: 618 + i * 0.3,
  close: 622 + i * 0.3,
  volume: 40_000_000,
}));

const telegramSent = [];
const recordedPriceStartDates = [];
let tiingoRequests = 0;
let telegramMode = 'ok';
let telegramAttempts = 0;

const outbound = async (request) => {
  const url = new URL(request.url);
  const json = (val) => new Response(JSON.stringify(val), { headers: { 'Content-Type': 'application/json' } });

  if (url.hostname === 'api.tiingo.com') {
    tiingoRequests++;
    assert.equal(request.headers.get('authorization'), 'Token fixture-tiingo-key');
    if (url.pathname.includes('/tiingo/daily/')) return json(dailyBars);
    if (url.pathname.endsWith('/prices')) {
      assert.equal(url.searchParams.get('afterHours'), 'true');
      assert.ok(url.searchParams.get('endDate'));
      if (url.pathname.includes('/spy/')) return json([]);
      recordedPriceStartDates.push(url.searchParams.get('startDate'));
      return json(activeBars);
    }
    if (url.pathname.includes('/spy')) return json([]);
    return json([
      {
        ticker: 'QQQ',
        timestamp: new Date().toISOString(),
        tngoLast: activeBars[activeBars.length - 1].close,
        prevClose: 645,
        open: 646,
        high: 656,
        low: 640,
        volume: 1_500_000,
        lqSpread: 0.00015,
        lqBidPrice: 649.9,
        lqAskPrice: 650.0,
        lqBidSize: 800,
        lqAskSize: 800,
      },
    ]);
  }

  if (url.hostname === 'api.telegram.org') {
    assert.ok(url.pathname.includes('/botfixture-tg-token/sendMessage'), 'must never call setWebhook');
    telegramAttempts++;
    if (telegramMode === 'rate_limit') {
      return new Response(
        JSON.stringify({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 120 } }),
        { status: 429, headers: { 'Content-Type': 'application/json' } },
      );
    }
    const body = await request.json();
    assert.equal(body.chat_id, '427888182');
    telegramSent.push(body);
    return json({ ok: true, result: { message_id: telegramSent.length } });
  }

  return new Response('unexpected upstream', { status: 500 });
};

// Wrap worker/index.ts only in the test harness so Secrets Store bindings use real async .get()
const wrapperSource = `
import worker from './worker/index.ts';
import { tickAll } from './worker/engine.ts';

function wrapEnv(env) {
  return {
    ...env,
    TIINGO_API_KEY: { get: async () => 'fixture-tiingo-key' },
    TELEGRAM_BOT_TOKEN: { get: async () => 'fixture-tg-token' },
    TELEGRAM_USER_ID: { get: async () => '427888182' },
  };
}

export default {
  async fetch(request, env, ctx) {
    const wrapped = wrapEnv(env);
    const url = new URL(request.url);
    if (url.pathname === '/__test/tick' && request.method === 'POST') {
      const res = await tickAll(wrapped, { force: true });
      return Response.json(res);
    }
    if (url.pathname === '/__test/signals' && request.method === 'GET') {
      const rows = await env.DB.prepare('SELECT id, symbol, kind, direction, price, delivery_status, price_1h, ret_1h_pct, price_4h, ret_4h_pct, price_12h, ret_12h_pct, price_24h, ret_24h_pct, evaluated_24h FROM signals ORDER BY id ASC').all();
      return Response.json(rows.results);
    }
    if (url.pathname === '/__test/sql' && request.method === 'POST') {
      const { sql, params = [] } = await request.json();
      const res = await env.DB.prepare(sql).bind(...params).all();
      return Response.json(res);
    }
    return worker.fetch(request, wrapped, ctx);
  },
  scheduled(controller, env, ctx) {
    return worker.scheduled(controller, wrapEnv(env), ctx);
  },
};
`;

const bundle = await build({
  stdin: { contents: wrapperSource, resolveDir: root, loader: 'ts' },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
});

const options = () =>
  convertV4MiniflareOptions({
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: '2026-10-16',
    compatibilityFlags: ['nodejs_compat', 'enable_request_signal'],
    bindings: {
      TIINGO_BASE_URL: 'https://api.tiingo.com',
      DEFAULT_TICKERS: 'QQQ',
      ALERT_TIMEZONE: 'Asia/Shanghai',
    },
    d1Databases: { DB: 'trade-bot-test' },
    resourcePersistencePath: persist,
    outboundService: outbound,
  });

let runtime = new Miniflare(options());
const applySchema = async () => {
  const db = await runtime.getD1Database('DB');
  for (const sqlText of migrationSqls) {
    const stmts = sqlText
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of stmts) {
      await db.prepare(stmt).run();
    }
  }
};

try {
  await applySchema();

  // The account total includes other databases. A stale analytics result must not let
  // two uploads spend the same allowance, and missing analytics must fail closed.
  const db = await runtime.getD1Database('DB');
  const query = async (sql) => (await db.prepare(sql).all()).results;
  const day = new Date().toISOString().slice(0, 10);
  const used = accountWrites({ data: { viewer: { accounts: [
    { d1AnalyticsAdaptiveGroups: [{ sum: { rowsWritten: 71_900 } }] },
  ] } } });
  assert.throws(() => accountWrites({ errors: [{ message: 'access denied' }] }), /Cannot verify/);
  assert.throws(() => accountWrites({ data: { viewer: { accounts: [] } } }), /Cannot verify/);
  await assert.rejects(reserveWrites(query, day, used, 33_000), /exceeds/);
  assert.equal((await query("SELECT name FROM sqlite_master WHERE name='maintenance_budget'")).length, 0);
  const competing = await Promise.allSettled([reserveWrites(query, day, used, 5000), reserveWrites(query, day, used, 5000)]);
  assert.equal(competing.filter((r) => r.status === 'fulfilled').length, 1);
  await assert.rejects(reserveWrites(query, day, used, 5000), /already reserved/);
  await query("UPDATE maintenance_budget SET day = '2000-01-01'");
  await reserveWrites(query, day, 0, 33_000);
  await assert.rejects(reserveWrites(query, '2000-01-01', 0, 1), /UTC day changed/);

  // 1. Public health check returns 200; unknown/admin paths return 404 (no ADMIN_TOKEN)
  const health = await runtime.dispatchFetch('https://trade-bot.test/health');
  assert.equal(health.status, 200);
  const hBody = await health.json();
  assert.equal(hBody.service, 'trade-bot');
  assert.deepEqual(hBody.watchlist, ['QQQ']);

  const adminGone = await runtime.dispatchFetch('https://trade-bot.test/api/admin/status');
  assert.equal(adminGone.status, 404);

  // 2. Bootstrap tick ingests 5m + 1D bars silently
  const boot = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
  assert.equal(boot.ok, true);
  assert.equal(boot.results[0].bootstrapped, true);
  assert.equal(boot.results[0].signalsEmitted, 0);
  // The table and composite primary key each cost one write. Replaying the same outage
  // window must be free, and a single OHLCV revision must update just the table row.
  assert.equal(boot.results[0].barRowsWritten, 2 * (phase1Bars.length + dailyBars.length));
  const replayBars = async () => {
    const tick = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
    assert.equal(tick.ok, true);
    return tick.results[0].barRowsWritten;
  };
  assert.equal(await replayBars(), 0);
  activeBars = [...phase1Bars.slice(0, -1), { ...lastPhase1, volume: lastPhase1.volume + 1 }];
  assert.equal(await replayBars(), 1);
  activeBars = phase1Bars;
  assert.equal(await replayBars(), 1);
  assert.equal(telegramSent.length, 0);

  // 3. Phase 2 bars emit 5m anomaly + 1H trend flip and send Telegram messages
  for (let i = 1; i <= phase2Extra.length; i++) {
    activeBars = [...phase1Bars, ...phase2Extra.slice(0, i)];
    const step = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
    assert.equal(step.ok, true);
    assert.equal(step.results[0].barRowsWritten, 2);
  }
  assert.ok(telegramSent.length >= 2, `expected anomaly + trend flip, got ${telegramSent.length}`);
  const combined = telegramSent.map((m) => m.text).join('\n');
  assert.ok(combined.includes('1H 主趋势翻空'));
  assert.ok(combined.includes('5m 放量急跌预警'));

  // 4. Phase 3 bars >= 24h later trigger automatic D1 outcome backfill
  activeBars = phase3All;
  const evalTick = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
  assert.equal(evalTick.ok, true);
  assert.ok(evalTick.results[0].outcomesUpdated >= 2);

  const signals = await (await runtime.dispatchFetch('https://trade-bot.test/__test/signals')).json();
  assert.equal(signals.length, telegramSent.length);
  const bearFlip = signals.find((s) => s.kind === 'TREND_BEAR');
  assert.ok(bearFlip);
  assert.equal(bearFlip.direction, -1);
  assert.equal(bearFlip.evaluated_24h, 1);
  assert.ok(bearFlip.ret_24h_pct > 0, `expected positive directional return for bearish flip, got ${bearFlip.ret_24h_pct}`);
  assert.ok(bearFlip.price_1h !== null && bearFlip.price_4h !== null && bearFlip.price_12h !== null && bearFlip.price_24h !== null);

  // 5. Restart Miniflare on same persistent D1 storage & verify zero duplicates
  const countBefore = telegramSent.length;
  await runtime.dispose();
  runtime = new Miniflare(options());
  const retick = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
  assert.equal(retick.ok, true);
  assert.equal(retick.results[0].signalsEmitted, 0);
  assert.equal(telegramSent.length, countBefore);

  const healthAfter = await (await runtime.dispatchFetch('https://trade-bot.test/health')).json();
  assert.equal(healthAfter.signalsTotal, countBefore);

  // 6. Pending signal delivery recovery after atomic commitEvaluation
  const nowMs = Date.now();
  await runtime.dispatchFetch('https://trade-bot.test/__test/sql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sql: `INSERT INTO signals (symbol, ts, kind, direction, session, price, reason, details_json, delivery_status, evaluated_24h, created_at)
            VALUES ('QQQ', ?, 'TREND_BULL', 1, 'RTH', 655.5, '待投递恢复测试', '{}', 'pending', 0, ?)`,
      params: [nowMs, nowMs],
    }),
  });
  const pendingTick = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
  assert.equal(pendingTick.ok, true);
  assert.equal(pendingTick.results[0].signalsSent, 1);
  assert.equal(telegramSent.length, countBefore + 1);
  const afterPending = await (await runtime.dispatchFetch('https://trade-bot.test/__test/signals')).json();
  const recovered = afterPending.find((s) => s.reason === undefined && s.price === 655.5 && s.kind === 'TREND_BULL');
  assert.ok(recovered, 'expected recovered pending signal row');
  assert.equal(recovered.delivery_status, 'sent');

  // 6b. Retryable Telegram HTTP 429 preserves retry:<epochMs>, respects backoff, and succeeds later
  const retryNow = Date.now();
  await runtime.dispatchFetch('https://trade-bot.test/__test/sql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sql: `INSERT INTO signals (symbol, ts, kind, direction, session, price, reason, details_json, delivery_status, evaluated_24h, created_at)
            VALUES ('QQQ', ?, 'TREND_BEAR', -1, 'RTH', 654.25, '429重试测试', '{}', 'pending', 0, ?)`,
      params: [retryNow, retryNow],
    }),
  });
  telegramMode = 'rate_limit';
  const attemptsBefore429 = telegramAttempts;
  const sentBefore429 = telegramSent.length;
  await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' });
  assert.equal(telegramAttempts, attemptsBefore429 + 1);
  assert.equal(telegramSent.length, sentBefore429);
  const after429 = await (await runtime.dispatchFetch('https://trade-bot.test/__test/signals')).json();
  const retryRow = after429.find((s) => s.price === 654.25 && s.kind === 'TREND_BEAR');
  assert.ok(retryRow && retryRow.delivery_status.startsWith('retry:'), `expected retry:<ms>, got ${retryRow?.delivery_status}`);

  // Immediate re-tick while still in 120s backoff must NOT hit Telegram
  await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' });
  assert.equal(telegramAttempts, attemptsBefore429 + 1);

  // Move retry deadline into the past and recover
  telegramMode = 'ok';
  await runtime.dispatchFetch('https://trade-bot.test/__test/sql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql: "UPDATE signals SET delivery_status = 'retry:1' WHERE id = ?", params: [retryRow.id] }),
  });
  const afterRetryTick = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
  assert.equal(afterRetryTick.results[0].signalsSent, 1);
  assert.equal(telegramSent.length, sentBefore429 + 1);
  const afterRetryRows = await (await runtime.dispatchFetch('https://trade-bot.test/__test/signals')).json();
  assert.equal(afterRetryRows.find((s) => s.id === retryRow.id).delivery_status, 'sent');

  // 7. Outage catch-up resumes from MAX(ts) - 1d even when >= 500 bars are persisted
  const countCheck = await (await runtime.dispatchFetch('https://trade-bot.test/__test/sql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql: 'SELECT COUNT(*) AS c, MAX(ts) AS max_ts FROM bars_5m WHERE symbol = ?', params: ['QQQ'] }),
  })).json();
  assert.ok(countCheck.results[0].c >= 500, `expected >= 500 bars, got ${countCheck.results[0].c}`);
  const shiftMs = 6 * 86_400_000;
  const shiftedMaxTs = countCheck.results[0].max_ts - shiftMs;
  const expectedResumeStart = new Date(shiftedMaxTs - 86_400_000).toISOString().slice(0, 10);
  const defaultStart = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
  assert.ok(expectedResumeStart < defaultStart, 'expected shifted resume start earlier than 2-day default');
  await runtime.dispatchFetch('https://trade-bot.test/__test/sql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql: 'UPDATE bars_5m SET ts = ts - ? WHERE symbol = ?', params: [shiftMs, 'QQQ'] }),
  });
  recordedPriceStartDates.length = 0;
  const catchupTick = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
  assert.equal(catchupTick.ok, true);
  assert.ok(recordedPriceStartDates.length >= 1);
  assert.ok(
    recordedPriceStartDates[0] <= expectedResumeStart,
    `expected catch-up startDate ${recordedPriceStartDates[0]} <= ${expectedResumeStart}`,
  );

  // 7b. Active lease blocks overlapping tick; expired lease is reclaimed and released
  await runtime.dispatchFetch('https://trade-bot.test/__test/sql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sql: 'UPDATE ticker_state SET lease_owner = ?, lease_until = ? WHERE symbol = ?',
      params: ['other-worker', Date.now() + 60_000, 'QQQ'],
    }),
  });
  const tiingoBeforeLock = tiingoRequests;
  const lockedTick = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
  assert.equal(lockedTick.ok, true);
  assert.equal(lockedTick.results[0].skipped, 'locked');
  assert.equal(tiingoRequests, tiingoBeforeLock);

  await runtime.dispatchFetch('https://trade-bot.test/__test/sql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sql: 'UPDATE ticker_state SET lease_until = 1 WHERE symbol = ?',
      params: ['QQQ'],
    }),
  });
  const reclaimTick = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
  assert.equal(reclaimTick.ok, true);
  assert.equal(reclaimTick.results[0].skipped, undefined);
  const leaseAfter = await (await runtime.dispatchFetch('https://trade-bot.test/__test/sql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql: 'SELECT lease_owner, lease_until FROM ticker_state WHERE symbol = ?', params: ['QQQ'] }),
  })).json();
  assert.equal(leaseAfter.results[0].lease_owner, null);
  assert.equal(leaseAfter.results[0].lease_until, 0);

  // 7c. Extended >14d outage chunked replay catches signals older than 14 days
  const spySpikeTs = Math.floor((Date.now() - 16 * 86_400_000) / 300_000) * 300_000;
  const spyWarmStart = spySpikeTs - 240 * 300_000;
  const spyWarm = makeBars(240, (i) => 500 + Math.sin(i / 5) * 0.15, () => 2500, spyWarmStart);
  const spyLastWarm = spyWarm[spyWarm.length - 1];
  const spySpike = {
    ts: spySpikeTs,
    open: spyLastWarm.close,
    high: spyLastWarm.close + 3.5,
    low: spyLastWarm.close - 0.1,
    close: spyLastWarm.close + 3.3,
    volume: 12000,
  };
  const spyTail = Array.from({ length: 120 }, (_, i) => ({
    ts: spySpikeTs + (i + 1) * 300_000,
    open: spySpike.close,
    high: spySpike.close + 0.1,
    low: spySpike.close - 0.1,
    close: spySpike.close,
    volume: 2000,
  }));
  const spyNewestTs = spyTail[spyTail.length - 1].ts;
  const spyDb = await runtime.getD1Database('DB');
  const spyInsert = spyDb.prepare(
    'INSERT OR REPLACE INTO bars_5m (symbol, ts, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const spyBarRows = [
    ...spyWarm.map((b) => ({ ts: Date.parse(b.date), open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume })),
    spySpike,
    ...spyTail,
  ];
  for (let i = 0; i < spyBarRows.length; i += 100) {
    await spyDb.batch(
      spyBarRows.slice(i, i + 100).map((b) => spyInsert.bind('SPY', b.ts, b.open, b.high, b.low, b.close, b.volume)),
    );
  }
  await spyDb.prepare("INSERT INTO tickers (symbol, enabled, created_at) VALUES ('SPY', 1, 0)").run();
  await spyDb.prepare(
    `INSERT INTO ticker_state (symbol, last_5m_ts, last_15m_ts, last_1h_ts, last_1h_dir, last_daily_fetch_date, last_poll_at, last_error, cooldowns_json, snapshot_json, metrics_json, lease_owner, lease_until)
     VALUES ('SPY', ?, ?, ?, 1, ?, NULL, NULL, '{}', NULL, NULL, NULL, 0)`,
  ).bind(spySpikeTs - 300_000, spySpikeTs - 300_000, Math.floor((spySpikeTs - 300_000) / 3_600_000) * 3_600_000, new Date().toISOString().slice(0, 10)).run();

  const replayTick = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
  assert.equal(replayTick.ok, true);
  const allSignals = await (await runtime.dispatchFetch('https://trade-bot.test/__test/signals')).json();
  assert.ok(allSignals.some((s) => s.symbol === 'SPY' && s.kind === 'ANOMALY_UP'), 'expected 16d-old SPY anomaly to be replayed');
  const spyState = await spyDb.prepare("SELECT last_5m_ts, lease_owner FROM ticker_state WHERE symbol = 'SPY'").first();
  assert.equal(spyState.last_5m_ts, spyNewestTs);
  assert.equal(spyState.lease_owner, null);

  // 8b. Read-only market API returns overview, chart (5m/15m/1h/1d), and signals with snapped barTime
  const overviewRes = await runtime.dispatchFetch('https://trade-bot.test/api/market/overview');
  assert.equal(overviewRes.status, 200);
  const overviewBody = await overviewRes.json();
  assert.equal(overviewBody.ok, true);
  assert.ok(overviewBody.tickers.some((t) => t.symbol === 'QQQ'));
  const qqqTicker = overviewBody.tickers.find((t) => t.symbol === 'QQQ');
  assert.equal(qqqTicker.metrics?.st1h, undefined, 'must strip internal SuperTrend seed');

  for (const tf of ['5m', '15m', '1h', '1d']) {
    const chartRes = await runtime.dispatchFetch(`https://trade-bot.test/api/market/chart?symbol=QQQ&tf=${tf}`);
    assert.equal(chartRes.status, 200, `expected 200 for tf=${tf}`);
    const chartBody = await chartRes.json();
    assert.equal(chartBody.ok, true);
    assert.equal(chartBody.tf, tf);
    assert.ok(chartBody.candles.length > 0, `expected candles for tf=${tf}`);
    const boundary = chartBody.candles.at(-2).time;
    const before = tf === '1d' ? Date.parse(boundary) / 1000 : boundary;
    const page = await runtime.dispatchFetch(`https://trade-bot.test/api/market/chart?symbol=QQQ&tf=${tf}&before=${before}`);
    assert.equal(page.status, 200);
    const older = await page.json();
    assert.deepEqual(older.candles.at(-1), chartBody.candles.at(-3));
    assert.ok(older.signals.every((signal) => signal.barTime < boundary));
    assert.ok(Object.values(older.overlays).flat().every((point) => point.time < boundary));
  }

  const sigListRes = await runtime.dispatchFetch('https://trade-bot.test/api/market/signals?symbol=QQQ&limit=20');
  assert.equal(sigListRes.status, 200);
  const sigListBody = await sigListRes.json();
  assert.equal(sigListBody.ok, true);
  assert.ok(sigListBody.signals.length >= 2);
  assert.ok(sigListBody.stats.length >= 1);

  // 8. Disabled watchlist is honored (no fallback to default QQQ)
  await runtime.dispatchFetch('https://trade-bot.test/__test/sql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql: 'UPDATE tickers SET enabled = 0' }),
  });
  const disabledHealth = await (await runtime.dispatchFetch('https://trade-bot.test/health')).json();
  assert.deepEqual(disabledHealth.watchlist, []);
  const tiingoBeforeDisabled = tiingoRequests;
  const disabledTick = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
  assert.deepEqual(disabledTick.skipped, 'no_enabled_tickers');
  assert.equal(disabledTick.ok, true);
  assert.deepEqual(disabledTick.results, []);
  assert.equal(tiingoRequests, tiingoBeforeDisabled);

  console.log('workerd: migrations, D1 write budget and bar costs, Secrets Store .get(), bootstrap, signals, Telegram delivery/429 retry, 24h outcome backfill, restart dedupe, pending recovery, outage catch-up, lease serialization, >14d chunked replay, and disabled watchlist passed');
} finally {
  await runtime.dispose();
  rmSync(persist, { recursive: true, force: true });
}
