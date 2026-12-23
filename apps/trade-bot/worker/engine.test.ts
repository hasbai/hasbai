import { describe, expect, it } from 'vitest';
import { buildIntraday5mWindows, computeDailyStartDate } from './engine';
import { utcDateOffset } from './session';

const DAY_MS = 86_400_000;
const NOW = Date.parse('2026-12-23T05:00:00Z');

describe('buildIntraday5mWindows', () => {
  it('bootstraps with a single 14-day window when no bars exist', () => {
    expect(buildIntraday5mWindows(NOW, 0, null)).toEqual([
      { startDate: utcDateOffset(NOW, -14), endDate: utcDateOffset(NOW, 1) },
    ]);
  });

  it('uses the default 2-day overlap window during steady-state polling', () => {
    const latestTs = NOW - 5 * 60_000;
    expect(buildIntraday5mWindows(NOW, 600, latestTs)).toEqual([
      { startDate: utcDateOffset(NOW, -2), endDate: utcDateOffset(NOW, 1) },
    ]);
  });

  it('resumes from one UTC day before the last persisted bar after a 7-day outage', () => {
    const latestTs = NOW - 7 * DAY_MS;
    expect(buildIntraday5mWindows(NOW, 600, latestTs)).toEqual([
      { startDate: utcDateOffset(latestTs, -1), endDate: utcDateOffset(NOW, 1) },
    ]);
  });

  it('splits a 45-day outage into contiguous 20-day windows without gaps', () => {
    const latestTs = NOW - 45 * DAY_MS;
    const windows = buildIntraday5mWindows(NOW, 600, latestTs);
    expect(windows).toEqual([
      { startDate: '2026-11-07', endDate: '2026-11-27' },
      { startDate: '2026-11-27', endDate: '2026-12-17' },
      { startDate: '2026-12-17', endDate: '2026-12-24' },
    ]);
  });

  it('caps catch-up to 4 contiguous 20-day windows per tick for outages over 80 days', () => {
    const latestTs = NOW - 100 * DAY_MS;
    const windows = buildIntraday5mWindows(NOW, 600, latestTs);
    expect(windows).toHaveLength(4);
    expect(windows[0].startDate).toBe(utcDateOffset(latestTs, -1));
    expect(windows[1].startDate).toBe(windows[0].endDate);
    expect(windows[2].startDate).toBe(windows[1].endDate);
    expect(windows[3].startDate).toBe(windows[2].endDate);
    expect(windows[3].endDate).toBe(utcDateOffset(latestTs, -1 + 80));
  });

  it('advances past empty >80-day halts using persisted catchupDate and preserves 2-day overlap once caught up', () => {
    const recoveryNow = Date.parse('2026-09-15T05:00:00Z');
    const lastBarTs = Date.parse('2026-06-01T16:00:00Z');
    const tick1 = buildIntraday5mWindows(recoveryNow, 600, lastBarTs);
    expect(tick1).toHaveLength(4);
    expect(tick1[3].endDate < utcDateOffset(recoveryNow, 1)).toBe(true);

    const tick2 = buildIntraday5mWindows(recoveryNow, 600, lastBarTs, tick1[3].endDate);
    expect(tick2[0].startDate).toBe(tick1[3].endDate);
    expect(tick2[tick2.length - 1].endDate).toBe(utcDateOffset(recoveryNow, 1));

    const caughtUp = buildIntraday5mWindows(recoveryNow, 600, lastBarTs, utcDateOffset(recoveryNow, 0));
    expect(caughtUp).toEqual([
      { startDate: utcDateOffset(recoveryNow, -2), endDate: utcDateOffset(recoveryNow, 1) },
    ]);
  });
});

describe('computeDailyStartDate', () => {
  it('uses a 120-day lookback when daily archive is empty', () => {
    expect(computeDailyStartDate(NOW, 0, null)).toBe(utcDateOffset(NOW, -120));
  });

  it('keeps the 120-day lookback during normal daily updates', () => {
    expect(computeDailyStartDate(NOW, 80, utcDateOffset(NOW, -2))).toBe(utcDateOffset(NOW, -120));
  });

  it('resumes from 5 days before the last persisted daily bar after >120d outages', () => {
    const staleDate = utcDateOffset(NOW, -200);
    expect(computeDailyStartDate(NOW, 80, staleDate)).toBe(utcDateOffset(NOW, -205));
  });
});
