import { describe, expect, it } from 'vitest';
import { emptyEvalState, evaluateMarket, signedReturnPct } from './signals';
import type { Bar, DailyBar, QuoteSnapshot } from './tiingo';

function buildSeries(startIso: string, count: number, priceFn: (i: number) => number, volFn: (i: number) => number): Bar[] {
  const start = Date.parse(startIso);
  const bars: Bar[] = [];
  for (let i = 0; i < count; i++) {
    const close = priceFn(i);
    const open = i === 0 ? close : priceFn(i - 1);
    bars.push({
      ts: start + i * 5 * 60_000,
      open,
      high: Math.max(open, close) + 0.12,
      low: Math.min(open, close) - 0.12,
      close,
      volume: volFn(i),
    });
  }
  return bars;
}

function buildDaily(): DailyBar[] {
  return Array.from({ length: 60 }, (_, i) => ({
    date: new Date(Date.parse('2026-10-01T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10),
    open: 600 + i * 0.5,
    high: 604 + i * 0.5,
    low: 598 + i * 0.5,
    close: 602 + i * 0.5,
    volume: 40_000_000,
  }));
}

const healthySnap: QuoteSnapshot = {
  ticker: 'QQQ',
  timestamp: '2026-12-22T18:00:00Z',
  tngoLast: 650,
  prevClose: 645,
  open: 646,
  high: 652,
  low: 644,
  volume: 1_000_000,
  lqSpread: 0.0002,
  lqBidPrice: 649.95,
  lqAskPrice: 650.08,
  lqBidSize: 500,
  lqAskSize: 500,
};

describe('evaluateMarket signal engine', () => {
  it('computes directional signed returns for outcome evaluation', () => {
    expect(signedReturnPct(100, 102, 1)).toBe(2);
    expect(signedReturnPct(100, 98, -1)).toBe(2);
    expect(signedReturnPct(100, 102, -1)).toBe(-2);
    expect(signedReturnPct(0, 100, 1)).toBe(0);
  });

  it('stays silent on bootstrap and computes metrics', () => {
    const bars5m = buildSeries('2026-12-20T00:00:00Z', 300, (i) => 630 + i * 0.05, () => 1500);
    const res = evaluateMarket({
      symbol: 'QQQ',
      bars5m,
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: emptyEvalState(),
    });
    expect(res.signals).toHaveLength(0);
    expect(res.metrics).not.toBeNull();
    expect(res.nextState.last5mTs).toBe(bars5m[bars5m.length - 1].ts);
    expect(res.nextState.last1hDir).toBe(1);
  });

  it('is idempotent when called again on the exact same bars', () => {
    const bars5m = buildSeries('2026-12-20T00:00:00Z', 300, (i) => 630 + i * 0.05, () => 1500);
    const first = evaluateMarket({
      symbol: 'QQQ',
      bars5m,
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: emptyEvalState(),
    });
    const second = evaluateMarket({
      symbol: 'QQQ',
      bars5m,
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: first.nextState,
    });
    expect(second.signals).toHaveLength(0);
  });

  it('emits 1H TREND_BEAR flip with direction -1 on breakdown', () => {
    const bars5m = buildSeries('2026-12-20T00:00:00Z', 240, (i) => 640 + i * 0.06, () => 2000);
    const boot = evaluateMarket({
      symbol: 'QQQ',
      bars5m,
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: emptyEvalState(),
    });

    const lastTs = bars5m[bars5m.length - 1].ts;
    let state = boot.nextState;
    const extended = [...bars5m];
    const emitted: { kind: string; direction: number }[] = [];
    let prevPrice = extended[extended.length - 1].close;
    for (let i = 1; i <= 12; i++) {
      const nextPrice = prevPrice - 1.2;
      extended.push({
        ts: lastTs + i * 5 * 60_000,
        open: prevPrice,
        high: prevPrice + 0.1,
        low: nextPrice - 0.1,
        close: nextPrice,
        volume: 6000,
      });
      prevPrice = nextPrice;
      const step = evaluateMarket({
        symbol: 'QQQ',
        bars5m: extended,
        bars1d: buildDaily(),
        snapshot: healthySnap,
        prevState: state,
      });
      state = step.nextState;
      emitted.push(...step.signals.map((s) => ({ kind: s.kind, direction: s.direction })));
    }
    expect(emitted).toContainEqual({ kind: 'TREND_BEAR', direction: -1 });
  });

  it('fires 5m ANOMALY_UP on volume-backed impulse and blocks thin-book/wide-spread spikes', () => {
    const bars5m = buildSeries('2026-12-21T00:00:00Z', 300, (i) => 650 + Math.sin(i / 5) * 0.15, () => 3000);
    const boot = evaluateMarket({
      symbol: 'QQQ',
      bars5m,
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: emptyEvalState(),
    });
    const last = bars5m[bars5m.length - 1];
    const spikeBar: Bar = {
      ts: last.ts + 5 * 60_000,
      open: last.close,
      high: last.close + 3.5,
      low: last.close - 0.1,
      close: last.close + 3.3,
      volume: 10,
    };

    const thinRes = evaluateMarket({
      symbol: 'QQQ',
      bars5m: [...bars5m, spikeBar],
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: boot.nextState,
    });
    expect(thinRes.signals.filter((s) => s.kind === 'ANOMALY_UP')).toHaveLength(0);

    const wideRes = evaluateMarket({
      symbol: 'QQQ',
      bars5m: [...bars5m, { ...spikeBar, volume: 12000 }],
      bars1d: buildDaily(),
      snapshot: { ...healthySnap, lqSpread: 0.01, timestamp: new Date(spikeBar.ts).toISOString() },
      prevState: boot.nextState,
    });
    expect(wideRes.signals.filter((s) => s.kind === 'ANOMALY_UP')).toHaveLength(0);

    const staleWideRes = evaluateMarket({
      symbol: 'QQQ',
      bars5m: [...bars5m, { ...spikeBar, volume: 12000 }],
      bars1d: buildDaily(),
      snapshot: { ...healthySnap, lqSpread: 0.01, timestamp: new Date(spikeBar.ts + 6 * 3_600_000).toISOString() },
      prevState: boot.nextState,
    });
    const staleAnomaly = staleWideRes.signals.find((s) => s.kind === 'ANOMALY_UP');
    expect(staleAnomaly).toBeDefined();
    expect(staleAnomaly?.metrics.spreadBps).toBeNull();

    const goodRes = evaluateMarket({
      symbol: 'QQQ',
      bars5m: [...bars5m, { ...spikeBar, volume: 12000 }],
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: boot.nextState,
    });
    const anomaly = goodRes.signals.find((s) => s.kind === 'ANOMALY_UP');
    expect(anomaly).toBeDefined();
    expect(anomaly?.direction).toBe(1);

    const secondSpike: Bar = {
      ts: spikeBar.ts + 5 * 60_000,
      open: spikeBar.close,
      high: spikeBar.close + 3.5,
      low: spikeBar.close,
      close: spikeBar.close + 3.3,
      volume: 15000,
    };
    const cdRes = evaluateMarket({
      symbol: 'QQQ',
      bars5m: [...bars5m, { ...spikeBar, volume: 12000 }, secondSpike],
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: goodRes.nextState,
    });
    expect(cdRes.signals.filter((s) => s.kind === 'ANOMALY_UP')).toHaveLength(0);
  });

  it('emits EXHAUSTION_HIGH with direction -1 when 15m RSI is extreme with volume expansion', () => {
    const base = buildSeries('2026-12-20T00:00:00Z', 260, () => 650, () => 1500);
    const boot = evaluateMarket({
      symbol: 'QQQ',
      bars5m: base,
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: emptyEvalState(),
    });
    const extended = [...base];
    let state = boot.nextState;
    let lastTs = extended[extended.length - 1].ts;
    let p = 650;
    const emitted: { kind: string; direction: number }[] = [];
    for (let i = 0; i < 9; i++) {
      lastTs += 5 * 60_000;
      const np = p + 0.6;
      extended.push({ ts: lastTs, open: p, high: np + 0.1, low: p - 0.1, close: np, volume: 5000 });
      p = np;
      const r = evaluateMarket({
        symbol: 'QQQ',
        bars5m: extended,
        bars1d: buildDaily(),
        snapshot: healthySnap,
        prevState: state,
      });
      state = r.nextState;
      emitted.push(...r.signals.map((s) => ({ kind: s.kind, direction: s.direction })));
    }
    expect(emitted).toContainEqual({ kind: 'EXHAUSTION_HIGH', direction: -1 });
  });

  it('emits an intervening 5m anomaly when multiple bars arrive together', () => {
    const bars5m = buildSeries('2026-12-21T00:00:00Z', 300, (i) => 650 + Math.sin(i / 5) * 0.15, () => 3000);
    const boot = evaluateMarket({
      symbol: 'QQQ',
      bars5m,
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: emptyEvalState(),
    });
    const last = bars5m[bars5m.length - 1];
    const spikeBar: Bar = {
      ts: last.ts + 5 * 60_000,
      open: last.close,
      high: last.close + 3.5,
      low: last.close - 0.1,
      close: last.close + 3.3,
      volume: 12000,
    };
    const quietBar: Bar = {
      ts: spikeBar.ts + 5 * 60_000,
      open: spikeBar.close,
      high: spikeBar.close + 0.1,
      low: spikeBar.close - 0.1,
      close: spikeBar.close + 0.02,
      volume: 2000,
    };

    const res = evaluateMarket({
      symbol: 'QQQ',
      bars5m: [...bars5m, spikeBar, quietBar],
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: boot.nextState,
    });
    const anomaly = res.signals.find((s) => s.kind === 'ANOMALY_UP');
    expect(anomaly).toBeDefined();
    expect(anomaly?.ts).toBe(spikeBar.ts);
    expect(res.nextState.last5mTs).toBe(quietBar.ts);
  });

  it('emits intervening 1H trend flip and 15m exhaustion signals when caught up in a single batch', () => {
    const base = buildSeries('2026-12-20T00:00:00Z', 240, (i) => 640 + i * 0.06, () => 2000);
    const boot = evaluateMarket({
      symbol: 'QQQ',
      bars5m: base,
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: emptyEvalState(),
    });

    const extended = [...base];
    let lastTs = extended[extended.length - 1].ts;
    let p = extended[extended.length - 1].close;
    // 18 bars (1.5h) of steep decline to trigger 1H TREND_BEAR + 15m EXHAUSTION_LOW, then 12 quiet bars (1h)
    for (let i = 0; i < 18; i++) {
      lastTs += 5 * 60_000;
      const np = p - 1.1;
      extended.push({ ts: lastTs, open: p, high: p + 0.1, low: np - 0.1, close: np, volume: 6000 });
      p = np;
    }
    for (let i = 0; i < 12; i++) {
      lastTs += 5 * 60_000;
      const np = p + (i % 2 === 0 ? 0.05 : -0.05);
      extended.push({ ts: lastTs, open: p, high: Math.max(p, np) + 0.08, low: Math.min(p, np) - 0.08, close: np, volume: 1500 });
      p = np;
    }

    const res = evaluateMarket({
      symbol: 'QQQ',
      bars5m: extended,
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: boot.nextState,
    });
    expect(res.signals.some((s) => s.kind === 'TREND_BEAR')).toBe(true);
    expect(res.signals.some((s) => s.kind === 'EXHAUSTION_LOW')).toBe(true);
    for (let i = 1; i < res.signals.length; i++) {
      expect(res.signals[i].ts).toBeGreaterThanOrEqual(res.signals[i - 1].ts);
    }
    expect(res.nextState.last5mTs).toBe(extended[extended.length - 1].ts);
  });

  it('produces identical causal m5Rvol when huge-volume bars arrive after a spike in replay', () => {
    const bars5m = buildSeries('2026-12-21T00:00:00Z', 300, (i) => 650 + Math.sin(i / 5) * 0.15, () => 2500);
    const boot = evaluateMarket({
      symbol: 'QQQ',
      bars5m,
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: emptyEvalState(),
    });
    const last = bars5m[bars5m.length - 1];
    const spikeBar: Bar = {
      ts: last.ts + 5 * 60_000,
      open: last.close,
      high: last.close + 3.5,
      low: last.close - 0.1,
      close: last.close + 3.3,
      volume: 10000,
    };
    const trailingHugeBars: Bar[] = Array.from({ length: 120 }, (_, i) => ({
      ts: spikeBar.ts + (i + 1) * 5 * 60_000,
      open: spikeBar.close,
      high: spikeBar.close + 0.1,
      low: spikeBar.close - 0.1,
      close: spikeBar.close,
      volume: 50000,
    }));

    const liveRes = evaluateMarket({
      symbol: 'QQQ',
      bars5m: [...bars5m, spikeBar],
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: boot.nextState,
    });
    const replayRes = evaluateMarket({
      symbol: 'QQQ',
      bars5m: [...bars5m, spikeBar, ...trailingHugeBars],
      bars1d: buildDaily(),
      snapshot: healthySnap,
      prevState: boot.nextState,
    });

    const liveAnomaly = liveRes.signals.find((s) => s.kind === 'ANOMALY_UP');
    const replayAnomaly = replayRes.signals.find((s) => s.kind === 'ANOMALY_UP' && s.ts === spikeBar.ts);
    expect(liveAnomaly).toBeDefined();
    expect(replayAnomaly).toBeDefined();
    expect(replayAnomaly?.metrics.m5Rvol).toBe(liveAnomaly?.metrics.m5Rvol);
  });
});
