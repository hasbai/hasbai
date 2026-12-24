import { describe, expect, it } from 'vitest';
import { formatSignalMessage } from './notify';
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

  it('does not fire a 15m anomaly across a weekend gap on a flat reopening bar', () => {
    // 2026-12-18 (Fri) 20:00 EST = 2026-12-19T01:00:00Z; build 240 bars ending Fri 19:55 EST (2026-12-19T00:55Z)
    const friEndMs = Date.parse('2026-12-19T00:55:00Z');
    const friStartMs = friEndMs - 239 * 5 * 60_000;
    const friBars = buildSeries(new Date(friStartMs).toISOString(), 240, () => 600, () => 2000);
    const boot = evaluateMarket({
      symbol: 'QQQ',
      bars5m: friBars,
      bars1d: buildDaily(),
      snapshot: null,
      prevState: emptyEvalState(),
    });
    // Sunday 20:00 EST reopening bar = 2026-12-21T01:00:00Z, gapped +1.2% above Friday but flat bar itself
    const sunReopen: Bar = {
      ts: Date.parse('2026-12-21T01:00:00Z'),
      open: 607.2,
      high: 607.25,
      low: 607.15,
      close: 607.2,
      volume: 10000,
    };
    const res = evaluateMarket({
      symbol: 'QQQ',
      bars5m: [...friBars, sunReopen],
      bars1d: buildDaily(),
      snapshot: null,
      prevState: boot.nextState,
    });
    expect(res.signals.filter((s) => s.kind === 'ANOMALY_UP')).toHaveLength(0);
    expect(res.metrics?.m5.ret15mPct).toBeNull();
  });

  it('builds causal daily context as of each replayed signal timestamp', () => {
    const dailyThrough17: DailyBar[] = Array.from({ length: 30 }, (_, i) => {
      const date = new Date(Date.parse('2026-11-18T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10);
      return { date, open: 100, high: 102, low: 98, close: 100, volume: 10_000_000 };
    });
    const dailyWithFuture: DailyBar[] = [
      ...dailyThrough17,
      { date: '2026-12-18', open: 150, high: 155, low: 148, close: 152, volume: 10_000_000 },
      { date: '2026-12-19', open: 155, high: 160, low: 152, close: 158, volume: 10_000_000 },
      { date: '2026-12-22', open: 160, high: 165, low: 158, close: 162, volume: 10_000_000 },
    ];
    const bars5m = buildSeries('2026-12-17T00:00:00Z', 300, (i) => 100 + Math.sin(i / 5) * 0.05, () => 2500);
    const boot = evaluateMarket({
      symbol: 'QQQ',
      bars5m,
      bars1d: dailyThrough17,
      snapshot: null,
      prevState: emptyEvalState(),
    });
    const last = bars5m[bars5m.length - 1];
    // Spike on Dec 18 morning (12:00 UTC = 07:00 EST, before Dec 18 close)
    const spikeTs = Date.parse('2026-12-18T12:00:00Z');
    const spikeBar: Bar = { ts: spikeTs, open: 100, high: 102.5, low: 99.9, close: 102.2, volume: 12000 };

    const pastRes = evaluateMarket({
      symbol: 'QQQ',
      bars5m: [...bars5m, spikeBar],
      bars1d: dailyThrough17,
      snapshot: null,
      prevState: boot.nextState,
    });
    const futureRes = evaluateMarket({
      symbol: 'QQQ',
      bars5m: [...bars5m, spikeBar],
      bars1d: dailyWithFuture,
      snapshot: null,
      prevState: boot.nextState,
    });
    const pastSig = pastRes.signals.find((s) => s.kind === 'ANOMALY_UP');
    const futureSig = futureRes.signals.find((s) => s.kind === 'ANOMALY_UP');
    expect(pastSig).toBeDefined();
    expect(futureSig).toBeDefined();
    expect(futureSig?.metrics.dailyEma20).toBe(pastSig?.metrics.dailyEma20);
    expect(futureSig?.metrics.dailyBias).toBe(pastSig?.metrics.dailyBias);
    expect(futureSig?.metrics.dailyNearLevel).toBe(pastSig?.metrics.dailyNearLevel);
  });

  it('preserves bearish 1H SuperTrend direction across a sliding window of flat bars', () => {
    const startMs = Date.parse('2026-12-01T00:00:00Z');
    const bars: Bar[] = [];
    // 20h uptrend -> 20h downtrend to 90 -> 20h flat at 90
    for (let h = 0; h < 60; h++) {
      const base = h < 20 ? 100 + h * 0.5 : h < 40 ? 110 - (h - 20) * 1.0 : 90;
      for (let step = 0; step < 12; step++) {
        bars.push({
          ts: startMs + (h * 12 + step) * 5 * 60_000,
          open: base,
          high: base + 0.1,
          low: base - 0.1,
          close: base,
          volume: 2000,
        });
      }
    }
    const initial = evaluateMarket({
      symbol: 'QQQ',
      bars5m: bars.slice(0, 40 * 12),
      bars1d: buildDaily(),
      snapshot: null,
      prevState: emptyEvalState(),
    });
    expect(initial.nextState.last1hDir).toBe(-1);
    expect(initial.nextState.st1h).toBeDefined();

    // Slide window so only flat bars at 90 remain (the decline left the window)
    const flatWindow = bars.slice(40 * 12);
    const slid = evaluateMarket({
      symbol: 'QQQ',
      bars5m: flatWindow,
      bars1d: buildDaily(),
      snapshot: null,
      prevState: initial.nextState,
    });
    expect(slid.nextState.last1hDir).toBe(-1);
  });

  it('strictly excludes same-day EOD daily bar even after 16:00 ET', () => {
    const dailyThrough17: DailyBar[] = Array.from({ length: 30 }, (_, i) => {
      const date = new Date(Date.parse('2026-11-18T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10);
      return { date, open: 100, high: 102, low: 98, close: 100, volume: 10_000_000 };
    });
    const dailyWithSameDay: DailyBar[] = [
      ...dailyThrough17,
      { date: '2026-12-18', open: 150, high: 160, low: 145, close: 158, volume: 10_000_000 },
    ];
    // 2026-12-18 22:00 UTC = 17:00 EST (after regular close, still same ET date)
    const bars5m = buildSeries('2026-12-17T21:05:00Z', 300, (i) => 100 + Math.sin(i / 5) * 0.05, () => 2500);
    const lastTs = bars5m[bars5m.length - 1].ts;
    expect(new Date(lastTs).toISOString()).toBe('2026-12-18T22:00:00.000Z');

    const withoutSameDay = evaluateMarket({
      symbol: 'QQQ',
      bars5m,
      bars1d: dailyThrough17,
      snapshot: null,
      prevState: emptyEvalState(),
    });
    const withSameDay = evaluateMarket({
      symbol: 'QQQ',
      bars5m,
      bars1d: dailyWithSameDay,
      snapshot: null,
      prevState: emptyEvalState(),
    });
    expect(withSameDay.metrics?.daily.ema20).toBe(withoutSameDay.metrics?.daily.ema20);
    expect(withSameDay.metrics?.daily.prevHigh).toBe(withoutSameDay.metrics?.daily.prevHigh);
  });

  describe.each([
    { direction: 1, exit: 'EXIT_LONG', reversal: 'TREND_BEAR', title: '趋势转弱平多' },
    { direction: -1, exit: 'EXIT_SHORT', reversal: 'TREND_BULL', title: '趋势转强平空' },
  ] as const)('$exit on a 15m SuperTrend flip', ({ direction, exit, reversal, title }) => {
    function flipFixture(warmup = 20 * 12) {
      // Reverse on the first 5m bar of the final quarter hour and hold that price through its close.
      const price = 100 + direction * 5;
      const bars5m = buildSeries(
        '2026-12-21T01:00:00Z',
        warmup + 3,
        (i) => i < warmup ? 100 + direction * (i - 11) * 0.05 : price,
        () => 2000,
      );
      const market = { symbol: 'QQQ', bars1d: buildDaily(), snapshot: null };
      const { nextState } = evaluateMarket({ ...market, bars5m: bars5m.slice(0, warmup), prevState: emptyEvalState() });
      expect(nextState.last1hDir).toBe(direction);
      expect(nextState.st15m?.direction).toBe(direction);
      nextState.openPosition = {
        direction,
        entryTs: bars5m[11].ts,
        entryPrice: 100,
        entryKind: direction === 1 ? 'TREND_BULL' : 'TREND_BEAR',
      };
      return { ...market, bars5m, prevState: nextState, exitOnProfitable15mFlip: true };
    }

    it('waits for the 15m close, exits a profitable position once and labels the Telegram title', () => {
      const input = flipFixture();
      const last = input.bars5m.at(-1)!;
      const partial = evaluateMarket({ ...input, bars5m: input.bars5m.slice(0, -1), asOfTs: last.ts });
      expect(partial.signals).toHaveLength(0);
      expect(partial.nextState.openPosition).toEqual(input.prevState.openPosition);
      expect(partial.nextState.last15mTs).toBe(input.prevState.last15mTs);

      const { signals, nextState, metrics } = evaluateMarket({ ...input, prevState: partial.nextState });
      expect(signals).toMatchObject([{
        kind: exit, direction: -direction, ts: last.ts, price: last.close,
        metrics: { exitTimeframe: '15m', h1SuperTrendDir: direction },
      }]);
      expect(signals[0].reason).toContain('15m SuperTrend(10,2.5)');
      expect(signals[0].reason).toContain('+5%');
      expect(formatSignalMessage(signals[0]).split('\n')[0]).toContain(`15m ${title}`);
      expect(nextState.openPosition).toBeNull();
      expect(metrics?.openPosition).toBeNull();
      const repeat = evaluateMarket({ ...input, prevState: nextState });
      expect(repeat.signals).toHaveLength(0);
      expect(repeat.nextState.openPosition).toBeNull();
    });

    it.each([0, -1])('keeps the position when the flip has a signed gain of %i points', (gain) => {
      const input = flipFixture();
      const position = { ...input.prevState.openPosition!, entryPrice: input.bars5m.at(-1)!.close - direction * gain };
      const result = evaluateMarket({ ...input, prevState: { ...input.prevState, openPosition: position } });
      expect(result.nextState.st15m?.direction).toBe(-direction);
      expect(result.signals).toHaveLength(0);
      expect(result.nextState.openPosition).toEqual(position);
    });

    it('does not exit a profitable position stamped with the same 15m flip time', () => {
      const input = flipFixture();
      const position = { ...input.prevState.openPosition!, entryTs: input.bars5m.at(-1)!.ts };
      const result = evaluateMarket({ ...input, prevState: { ...input.prevState, openPosition: position } });
      expect(result.signals).toHaveLength(0);
      expect(result.nextState.openPosition).toEqual(position);
    });

    it('keeps the original position until the 1H flip by default', () => {
      const { bars5m, prevState, symbol, bars1d, snapshot } = flipFixture();
      const input = { bars5m, prevState, symbol, bars1d, snapshot };
      const quarter = evaluateMarket(input);
      expect(quarter.nextState.st15m?.direction).toBe(-direction);
      expect(quarter.signals).toHaveLength(0);
      expect(quarter.nextState.openPosition).toEqual(input.prevState.openPosition);

      const last = input.bars5m.at(-1)!;
      const rest = buildSeries(new Date(last.ts + 5 * 60_000).toISOString(), 9, () => last.close, () => last.volume);
      const hour = evaluateMarket({ ...input, bars5m: [...input.bars5m, ...rest], prevState: quarter.nextState });
      expect(hour.signals[0]).toMatchObject({ kind: exit, ts: rest.at(-1)!.ts, metrics: { exitTimeframe: '1h' } });
    });

    it('prioritizes the 1H exit before reversing on simultaneous flips and preserves legacy Telegram titles', () => {
      const input = flipFixture(20 * 12 + 9);
      const ts = input.bars5m.at(-1)!.ts;
      const { signals, nextState } = evaluateMarket(input);
      expect(nextState.st15m?.direction).toBe(-direction);
      expect(signals).toMatchObject([
        { kind: exit, ts, metrics: { exitTimeframe: '1h' } },
        { kind: reversal, ts },
      ]);
      expect(nextState.openPosition).toMatchObject({ direction: -direction, entryKind: reversal, entryTs: ts });
      expect(formatSignalMessage(signals[0]).split('\n')[0]).toContain(`1H ${title}`);
      const legacy = { ...signals[0], metrics: { ...signals[0].metrics } };
      delete legacy.metrics.exitTimeframe;
      expect(formatSignalMessage(legacy).split('\n')[0]).toContain(`1H ${title}`);
    });
  });

  it('emits EXIT_LONG on bearish 1H SuperTrend flip and tracks openPosition state', () => {
    const startMs = Date.parse('2026-12-10T00:00:00Z');
    const bars: Bar[] = [];
    // 60h steady uptrend (enough for 1H EMA50 warmup), then sharp drop below EMA50 at once
    for (let h = 0; h < 66; h++) {
      const base = h < 60 ? 100 + h * 0.4 : 112 - (h - 60) * 2.5;
      for (let step = 0; step < 12; step++) {
        bars.push({
          ts: startMs + (h * 12 + step) * 5 * 60_000,
          open: base,
          high: base + 0.15,
          low: base - 0.15,
          close: base,
          volume: 3000,
        });
      }
    }
    const boot = evaluateMarket({
      symbol: 'QQQ',
      bars5m: bars.slice(0, 60 * 12),
      bars1d: buildDaily(),
      snapshot: null,
      prevState: emptyEvalState(),
    });
    expect(boot.nextState.last1hDir).toBe(1);

    const withOpenPos = {
      ...boot.nextState,
      openPosition: {
        direction: 1 as const,
        entryTs: bars[59 * 12].ts,
        entryPrice: 120,
        entryKind: 'TREND_BULL' as const,
      },
    };
    // Case A: flip while STILL above EMA50 -> EXIT_LONG to flat (no premature TREND_BEAR)
    const gentleBars: Bar[] = [...bars.slice(0, 60 * 12)];
    for (let h = 60; h < 66; h++) {
      const base = 119;
      for (let step = 0; step < 12; step++) {
        gentleBars.push({
          ts: startMs + (h * 12 + step) * 5 * 60_000,
          open: base,
          high: base + 0.15,
          low: base - 0.15,
          close: base,
          volume: 3000,
        });
      }
    }
    const exitToFlat = evaluateMarket({
      symbol: 'QQQ',
      bars5m: gentleBars,
      bars1d: buildDaily(),
      snapshot: null,
      prevState: withOpenPos,
    });
    expect(exitToFlat.signals.some((s) => s.kind === 'EXIT_LONG')).toBe(true);
    expect(exitToFlat.signals.some((s) => s.kind === 'TREND_BEAR')).toBe(false);
    expect(exitToFlat.nextState.openPosition).toBeNull();

    // Case B: flip BELOW EMA50 -> EXIT_LONG immediately followed by TREND_BEAR at same ts
    const res = evaluateMarket({
      symbol: 'QQQ',
      bars5m: bars,
      bars1d: buildDaily(),
      snapshot: null,
      prevState: withOpenPos,
    });
    const exitLong = res.signals.find((s) => s.kind === 'EXIT_LONG');
    expect(exitLong).toBeDefined();
    expect(exitLong?.direction).toBe(-1);
    expect(exitLong?.reason).toContain('平多离场');

    const exitIdx = res.signals.findIndex((s) => s.kind === 'EXIT_LONG');
    const bearIdx = res.signals.findIndex((s) => s.kind === 'TREND_BEAR');
    expect(bearIdx).toBeGreaterThan(exitIdx);
    expect(res.signals[bearIdx].ts).toBe(res.signals[exitIdx].ts);
    expect(res.nextState.openPosition?.direction).toBe(-1);
  });

  it('skips OVERNIGHT entries and requires 1H EMA50 confirmation', () => {
    // 2026-12-21T02:00Z = Sun 21:00 EST (OVERNIGHT)
    const startMs = Date.parse('2026-12-18T00:00:00Z');
    const bars: Bar[] = [];
    // 60h flat/up ending Sun night, then sharp drop/rebound pattern inside OVERNIGHT
    for (let h = 0; h < 74; h++) {
      const base = h < 60 ? 500 + h * 0.2 : h < 65 ? 512 - (h - 60) * 0.6 : 509 + (h - 65) * 0.8;
      for (let step = 0; step < 12; step++) {
        bars.push({
          ts: startMs + (h * 12 + step) * 5 * 60_000,
          open: base,
          high: base + 0.15,
          low: base - 0.15,
          close: base,
          volume: 2000,
        });
      }
    }
    const boot = evaluateMarket({
      symbol: 'QQQ',
      bars5m: bars.slice(0, 72 * 12),
      bars1d: buildDaily(),
      snapshot: null,
      prevState: emptyEvalState(),
    });
    const res = evaluateMarket({
      symbol: 'QQQ',
      bars5m: bars,
      bars1d: buildDaily(),
      snapshot: null,
      prevState: boot.nextState,
    });
    const overnightEntries = res.signals.filter(
      (s) => (s.kind === 'ENTRY_LONG' || s.kind === 'ENTRY_SHORT') && s.session === 'OVERNIGHT',
    );
    expect(overnightEntries).toHaveLength(0);
  });
});
