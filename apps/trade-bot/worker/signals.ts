import {
  adx,
  atr,
  bollingerKeltnerSqueeze,
  causalSessionMedianVolumes,
  ema,
  resampleBars,
  rollingVwap,
  rsi,
  superTrend,
  type SuperTrendSeed,
} from './indicators';
import { classifySession, getEtDate, type MarketSession } from './session';
import type { Bar, DailyBar, QuoteSnapshot } from './tiingo';

export type SignalKind =
  | 'TREND_BULL'
  | 'TREND_BEAR'
  | 'ENTRY_LONG'
  | 'ENTRY_SHORT'
  | 'EXIT_LONG'
  | 'EXIT_SHORT'
  | 'ANOMALY_UP'
  | 'ANOMALY_DOWN'
  | 'EXHAUSTION_HIGH'
  | 'EXHAUSTION_LOW';

export type TrackedPosition = {
  direction: 1 | -1;
  entryTs: number;
  entryPrice: number;
  entryKind: 'TREND_BULL' | 'TREND_BEAR' | 'ENTRY_LONG' | 'ENTRY_SHORT';
};

export type DailyBias = 'BULL' | 'BEAR' | 'MIXED' | 'UNKNOWN';

export type TickerEvalState = {
  last5mTs: number;
  last15mTs: number;
  last1hTs: number;
  last1hDir: -1 | 0 | 1;
  cooldowns: Record<string, number>;
  st1h?: SuperTrendSeed;
  st15m?: SuperTrendSeed;
  openPosition?: TrackedPosition | null;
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
    ret15mPct: number | null;
    atr14: number;
    rvol: number | null;
    volume: number;
  };
  spreadBps: number | null;
  st1h?: SuperTrendSeed;
  st15m?: SuperTrendSeed;
  openPosition?: TrackedPosition | null;
  intradayCatchupDate?: string;
};

export type SignalMetrics = {
  exitTimeframe?: '15m' | '1h';
  h1SuperTrendDir: -1 | 0 | 1;
  h1SuperTrendLine: number | null;
  h1Adx14: number | null;
  h1Rsi14: number | null;
  m15Vwap24: number | null;
  m15Rsi14: number | null;
  m15Rvol: number | null;
  m5RetPct: number;
  m15RetPct: number | null;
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
  openPosition: null,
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

function findLatestIndexAtOrBefore(items: Array<{ ts: number }>, targetTs: number, offsetMs = 0): number {
  let lo = 0;
  let hi = items.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].ts + offsetMs <= targetTs) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

function contiguous15mReturnPct(bars5m: Bar[], idx: number): number | null {
  if (idx < 2) return null;
  const curr = bars5m[idx];
  const prev1 = bars5m[idx - 1];
  const prev2 = bars5m[idx - 2];
  if (curr.ts - prev1.ts !== 5 * 60_000 || prev1.ts - prev2.ts !== 5 * 60_000) return null;
  return prev2.open > 0 ? ((curr.close - prev2.open) / prev2.open) * 100 : null;
}

function buildDailyContextAsOf(price: number, bars1d: DailyBar[], asOfTs: number): TickerMetricsSnapshot['daily'] {
  const etDate = getEtDate(asOfTs);
  // Strict zero-lookahead: never consume same-day EOD daily bars before the next ET trading day.
  const causalDaily = bars1d.filter((d) => d.date < etDate);
  return buildDailyContext(price, causalDaily);
}

