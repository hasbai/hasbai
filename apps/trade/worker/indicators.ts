import { classifySession, type MarketSession } from './session';
import type { Bar } from './tiingo';

type Ohlc = Pick<Bar, 'high' | 'low' | 'close'>;

export function resampleBars(
  bars5m: Bar[],
  minutes: 15 | 60 | 240,
  asOfTs?: number,
): { bars: Bar[]; completedBars: Bar[] } {
  if (bars5m.length === 0) return { bars: [], completedBars: [] };
  const bucketMs = minutes * 60_000;
  const buckets = new Map<number, Bar>();

  for (const b of bars5m) {
    const bucketTs = Math.floor(b.ts / bucketMs) * bucketMs;
    const existing = buckets.get(bucketTs);
    if (!existing) {
      buckets.set(bucketTs, {
        ts: bucketTs,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
      });
    } else {
      existing.high = Math.max(existing.high, b.high);
      existing.low = Math.min(existing.low, b.low);
      existing.close = b.close;
      existing.volume += b.volume;
    }
  }

  const bars = [...buckets.values()].sort((a, b) => a.ts - b.ts);
  const latest5mTs = bars5m[bars5m.length - 1].ts;
  const completedBars = bars.filter((bar, idx) => {
    if (idx < bars.length - 1) return true;
    if (latest5mTs >= bar.ts + (minutes - 5) * 60_000) return true;
    // Close a quiet trailing bucket via wall-clock asOfTs only right after its boundary (< 10m)
    // so historical catch-ups and tests never finalize stale partial buckets prematurely.
    const bucketCloseTs = bar.ts + minutes * 60_000;
    return asOfTs !== undefined && asOfTs >= bucketCloseTs && asOfTs - bucketCloseTs < 10 * 60_000;
  });
  return { bars, completedBars };
}

export function ema(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

export function atr(bars: Ohlc[], period = 14): number[] {
  if (bars.length === 0) return [];
  const trs: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    if (i === 0) {
      trs.push(bars[i].high - bars[i].low);
    } else {
      const pc = bars[i - 1].close;
      trs.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc)));
    }
  }
  const out = [trs[0]];
  let runningSum = trs[0];
  for (let i = 1; i < trs.length; i++) {
    if (i < period) {
      runningSum += trs[i];
      out.push(runningSum / (i + 1));
    } else {
      out.push((out[i - 1] * (period - 1) + trs[i]) / period);
    }
  }
  return out;
}

export function rsi(closes: number[], period = 14): number[] {
  if (closes.length === 0) return [];
  const gains = [0];
  const losses = [0];
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    gains.push(Math.max(diff, 0));
    losses.push(Math.max(-diff, 0));
  }
  const out = new Array<number>(closes.length).fill(50);
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < closes.length; i++) {
    if (i <= period) {
      let gSum = 0;
      let lSum = 0;
      for (let j = 1; j <= i; j++) {
        gSum += gains[j];
        lSum += losses[j];
      }
      avgGain = gSum / i;
      avgLoss = lSum / i;
    } else {
      avgGain = (avgGain * (period - 1) + gains[i]) / period;
      avgLoss = (avgLoss * (period - 1) + losses[i]) / period;
    }
    out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function adx(
  bars: Ohlc[],
  period = 14,
): { adx: number[]; plusDI: number[]; minusDI: number[] } {
  const n = bars.length;
  const zero = () => new Array<number>(n).fill(0);
  if (n === 0) return { adx: [], plusDI: [], minusDI: [] };

  const pdm = [0];
  const mdm = [0];
  const trs = [bars[0].high - bars[0].low];
  for (let i = 1; i < n; i++) {
    const up = bars[i].high - bars[i - 1].high;
    const dn = bars[i - 1].low - bars[i].low;
    pdm.push(up > dn && up > 0 ? up : 0);
    mdm.push(dn > up && dn > 0 ? dn : 0);
    const pc = bars[i - 1].close;
    trs.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc)));
  }

  const wilderSum = (arr: number[]): number[] => {
    const res = zero();
    if (period >= n) return res;
    let sum = 0;
    for (let i = 1; i <= period; i++) sum += arr[i];
    res[period] = sum;
    for (let i = period + 1; i < n; i++) {
      res[i] = res[i - 1] - res[i - 1] / period + arr[i];
    }
    return res;
  };

  const trS = wilderSum(trs);
  const pS = wilderSum(pdm);
  const mS = wilderSum(mdm);
  const plusDI = zero();
  const minusDI = zero();
  const dx = zero();

  for (let i = period; i < n; i++) {
    if (trS[i] === 0) continue;
    plusDI[i] = (100 * pS[i]) / trS[i];
    minusDI[i] = (100 * mS[i]) / trS[i];
    const sum = plusDI[i] + minusDI[i];
    dx[i] = sum === 0 ? 0 : (100 * Math.abs(plusDI[i] - minusDI[i])) / sum;
  }

  const adxOut = zero();
  if (2 * period < n) {
    let sumDx = 0;
    for (let i = period + 1; i <= 2 * period; i++) sumDx += dx[i];
    adxOut[2 * period] = sumDx / period;
    for (let i = 2 * period + 1; i < n; i++) {
      adxOut[i] = (adxOut[i - 1] * (period - 1) + dx[i]) / period;
    }
  }
  return { adx: adxOut, plusDI, minusDI };
}

export type SuperTrendSeed = {
  ts: number;
  direction: 1 | -1;
  upper: number;
  lower: number;
  close: number;
};

