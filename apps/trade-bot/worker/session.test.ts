import { describe, expect, it } from 'vitest';
import { classifySession, formatDualTime, isMarketOpen24x5, utcDateOffset } from './session';

describe('session helpers', () => {
  it('classifies all 4 US sessions in EST (winter, UTC-5)', () => {
    expect(classifySession(Date.parse('2026-12-22T14:30:00Z'))).toBe('RTH');
    expect(classifySession(Date.parse('2026-12-22T20:55:00Z'))).toBe('RTH');
    expect(classifySession(Date.parse('2026-12-22T21:00:00Z'))).toBe('POST');
    expect(classifySession(Date.parse('2026-12-23T00:55:00Z'))).toBe('POST');
    expect(classifySession(Date.parse('2026-12-23T01:00:00Z'))).toBe('OVERNIGHT');
    expect(classifySession(Date.parse('2026-12-22T08:55:00Z'))).toBe('OVERNIGHT');
    expect(classifySession(Date.parse('2026-12-22T09:00:00Z'))).toBe('PRE');
    expect(classifySession(Date.parse('2026-12-22T14:25:00Z'))).toBe('PRE');
  });

  it('handles EDT (summer, UTC-4) DST shift correctly', () => {
    expect(classifySession(Date.parse('2026-07-15T13:30:00Z'))).toBe('RTH');
    expect(classifySession(Date.parse('2026-07-15T13:25:00Z'))).toBe('PRE');
    expect(classifySession(Date.parse('2026-07-15T20:00:00Z'))).toBe('POST');
    expect(classifySession(Date.parse('2026-07-16T00:00:00Z'))).toBe('OVERNIGHT');
  });

  it('detects 24x5 market open and weekend closed windows with 5m buffer', () => {
    expect(isMarketOpen24x5(Date.parse('2026-12-26T01:00:00Z'))).toBe(true);
    expect(isMarketOpen24x5(Date.parse('2026-12-26T01:05:00Z'))).toBe(false);
    expect(isMarketOpen24x5(Date.parse('2026-12-26T15:00:00Z'))).toBe(false);
    expect(isMarketOpen24x5(Date.parse('2026-12-28T00:50:00Z'))).toBe(false);
    expect(isMarketOpen24x5(Date.parse('2026-12-28T00:55:00Z'))).toBe(true);
  });

  it('formats dual time including midnight hour normalization', () => {
    const formatted = formatDualTime(Date.parse('2026-12-22T16:00:00Z'), 'Asia/Shanghai');
    expect(formatted).toBe('12-23 00:00 BJT (12-22 11:00 ET)');
  });

  it('computes UTC date offsets', () => {
    const now = Date.parse('2026-12-23T04:00:00Z');
    expect(utcDateOffset(now, 0)).toBe('2026-12-23');
    expect(utcDateOffset(now, 1)).toBe('2026-12-24');
    expect(utcDateOffset(now, -2)).toBe('2026-12-21');
  });
});