export function evaluateMarket(params: {
  symbol: string;
  bars5m: Bar[];
  bars1d: DailyBar[];
  snapshot: QuoteSnapshot | null;
  prevState: TickerEvalState;
  asOfTs?: number;
  /** Disable only to replay the previous 1H-only exit rule in the backtester. */
  exitOnProfitable15mFlip?: boolean;
}): { signals: MarketSignal[]; nextState: TickerEvalState; metrics: TickerMetricsSnapshot | null } {
  const { symbol, bars5m, bars1d, snapshot, prevState, asOfTs } = params;
  if (bars5m.length < 60) {
    return { signals: [], nextState: prevState, metrics: null };
  }

  const latest5m = bars5m[bars5m.length - 1];
  const session = classifySession(latest5m.ts);
  const { completedBars: bars15m } = resampleBars(bars5m, 15, asOfTs);
  const { completedBars: bars1h } = resampleBars(bars5m, 60, asOfTs);

  if (bars15m.length < 25 || bars1h.length < 15) {
    return { signals: [], nextState: prevState, metrics: null };
  }

  const daily = buildDailyContextAsOf(latest5m.close, bars1d, latest5m.ts);

  // L2: 1H trend layer (completed bars only)
  const h1Closes = bars1h.map((b) => b.close);
  const h1St = superTrend(bars1h, 10, 3.0, prevState.st1h);
  const h1Ema20 = ema(h1Closes, 20);
  const h1Ema50 = ema(h1Closes, 50);
  const h1Adx = adx(bars1h, 14);
  const h1Rsi = rsi(h1Closes, 14);
  const i1h = bars1h.length - 1;
  const latest1h = bars1h[i1h];
  const curr1hDir = h1St.direction[i1h];
  const nextSt1h: SuperTrendSeed = {
    ts: latest1h.ts,
    direction: curr1hDir,
    upper: h1St.upper[i1h],
    lower: h1St.lower[i1h],
    close: latest1h.close,
  };

  // L3: 15m squeeze & trend entry layer (completed bars only)
  const m15Closes = bars15m.map((b) => b.close);
  const m15St = superTrend(bars15m, 10, 2.5, prevState.st15m);
  const m15Vwap = rollingVwap(bars15m, 96);
  const m15Rsi = rsi(m15Closes, 14);
  const m15Sq = bollingerKeltnerSqueeze(bars15m, 20, 2.0, 1.5);
  const m15MedVol = causalSessionMedianVolumes(bars15m);
  const i15m = bars15m.length - 1;
  const latest15m = bars15m[i15m];
  const m15Rvol = m15MedVol[i15m] > 0 ? latest15m.volume / m15MedVol[i15m] : null;
  const nextSt15m: SuperTrendSeed = {
    ts: latest15m.ts,
    direction: m15St.direction[i15m],
    upper: m15St.upper[i15m],
    lower: m15St.lower[i15m],
    close: latest15m.close,
  };

  // L4: 5m flash impulse layer
  const m5Atr = atr(bars5m, 14);
  const m5MedVol = causalSessionMedianVolumes(bars5m);
  const i5m = bars5m.length - 1;
  const ret5mPct = latest5m.open > 0 ? ((latest5m.close - latest5m.open) / latest5m.open) * 100 : 0;
  const ret15mPct = contiguous15mReturnPct(bars5m, i5m);
  const m5Rvol = m5MedVol[i5m] > 0 ? latest5m.volume / m5MedVol[i5m] : null;
  const latest5mAtr = m5Atr[i5m];

  const lqSpread = snapshot?.lqSpread ?? null;
  const snapshotTs = snapshot ? Date.parse(snapshot.timestamp) : Number.NaN;
  const spreadForBar = (barCloseTs: number, maxAgeMs: number): number | null => {
    if (lqSpread === null || !Number.isFinite(snapshotTs)) return null;
    return Math.abs(barCloseTs - snapshotTs) <= maxAgeMs ? lqSpread : null;
  };
  const latestSpread = spreadForBar(latest5m.ts, 10 * 60_000);
  const spreadBps = latestSpread !== null ? round(latestSpread * 10_000, 1) : null;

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
      ret15mPct: ret15mPct !== null ? round(ret15mPct, 2) : null,
      atr14: round(latest5mAtr, 3),
      rvol: m5Rvol !== null ? round(m5Rvol, 2) : null,
      volume: Math.round(latest5m.volume),
    },
    spreadBps,
    st1h: nextSt1h,
    st15m: nextSt15m,
    openPosition: prevState.openPosition ?? null,
  };

  const nextCooldowns: Record<string, number> = { ...prevState.cooldowns };
  const nextState: TickerEvalState = {
    last5mTs: Math.max(prevState.last5mTs, latest5m.ts),
    last15mTs: Math.max(prevState.last15mTs, latest15m.ts),
    last1hTs: Math.max(prevState.last1hTs, latest1h.ts),
    last1hDir: curr1hDir,
    cooldowns: nextCooldowns,
    st1h: nextSt1h,
    st15m: nextSt15m,
    openPosition: prevState.openPosition ?? null,
  };

  // Bootstrap silently so first run never spams historical alerts.
  if (prevState.last5mTs === 0) {
    return { signals: [], nextState, metrics };
  }

  const buildSignalMetricsAt = (
    h1Idx: number,
    m15Idx: number,
    m5Idx: number,
    priceForDaily: number,
    barCloseTs: number,
    spreadWindowMs: number,
  ): SignalMetrics => {
    const h1Dir: -1 | 0 | 1 = h1Idx >= 0 ? h1St.direction[h1Idx] : 0;
    const h1Line = h1Idx >= 0 ? round(h1St.line[h1Idx]) : null;
    const h1AdxVal = h1Idx >= 0 ? round(h1Adx.adx[h1Idx], 1) : null;
    const h1RsiVal = h1Idx >= 0 ? round(h1Rsi[h1Idx], 1) : null;

    const m15VwapVal = m15Idx >= 0 ? round(m15Vwap[m15Idx]) : null;
    const m15RsiVal = m15Idx >= 0 ? round(m15Rsi[m15Idx], 1) : null;
    const m15RvolVal =
      m15Idx >= 0 && m15MedVol[m15Idx] > 0 ? round(bars15m[m15Idx].volume / m15MedVol[m15Idx], 2) : null;

    const b5 = m5Idx >= 0 ? bars5m[m5Idx] : null;
    const m5Ret = b5 && b5.open > 0 ? round(((b5.close - b5.open) / b5.open) * 100, 2) : 0;
    const rawM15Ret = m5Idx >= 0 ? contiguous15mReturnPct(bars5m, m5Idx) : null;
    const m15Ret = rawM15Ret !== null ? round(rawM15Ret, 2) : null;
    const m5RvolVal = b5 && m5MedVol[m5Idx] > 0 ? round(b5.volume / m5MedVol[m5Idx], 2) : null;
    const barSpread = spreadForBar(barCloseTs, spreadWindowMs);
    const sigDaily = buildDailyContextAsOf(priceForDaily, bars1d, barCloseTs);

    return {
      h1SuperTrendDir: h1Dir,
      h1SuperTrendLine: h1Line,
      h1Adx14: h1AdxVal,
      h1Rsi14: h1RsiVal,
      m15Vwap24: m15VwapVal,
      m15Rsi14: m15RsiVal,
      m15Rvol: m15RvolVal,
      m5RetPct: m5Ret,
      m15RetPct: m15Ret,
      m5Rvol: m5RvolVal,
      m5Volume: b5 ? Math.round(b5.volume) : 0,
      spreadBps: barSpread !== null ? round(barSpread * 10_000, 1) : null,
      dailyBias: sigDaily.bias,
      dailyEma20: sigDaily.ema20,
      dailyEma50: sigDaily.ema50,
      dailyNearLevel: sigDaily.nearLevel,
    };
  };

  const signals: MarketSignal[] = [];

  // Process unprocessed 1H and 15m completed-bar events in strict chronological order.
  // 1H hour-close events carry priority 0 so flips/exits run before 15m events at the same timestamp.
  type BarEvent = { kind: 'h1' | 'm15'; idx: number; fireTs: number; priority: 0 | 1 };
  const events: BarEvent[] = [];
  for (let k = 0; k < bars1h.length; k++) {
    if (bars1h[k].ts <= prevState.last1hTs) continue;
    events.push({ kind: 'h1', idx: k, fireTs: bars1h[k].ts + 55 * 60_000, priority: 0 });
  }
  for (let j = 1; j < bars15m.length; j++) {
    if (bars15m[j].ts <= prevState.last15mTs) continue;
    events.push({ kind: 'm15', idx: j, fireTs: bars15m[j].ts + 10 * 60_000, priority: 1 });
  }
  events.sort((a, b) => a.fireTs - b.fireTs || a.priority - b.priority);

  let running1hDir: -1 | 0 | 1 = prevState.last1hDir;
  let runningPos: TrackedPosition | null = prevState.openPosition ? { ...prevState.openPosition } : null;

  const emitExit = (
    position: TrackedPosition,
    timeframe: '1h' | '15m',
    bar: Bar,
    fireTs: number,
    signalMetrics: SignalMetrics,
  ) => {
    const trigger = timeframe === '1h' ? '1H SuperTrend(10,3)' : '15m SuperTrend(10,2.5)';
    const pnlPct = signedReturnPct(position.entryPrice, bar.close, position.direction);
    const pnlText = `${pnlPct >= 0 ? '+' : ''}${pnlPct}%`;
    signals.push({
      symbol,
      ts: fireTs,
      kind: position.direction === 1 ? 'EXIT_LONG' : 'EXIT_SHORT',
      direction: position.direction === 1 ? -1 : 1,
      session: classifySession(bar.ts),
      price: round(bar.close),
      reason: `${trigger} 翻${position.direction === 1 ? '空' : '多'}，平${position.direction === 1 ? '多' : '空'}离场（${round(position.entryPrice)} → ${round(bar.close)}，${pnlText}）`,
      metrics: { ...signalMetrics, exitTimeframe: timeframe },
    });
  };

  for (const ev of events) {
    if (ev.kind === 'h1') {
      const k = ev.idx;
      const bar1h = bars1h[k];
      const fire1hTs = ev.fireTs;
      const dir = h1St.direction[k];
      if (running1hDir !== 0 && dir !== running1hDir) {
        const m15Idx = findLatestIndexAtOrBefore(bars15m, fire1hTs, 10 * 60_000);
        const m5Idx = findLatestIndexAtOrBefore(bars5m, fire1hTs, 0);
        const sigMetrics = buildSignalMetricsAt(k, m15Idx, m5Idx, bar1h.close, fire1hTs, 65 * 60_000);
        const sess1h = classifySession(bar1h.ts);

        // 1) Emit EXIT signal first when an open position opposes the new 1H SuperTrend direction.
        if (runningPos && dir === -runningPos.direction) {
          emitExit(runningPos, '1h', bar1h, fire1hTs, sigMetrics);
          runningPos = null;
        }

        // 2) Require 1H EMA50 confirmation for new TREND_BULL / TREND_BEAR entries (when warmup allows).
        const hasEma50 = k >= 49;
        const ema50Val = hasEma50 ? h1Ema50[k] : null;
        const ema50Confirmed = !hasEma50 || ema50Val === null
          ? true
          : dir === 1
            ? bar1h.close > ema50Val
            : bar1h.close < ema50Val;
        if (ema50Confirmed) {
          const reason = hasEma50 && ema50Val !== null
            ? dir === 1
              ? `1H SuperTrend(10,3) 翻多且站上 EMA50(${round(ema50Val)})，防守位 ${round(h1St.line[k])}`
              : `1H SuperTrend(10,3) 翻空且跌破 EMA50(${round(ema50Val)})，防守位 ${round(h1St.line[k])}`
            : dir === 1
              ? `1H SuperTrend(10,3) 翻多，突破防守位 ${round(h1St.line[k])}`
              : `1H SuperTrend(10,3) 翻空，跌破防守位 ${round(h1St.line[k])}`;
          const kind: 'TREND_BULL' | 'TREND_BEAR' = dir === 1 ? 'TREND_BULL' : 'TREND_BEAR';
          signals.push({
            symbol,
            ts: fire1hTs,
            kind,
            direction: dir,
            session: sess1h,
            price: round(bar1h.close),
            reason,
            metrics: sigMetrics,
          });
          runningPos = {
            direction: dir,
            entryTs: fire1hTs,
            entryPrice: bar1h.close,
            entryKind: kind,
          };
        }
      }
      running1hDir = dir;
      continue;
    }

    // L3: completed 15m bar event
    const j = ev.idx;
    const bar15 = bars15m[j];
    const fire15mTs = ev.fireTs;
    const spread15 = spreadForBar(fire15mTs, 20 * 60_000);
    const spreadOk15m = spread15 === null || spread15 <= 0.002;
    const h1Idx = findLatestIndexAtOrBefore(bars1h, fire15mTs, 55 * 60_000);
    const m5Idx = findLatestIndexAtOrBefore(bars5m, fire15mTs, 0);
    const causal1hDir: -1 | 0 | 1 = h1Idx >= 0 ? h1St.direction[h1Idx] : prevState.last1hDir;
    const h1EmaConfirmed = h1Idx >= 49
      ? causal1hDir === 1
        ? bars1h[h1Idx].close > h1Ema50[h1Idx]
        : causal1hDir === -1
          ? bars1h[h1Idx].close < h1Ema50[h1Idx]
          : false
      : true;
    const sess15 = classifySession(bar15.ts);
    const rvol15 = m15MedVol[j] > 0 ? bar15.volume / m15MedVol[j] : null;
    const st15Flip = m15St.direction[j] !== m15St.direction[j - 1];
    const currRsi15 = m15Rsi[j];
    const currVwap24 = m15Vwap[j];

    // The 1H event at this close has priority. Never exit a position opened on this same bar.
    if (
      params.exitOnProfitable15mFlip !== false &&
      runningPos && runningPos.entryTs < fire15mTs &&
      st15Flip && m15St.direction[j] === -runningPos.direction &&
      (bar15.close - runningPos.entryPrice) * runningPos.direction > 0
    ) {
      const exitMetrics = buildSignalMetricsAt(h1Idx, j, m5Idx, bar15.close, fire15mTs, 20 * 60_000);
      emitExit(runningPos, '15m', bar15, fire15mTs, exitMetrics);
      runningPos = null;
    }

    // Optimized 15m entry: skip OVERNIGHT, drop negative-edge BB/KC squeeze trigger,
    // require 15m SuperTrend flip aligned with 1H SuperTrend + 1H EMA50 + 24h VWAP + RSI.
    if (spreadOk15m && bar15.volume >= 100 && sess15 !== 'OVERNIGHT' && h1EmaConfirmed) {
      if (
        causal1hDir === 1 &&
        bar15.close > currVwap24 &&
        currRsi15 >= 45 &&
        currRsi15 <= 70 &&
        st15Flip &&
        m15St.direction[j] === 1 &&
        canFire(nextCooldowns, 'ENTRY_LONG', fire15mTs, COOLDOWN_MS.ENTRY)
      ) {
        signals.push({
          symbol,
          ts: fire15mTs,
          kind: 'ENTRY_LONG',
          direction: 1,
          session: sess15,
          price: round(bar15.close),
          reason: `15m SuperTrend 翻多，顺 1H 多头/EMA50 且站上 24h VWAP(${round(currVwap24)})`,
          metrics: buildSignalMetricsAt(h1Idx, j, m5Idx, bar15.close, fire15mTs, 20 * 60_000),
        });
        nextCooldowns.ENTRY_LONG = fire15mTs;
        if (!runningPos) {
          runningPos = {
            direction: 1,
            entryTs: fire15mTs,
            entryPrice: bar15.close,
            entryKind: 'ENTRY_LONG',
          };
        }
      } else if (
        causal1hDir === -1 &&
        bar15.close < currVwap24 &&
        currRsi15 >= 30 &&
        currRsi15 <= 55 &&
        st15Flip &&
        m15St.direction[j] === -1 &&
        canFire(nextCooldowns, 'ENTRY_SHORT', fire15mTs, COOLDOWN_MS.ENTRY)
      ) {
        signals.push({
          symbol,
          ts: fire15mTs,
          kind: 'ENTRY_SHORT',
          direction: -1,
          session: sess15,
          price: round(bar15.close),
          reason: `15m SuperTrend 翻空，顺 1H 空头/EMA50 且跌破 24h VWAP(${round(currVwap24)})`,
          metrics: buildSignalMetricsAt(h1Idx, j, m5Idx, bar15.close, fire15mTs, 20 * 60_000),
        });
        nextCooldowns.ENTRY_SHORT = fire15mTs;
        if (!runningPos) {
          runningPos = {
            direction: -1,
            entryTs: fire15mTs,
            entryPrice: bar15.close,
            entryKind: 'ENTRY_SHORT',
          };
        }
      }
    }

    // L4: 15m exhaustion alert (extreme RSI + volume expansion)
    if (bar15.volume >= 200 && rvol15 !== null && rvol15 >= 1.5) {
      if (currRsi15 >= 78 && canFire(nextCooldowns, 'EXHAUSTION_HIGH', fire15mTs, COOLDOWN_MS.EXHAUSTION)) {
        signals.push({
          symbol,
          ts: fire15mTs,
          kind: 'EXHAUSTION_HIGH',
          direction: -1,
          session: sess15,
          price: round(bar15.close),
          reason: `15m RSI 达到 ${round(currRsi15, 1)}（极度超买）且放量 RVOL=${round(rvol15, 1)}x，慎防追高回调`,
          metrics: buildSignalMetricsAt(h1Idx, j, m5Idx, bar15.close, fire15mTs, 20 * 60_000),
        });
        nextCooldowns.EXHAUSTION_HIGH = fire15mTs;
      } else if (currRsi15 <= 24 && canFire(nextCooldowns, 'EXHAUSTION_LOW', fire15mTs, COOLDOWN_MS.EXHAUSTION)) {
        signals.push({
          symbol,
          ts: fire15mTs,
          kind: 'EXHAUSTION_LOW',
          direction: 1,
          session: sess15,
          price: round(bar15.close),
          reason: `15m RSI 跌至 ${round(currRsi15, 1)}（极度超卖）且放量 RVOL=${round(rvol15, 1)}x，留意反弹`,
          metrics: buildSignalMetricsAt(h1Idx, j, m5Idx, bar15.close, fire15mTs, 20 * 60_000),
        });
        nextCooldowns.EXHAUSTION_LOW = fire15mTs;
      }
    }
  }

  nextState.openPosition = runningPos;
  metrics.openPosition = runningPos;

  // L4: evaluate every unprocessed 5m bar chronologically for flash impulse anomalies
  for (let m = 0; m < bars5m.length; m++) {
    const bar5 = bars5m[m];
    if (bar5.ts <= prevState.last5mTs) continue;
    const spread5 = spreadForBar(bar5.ts, 10 * 60_000);
    const spreadOk5m = spread5 === null || spread5 <= 0.0025;
    const sess5 = classifySession(bar5.ts);
    const body = Math.abs(bar5.close - bar5.open);
    const minVol5m = sess5 === 'RTH' ? 2000 : 300;
    const ret5 = bar5.open > 0 ? ((bar5.close - bar5.open) / bar5.open) * 100 : 0;
    const ret15 = contiguous15mReturnPct(bars5m, m);
    const rvol5 = m5MedVol[m] > 0 ? bar5.volume / m5MedVol[m] : null;
    const atr5 = m5Atr[m];
    const hit5m = Math.abs(ret5) >= 0.4 && body >= 2.2 * atr5;
    const hit15m = ret15 !== null && Math.abs(ret15) >= 0.75;
    const rvolOk = rvol5 !== null && rvol5 >= 2.0;

    if ((hit5m || hit15m) && rvolOk && bar5.volume >= minVol5m && spreadOk5m) {
      const isUp = (hit5m ? ret5 : ret15!) > 0;
      const kind: SignalKind = isUp ? 'ANOMALY_UP' : 'ANOMALY_DOWN';
      if (canFire(nextCooldowns, 'ANOMALY', bar5.ts, COOLDOWN_MS.ANOMALY)) {
        const triggerText = hit5m
          ? `5m 急${isUp ? '拉' : '跌'} ${ret5 >= 0 ? '+' : ''}${round(ret5, 2)}% (≥2.2×ATR)`
          : `15m 累计${isUp ? '上涨' : '下跌'} ${ret15! >= 0 ? '+' : ''}${round(ret15!, 2)}%`;
        const h1Idx = findLatestIndexAtOrBefore(bars1h, bar5.ts, 55 * 60_000);
        const m15Idx = findLatestIndexAtOrBefore(bars15m, bar5.ts, 10 * 60_000);
        signals.push({
          symbol,
          ts: bar5.ts,
          kind,
          direction: isUp ? 1 : -1,
          session: sess5,
          price: round(bar5.close),
          reason: `${triggerText}，量比 RVOL=${round(rvol5!, 1)}x（盘面异动预警，非直接追单信号）`,
          metrics: buildSignalMetricsAt(h1Idx, m15Idx, m, bar5.close, bar5.ts, 10 * 60_000),
        });
        nextCooldowns.ANOMALY = bar5.ts;
      }
    }
  }

  signals.sort((a, b) => a.ts - b.ts);
  return { signals, nextState, metrics };
}
