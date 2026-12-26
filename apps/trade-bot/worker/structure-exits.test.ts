import { describe, expect, it } from 'vitest';
import { createLevelBook } from '../scripts/structure-exits';

const slot = 5 * 60_000;
const confirmed = 4 * 3 * slot + 2 * slot; // Last 5m slot of the fifth 15m bar.

function book(...radii: (number | [number, number])[]) {
  const bars = radii.map((r, i) => ({
    ts: i * 3 * slot, open: 100, close: 100, volume: 1,
    low: typeof r === 'number' ? 100 - r : r[0],
    high: typeof r === 'number' ? 100 + r : r[1],
  }));
  return createLevelBook(bars, bars.map(() => 4)); // 0.25 ATR = 1
}

describe('createLevelBook', () => {
  it('waits for both right bars to close and falls back to 2R beyond the nearest level', () => {
    const levels = book(1, 1, 3, 1, 1);
    levels.advance(confirmed - slot, 100);
    expect(levels.plan(1, 100)).toBeNull();
    expect(levels.plan(-1, 100)).toBeNull();

    levels.advance(confirmed, 100);
    expect(levels.plan(1, 100)).toEqual({ stop: 96, nearest: 103, target: 108 });
    expect(levels.plan(-1, 100)).toEqual({ stop: 104, nearest: 97, target: 92 });
  });

  it.each([0, 1, 3, 4])('rejects highs and lows tied with neighbor %i', i => {
    const radii = [1, 1, 3, 1, 1];
    radii[i] = 3;
    const levels = book(...radii);
    levels.advance(confirmed, 100);
    expect(levels.plan(1, 100)).toBeNull();
    expect(levels.plan(-1, 100)).toBeNull();
  });

  it('confirms support and resistance independently', () => {
    const levels = book(1, 1, [97, 101], 1, 1, [99, 106], 1, 1);
    levels.advance(confirmed, 100);
    expect(levels.plan(1, 100)).toEqual({ stop: 96, nearest: null, target: 108 });
    expect(levels.plan(-1, 100)).toBeNull();
    levels.advance(confirmed + 9 * slot, 100);
    expect(levels.plan(-1, 100)).toEqual({ stop: 107, nearest: 97, target: 86 });
  });

  it.each([1, -1] as const)('keeps a touch but permanently removes a broken level for direction %i', direction => {
    const levels = book(1, 1, 3, 1, 1);
    levels.advance(confirmed, 100);
    levels.advance(confirmed + slot, 100 - direction * 3);
    expect(levels.plan(direction, 100)).not.toBeNull();
    levels.advance(confirmed + 2 * slot, 100 - direction * 4);
    levels.advance(confirmed + 3 * slot, 100);
    expect(levels.plan(direction, 100)).toBeNull();
    expect(levels.plan(direction === 1 ? -1 : 1, 100)).toEqual({
      stop: 100 + direction * 4, nearest: null, target: 100 - direction * 8,
    });
  });

  it('expires levels only after seven days from confirmation', () => {
    const levels = book(1, 1, 3, 1, 1);
    const weekLater = confirmed + 7 * 86_400_000;
    levels.advance(confirmed, 100);
    levels.advance(weekLater, 100);
    expect(levels.plan(1, 100)).not.toBeNull();
    levels.advance(weekLater + slot, 100);
    expect(levels.plan(1, 100)).toBeNull();
    expect(levels.plan(-1, 100)).toBeNull();
  });

  it.each([8, 9])('selects the closest opposing level at least 2R away (distance %i)', distance => {
    const levels = book(1, 1, 12, 1, 1, 3, 1, 1, distance, 1, 1);
    levels.advance(confirmed + 6 * 3 * slot, 100);
    expect(levels.plan(1, 100)).toEqual({ stop: 96, nearest: 103, target: 100 + distance });
    expect(levels.plan(-1, 100)).toEqual({ stop: 104, nearest: 97, target: 100 - distance });
  });

  it.each([1, -1] as const)('distinguishes stop-only, nearest and 2R exits for direction %i', direction => {
    const levels = book(1, 1, 3, 1, 1);
    levels.advance(confirmed, 100);
    const position = { direction, entryTs: confirmed + slot, plan: levels.plan(direction, 100)! };
    expect(levels.onClose('nearest', position, 100 + direction * 3)).toBe('STRUCTURE_TARGET');
    expect(levels.onClose('target', position, 100 + direction * 3)).toBeNull();
    expect(levels.onClose('target', position, 100 + direction * 8)).toBe('STRUCTURE_TARGET');
    expect(levels.onClose('hold', position, 100 + direction * 8)).toBeNull();
    expect(levels.onClose('target', position, 100 - direction * 4)).toBe('STRUCTURE_STOP');
  });

  it.each([1, -1] as const)('tightens the trailing stop only on confirmed post-entry levels for %i', direction => {
    const levels = book(1, 1, 6, 1, 1, 3, 1, 1, 5, 1, 1);
    levels.advance(confirmed, 100);
    const position = { direction, entryTs: confirmed + slot, plan: levels.plan(direction, 100)! };
    levels.advance(confirmed + 8 * slot, 100);
    levels.onClose('trail', position, 100);
    expect(position.plan.stop).toBe(100 - direction * 7);
    levels.advance(confirmed + 9 * slot, 100);
    levels.onClose('trail', position, 100);
    expect(position.plan.stop).toBe(100 - direction * 4);
    levels.advance(confirmed + 18 * slot, 100);
    levels.onClose('trail', position, 100);
    expect(position.plan.stop).toBe(100 - direction * 4);
    expect(levels.onClose('trail', position, 100 - direction * 5)).toBe('STRUCTURE_STOP');
  });
});
