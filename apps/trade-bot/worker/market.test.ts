import { describe, expect, it } from 'vitest';
import {
  alignCausal15mOverlay,
  computeOverlaySuperTrend,
  normalizeDays,
  normalizeSymbol,
  normalizeTimeframe,
  snapSignalToCandleTime,
} from './market';

describe('market query normalization', () => {
  it('validates symbols and falls back safely', () => {
    expect(normalizeSymbol('qqq')).toBe('QQQ');
    expect(normalizeSymbol('BRK.B')).toBe('BRK.B');
    expect(normalizeSymbol('bad;drop', 'QQQ')).toBe('QQQ');
    expect(normalizeSymbol(null, 'QQQ')).toBe('QQQ');
  });

  it('normalizes timeframe and clamps days per timeframe', () => {
    expect(normalizeTimeframe('5m')).toBe('5m');
    expect(normalizeTimeframe('1h')).toBe('1h');
    expect(normalizeTimeframe('1d')).toBe('1d');
    expect(normalizeTimeframe('4h')).toBe('15m');

    expect(normalizeDays('5m', '999')).toBe(14);
    expect(normalizeDays('5m', '0')).toBe(3);
    expect(normalizeDays('15m', null)).toBe(7);
    expect(normalizeDays('1h', '1')).toBe(3);
    expect(normalizeDays('1d', '500')).toBe(365);
  });
});

describe('snapSignalToCandleTime', () => {
  it('snaps intraday signals to the latest candle at or before signal timestamp', () => {
    const candles = [{ time: 1000 }, { time: 1900 }, { time: 2800 }];
    expect(snapSignalToCandleTime(1950_000, candles, '15m')).toBe(1900);
    expect(snapSignalToCandleTime(1900_000, candles, '15m')).toBe(1900);
    expect(snapSignalToCandleTime(500_000, candles, '15m')).toBe(1000);
    expect(snapSignalToCandleTime(3500_000, candles, '15m')).toBe(2800);
    expect(snapSignalToCandleTime(1950_000, [], '15m')).toBeNull();
  });

  it('snaps daily signals using ET date and falls back to prior trading day', () => {
    const candles = [{ time: '2026-12-18' }, { time: '2026-12-21' }, { time: '2026-12-22' }];
    // 2026-12-20 is Sunday ET -> snaps to Friday 2026-12-18
    expect(snapSignalToCandleTime(Date.parse('2026-12-20T22:00:00Z'), candles, '1d')).toBe('2026-12-18');
    // 2026-12-21 15:00Z is 10:00 ET on 2026-12-21
    expect(snapSignalToCandleTime(Date.parse('2026-12-21T15:00:00Z'), candles, '1d')).toBe('2026-12-21');
  });
});

describe('alignCausal15mOverlay', () => {
  it('exposes each 15m SuperTrend value only once its final 5m bar closes', () => {
    const t0 = Date.parse('2026-12-21T15:00:00Z');
    const raw5m = [0, 5, 10, 15, 20, 25].map((m) => ({ ts: t0 + m * 60_000 }));
    const m15Bars = [{ ts: t0 }, { ts: t0 + 15 * 60_000 }];
    const m15St = { line: [510, 515], direction: [1, -1] as Array<1 | -1> };

    const aligned = alignCausal15mOverlay(raw5m, m15Bars, m15St);
    // 10:00 and 10:05 have no completed 15m bar yet; 10:10..10:20 hold the 10:00 bucket; 10:25 switches to 10:15.
    expect(aligned).toEqual([
      { time: Math.floor((t0 + 10 * 60_000) / 1000), value: 510, dir: 1 },
      { time: Math.floor((t0 + 15 * 60_000) / 1000), value: 510, dir: 1 },
      { time: Math.floor((t0 + 20 * 60_000) / 1000), value: 510, dir: 1 },
      { time: Math.floor((t0 + 25 * 60_000) / 1000), value: 515, dir: -1 },
    ]);
  });
});

describe('computeOverlaySuperTrend', () => {
  it('preserves bearish state when seeded before a flat window', () => {
    const t0 = Date.parse('2026-12-21T15:00:00Z');
    const bars = Array.from({ length: 12 }, (_, i) => ({
      ts: t0 + i * 3_600_000,
      high: 500.5,
      low: 499.5,
      close: 500,
    }));
    const seeded = computeOverlaySuperTrend(bars, 10, 3.0, {
      ts: t0 - 3_600_000,
      direction: -1,
      upper: 505,
      lower: 495,
      close: 500,
    });
    expect(seeded.direction.every((d) => d === -1)).toBe(true);
  });
});
