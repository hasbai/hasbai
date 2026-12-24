import { ema, resampleBars, rollingVwap, superTrend, type SuperTrendSeed } from './indicators';
import { getEtDate, isMarketOpen24x5 } from './session';
import { round, type SignalKind, type SignalMetrics, type TickerMetricsSnapshot } from './signals';
import { getEnabledTickers, getLatestBar5mTs, loadRecentBars5m, parseJson } from './store';
import type { QuoteSnapshot } from './tiingo';

const DAY_MS = 86_400_000;
const SYMBOL_RE = /^[A-Z][A-Z0-9.-]{0,9}$/;
// Match engine.ts BOOTSTRAP_LOOKBACK_5M_MS so chart SuperTrend stays aligned with evaluator history while bounding D1 reads.
const WARMUP_INTRADAY_DAYS = 14;

export type Timeframe = '5m' | '15m' | '1h' | '1d';

const TIMEFRAME_LIMITS: Record<Timeframe, { min: number; max: number; fallback: number; barMs: number }> = {
  '5m': { min: 1, max: 14, fallback: 3, barMs: 5 * 60_000 },
  '15m': { min: 1, max: 21, fallback: 7, barMs: 15 * 60_000 },
  '1h': { min: 3, max: 30, fallback: 14, barMs: 60 * 60_000 },
  '1d': { min: 30, max: 365, fallback: 120, barMs: DAY_MS },
};

