import type { MarketSession } from './session';
import {
  signedReturnPct,
  type MarketSignal,
  type SignalKind,
  type SignalMetrics,
  type TickerEvalState,
  type TickerMetricsSnapshot,
} from './signals';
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

type UndeliveredSignalRow = {
  id: number;
  symbol: string;
  ts: number;
  kind: string;
  direction: number;
  session: string;
  price: number;
  reason: string;
  details_json: string;
  delivery_status: string;
  created_at: number;
};

export type StoredPendingSignal = {
  id: number;
  signal: MarketSignal;
  createdAt: number;
  retryAfterMs: number | null;
};

function parseRetryAfterMs(deliveryStatus: string): number | null {
  if (!deliveryStatus.startsWith('retry:')) return null;
  const parsed = Number(deliveryStatus.slice(6));
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function execBatched(db: D1Database, stmts: D1PreparedStatement[]): Promise<number> {
  let rowsWritten = 0;
  for (let i = 0; i < stmts.length; i += BATCH_CHUNK_SIZE) {
    const results = await db.batch(stmts.slice(i, i + BATCH_CHUNK_SIZE));
    for (const result of results) rowsWritten += result.meta.rows_written;
  }
  return rowsWritten;
}

export async function getEnabledTickers(db: D1Database, defaultTickersCsv: string): Promise<string[]> {
  const existing = await db
    .prepare('SELECT symbol, enabled FROM tickers ORDER BY symbol ASC')
    .all<{ symbol: string; enabled: number }>();
  if (existing.results.length > 0) {
    return existing.results.filter((r) => r.enabled === 1).map((r) => r.symbol);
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
  const seeded = await db
    .prepare('SELECT symbol FROM tickers WHERE enabled = 1 ORDER BY symbol ASC')
    .all<{ symbol: string }>();
  return seeded.results.map((r) => r.symbol);
}

export async function getLatestBar5mTs(db: D1Database, symbol: string, beforeTs = Number.MAX_SAFE_INTEGER): Promise<number | null> {
  const row = await db
    .prepare('SELECT ts FROM bars_5m WHERE symbol = ? AND ts < ? ORDER BY ts DESC LIMIT 1')
    .bind(symbol, beforeTs)
    .first<{ ts: number }>();
  return typeof row?.ts === 'number' ? row.ts : null;
}

export async function hasBootstrapBars5m(db: D1Database, symbol: string, minCount = 500): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS ok FROM bars_5m WHERE symbol = ? LIMIT 1 OFFSET ?')
    .bind(symbol, Math.max(0, minCount - 1))
    .first<{ ok: number }>();
  return row?.ok === 1;
}

export async function getLatestBar1dDate(db: D1Database, symbol: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT date FROM bars_1d WHERE symbol = ? ORDER BY date DESC LIMIT 1')
    .bind(symbol)
    .first<{ date: string }>();
  return typeof row?.date === 'string' ? row.date : null;
}

export async function hasBootstrapBars1d(db: D1Database, symbol: string, minCount = 60): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS ok FROM bars_1d WHERE symbol = ? LIMIT 1 OFFSET ?')
    .bind(symbol, Math.max(0, minCount - 1))
    .first<{ ok: number }>();
  return row?.ok === 1;
}

export async function upsertBars5m(db: D1Database, symbol: string, bars: Bar[]): Promise<number> {
  if (bars.length === 0) return 0;
  const stmt = db.prepare(
    `INSERT INTO bars_5m (symbol, ts, open, high, low, close, volume)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(symbol, ts) DO UPDATE SET
       open = excluded.open,
       high = excluded.high,
       low = excluded.low,
       close = excluded.close,
       volume = excluded.volume
     WHERE open != excluded.open OR high != excluded.high OR low != excluded.low
       OR close != excluded.close OR volume != excluded.volume`,
  );
  return execBatched(
    db,
    bars.map((b) => stmt.bind(symbol, b.ts, b.open, b.high, b.low, b.close, b.volume)),
  );
}

export async function upsertBars1d(db: D1Database, symbol: string, bars: DailyBar[]): Promise<number> {
  if (bars.length === 0) return 0;
  const stmt = db.prepare(
    `INSERT INTO bars_1d (symbol, date, open, high, low, close, volume)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(symbol, date) DO UPDATE SET
       open = excluded.open,
       high = excluded.high,
       low = excluded.low,
       close = excluded.close,
       volume = excluded.volume
     WHERE open != excluded.open OR high != excluded.high OR low != excluded.low
       OR close != excluded.close OR volume != excluded.volume`,
  );
  return execBatched(
    db,
    bars.map((b) => stmt.bind(symbol, b.date, b.open, b.high, b.low, b.close, b.volume)),
  );
}