export function superTrend(
  bars: Array<Ohlc & { ts?: number }>,
  period = 10,
  multiplier = 3.0,
  seed?: SuperTrendSeed,
): { direction: (1 | -1)[]; upper: number[]; lower: number[]; line: number[] } {
  if (bars.length === 0) return { direction: [], upper: [], lower: [], line: [] };
  const atrVals = atr(bars, period);
  const hl2 = bars.map((b) => (b.high + b.low) / 2);
  const basicUpper = hl2.map((mid, i) => mid + multiplier * atrVals[i]);
  const basicLower = hl2.map((mid, i) => mid - multiplier * atrVals[i]);

  const seedIdx = seed ? bars.findIndex((b) => b.ts === seed.ts) : -1;
  const upper: number[] = [];
  const lower: number[] = [];
  const direction: (1 | -1)[] = [];
  const line: number[] = [];

  const stepFrom = (i: number, prevUpper: number, prevLower: number, prevClose: number, prevDir: 1 | -1) => {
    const fu = basicUpper[i] < prevUpper || prevClose > prevUpper ? basicUpper[i] : prevUpper;
    const fl = basicLower[i] > prevLower || prevClose < prevLower ? basicLower[i] : prevLower;
    const dir: 1 | -1 = prevDir === 1 ? (bars[i].close < fl ? -1 : 1) : bars[i].close > fu ? 1 : -1;
    upper.push(fu);
    lower.push(fl);
    direction.push(dir);
    line.push(dir === 1 ? fl : fu);
  };

  if (seed && seedIdx < 0 && typeof bars[0].ts === 'number' && seed.ts < bars[0].ts) {
    stepFrom(0, seed.upper, seed.lower, seed.close, seed.direction);
  } else {
    upper.push(basicUpper[0]);
    lower.push(basicLower[0]);
    direction.push(1);
    line.push(basicLower[0]);
  }

  for (let i = 1; i < bars.length; i++) {
    if (seed && i === seedIdx) {
      upper.push(seed.upper);
      lower.push(seed.lower);
      direction.push(seed.direction);
      line.push(seed.direction === 1 ? seed.lower : seed.upper);
      continue;
    }
    stepFrom(i, upper[i - 1], lower[i - 1], bars[i - 1].close, direction[i - 1]);
  }

  if (seed && seedIdx === 0) {
    upper[0] = seed.upper;
    lower[0] = seed.lower;
    direction[0] = seed.direction;
    line[0] = seed.direction === 1 ? seed.lower : seed.upper;
    for (let i = 1; i < bars.length; i++) {
      const prevUpper = upper[i - 1];
      const prevLower = lower[i - 1];
      const prevClose = bars[i - 1].close;
      const prevDir = direction[i - 1];
      const fu = basicUpper[i] < prevUpper || prevClose > prevUpper ? basicUpper[i] : prevUpper;
      const fl = basicLower[i] > prevLower || prevClose < prevLower ? basicLower[i] : prevLower;
      const dir: 1 | -1 = prevDir === 1 ? (bars[i].close < fl ? -1 : 1) : bars[i].close > fu ? 1 : -1;
      upper[i] = fu;
      lower[i] = fl;
      direction[i] = dir;
      line[i] = dir === 1 ? fl : fu;
    }
  }
  return { direction, upper, lower, line };
}

export function rollingVwap(bars: Bar[], window = 96): number[] {
  const out: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    const start = Math.max(0, i - window + 1);
    let pv = 0;
    let vol = 0;
    for (let j = start; j <= i; j++) {
      const typical = (bars[j].high + bars[j].low + bars[j].close) / 3;
      pv += typical * bars[j].volume;
      vol += bars[j].volume;
    }
    out.push(vol > 0 ? pv / vol : bars[i].close);
  }
  return out;
}

export function bollingerKeltnerSqueeze(
  bars: Bar[],
  period = 20,
  bbMult = 2.0,
  kcMult = 1.5,
): boolean[] {
  const n = bars.length;
  const out = new Array<boolean>(n).fill(false);
  if (n < period) return out;
  const atrVals = atr(bars, period);
  for (let i = period - 1; i < n; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += bars[j].close;
    const mean = sum / period;
    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = bars[j].close - mean;
      variance += d * d;
    }
    const std = Math.sqrt(variance / period);
    const bbWidth = 2 * bbMult * std;
    const kcWidth = 2 * kcMult * atrVals[i];
    out[i] = bbWidth < kcWidth;
  }
  return out;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function sessionMedianVolume(bars: Bar[]): Record<MarketSession, number> {
  const buckets: Record<MarketSession, number[]> = {
    RTH: [],
    PRE: [],
    POST: [],
    OVERNIGHT: [],
  };
  for (const bar of bars) {
    if (bar.volume > 0) buckets[classifySession(bar.ts)].push(bar.volume);
  }
  return {
    RTH: median(buckets.RTH),
    PRE: median(buckets.PRE),
    POST: median(buckets.POST),
    OVERNIGHT: median(buckets.OVERNIGHT),
  };
}

/**
 * Returns per-bar session median volumes computed strictly from bars [0..i].
 * Guarantees live evaluation and multi-bar outage replay produce identical RVOL baselines.
 */
export function causalSessionMedianVolumes(bars: Bar[]): number[] {
  const buckets: Record<MarketSession, number[]> = {
    RTH: [],
    PRE: [],
    POST: [],
    OVERNIGHT: [],
  };
  const out = new Array<number>(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const sess = classifySession(bar.ts);
    const sorted = buckets[sess];
    if (bar.volume > 0) {
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid] < bar.volume) lo = mid + 1;
        else hi = mid;
      }
      sorted.splice(lo, 0, bar.volume);
    }
    const len = sorted.length;
    if (len === 0) {
      out[i] = 0;
    } else {
      const mid = len >> 1;
      out[i] = len % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }
  }
  return out;
}
