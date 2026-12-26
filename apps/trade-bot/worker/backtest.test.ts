import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { atr, resampleBars } from './indicators';

type Trade = { entryKind: string; entryTs: number; exitTs: number; entryPrice: number; exitPrice: number; direction: number };
type Result = { name: string; grossReturnPct: number; totalReturnPct: number; rawTrades: Trade[] };

it('replays the entry filters independently, retaining exits and pricing both legs', () => {
  const hour = 3_600_000;
  // Alternate reversals, first in a quiet market and then with larger moves.
  const price = (i: number) => 100 + (i < 1200 ? 0.25 : 2) * (Math.sin(i / 40) + 0.3 * Math.sin(i / 9));
  const bars5m = Array.from({ length: 2400 }, (_, i) => {
    const open = price(Math.max(0, i - 1));
    const close = price(i);
    return { ts: Date.UTC(2026, 0, 5, 9) + i * 300_000, open, close, volume: 2000,
      high: Math.max(open, close) + 0.02, low: Math.min(open, close) - 0.02 };
  });
  const dir = mkdtempSync(join(tmpdir(), 'trade-bot-test-'));
  try {
    const file = join(dir, 'bars.json');
    writeFileSync(file, JSON.stringify({ symbol: 'TEST', bars5m }));
    const output = execFileSync(process.execPath, [join(import.meta.dirname, '../scripts/backtest.mjs'),
      '--file', file, '--slippage-bps', '5', '--json', '--include-trades'], { encoding: 'utf8' });
    const results: Result[] = JSON.parse(output).strategies;
    const get = (name: string) => results.find(s => s.name === name)!;
    const all = get('D3_pivot_min_2R').rawTrades;
    const trend = get('E1_trend_2R').rawTrades;
    const active = get('E2_trend_atr_2R');
    const cooldown = get('E3_cooldown_24h_2R').rawTrades;
    expect(all.some(t => t.entryKind.startsWith('ENTRY_'))).toBe(true);
    expect(trend.every(t => t.entryKind.startsWith('TREND_'))).toBe(true);
    const hours = resampleBars(bars5m, 60).completedBars;
    const ranges = atr(hours, 14);
    const eligible = trend.filter(t => {
      const i = hours.findIndex(b => b.ts + hour === t.entryTs);
      return ranges[i] >= hours[i].close * 0.005;
    });
    expect(eligible.length).toBeGreaterThan(0);
    expect(eligible.length).toBeLessThan(trend.length);
    expect(active.rawTrades.map(t => [t.entryTs, t.exitTs])).toEqual(eligible.map(t => [t.entryTs, t.exitTs]));
    expect(cooldown.length).toBeGreaterThan(1);
    expect(cooldown[0].entryTs).toBe(all[0].entryTs);
    for (let i = 1; i < cooldown.length; i++) {
      expect(cooldown[i].entryTs - cooldown[i - 1].exitTs).toBeGreaterThanOrEqual(24 * hour);
    }
    const cumulative = (slip: number) => 100 * (active.rawTrades.reduce((eq, t) => {
      const entry = t.entryPrice * (1 + t.direction * slip);
      const exit = t.exitPrice * (1 - t.direction * slip);
      return eq * (1 + t.direction * (exit - entry) / entry);
    }, 1) - 1);
    expect(active.grossReturnPct).toBeCloseTo(cumulative(0), 2);
    expect(active.totalReturnPct).toBeCloseTo(cumulative(0.0005), 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
