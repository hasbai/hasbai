import type { Bar } from '../worker/tiingo';

const CONFIRM_OFFSET = 10 * 60_000; // Last 5m slot of the second 15m bar to the right.
const WEEK = 7 * 86_400_000;
const ATR_BUFFER = 0.25;

type Direction = 1 | -1;
type Level = { direction: Direction; price: number; center: number; confirmed: number; buffer: number };
type Plan = { stop: number; nearest: number | null; target: number };

// Research only. Each simulation owns a book and advances it in order, including warmup bars.
export function createLevelBook(bars: Bar[], atr: number[]) {
  let next = 4;
  let active: Level[] = [];

  function advance(ts: number, close: number) {
    while (next < bars.length && bars[next].ts + CONFIRM_OFFSET <= ts) {
      const center = bars[next - 2];
      const window = bars.slice(next - 4, next + 1);
      const confirmed = bars[next].ts + CONFIRM_OFFSET;
      const buffer = ATR_BUFFER * atr[next];
      if (window.every(b => b === center || b.low > center.low)) {
        active.push({ direction: 1, price: center.low, center: center.ts, confirmed, buffer });
      }
      if (window.every(b => b === center || b.high < center.high)) {
        active.push({ direction: -1, price: center.high, center: center.ts, confirmed, buffer });
      }
      next++;
    }
    active = active.filter(p => ts - p.confirmed <= WEEK && p.direction * (close - p.price) >= 0);
  }

  function plan(direction: Direction, price: number): Plan | null {
    let level: number | null = null;
    for (const p of active) {
      if (p.direction !== direction || direction * (price - p.price) <= 0) continue;
      if (level === null || direction * (p.price - level) > 0) level = p.price;
    }
    if (level === null) return null;
    const stop = level - direction * ATR_BUFFER * atr[next - 1];
    const minMove = 2 * direction * (price - stop);
    let nearest = Infinity;
    let beyond = Infinity;
    for (const p of active) {
      const move = direction * (p.price - price);
      if (p.direction === direction || move <= 0) continue;
      nearest = Math.min(nearest, move);
      if (move >= minMove) beyond = Math.min(beyond, move);
    }
    return {
      stop,
      nearest: Number.isFinite(nearest) ? price + direction * nearest : null,
      target: price + direction * (Number.isFinite(beyond) ? beyond : minMove),
    };
  }

  function onClose(
    policy: 'hold' | 'nearest' | 'target' | 'trail',
    position: { direction: Direction; entryTs: number; plan: Plan },
    close: number,
  ) {
    const { direction, entryTs, plan } = position;
    if (direction * (close - plan.stop) <= 0) return 'STRUCTURE_STOP';
    if (policy === 'nearest' || policy === 'target') {
      const target = plan[policy];
      if (target !== null && direction * (close - target) >= 0) return 'STRUCTURE_TARGET';
    }
    if (policy === 'trail') {
      // Only tighten for subsequent bars. The ATR buffer is fixed at pivot confirmation.
      for (const p of active) {
        if (p.direction !== direction || p.center < entryTs) continue;
        const stop = p.price - direction * p.buffer;
        if (direction * (stop - plan.stop) > 0) plan.stop = stop;
      }
    }
    return null;
  }

  return { advance, plan, onClose };
}
