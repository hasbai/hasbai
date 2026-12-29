import { describe, expect, it } from 'vitest';
import {
  buildIntraday5mWindows,
  computeDailyStartDate,
  filterBarsForUpsert,
  filterClosedBars5m,
  hasPendingQuietBucketClosure,
} from './engine';
import { utcDateOffset } from './session';

const DAY_MS = 86_400_000;
const NOW = Date.parse('2026-12-23T05:00:00Z');

describe('buildIntraday5mWindows', () => {
  it('bootstraps with a single 14-day window when no bars exist', () => {
    expect(buildIntraday5mWindows(NOW, 0, null)).toEqual([
      { startDate: utcDateOffset(NOW, -14), endDate: utcDateOffset(NOW, 1) },
    ]);
    expect(buildIntraday5mWindows(NOW, true, null)).toEqual([
      { startDate: utcDateOffset(NOW, -14), endDate: utcDateOffset(NOW, 1) },
    ]);
  });

  it('uses a narrow steady-state window anchored near the latest persisted bar', () => {
    const latestTs = NOW - 5 * 60_000;
    expect(buildIntraday5mWindows(NOW, false, latestTs)).toEqual([
      { startDate: '2026-12-22', endDate: '2026-12-24' },
    ]);
    // Shortly after midnight UTC, the previous US session is still active.
    const earlyUtc = Date.parse('2026-12-23T00:10:00Z');
    expect(buildIntraday5mWindows(earlyUtc, false, earlyUtc - 5 * 60_000)).toEqual([
      { startDate: '2026-12-22', endDate: '2026-12-24' },
    ]);
  });

  it('keeps the previous session after the write overlap crosses UTC midnight', () => {
    const last = Date.parse('2026-12-24T00:15:00Z');
    for (const now of ['2026-12-24T00:25:08Z', '2026-12-24T02:00:08Z']) {
      expect(buildIntraday5mWindows(Date.parse(now), false, last)).toEqual([
        { startDate: '2026-12-23', endDate: '2026-12-25' },
      ]);
    }
  });

  it('resumes from one UTC day before the last persisted bar after a 7-day outage', () => {
    const latestTs = NOW - 7 * DAY_MS;
    expect(buildIntraday5mWindows(NOW, false, latestTs)).toEqual([
      { startDate: utcDateOffset(latestTs, -1), endDate: utcDateOffset(NOW, 1) },
    ]);
  });

  it('splits a 45-day outage into contiguous 20-day windows without gaps', () => {
    const latestTs = NOW - 45 * DAY_MS;
    const windows = buildIntraday5mWindows(NOW, false, latestTs);
    expect(windows).toEqual([
      { startDate: '2026-11-07', endDate: '2026-11-27' },
      { startDate: '2026-11-27', endDate: '2026-12-17' },
      { startDate: '2026-12-17', endDate: '2026-12-24' },
    ]);
  });

  it('caps catch-up to 4 contiguous 20-day windows per tick for outages over 80 days', () => {
    const latestTs = NOW - 100 * DAY_MS;
    const windows = buildIntraday5mWindows(NOW, false, latestTs);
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
    const tick1 = buildIntraday5mWindows(recoveryNow, false, lastBarTs);
    expect(tick1).toHaveLength(4);
    expect(tick1[3].endDate < utcDateOffset(recoveryNow, 1)).toBe(true);

    const tick2 = buildIntraday5mWindows(recoveryNow, false, lastBarTs, tick1[3].endDate);
    expect(tick2[0].startDate).toBe(tick1[3].endDate);
    expect(tick2[tick2.length - 1].endDate).toBe(utcDateOffset(recoveryNow, 1));

    const caughtUp = buildIntraday5mWindows(recoveryNow, false, lastBarTs, utcDateOffset(recoveryNow, 0));
    expect(caughtUp).toEqual([
      { startDate: utcDateOffset(recoveryNow, -2), endDate: utcDateOffset(recoveryNow, 1) },
    ]);
  });
});

describe('filterBarsForUpsert', () => {
  const mk = (ts: number) => ({ ts, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 });

  it('keeps only the 15-minute overlap plus newer bars during steady-state polling', () => {
    const latest = 1_000_000 * 1000;
    const bars = [mk(latest - 20 * 60_000), mk(latest - 15 * 60_000), mk(latest), mk(latest + 5 * 60_000)];
    expect(filterBarsForUpsert(bars, latest, false).map((b) => b.ts)).toEqual([
      latest - 15 * 60_000,
      latest,
      latest + 5 * 60_000,
    ]);
  });

  it('keeps all bars during bootstrap or outage catch-up', () => {
    const latest = 1_000_000 * 1000;
    const bars = [mk(latest - 60 * 60_000), mk(latest)];
    expect(filterBarsForUpsert(bars, latest, true)).toHaveLength(2);
    expect(filterBarsForUpsert(bars, null, false)).toHaveLength(2);
  });
});

describe('filterClosedBars5m', () => {
  const mk = (ts: number) => ({ ts, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 });

  it('drops in-progress 5m bars and keeps only fully closed bars', () => {
    const now = Date.parse('2026-12-23T08:55:08Z');
    const prevClosed = Date.parse('2026-12-23T08:45:00Z');
    const justClosed = Date.parse('2026-12-23T08:50:00Z');
    const forming = Date.parse('2026-12-23T08:55:00Z');
    const filtered = filterClosedBars5m([mk(prevClosed), mk(justClosed), mk(forming)], now);
    expect(filtered.map((b) => b.ts)).toEqual([prevClosed, justClosed]);
  });
});

describe('hasPendingQuietBucketClosure', () => {
  it('returns true only when an unprocessed 15m/1H bucket just closed within 10 minutes', () => {
    const b0950 = Date.parse('2026-12-23T09:50:00Z');
    const b0945 = Date.parse('2026-12-23T09:45:00Z');
    const b0930 = Date.parse('2026-12-23T09:30:00Z');
    const b0800 = Date.parse('2026-12-23T08:00:00Z');
    const b0900 = Date.parse('2026-12-23T09:00:00Z');

    // Before 10:00: 09:45/09:00 buckets are still open.
    expect(hasPendingQuietBucketClosure(b0950, b0930, b0800, Date.parse('2026-12-23T09:59:59Z'))).toBe(false);
    // At 10:00:08: 09:45 (15m) and 09:00 (1H) just closed -> must bypass idle guard.
    expect(hasPendingQuietBucketClosure(b0950, b0930, b0800, Date.parse('2026-12-23T10:00:08Z'))).toBe(true);
    // Already processed both buckets -> stay idle.
    expect(hasPendingQuietBucketClosure(b0950, b0945, b0900, Date.parse('2026-12-23T10:00:08Z'))).toBe(false);
    // Stale >10m later -> do not force-close historical bucket.
    expect(hasPendingQuietBucketClosure(b0950, b0930, b0800, Date.parse('2026-12-23T10:15:00Z'))).toBe(false);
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