export async function loadRecentBars5m(
  db: D1Database,
  symbol: string,
  sinceTs: number,
  untilTs?: number,
): Promise<Bar[]> {
  if (untilTs !== undefined) {
    const res = await db
      .prepare(
        'SELECT ts, open, high, low, close, volume FROM bars_5m WHERE symbol = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC',
      )
      .bind(symbol, sinceTs, untilTs)
      .all<Bar>();
    return res.results;
  }
  const res = await db
    .prepare('SELECT ts, open, high, low, close, volume FROM bars_5m WHERE symbol = ? AND ts >= ? ORDER BY ts ASC')
    .bind(symbol, sinceTs)
    .all<Bar>();
  return res.results;
}

export async function getNextBar5mTs(db: D1Database, symbol: string, afterTs: number): Promise<number | null> {
  const row = await db
    .prepare('SELECT ts FROM bars_5m WHERE symbol = ? AND ts > ? ORDER BY ts ASC LIMIT 1')
    .bind(symbol, afterTs)
    .first<{ ts: number }>();
  return typeof row?.ts === 'number' ? row.ts : null;
}

export async function areAllTickersBootstrapped(db: D1Database, symbols: string[]): Promise<boolean> {
  if (symbols.length === 0) return true;
  const placeholders = symbols.map(() => '?').join(', ');
  const res = await db
    .prepare(`SELECT symbol, last_5m_ts FROM ticker_state WHERE symbol IN (${placeholders})`)
    .bind(...symbols)
    .all<{ symbol: string; last_5m_ts: number }>();
  const bootstrapped = new Set(res.results.filter((r) => r.last_5m_ts > 0).map((r) => r.symbol));
  return symbols.every((sym) => bootstrapped.has(sym));
}

