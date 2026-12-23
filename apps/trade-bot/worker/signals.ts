import {
  adx,
  atr,
  bollingerKeltnerSqueeze,
  ema,
  resampleBars,
  rollingVwap,
  rsi,
  sessionMedianVolume,
  superTrend,
} from './indicators';
import { classifySession, type MarketSession } from './session';
import type { Bar, DailyBar, QuoteSnapshot } from './tiingo';

export type SignalKind =
  | 'TREND_BULL'
  | 'TREND_BEAR'
  | 'ENTRY_LONG'
  | 'ENTRY_SHORT'
  | 'ANOMALY_UP'
  | 'ANOMALY_DOWN'
  | 'EXHAUSTION_HIGH'
  | 'EXHAUSTION_LOW';

export type DailyBias = 'BULL' | 'BEAR' | 'MIXED' | 'UNKNOWN';

export type TickerEvalState = {
  last5mTs: number;
  last15mTs: number;
  last1hTs: number;
  last1hDir: -1 | 0 | 1;
  cooldowns: Record<string, number>;
};

export type TickerMetricsSnapshot = {
  price: number;
  session: MarketSession;
  barTs: number;
  daily: {
    bias: DailyBias;
    ema20: number | null;
    ema50: number | null;
    atr14: number | null;
    atr14Pct: number | null;
    rsi14: number | null;
    prevHigh: number | null;
    prevLow: number | null;
    nearLevel: string | null;
  };
  h1: {
    superTrendDir: -1 | 0 | 1;
    superTrendLine: number | null;
    ema20: number | null;
    ema50: number | null;
    adx14: number | null;
    rsi14: number | null;
  };
  m15: {
    superTrendDir: -1 | 0 | 1;
    vwap24: number | null;
    rsi14: number | null;
    inSqueeze: boolean;
    rvol: number | null;
  };
  m5: {
    ret5mPct: number;
    ret15mPct: number;
    atr14: number;
    rvol: number | null;
    volume: number;
  };
  spreadBps: number | null;
};

export type SignalMetrics = {
  h1SuperTrendDir: -1 | 0 | 1;
  h1SuperTrendLine: number | null;
  h1Adx14: number | null;
  h1Rsi14: number | null;
  m15Vwap24: number | null;
  m15Rsi14: number | null;
  m15Rvol: number | null;
  m5RetPct: number;
  m15RetPct: number;
  m5Rvol: number | null;
  m5Volume: number;
  spreadBps: number | null;
  dailyBias: DailyBias;
  dailyEma20: number | null;
  dailyEma50: number | null;
  dailyNearLevel: string | null;
};

export type MarketSignal = {
  symbol: string;
  ts: number;
  kind: SignalKind;
  /** Expected directional sign for forward return evaluation (+1 bullish/bounce, -1 bearish/pullback). */
  direction: 1 | -1;
  session: MarketSession;
  price: number;
  reason: string;
  metrics: SignalMetrics;
};

export const COOLDOWN_MS = {
  ENTRY: 2 * 3600_000,
  ANOMALY: 60 * 60_000,
  EXHAUSTION: 4 * 3600_000,
} as const;

export const emptyEvalState = (): TickerEvalState => ({
  last5mTs: 0,
  last15mTs: 0,
  last1hTs: 0,
  last1hDir: 0,
  cooldowns: {},
});

