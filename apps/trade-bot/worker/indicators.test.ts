import { describe, expect, it } from 'vitest';
import {
  adx,
  atr,
  bollingerKeltnerSqueeze,
  causalSessionMedianVolumes,
  ema,
  resampleBars,
  rollingVwap,
  rsi,
  sessionMedianVolume,
  superTrend,
} from './indicators';
import { classifySession } from './session';
import type { Bar } from './tiingo';

function make5mBars(startIso: string, closes: number[], volume = 1000): Bar[] {
  const start = Date.parse(startIso);
  return closes.map((close, idx) => ({
    ts: start + idx * 5 * 60_000,
    open: idx === 0 ? close : closes[idx - 1],
    high: close + 0.5,
    low: close - 0.5,
    close,
    volume,
  }));
}

describe('indicators', () => {
  it('resamples 5m bars and excludes incomplete trailing buckets', () => {
    const bars = make5mBars('2026-12-22T14:00:00Z', [100, 102, 101, 105], 500);
    const r15 = resampleBars(bars, 15);
    expect(r15.bars).toHaveLength(2);
    expect(r15.completedBars).toHaveLength(1);
    expect(r15.completedBars[0]).toMatchObject({
      open: 100,
      high: 102.5,
      low: 99.5,
      close: 101,
      volume: 1500,
    });

    const barsFull = make5mBars('2026-12-22T14:00:00Z', [100, 102, 101, 105, 104, 106], 500);
    expect(resampleBars(barsFull, 15).completedBars).toHaveLength(2);

    // Final 5m slot (14:25) omitted due to zero trades: completes immediately at asOfTs >= 14:30 (<10m window),
    // but stale asOfTs hours later must not force-close an incomplete historical bucket.
    const quietBucket = make5mBars('2026-12-22T14:00:00Z', [100, 102, 101, 105, 104], 500);
    expect(resampleBars(quietBucket, 15, Date.parse('2026-12-22T14:29:59Z')).completedBars).toHaveLength(1);
    expect(resampleBars(quietBucket, 15, Date.parse('2026-12-22T14:30:08Z')).completedBars).toHaveLength(2);
    expect(resampleBars(quietBucket, 15, Date.parse('2026-12-22T15:00:00Z')).completedBars).toHaveLength(1);
  });

  it('computes EMA, ATR, RSI, and ADX with sensible ranges', () => {
    const upCloses = Array.from({ length: 40 }, (_, i) => 100 + i * 1.2);
    const bars = make5mBars('2026-12-22T14:00:00Z', upCloses);

    const emaVals = ema(upCloses, 10);
    expect(emaVals[emaVals.length - 1]).toBeLessThan(upCloses[upCloses.length - 1]);
    expect(emaVals[emaVals.length - 1]).toBeGreaterThan(upCloses[0]);

    const atrVals = atr(bars, 14);
    expect(atrVals[atrVals.length - 1]).toBeGreaterThan(1);

    const rsiVals = rsi(upCloses, 14);
    expect(rsiVals[rsiVals.length - 1]).toBeGreaterThan(80);

    const adxOut = adx(bars, 14);
    expect(adxOut.adx[adxOut.adx.length - 1]).toBeGreaterThan(40);
    expect(adxOut.plusDI[adxOut.plusDI.length - 1]).toBeGreaterThan(adxOut.minusDI[adxOut.minusDI.length - 1]);
  });

  it('flips SuperTrend direction on strong reversal', () => {
    const closes = [
      ...Array.from({ length: 20 }, (_, i) => 100 + i * 0.8),
      ...Array.from({ length: 15 }, (_, i) => 115 - i * 1.8),
    ];
    const bars = make5mBars('2026-12-22T14:00:00Z', closes);
    const st = superTrend(bars, 10, 2.5);
    expect(st.direction[19]).toBe(1);
    expect(st.direction[st.direction.length - 1]).toBe(-1);
  });

  it('computes rolling VWAP weighted by volume and detects BB/KC squeeze', () => {
    const bars: Bar[] = [
      { ts: 0, open: 100, high: 100, low: 100, close: 100, volume: 100 },
      { ts: 900_000, open: 110, high: 110, low: 110, close: 110, volume: 900 },
    ];
    const vwap = rollingVwap(bars, 96);
    expect(vwap[1]).toBeCloseTo(109, 5);

    const flatBars = make5mBars(
      '2026-12-22T14:00:00Z',
      Array.from({ length: 30 }, (_, i) => 100 + (i % 2 === 0 ? 0.05 : -0.05)),
    );
    const sq = bollingerKeltnerSqueeze(flatBars, 20, 2.0, 1.5);
    expect(sq[sq.length - 1]).toBe(true);
  });

  it('computes session median volume ignoring zero-volume bars', () => {
    const rthBars = make5mBars('2026-12-22T14:30:00Z', [100, 100, 100, 100], 10000);
    rthBars[0].volume = 0;
    const postBars = make5mBars('2026-12-22T21:00:00Z', [100, 100, 100], 200);
    const med = sessionMedianVolume([...rthBars, ...postBars]);
    expect(med.RTH).toBe(10000);
    expect(med.POST).toBe(200);
    expect(med.OVERNIGHT).toBe(0);
  });

  it('computes causal per-session median volumes matching prefix snapshots', () => {
    const bars = [
      ...make5mBars('2026-12-22T14:30:00Z', [100, 100, 100, 100], 1000),
      ...make5mBars('2026-12-22T14:50:00Z', [100, 100, 100, 100], 50000),
      ...make5mBars('2026-12-22T21:00:00Z', [100, 100], 300),
    ];
    bars[1].volume = 2000;
    bars[2].volume = 0;
    const causal = causalSessionMedianVolumes(bars);
    for (let i = 0; i < bars.length; i++) {
      const expected = sessionMedianVolume(bars.slice(0, i + 1))[classifySession(bars[i].ts)];
      expect(causal[i]).toBe(expected);
    }
    expect(causal[0]).toBe(1000);
    expect(causal[1]).toBe(1500);
    expect(causal[3]).toBe(1000);
  });

  it('preserves bearish SuperTrend direction across a sliced flat window when seeded', () => {
    const closes = [
      ...Array.from({ length: 20 }, (_, i) => 100 + i * 0.5),
      ...Array.from({ length: 20 }, (_, i) => 110 - i * 1.1),
      ...Array.from({ length: 20 }, () => 89),
    ];
    const bars = make5mBars('2026-12-20T00:00:00Z', closes);
    const full = superTrend(bars, 10, 3.0);
    const cut = 39;
    expect(full.direction[cut]).toBe(-1);

    const seed = {
      ts: bars[cut].ts,
      direction: full.direction[cut],
      upper: full.upper[cut],
      lower: full.lower[cut],
      close: bars[cut].close,
    };
    const sliced = bars.slice(cut);
    const unseeded = superTrend(sliced, 10, 3.0);
    expect(unseeded.direction[unseeded.direction.length - 1]).toBe(1);

    const seeded = superTrend(sliced, 10, 3.0, seed);
    expect(seeded.direction[seeded.direction.length - 1]).toBe(-1);
  });
});
