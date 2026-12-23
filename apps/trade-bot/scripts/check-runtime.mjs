// Disposable workerd: real D1 database, Secrets Store binding contract, mocked Tiingo + Telegram, outcome backfill & restart dedupe.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const runtimeRequire = createRequire(require.resolve('wrangler'));
const { Miniflare, convertV4MiniflareOptions } = runtimeRequire('miniflare');
const { build } = runtimeRequire('esbuild');

const root = resolve(import.meta.dirname, '..');
const persist = mkdtempSync(join(tmpdir(), 'trade-bot-runtime-'));
const schemaSql = readFileSync(resolve(root, 'migrations/0001_schema.sql'), 'utf8');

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

const outbound = async (request) => {
  const url = new URL(request.url);
  const json = (val) => new Response(JSON.stringify(val), { headers: { 'Content-Type': 'application/json' } });

  if (url.hostname === 'api.tiingo.com') {
    assert.equal(request.headers.get('authorization'), 'Token fixture-tiingo-key');
    if (url.pathname.includes('/tiingo/daily/')) return json(dailyBars);
    if (url.pathname.endsWith('/prices')) {
      assert.equal(url.searchParams.get('afterHours'), 'true');
      assert.ok(url.searchParams.get('endDate'));
      return json(activeBars);
    }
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
  const stmts = schemaSql
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const stmt of stmts) {
    await db.prepare(stmt).run();
  }
};

try {
  await applySchema();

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
  assert.equal(telegramSent.length, 0);

  // 3. Phase 2 bars emit 5m anomaly + 1H trend flip and send Telegram messages
  for (let i = 1; i <= phase2Extra.length; i++) {
    activeBars = [...phase1Bars, ...phase2Extra.slice(0, i)];
    const step = await (await runtime.dispatchFetch('https://trade-bot.test/__test/tick', { method: 'POST' })).json();
    assert.equal(step.ok, true);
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

  console.log('workerd: D1 migration, Secrets Store .get(), bootstrap, signals, Telegram delivery, 24h outcome backfill, and restart dedupe passed');
} finally {
  await runtime.dispose();
  rmSync(persist, { recursive: true, force: true });
}