export function round(val: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

export function signedReturnPct(entryPrice: number, futurePrice: number, direction: 1 | -1): number {
  if (!(entryPrice > 0)) return 0;
  return round(((futurePrice / entryPrice) - 1) * 100 * direction, 2);
}

function detectNearLevel(
  price: number,
  prevHigh: number | null,
  prevLow: number | null,
  ema20: number | null,
  ema50: number | null,
): string | null {
  const candidates: [string, number | null][] = [
    ['昨高', prevHigh],
    ['昨低', prevLow],
    ['日线EMA20', ema20],
    ['日线EMA50', ema50],
  ];
  for (const [label, level] of candidates) {
    if (level !== null && level > 0 && Math.abs(price - level) / level <= 0.004) {
      return `${label} ${round(level)}`;
    }
  }
  return null;
}

function buildDailyContext(price: number, bars1d: DailyBar[]): TickerMetricsSnapshot['daily'] {
  if (bars1d.length < 20) {
    return {
      bias: 'UNKNOWN',
      ema20: null,
      ema50: null,
      atr14: null,
      atr14Pct: null,
      rsi14: null,
      prevHigh: bars1d.length > 0 ? round(bars1d[bars1d.length - 1].high) : null,
      prevLow: bars1d.length > 0 ? round(bars1d[bars1d.length - 1].low) : null,
      nearLevel: null,
    };
  }
  const closes = bars1d.map((b) => b.close);
  const ema20Arr = ema(closes, 20);
  const ema50Arr = bars1d.length >= 50 ? ema(closes, 50) : null;
  const atrArr = atr(bars1d, 14);
  const rsiArr = rsi(closes, 14);
  const last = bars1d[bars1d.length - 1];
  const lastEma20 = ema20Arr[ema20Arr.length - 1];
  const lastEma50 = ema50Arr ? ema50Arr[ema50Arr.length - 1] : null;
  const lastAtr = atrArr[atrArr.length - 1];
  const lastRsi = rsiArr[rsiArr.length - 1];

  let bias: DailyBias = 'MIXED';
  if (lastEma50 !== null) {
    if (price > lastEma20 && lastEma20 > lastEma50) bias = 'BULL';
    else if (price < lastEma20 && lastEma20 < lastEma50) bias = 'BEAR';
  } else {
    bias = price > lastEma20 ? 'BULL' : 'BEAR';
  }

  return {
    bias,
    ema20: round(lastEma20),
    ema50: lastEma50 !== null ? round(lastEma50) : null,
    atr14: round(lastAtr),
    atr14Pct: last.close > 0 ? round((lastAtr / last.close) * 100) : null,
    rsi14: round(lastRsi, 1),
    prevHigh: round(last.high),
    prevLow: round(last.low),
    nearLevel: detectNearLevel(price, last.high, last.low, lastEma20, lastEma50),
  };
}

function canFire(cooldowns: Record<string, number>, key: string, ts: number, windowMs: number): boolean {
  const prev = cooldowns[key] ?? 0;
  return ts - prev >= windowMs;
}

export function evaluateMarket(params: {
  symbol: string;
  bars5m: Bar[];
  bars1d: DailyBar[];
  snapshot: QuoteSnapshot | null;
  prevState: TickerEvalState;
}): { signals: MarketSignal[]; nextState: TickerEvalState; metrics: TickerMetricsSnapshot | null } {
  const { symbol, bars5m, bars1d, snapshot, prevState } = params;
  if (bars5m.length < 60) {
    return { signals: [], nextState: prevState, metrics: null };
  }

  const latest5m = bars5m[bars5m.length - 1];
  const session = classifySession(latest5m.ts);
  const { completedBars: bars15m } = resampleBars(bars5m, 15);
  const { completedBars: bars1h } = resampleBars(bars5m, 60);

  if (bars15m.length < 25 || bars1h.length < 15) {
    return { signals: [], nextState: prevState, metrics: null };
  }

  const daily = buildDailyContext(latest5m.close, bars1d);

  // L2: 1H trend layer (completed bars only)
  const h1Closes = bars1h.map((b) => b.close);
  const h1St = superTrend(bars1h, 10, 3.0);
  const h1Ema20 = ema(h1Closes, 20);
  const h1Ema50 = ema(h1Closes, 50);
  const h1Adx = adx(bars1h, 14);
  const h1Rsi = rsi(h1Closes, 14);
  const i1h = bars1h.length - 1;
  const latest1h = bars1h[i1h];
  const curr1hDir = h1St.direction[i1h];

  // L3: 15m squeeze & trend entry layer (completed bars only)
  const m15Closes = bars15m.map((b) => b.close);
  const m15St = superTrend(bars15m, 10, 2.5);
  const m15Vwap = rollingVwap(bars15m, 96);
  const m15Rsi = rsi(m15Closes, 14);
  const m15Sq = bollingerKeltnerSqueeze(bars15m, 20, 2.0, 1.5);
  const m15MedVol = sessionMedianVolume(bars15m);
  const i15m = bars15m.length - 1;
  const latest15m = bars15m[i15m];
  const m15Sess = classifySession(latest15m.ts);
  const m15Rvol = m15MedVol[m15Sess] > 0 ? latest15m.volume / m15MedVol[m15Sess] : null;

  // L4: 5m flash impulse layer
  const m5Atr = atr(bars5m, 14);
  const m5MedVol = sessionMedianVolume(bars5m);
  const i5m = bars5m.length - 1;
  const ret5mPct = latest5m.open > 0 ? ((latest5m.close - latest5m.open) / latest5m.open) * 100 : 0;
  const bar3Ago = bars5m[Math.max(0, i5m - 2)];
  const ret15mPct = bar3Ago.open > 0 ? ((latest5m.close - bar3Ago.open) / bar3Ago.open) * 100 : 0;
  const m5Rvol = m5MedVol[session] > 0 ? latest5m.volume / m5MedVol[session] : null;
  const latest5mAtr = m5Atr[i5m];

  const lqSpread = snapshot?.lqSpread ?? null;
  const spreadBps = lqSpread !== null ? round(lqSpread * 10_000, 1) : null;

  const metrics: TickerMetricsSnapshot = {
    price: round(latest5m.close),
    session,
    barTs: latest5m.ts,
    daily,
    h1: {
      superTrendDir: curr1hDir,
      superTrendLine: round(h1St.line[i1h]),
      ema20: round(h1Ema20[i1h]),
      ema50: bars1h.length >= 50 ? round(h1Ema50[i1h]) : null,
      adx14: round(h1Adx.adx[i1h], 1),
      rsi14: round(h1Rsi[i1h], 1),
    },
    m15: {
      superTrendDir: m15St.direction[i15m],
      vwap24: round(m15Vwap[i15m]),
      rsi14: round(m15Rsi[i15m], 1),
      inSqueeze: m15Sq[i15m],
      rvol: m15Rvol !== null ? round(m15Rvol, 2) : null,
    },
    m5: {
      ret5mPct: round(ret5mPct, 2),
      ret15mPct: round(ret15mPct, 2),
      atr14: round(latest5mAtr, 3),
      rvol: m5Rvol !== null ? round(m5Rvol, 2) : null,
      volume: Math.round(latest5m.volume),
    },
    spreadBps,
  };

  const baseSignalMetrics: SignalMetrics = {
    h1SuperTrendDir: curr1hDir,
    h1SuperTrendLine: metrics.h1.superTrendLine,
    h1Adx14: metrics.h1.adx14,
    h1Rsi14: metrics.h1.rsi14,
    m15Vwap24: metrics.m15.vwap24,
    m15Rsi14: metrics.m15.rsi14,
    m15Rvol: metrics.m15.rvol,
    m5RetPct: metrics.m5.ret5mPct,
    m15RetPct: metrics.m5.ret15mPct,
    m5Rvol: metrics.m5.rvol,
    m5Volume: metrics.m5.volume,
    spreadBps,
    dailyBias: daily.bias,
    dailyEma20: daily.ema20,
    dailyEma50: daily.ema50,
    dailyNearLevel: daily.nearLevel,
  };

  const nextCooldowns: Record<string, number> = { ...prevState.cooldowns };
  const nextState: TickerEvalState = {
    last5mTs: Math.max(prevState.last5mTs, latest5m.ts),
    last15mTs: Math.max(prevState.last15mTs, latest15m.ts),
    last1hTs: Math.max(prevState.last1hTs, latest1h.ts),
    last1hDir: curr1hDir,
    cooldowns: nextCooldowns,
  };

  // Bootstrap silently so first run never spams historical alerts.
  if (prevState.last5mTs === 0) {
    return { signals: [], nextState, metrics };
  }

  const signals: MarketSignal[] = [];

  // L2: 1H SuperTrend flip (store completed bar close timestamp ts + 55min for accurate forward return alignment)
  if (
    latest1h.ts > prevState.last1hTs &&
    prevState.last1hDir !== 0 &&
    curr1hDir !== prevState.last1hDir
  ) {
    signals.push({
      symbol,
      ts: latest1h.ts + 55 * 60_000,
      kind: curr1hDir === 1 ? 'TREND_BULL' : 'TREND_BEAR',
      direction: curr1hDir,
      session: classifySession(latest1h.ts),
      price: round(latest1h.close),
      reason:
        curr1hDir === 1
          ? `1H SuperTrend(10,3) 翻多，突破防守位 ${round(h1St.line[i1h])}`
          : `1H SuperTrend(10,3) 翻空，跌破防守位 ${round(h1St.line[i1h])}`,
      metrics: baseSignalMetrics,
    });
  }

  // L3: 15m squeeze release or 15m SuperTrend flip aligned with 1H + 24h VWAP + RSI filter
  if (latest15m.ts > prevState.last15mTs) {
    const spreadOk15m = lqSpread === null || lqSpread <= 0.002;
    const minVol15m = latest15m.volume >= 100;
    const wasSqueeze = m15Sq.slice(Math.max(0, i15m - 4), i15m).some(Boolean) && !m15Sq[i15m];
    const st15Flip = m15St.direction[i15m] !== m15St.direction[i15m - 1];
    const currRsi15 = m15Rsi[i15m];
    const currVwap24 = m15Vwap[i15m];
    const fire15mTs = latest15m.ts + 10 * 60_000;

    if (spreadOk15m && minVol15m) {
      if (
        curr1hDir === 1 &&
        latest15m.close > currVwap24 &&
        currRsi15 >= 45 &&
        currRsi15 <= 70 &&
        ((st15Flip && m15St.direction[i15m] === 1) || (wasSqueeze && latest15m.close > latest15m.open)) &&
        canFire(nextCooldowns, 'ENTRY_LONG', fire15mTs, COOLDOWN_MS.ENTRY)
      ) {
        const trigger = wasSqueeze ? 'BB/KC 挤压释放' : '15m SuperTrend 翻多';
        signals.push({
          symbol,
          ts: fire15mTs,
          kind: 'ENTRY_LONG',
          direction: 1,
          session: m15Sess,
          price: round(latest15m.close),
          reason: `${trigger}，顺 1H 多头且站上 24h VWAP(${round(currVwap24)})`,
          metrics: baseSignalMetrics,
        });
        nextCooldowns.ENTRY_LONG = fire15mTs;
      } else if (
        curr1hDir === -1 &&
        latest15m.close < currVwap24 &&
        currRsi15 >= 30 &&
        currRsi15 <= 55 &&
        ((st15Flip && m15St.direction[i15m] === -1) || (wasSqueeze && latest15m.close < latest15m.open)) &&
        canFire(nextCooldowns, 'ENTRY_SHORT', fire15mTs, COOLDOWN_MS.ENTRY)
      ) {
        const trigger = wasSqueeze ? 'BB/KC 挤压释放' : '15m SuperTrend 翻空';
        signals.push({
          symbol,
          ts: fire15mTs,
          kind: 'ENTRY_SHORT',
          direction: -1,
          session: m15Sess,
          price: round(latest15m.close),
          reason: `${trigger}，顺 1H 空头且跌破 24h VWAP(${round(currVwap24)})`,
          metrics: baseSignalMetrics,
        });
        nextCooldowns.ENTRY_SHORT = fire15mTs;
      }
    }

    // L4: 15m exhaustion alert (extreme RSI + volume expansion)
    if (latest15m.volume >= 200 && m15Rvol !== null && m15Rvol >= 1.5) {
      if (currRsi15 >= 78 && canFire(nextCooldowns, 'EXHAUSTION_HIGH', fire15mTs, COOLDOWN_MS.EXHAUSTION)) {
        signals.push({
          symbol,
          ts: fire15mTs,
          kind: 'EXHAUSTION_HIGH',
          direction: -1,
          session: m15Sess,
          price: round(latest15m.close),
          reason: `15m RSI 达到 ${round(currRsi15, 1)}（极度超买）且放量 RVOL=${round(m15Rvol, 1)}x，慎防追高回调`,
          metrics: baseSignalMetrics,
        });
        nextCooldowns.EXHAUSTION_HIGH = fire15mTs;
      } else if (currRsi15 <= 24 && canFire(nextCooldowns, 'EXHAUSTION_LOW', fire15mTs, COOLDOWN_MS.EXHAUSTION)) {
        signals.push({
          symbol,
          ts: fire15mTs,
          kind: 'EXHAUSTION_LOW',
          direction: 1,
          session: m15Sess,
          price: round(latest15m.close),
          reason: `15m RSI 跌至 ${round(currRsi15, 1)}（极度超卖）且放量 RVOL=${round(m15Rvol, 1)}x，留意反弹`,
          metrics: baseSignalMetrics,
        });
        nextCooldowns.EXHAUSTION_LOW = fire15mTs;
      }
    }
  }

  // L4: 5m flash impulse anomaly (volume + spread filtered volatility warning, not a chase signal)
  if (latest5m.ts > prevState.last5mTs) {
    const body = Math.abs(latest5m.close - latest5m.open);
    const minVol5m = session === 'RTH' ? 2000 : 300;
    const spreadOk5m = lqSpread === null || lqSpread <= 0.0025;
    const hit5m = Math.abs(ret5mPct) >= 0.4 && body >= 2.2 * latest5mAtr;
    const hit15m = Math.abs(ret15mPct) >= 0.75;
    const rvolOk = m5Rvol !== null && m5Rvol >= 2.0;

    if ((hit5m || hit15m) && rvolOk && latest5m.volume >= minVol5m && spreadOk5m) {
      const isUp = (hit5m ? ret5mPct : ret15mPct) > 0;
      const kind: SignalKind = isUp ? 'ANOMALY_UP' : 'ANOMALY_DOWN';
      if (canFire(nextCooldowns, 'ANOMALY', latest5m.ts, COOLDOWN_MS.ANOMALY)) {
        const triggerText = hit5m
          ? `5m 急${isUp ? '拉' : '跌'} ${ret5mPct >= 0 ? '+' : ''}${round(ret5mPct, 2)}% (≥2.2×ATR)`
          : `15m 累计${isUp ? '上涨' : '下跌'} ${ret15mPct >= 0 ? '+' : ''}${round(ret15mPct, 2)}%`;
        signals.push({
          symbol,
          ts: latest5m.ts,
          kind,
          direction: isUp ? 1 : -1,
          session,
          price: round(latest5m.close),
          reason: `${triggerText}，量比 RVOL=${round(m5Rvol!, 1)}x（盘面异动预警，非直接追单信号）`,
          metrics: baseSignalMetrics,
        });
        nextCooldowns.ANOMALY = latest5m.ts;
      }
    }
  }

  return { signals, nextState, metrics };
}
