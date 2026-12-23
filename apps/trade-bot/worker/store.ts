import { signedReturnPct, type MarketSignal, type TickerEvalState, type TickerMetricsSnapshot } from './signals';
import type { Bar, DailyBar, QuoteSnapshot } from './tiingo';

const SYMBOL_RE = /^[A-Z][A-Z0-9.-]{0,9}$/;
const BATCH_CHUNK_SIZE = 100;
const HOUR_MS = 3_600_000;

export type TickerStateRow = {
  symbol: string;
  last_5m_ts: number;
  last_15m_ts: number;
  last_1h_ts: number;
  last_1h_dir: number;
  last_daily_fetch_date: string | null;
  last_poll_at: number | null;
  last_error: string | null;
  cooldowns_json: string;
  snapshot_json: string | null;
  metrics_json: string | null;
};

type PendingSignalRow = {
  id: number;
  ts: number;
  direction: number;
  price: number;
  price_1h: number | null;
  ret_1h_pct: number | null;
  price_4h: number | null;
  ret_4h_pct: number | null;
  price_12h: number | null;
  ret_12h_pct: number | null;
  price_24h: number | null;
  ret_24h_pct: number | null;
};

export function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function execBatched(db: D1Database, stmts: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += BATCH_CHUNK_SIZE) {
    await db.batch(stmts.slice(i, i + BATCH_CHUNK_SIZE));
  }
}

export async function getEnabledTickers(db: D1Database, defaultTickersCsv: string): Promise<string[]> {
  const existing = await db
    .prepare('SELECT symbol FROM tickers WHERE enabled = 1 ORDER BY symbol ASC')
    .all<{ symbol: string }>();
  if (existing.results.length > 0) {
    return existing.results.map((r) => r.symbol);
  }

  const parsed = defaultTickersCsv
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => SYMBOL_RE.test(s));
  const defaults = parsed.length > 0 ? [...new Set(parsed)].slice(0, 10) : ['QQQ'];
  const now = Date.now();
  await execBatched(
    db,
    defaults.map((symbol) =>
      db.prepare('INSERT OR IGNORE INTO tickers (symbol, enabled, created_at) VALUES (?, 1, ?)').bind(symbol, now),
    ),
  );
  return defaults.sort();
}

export async function countBars5m(db: D1Database, symbol: string): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) AS c FROM bars_5m WHERE symbol = ?').bind(symbol).first<{ c: number }>();
  return row?.c ?? 0;
}

export async function countBars1d(db: D1Database, symbol: string): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) AS c FROM bars_1d WHERE symbol = ?').bind(symbol).first<{ c: number }>();
  return row?.c ?? 0;
}

export async function upsertBars5m(db: D1Database, symbol: string, bars: Bar[]): Promise<void> {
  if (bars.length === 0) return;
  const stmt = db.prepare(
    'INSERT OR REPLACE INTO bars_5m (symbol, ts, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  await execBatched(
    db,
    bars.map((b) => stmt.bind(symbol, b.ts, b.open, b.high, b.low, b.close, b.volume)),
  );
}

export async function upsertBars1d(db: D1Database, symbol: string, bars: DailyBar[]): Promise<void> {
  if (bars.length === 0) return;
  const stmt = db.prepare(
    'INSERT OR REPLACE INTO bars_1d (symbol, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  await execBatched(
    db,
    bars.map((b) => stmt.bind(symbol, b.date, b.open, b.high, b.low, b.close, b.volume)),
  );
}

export async function loadRecentBars5m(db: D1Database, symbol: string, sinceTs: number): Promise<Bar[]> {
  const res = await db
    .prepare('SELECT ts, open, high, low, close, volume FROM bars_5m WHERE symbol = ? AND ts >= ? ORDER BY ts ASC')
    .bind(symbol, sinceTs)
    .all<Bar>();
  return res.results;
}

export async function loadRecentBars1d(db: D1Database, symbol: string): Promise<DailyBar[]> {
  const res = await db
    .prepare('SELECT date, open, high, low, close, volume FROM bars_1d WHERE symbol = ? ORDER BY date DESC LIMIT 120')
    .bind(symbol)
    .all<DailyBar>();
  return [...res.results].reverse();
}

export async function readTickerState(db: D1Database, symbol: string): Promise<TickerStateRow | null> {
  return await db.prepare('SELECT * FROM ticker_state WHERE symbol = ?').bind(symbol).first<TickerStateRow>();
}