export async function acquireTickerLease(
  db: D1Database,
  symbol: string,
  owner: string,
  now: number,
  ttlMs: number,
): Promise<boolean> {
  // Fast path: update existing row without incurring an extra INSERT OR IGNORE write.
  const first = await db
    .prepare(
      `UPDATE ticker_state
      SET lease_owner = ?, lease_until = ?
      WHERE symbol = ? AND (lease_owner IS NULL OR lease_until < ?)`,
    )
    .bind(owner, now + ttlMs, symbol, now)
    .run();
  if ((first.meta?.changes ?? 0) === 1) return true;

  const results = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO ticker_state (
          symbol, last_5m_ts, last_15m_ts, last_1h_ts, last_1h_dir,
          last_daily_fetch_date, last_poll_at, last_error, cooldowns_json, snapshot_json, metrics_json,
          lease_owner, lease_until
        ) VALUES (?, 0, 0, 0, 0, NULL, NULL, NULL, '{}', NULL, NULL, NULL, 0)`,
      )
      .bind(symbol),
    db
      .prepare(
        `UPDATE ticker_state
        SET lease_owner = ?, lease_until = ?
        WHERE symbol = ? AND (lease_owner IS NULL OR lease_until < ?)`,
      )
      .bind(owner, now + ttlMs, symbol, now),
  ]);
  return (results[1].meta?.changes ?? 0) === 1;
}

export async function releaseTickerLease(
  db: D1Database,
  symbol: string,
  owner: string,
  lastPollAt?: number,
): Promise<void> {
  if (lastPollAt !== undefined) {
    await db
      .prepare(
        'UPDATE ticker_state SET lease_owner = NULL, lease_until = 0, last_poll_at = ? WHERE symbol = ? AND lease_owner = ?',
      )
      .bind(lastPollAt, symbol, owner)
      .run();
    return;
  }
  await db
    .prepare('UPDATE ticker_state SET lease_owner = NULL, lease_until = 0 WHERE symbol = ? AND lease_owner = ?')
    .bind(symbol, owner)
    .run();
}

export async function saveIntradayCatchupDate(
  db: D1Database,
  symbol: string,
  leaseOwner: string,
  catchupDate: string,
  prevMetricsJson: string | null,
  now: number,
): Promise<string> {
  const prev = parseJson<Record<string, unknown>>(prevMetricsJson, {});
  const nextJson = JSON.stringify({ ...prev, intradayCatchupDate: catchupDate });
  await db
    .prepare(
      'UPDATE ticker_state SET metrics_json = ?, last_poll_at = ?, last_error = NULL WHERE symbol = ? AND lease_owner = ?',
    )
    .bind(nextJson, now, symbol, leaseOwner)
    .run();
  return nextJson;
}

export async function loadRecentBars1d(
  db: D1Database,
  symbol: string,
  sinceDate?: string,
  limit = 65,
): Promise<DailyBar[]> {
  if (sinceDate) {
    const res = await db
      .prepare('SELECT date, open, high, low, close, volume FROM bars_1d WHERE symbol = ? AND date >= ? ORDER BY date ASC')
      .bind(symbol, sinceDate)
      .all<DailyBar>();
    return res.results;
  }
  const res = await db
    .prepare('SELECT date, open, high, low, close, volume FROM bars_1d WHERE symbol = ? ORDER BY date DESC LIMIT ?')
    .bind(symbol, limit)
    .all<DailyBar>();
  return [...res.results].reverse();
}

export async function readTickerState(db: D1Database, symbol: string): Promise<TickerStateRow | null> {
  return await db.prepare('SELECT * FROM ticker_state WHERE symbol = ?').bind(symbol).first<TickerStateRow>();
}

export async function commitEvaluation(
  db: D1Database,
  params: {
    symbol: string;
    state: TickerEvalState;
    lastDailyFetchDate: string | null;
    lastPollAt: number;
    snapshot: QuoteSnapshot | null;
    metrics: TickerMetricsSnapshot | null;
    previousMetricsJson: string | null;
    signals: MarketSignal[];
    initialDeliveryStatus: 'pending' | 'dry_run';
    now: number;
    leaseOwner: string;
  },
): Promise<boolean> {
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE ticker_state
        SET last_5m_ts = ?, last_15m_ts = ?, last_1h_ts = ?, last_1h_dir = ?,
          last_daily_fetch_date = ?, last_poll_at = ?, last_error = NULL,
          cooldowns_json = ?, snapshot_json = ?, metrics_json = ?
        WHERE symbol = ? AND lease_owner = ?`,
      )
      .bind(
        params.state.last5mTs,
        params.state.last15mTs,
        params.state.last1hTs,
        params.state.last1hDir,
        params.lastDailyFetchDate,
        params.lastPollAt,
        JSON.stringify(params.state.cooldowns),
        params.snapshot ? JSON.stringify(params.snapshot) : null,
        params.metrics ? JSON.stringify(params.metrics) : params.previousMetricsJson,
        params.symbol,
        params.leaseOwner,
      ),
  ];

  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO signals (
      symbol, ts, kind, direction, session, price, reason, details_json, delivery_status, evaluated_24h, created_at
    )
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?
    WHERE EXISTS (SELECT 1 FROM ticker_state WHERE symbol = ? AND lease_owner = ?)`,
  );
  for (const signal of params.signals) {
    stmts.push(
      insertStmt.bind(
        signal.symbol,
        signal.ts,
        signal.kind,
        signal.direction,
        signal.session,
        signal.price,
        signal.reason,
        JSON.stringify(signal.metrics),
        params.initialDeliveryStatus,
        params.now,
        params.symbol,
        params.leaseOwner,
      ),
    );
  }

  const results = await db.batch(stmts);
  return (results[0].meta?.changes ?? 0) === 1;
}

export async function recordTickerError(
  db: D1Database,
  symbol: string,
  now: number,
  safeError: string,
  leaseOwner?: string,
): Promise<void> {
  if (leaseOwner) {
    await db
      .prepare('UPDATE ticker_state SET last_poll_at = ?, last_error = ? WHERE symbol = ? AND lease_owner = ?')
      .bind(now, safeError, symbol, leaseOwner)
      .run();
    return;
  }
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

export async function listPendingSignals(db: D1Database, symbol: string): Promise<StoredPendingSignal[]> {
  const res = await db
    .prepare(
      `SELECT id, symbol, ts, kind, direction, session, price, reason, details_json, delivery_status, created_at
      FROM signals
      WHERE symbol = ? AND (delivery_status = 'pending' OR delivery_status LIKE 'retry:%')
      ORDER BY id ASC
      LIMIT 20`,
    )
    .bind(symbol)
    .all<UndeliveredSignalRow>();

  return res.results.map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    retryAfterMs: parseRetryAfterMs(row.delivery_status),
    signal: {
      symbol: row.symbol,
      ts: row.ts,
      kind: row.kind as SignalKind,
      direction: row.direction === -1 ? -1 : 1,
      session: row.session as MarketSession,
      price: row.price,
      reason: row.reason,
      metrics: parseJson<SignalMetrics>(row.details_json, {
        h1SuperTrendDir: 0,
        h1SuperTrendLine: null,
        h1Adx14: null,
        h1Rsi14: null,
        m15Vwap24: null,
        m15Rsi14: null,
        m15Rvol: null,
        m5RetPct: 0,
        m15RetPct: null,
        m5Rvol: null,
        m5Volume: 0,
        spreadBps: null,
        dailyBias: 'UNKNOWN',
        dailyEma20: null,
        dailyEma50: null,
        dailyNearLevel: null,
      }),
    },
  }));
}

export async function updateSignalDeliveryStatus(db: D1Database, id: number, status: string): Promise<void> {
  await db.prepare('UPDATE signals SET delivery_status = ? WHERE id = ?').bind(status, id).run();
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