export type ChartCandle = {
  time: number | string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type ChartOverlayPoint = {
  time: number | string;
  value: number;
  dir?: 1 | -1;
};

export type MarketSignalDto = {
  id: number;
  symbol: string;
  ts: number;
  barTime: number | string;
  kind: SignalKind;
  direction: 1 | -1;
  session: string;
  price: number;
  reason: string;
  deliveryStatus: string;
  metrics: SignalMetrics | null;
  price1h: number | null;
  ret1hPct: number | null;
  price4h: number | null;
  ret4hPct: number | null;
  price12h: number | null;
  ret12hPct: number | null;
  price24h: number | null;
  ret24hPct: number | null;
  evaluated24h: boolean;
};

export type SignalStatRow = {
  kind: string;
  total: number;
  evaluated: number;
  wr12hPct: number | null;
  avg12hPct: number | null;
  wr24hPct: number | null;
  avg24hPct: number | null;
};

type RawSignalDbRow = {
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
  price_1h: number | null;
  ret_1h_pct: number | null;
  price_4h: number | null;
  ret_4h_pct: number | null;
  price_12h: number | null;
  ret_12h_pct: number | null;
  price_24h: number | null;
  ret_24h_pct: number | null;
  evaluated_24h: number;
};

type RawStatRow = {
  symbol: string;
  kind: string;
  total: number;
  evaluated: number;
  wr_12h_pct: number | null;
  avg_12h_pct: number | null;
  wr_24h_pct: number | null;
  avg_24h_pct: number | null;
};

export function normalizeSymbol(raw: string | null | undefined, fallback = 'QQQ'): string {
  const clean = (raw ?? '').trim().toUpperCase();
  return SYMBOL_RE.test(clean) ? clean : fallback;
}

export function normalizeTimeframe(raw: string | null | undefined): Timeframe {
  if (raw === '5m' || raw === '15m' || raw === '1h' || raw === '1d') return raw;
  return '15m';
}

export function normalizeDays(tf: Timeframe, raw: string | null | undefined): number {
  const spec = TIMEFRAME_LIMITS[tf];
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return spec.fallback;
  return Math.min(spec.max, Math.max(spec.min, Math.round(parsed)));
}

export function computeOverlaySuperTrend(
  bars: Array<{ ts: number; high: number; low: number; close: number }>,
  period: number,
  multiplier: number,
  seed?: SuperTrendSeed,
) {
  const usableSeed = seed && bars.length > 0 && seed.ts <= bars[bars.length - 1].ts ? seed : undefined;
  return superTrend(bars, period, multiplier, usableSeed);
}

export function alignCausal15mOverlay(
  raw5m: Array<{ ts: number }>,
  m15Bars: Array<{ ts: number }>,
  m15St: { line: number[]; direction: Array<1 | -1> },
): Array<{ time: number; value: number; dir: 1 | -1 }> {
  let m15Idx = -1;
  return raw5m
    .map((b) => {
      // Only expose a 15m SuperTrend value once its final 5m bar (bar15.ts + 10m) has closed.
      while (m15Idx + 1 < m15Bars.length && m15Bars[m15Idx + 1].ts + 10 * 60_000 <= b.ts) {
        m15Idx++;
      }
      if (m15Idx < 0) return null;
      return {
        time: Math.floor(b.ts / 1000),
        value: round(m15St.line[m15Idx], 2),
        dir: m15St.direction[m15Idx],
      };
    })
    .filter((x): x is { time: number; value: number; dir: 1 | -1 } => x !== null);
}

export function snapSignalToCandleTime(
  signalTsMs: number,
  candles: Array<{ time: number | string }>,
  tf: Timeframe,
): number | string | null {
  if (candles.length === 0) return null;
  if (tf === '1d') {
    const etDate = getEtDate(signalTsMs);
    // Find the latest daily candle <= etDate (handles holidays/weekends cleanly).
    let lo = 0;
    let hi = candles.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (String(candles[mid].time) <= etDate) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found >= 0 ? candles[found].time : candles[0].time;
  }

  const targetSec = Math.floor(signalTsMs / 1000);
  let lo = 0;
  let hi = candles.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (Number(candles[mid].time) <= targetSec) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found >= 0 ? candles[found].time : candles[0].time;
}

function mapSignalRow(row: RawSignalDbRow, barTime: number | string): MarketSignalDto {
  return {
    id: row.id,
    symbol: row.symbol,
    ts: row.ts,
    barTime,
    kind: row.kind as SignalKind,
    direction: row.direction === -1 ? -1 : 1,
    session: row.session,
    price: row.price,
    reason: row.reason,
    deliveryStatus: row.delivery_status,
    metrics: parseJson<SignalMetrics | null>(row.details_json, null),
    price1h: row.price_1h,
    ret1hPct: row.ret_1h_pct,
    price4h: row.price_4h,
    ret4hPct: row.ret_4h_pct,
    price12h: row.price_12h,
    ret12hPct: row.ret_12h_pct,
    price24h: row.price_24h,
    ret24hPct: row.ret_24h_pct,
    evaluated24h: row.evaluated_24h === 1,
  };
}

async function querySignalStats(db: D1Database, symbol?: string): Promise<Map<string, SignalStatRow[]>> {
  const where = symbol ? 'WHERE symbol = ?' : '';
  const stmt = db.prepare(
    `SELECT symbol, kind,
       COUNT(*) AS total,
       SUM(CASE WHEN evaluated_24h = 1 THEN 1 ELSE 0 END) AS evaluated,
       ROUND(AVG(CASE WHEN evaluated_24h = 1 AND ret_12h_pct IS NOT NULL THEN CASE WHEN ret_12h_pct > 0 THEN 100.0 ELSE 0.0 END END), 1) AS wr_12h_pct,
       ROUND(AVG(CASE WHEN evaluated_24h = 1 THEN ret_12h_pct END), 2) AS avg_12h_pct,
       ROUND(AVG(CASE WHEN evaluated_24h = 1 AND ret_24h_pct IS NOT NULL THEN CASE WHEN ret_24h_pct > 0 THEN 100.0 ELSE 0.0 END END), 1) AS wr_24h_pct,
       ROUND(AVG(CASE WHEN evaluated_24h = 1 THEN ret_24h_pct END), 2) AS avg_24h_pct
     FROM signals
     ${where}
     GROUP BY symbol, kind
     ORDER BY symbol ASC, kind ASC`,
  );
  const res = symbol ? await stmt.bind(symbol).all<RawStatRow>() : await stmt.all<RawStatRow>();
  const map = new Map<string, SignalStatRow[]>();
  for (const r of res.results) {
    const list = map.get(r.symbol) ?? [];
    list.push({
      kind: r.kind,
      total: r.total,
      evaluated: r.evaluated ?? 0,
      wr12hPct: r.wr_12h_pct,
      avg12hPct: r.avg_12h_pct,
      wr24hPct: r.wr_24h_pct,
      avg24hPct: r.avg_24h_pct,
    });
    map.set(r.symbol, list);
  }
  return map;
}

export async function getMarketOverview(db: D1Database, defaultTickersCsv: string) {
  const now = Date.now();
  const watchlist = await getEnabledTickers(db, defaultTickersCsv);
  const [statesRes, statsMap] = await Promise.all([
    db
      .prepare(
        'SELECT symbol, last_poll_at, last_5m_ts, last_1h_dir, last_error, snapshot_json, metrics_json FROM ticker_state ORDER BY symbol ASC',
      )
      .all<{
        symbol: string;
        last_poll_at: number | null;
        last_5m_ts: number;
        last_1h_dir: number;
        last_error: string | null;
        snapshot_json: string | null;
        metrics_json: string | null;
      }>(),
    querySignalStats(db),
  ]);
  const stateBySymbol = new Map(statesRes.results.map((r) => [r.symbol, r]));
  const tickers = watchlist.map((symbol) => {
    const row = stateBySymbol.get(symbol);
    const metrics = parseJson<TickerMetricsSnapshot | null>(row?.metrics_json ?? null, null);
    // Strip internal SuperTrend seed and catch-up cursor from public API response.
    const publicMetrics = metrics
      ? {
          price: metrics.price,
          session: metrics.session,
          barTs: metrics.barTs,
          daily: metrics.daily,
          h1: metrics.h1,
          m15: metrics.m15,
          m5: metrics.m5,
          spreadBps: metrics.spreadBps,
        }
      : null;
    return {
      symbol,
      lastPollAt: row?.last_poll_at ?? null,
      last5mTs: row?.last_5m_ts ?? 0,
      last1hDir: row?.last_1h_dir ?? 0,
      lastError: row?.last_error ?? null,
      snapshot: parseJson<QuoteSnapshot | null>(row?.snapshot_json ?? null, null),
      metrics: publicMetrics,
      signalStats: statsMap.get(symbol) ?? [],
    };
  });

  return {
    ok: true,
    generatedAt: now,
    marketOpen24x5: isMarketOpen24x5(now),
    watchlist,
    tickers,
  };
}

export async function getMarketChart(
  db: D1Database,
  params: { symbol: string; tf: Timeframe; days: number; before?: number },
) {
  const { symbol, tf, days, before } = params;
  const stateRow = await db
    .prepare('SELECT metrics_json FROM ticker_state WHERE symbol = ?')
    .bind(symbol)
    .first<{ metrics_json: string | null }>();
  const stateMetrics = parseJson<TickerMetricsSnapshot | null>(stateRow?.metrics_json ?? null, null);
  const levels = stateMetrics
    ? {
        prevHigh: stateMetrics.daily.prevHigh,
        prevLow: stateMetrics.daily.prevLow,
        dailyEma20: stateMetrics.daily.ema20,
        dailyEma50: stateMetrics.daily.ema50,
      }
    : null;

  if (tf === '1d') {
    const beforeDate = before ? new Date(before * 1000).toISOString().slice(0, 10) : '9999-12-31';
    const res = await db
      .prepare('SELECT date, open, high, low, close, volume FROM bars_1d WHERE symbol = ? AND date < ? ORDER BY date DESC LIMIT ?')
      .bind(symbol, beforeDate, days + 60)
      .all<{ date: string; open: number; high: number; low: number; close: number; volume: number }>();
    const full = [...res.results].reverse();
    if (full.length === 0) {
      return {
        ok: true,
        symbol,
        tf,
        days,
        barCount: 0,
        candles: [] as ChartCandle[],
        overlays: { superTrend: [] as ChartOverlayPoint[], vwap24: [] as ChartOverlayPoint[], ema20: [] as ChartOverlayPoint[], ema50: [] as ChartOverlayPoint[] },
        levels,
        signals: [] as MarketSignalDto[],
      };
    }

    const closes = full.map((b) => b.close);
    const ema20Arr = ema(closes, 20);
    const ema50Arr = full.length >= 50 ? ema(closes, 50) : null;
    const startIdx = Math.max(0, full.length - days);
    const visible = full.slice(startIdx);
    const candles: ChartCandle[] = visible.map((b) => ({
      time: b.date,
      open: round(b.open, 2),
      high: round(b.high, 2),
      low: round(b.low, 2),
      close: round(b.close, 2),
      volume: Math.round(b.volume),
    }));
    const ema20: ChartOverlayPoint[] = visible.map((b, i) => ({
      time: b.date,
      value: round(ema20Arr[startIdx + i], 2),
    }));
    const ema50: ChartOverlayPoint[] = ema50Arr
      ? visible
          .map((b, i) => ({ idx: startIdx + i, time: b.date }))
          .filter((x) => x.idx >= 49)
          .map((x) => ({ time: x.time, value: round(ema50Arr[x.idx], 2) }))
      : [];

    const firstMs = Date.parse(`${visible[0].date}T00:00:00Z`) - DAY_MS;
    const lastMs = Date.parse(`${visible[visible.length - 1].date}T23:59:59Z`) + DAY_MS;
    const sigRes = await db
      .prepare(
        `SELECT id, symbol, ts, kind, direction, session, price, reason, details_json, delivery_status,
           price_1h, ret_1h_pct, price_4h, ret_4h_pct, price_12h, ret_12h_pct, price_24h, ret_24h_pct, evaluated_24h
         FROM signals
         WHERE symbol = ? AND ts >= ? AND ts <= ?
         ORDER BY ts ASC, id ASC`,
      )
      .bind(symbol, firstMs, lastMs)
      .all<RawSignalDbRow>();
    const signals = sigRes.results
      .filter(({ ts }) => {
        const date = getEtDate(ts);
        return date >= visible[0].date && date < beforeDate;
      })
      .map((row) => {
        const barTime = snapSignalToCandleTime(row.ts, candles, '1d');
        return barTime === null ? null : mapSignalRow(row, barTime);
      })
      .filter((x): x is MarketSignalDto => x !== null);

    return {
      ok: true,
      symbol,
      tf,
      days,
      barCount: candles.length,
      candles,
      overlays: { superTrend: [], vwap24: [], ema20, ema50 },
      levels,
      signals,
    };
  }

  const barMs = TIMEFRAME_LIMITS[tf].barMs;
  const beforeTs = before ? Math.floor(before * 1000 / barMs) * barMs : undefined;
  const latestTs = await getLatestBar5mTs(db, symbol, beforeTs);
  if (latestTs === null) {
    return {
      ok: true,
      symbol,
      tf,
      days,
      barCount: 0,
      candles: [] as ChartCandle[],
      overlays: { superTrend: [] as ChartOverlayPoint[], vwap24: [] as ChartOverlayPoint[], ema20: [] as ChartOverlayPoint[], ema50: [] as ChartOverlayPoint[] },
      levels,
      signals: [] as MarketSignalDto[],
    };
  }

  const cutoffTs = Math.floor(latestTs / barMs) * barMs - days * DAY_MS;
  const loadSinceTs = cutoffTs - WARMUP_INTRADAY_DAYS * DAY_MS;
  const raw5m = await loadRecentBars5m(db, symbol, loadSinceTs, latestTs);
  if (raw5m.length === 0) {
    return {
      ok: true,
      symbol,
      tf,
      days,
      barCount: 0,
      candles: [] as ChartCandle[],
      overlays: { superTrend: [], vwap24: [] as ChartOverlayPoint[], ema20: [] as ChartOverlayPoint[], ema50: [] as ChartOverlayPoint[] },
      levels,
      signals: [] as MarketSignalDto[],
    };
  }

  const seriesBars =
    tf === '5m' ? raw5m : resampleBars(raw5m, tf === '15m' ? 15 : 60).bars;

  let stPointsFull: ChartOverlayPoint[] = [];
  let vwapPointsFull: ChartOverlayPoint[] = [];
  let ema20Full: ChartOverlayPoint[] = [];
  let ema50Full: ChartOverlayPoint[] = [];

  if (tf === '1h') {
    const st = computeOverlaySuperTrend(seriesBars, 10, 3.0, stateMetrics?.st1h);
    const closes = seriesBars.map((b) => b.close);
    const e20 = ema(closes, 20);
    const e50 = seriesBars.length >= 50 ? ema(closes, 50) : null;
    stPointsFull = seriesBars.map((b, i) => ({
      time: Math.floor(b.ts / 1000),
      value: round(st.line[i], 2),
      dir: st.direction[i],
    }));
    ema20Full = seriesBars.map((b, i) => ({ time: Math.floor(b.ts / 1000), value: round(e20[i], 2) }));
    ema50Full = e50
      ? seriesBars
          .map((b, i) => ({ i, time: Math.floor(b.ts / 1000) }))
          .filter((x) => x.i >= 49)
          .map((x) => ({ time: x.time, value: round(e50[x.i], 2) }))
      : [];
  } else if (tf === '15m') {
    const st = computeOverlaySuperTrend(seriesBars, 10, 2.5, stateMetrics?.st15m);
    const vwap = rollingVwap(seriesBars, 96);
    stPointsFull = seriesBars.map((b, i) => ({
      time: Math.floor(b.ts / 1000),
      value: round(st.line[i], 2),
      dir: st.direction[i],
    }));
    vwapPointsFull = seriesBars.map((b, i) => ({
      time: Math.floor(b.ts / 1000),
      value: round(vwap[i], 2),
    }));
  } else {
    // 5m view overlays causally aligned 15m SuperTrend(10, 2.5) and 24h rolling VWAP (288 bars).
    const m15Bars = resampleBars(raw5m, 15).completedBars;
    const m15St = computeOverlaySuperTrend(m15Bars, 10, 2.5, stateMetrics?.st15m);
    const vwap = rollingVwap(raw5m, 288);
    stPointsFull = alignCausal15mOverlay(raw5m, m15Bars, m15St);
    vwapPointsFull = raw5m.map((b, i) => ({
      time: Math.floor(b.ts / 1000),
      value: round(vwap[i], 2),
    }));
  }

  const cutoffSec = Math.floor(cutoffTs / 1000);
  const visibleBars = seriesBars.filter((b) => b.ts >= cutoffTs);
  const candles: ChartCandle[] = visibleBars.map((b) => ({
    time: Math.floor(b.ts / 1000),
    open: round(b.open, 2),
    high: round(b.high, 2),
    low: round(b.low, 2),
    close: round(b.close, 2),
    volume: Math.round(b.volume),
  }));

  const firstTs = visibleBars.length > 0 ? visibleBars[0].ts : cutoffTs;
  const lastTs = visibleBars.length > 0 ? visibleBars[visibleBars.length - 1].ts : latestTs;
  const sigRes = await db
    .prepare(
      `SELECT id, symbol, ts, kind, direction, session, price, reason, details_json, delivery_status,
         price_1h, ret_1h_pct, price_4h, ret_4h_pct, price_12h, ret_12h_pct, price_24h, ret_24h_pct, evaluated_24h
       FROM signals
       WHERE symbol = ? AND ts >= ? AND ts <= ?
       ORDER BY ts ASC, id ASC`,
    )
    .bind(symbol, firstTs, lastTs + barMs - 1)
    .all<RawSignalDbRow>();
  const signals = sigRes.results
    .map((row) => {
      const barTime = snapSignalToCandleTime(row.ts, candles, tf);
      return barTime === null ? null : mapSignalRow(row, barTime);
    })
    .filter((x): x is MarketSignalDto => x !== null);

  return {
    ok: true,
    symbol,
    tf,
    days,
    barCount: candles.length,
    last5mTs: latestTs,
    candles,
    overlays: {
      superTrend: stPointsFull.filter((p) => Number(p.time) >= cutoffSec),
      vwap24: vwapPointsFull.filter((p) => Number(p.time) >= cutoffSec),
      ema20: ema20Full.filter((p) => Number(p.time) >= cutoffSec),
      ema50: ema50Full.filter((p) => Number(p.time) >= cutoffSec),
    },
    levels,
    signals,
  };
}

export async function getMarketSignals(
  db: D1Database,
  params: { symbol: string; limit: number },
) {
  const { symbol, limit } = params;
  const [rowsRes, statsMap] = await Promise.all([
    db
      .prepare(
        `SELECT id, symbol, ts, kind, direction, session, price, reason, details_json, delivery_status,
           price_1h, ret_1h_pct, price_4h, ret_4h_pct, price_12h, ret_12h_pct, price_24h, ret_24h_pct, evaluated_24h
         FROM signals
         WHERE symbol = ?
         ORDER BY ts DESC, id DESC
         LIMIT ?`,
      )
      .bind(symbol, limit)
      .all<RawSignalDbRow>(),
    querySignalStats(db, symbol),
  ]);

  return {
    ok: true,
    symbol,
    limit,
    stats: statsMap.get(symbol) ?? [],
    signals: rowsRes.results.map((row) => mapSignalRow(row, Math.floor(row.ts / 1000))),
  };
}