export async function saveTickerState(
  db: D1Database,
  params: {
    symbol: string;
    state: TickerEvalState;
    lastDailyFetchDate: string | null;
    lastPollAt: number;
    snapshot: QuoteSnapshot | null;
    metrics: TickerMetricsSnapshot | null;
    previousMetricsJson: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT OR REPLACE INTO ticker_state (
        symbol, last_5m_ts, last_15m_ts, last_1h_ts, last_1h_dir,
        last_daily_fetch_date, last_poll_at, last_error, cooldowns_json, snapshot_json, metrics_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    )
    .bind(
      params.symbol,
      params.state.last5mTs,
      params.state.last15mTs,
      params.state.last1hTs,
      params.state.last1hDir,
      params.lastDailyFetchDate,
      params.lastPollAt,
      JSON.stringify(params.state.cooldowns),
      params.snapshot ? JSON.stringify(params.snapshot) : null,
      params.metrics ? JSON.stringify(params.metrics) : params.previousMetricsJson,
    )
    .run();
}

export async function recordTickerError(db: D1Database, symbol: string, now: number, safeError: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ticker_state (
        symbol, last_5m_ts, last_15m_ts, last_1h_ts, last_1h_dir,
        last_daily_fetch_date, last_poll_at, last_error, cooldowns_json, snapshot_json, metrics_json
      ) VALUES (?, 0, 0, 0, 0, NULL, ?, ?, '{}', NULL, NULL)
      ON CONFLICT(symbol) DO UPDATE SET last_poll_at = excluded.last_poll_at, last_error = excluded.last_error`,
    )
    .bind(symbol, now, safeError)
    .run();
}

export async function insertSignal(
  db: D1Database,
  signal: MarketSignal,
  deliveryStatus: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO signals (
        symbol, ts, kind, direction, session, price, reason, details_json, delivery_status, evaluated_24h, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    )
    .bind(
      signal.symbol,
      signal.ts,
      signal.kind,
      signal.direction,
      signal.session,
      signal.price,
      signal.reason,
      JSON.stringify(signal.metrics),
      deliveryStatus,
      now,
    )
    .run();
}

function findFirstBarAtOrAfter(bars: Bar[], targetTs: number): Bar | null {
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

async function resolveFuturePrice(
  db: D1Database,
  symbol: string,
  recentBars: Bar[],
  targetTs: number,
): Promise<number | null> {
  if (recentBars.length > 0 && targetTs >= recentBars[0].ts) {
    const bar = findFirstBarAtOrAfter(recentBars, targetTs);
    if (bar) return bar.close;
    // Target is beyond our newest bar; don't issue an extra DB query.
    return null;
  }
  const row = await db
    .prepare('SELECT close FROM bars_5m WHERE symbol = ? AND ts >= ? ORDER BY ts ASC LIMIT 1')
    .bind(symbol, targetTs)
    .first<{ close: number }>();
  return row ? row.close : null;
}

export async function backfillSignalOutcomes(db: D1Database, symbol: string, recentBars: Bar[]): Promise<number> {
  if (recentBars.length === 0) return 0;
  const pending = await db
    .prepare(
      `SELECT id, ts, direction, price,
        price_1h, ret_1h_pct, price_4h, ret_4h_pct, price_12h, ret_12h_pct, price_24h, ret_24h_pct
      FROM signals
      WHERE symbol = ? AND evaluated_24h = 0
      ORDER BY ts ASC
      LIMIT 50`,
    )
    .bind(symbol)
    .all<PendingSignalRow>();

  const updates: D1PreparedStatement[] = [];
  for (const row of pending.results) {
    const dir: 1 | -1 = row.direction === -1 ? -1 : 1;

    let p1 = row.price_1h;
    let r1 = row.ret_1h_pct;
    let p4 = row.price_4h;
    let r4 = row.ret_4h_pct;
    let p12 = row.price_12h;
    let r12 = row.ret_12h_pct;
    let p24 = row.price_24h;
    let r24 = row.ret_24h_pct;
    let dirty = false;

    if (p1 === null) {
      const f = await resolveFuturePrice(db, symbol, recentBars, row.ts + HOUR_MS);
      if (f !== null) { p1 = f; r1 = signedReturnPct(row.price, f, dir); dirty = true; }
    }
    if (p4 === null) {
      const f = await resolveFuturePrice(db, symbol, recentBars, row.ts + 4 * HOUR_MS);
      if (f !== null) { p4 = f; r4 = signedReturnPct(row.price, f, dir); dirty = true; }
    }
    if (p12 === null) {
      const f = await resolveFuturePrice(db, symbol, recentBars, row.ts + 12 * HOUR_MS);
      if (f !== null) { p12 = f; r12 = signedReturnPct(row.price, f, dir); dirty = true; }
    }
    if (p24 === null) {
      const f = await resolveFuturePrice(db, symbol, recentBars, row.ts + 24 * HOUR_MS);
      if (f !== null) { p24 = f; r24 = signedReturnPct(row.price, f, dir); dirty = true; }
    }

    if (dirty) {
      const evaluated24h = p24 !== null ? 1 : 0;
      updates.push(
        db
          .prepare(
            `UPDATE signals SET
              price_1h = ?, ret_1h_pct = ?,
              price_4h = ?, ret_4h_pct = ?,
              price_12h = ?, ret_12h_pct = ?,
              price_24h = ?, ret_24h_pct = ?,
              evaluated_24h = ?
            WHERE id = ?`,
          )
          .bind(p1, r1, p4, r4, p12, r12, p24, r24, evaluated24h, row.id),
      );
    }
  }

  if (updates.length > 0) {
    await execBatched(db, updates);
  }
  return updates.length;
}

export async function getHealthSummary(db: D1Database, defaultTickersCsv: string) {
  const watchlist = await getEnabledTickers(db, defaultTickersCsv);
  const states = await db
    .prepare('SELECT symbol, last_poll_at, last_5m_ts, last_1h_dir, last_error FROM ticker_state ORDER BY symbol ASC')
    .all<{
      symbol: string;
      last_poll_at: number | null;
      last_5m_ts: number;
      last_1h_dir: number;
      last_error: string | null;
    }>();
  const stateMap = new Map(states.results.map((s) => [s.symbol, s]));
  const totalSignals = await db.prepare('SELECT COUNT(*) AS c FROM signals').first<{ c: number }>();

  let lastPollAt: number | null = null;
  const tickers = watchlist.map((symbol) => {
    const s = stateMap.get(symbol);
    if (s?.last_poll_at && (lastPollAt === null || s.last_poll_at > lastPollAt)) {
      lastPollAt = s.last_poll_at;
    }
    return {
      symbol,
      lastPollAt: s?.last_poll_at ?? null,
      last5mTs: s?.last_5m_ts ?? 0,
      last1hDir: s?.last_1h_dir ?? 0,
      lastError: s?.last_error ?? null,
    };
  });

  return {
    watchlist,
    lastPollAt,
    signalsTotal: totalSignals?.c ?? 0,
    tickers,
  };
}
