import { describe, expect, it } from "vitest";
import {
  DEFAULT_MARKET_PREFS,
  MARKET_PREFS_STORAGE_KEY,
  formatChartCrosshairTime,
  formatChartTickMark,
  formatMarketTime,
  getSignalMeta,
  mergeMarketChart,
  readMarketPrefs,
  writeMarketPrefs,
  type MarketChartResponse,
  type MarketPrefs,
} from "./market";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("market prefs persistence", () => {
  it("returns defaults when storage is missing or empty", () => {
    expect(readMarketPrefs(null)).toEqual(DEFAULT_MARKET_PREFS);
    expect(readMarketPrefs(createMemoryStorage())).toEqual(DEFAULT_MARKET_PREFS);
  });

  it("round-trips valid preferences", () => {
    const storage = createMemoryStorage();
    const prefs: MarketPrefs = {
      symbol: "AAPL",
      tf: "1h",
      showSuperTrend: false,
      showVwap: false,
      showLevels: false,
      showSignals: true,
      signalCategory: "trend",
    };
    writeMarketPrefs(prefs, storage);
    expect(readMarketPrefs(storage)).toEqual(prefs);
  });

  it("sanitizes invalid fields and corrupt JSON", () => {
    expect(readMarketPrefs(createMemoryStorage({ [MARKET_PREFS_STORAGE_KEY]: "{bad" }))).toEqual(
      DEFAULT_MARKET_PREFS,
    );

    const storage = createMemoryStorage({
      [MARKET_PREFS_STORAGE_KEY]: JSON.stringify({
        symbol: "bad symbol!",
        tf: "4h",
        showSuperTrend: "yes",
        showVwap: false,
        showLevels: 1,
        showSignals: false,
        signalCategory: "unknown",
      }),
    });
    expect(readMarketPrefs(storage)).toEqual({
      symbol: null,
      tf: "15m",
      showSuperTrend: true,
      showVwap: false,
      showLevels: true,
      showSignals: false,
      signalCategory: "all",
    });
  });

  it("swallows storage errors safely", () => {
    const throwing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(readMarketPrefs(throwing)).toEqual(DEFAULT_MARKET_PREFS);
    expect(() => writeMarketPrefs(DEFAULT_MARKET_PREFS, throwing)).not.toThrow();
  });

  it("supports exit category persistence and defensive signal metadata fallback", () => {
    const storage = createMemoryStorage();
    const prefs: MarketPrefs = { ...DEFAULT_MARKET_PREFS, signalCategory: "exit" };
    writeMarketPrefs(prefs, storage);
    expect(readMarketPrefs(storage).signalCategory).toBe("exit");

    expect(getSignalMeta("EXIT_LONG").label).toBe("平多");
    expect(getSignalMeta("EXIT_SHORT").label).toBe("平空");
    expect(getSignalMeta("FUTURE_KIND").label).toBe("FUTURE_KIND");
  });
});

describe("chart local time formatting", () => {
  it("formats intraday Unix seconds in the given timezone without 24:00", () => {
    // 2026-12-23T00:00:00Z -> 2026-12-23 08:00 in Asia/Shanghai, 2026-12-22 19:00 in America/New_York
    const utcMidnightSec = Math.floor(Date.UTC(2026, 11, 23, 0, 0, 0) / 1000);
    expect(formatChartCrosshairTime(utcMidnightSec, "Asia/Shanghai")).toBe("12-23 08:00");
    expect(formatChartCrosshairTime(utcMidnightSec, "America/New_York")).toBe("12-22 19:00");

    // 2026-12-22T16:00:00Z -> 2026-12-23 00:00 in Asia/Shanghai (must be 00:00, not 24:00)
    const shanghaiMidnightSec = Math.floor(Date.UTC(2026, 11, 22, 16, 0, 0) / 1000);
    expect(formatChartCrosshairTime(shanghaiMidnightSec, "Asia/Shanghai")).toBe("12-23 00:00");
  });

  it("formats intraday tick marks accurately across timezones", () => {
    const utcMidnightSec = Math.floor(Date.UTC(2026, 11, 23, 0, 0, 0) / 1000);
    const shanghaiMidnightSec = Math.floor(Date.UTC(2026, 11, 22, 16, 0, 0) / 1000);
    const regularSec = Math.floor(Date.UTC(2026, 11, 23, 6, 30, 0) / 1000);

    // Local midnight -> MM-DD
    expect(formatChartTickMark(shanghaiMidnightSec, 3, "Asia/Shanghai")).toBe("12-23");
    // UTC midnight flagged as DayOfMonth (2) in UTC+8 -> MM-DD 08:00 (not bare date!)
    expect(formatChartTickMark(utcMidnightSec, 2, "Asia/Shanghai")).toBe("12-23 08:00");
    // Regular intraday tick (Time = 3) -> HH:mm
    expect(formatChartTickMark(regularSec, 3, "Asia/Shanghai")).toBe("14:30");
    expect(formatChartTickMark(regularSec, 3, "America/New_York")).toBe("01:30");
    // Year / Month types for non-midnight timestamps
    expect(formatChartTickMark(regularSec, 0, "Asia/Shanghai")).toBe("2026-12-23");
    expect(formatChartTickMark(regularSec, 1, "Asia/Shanghai")).toBe("12-23");
  });

  it("never shifts daily BusinessDay objects or ISO date strings", () => {
    const dayObj = { year: 2026, month: 12, day: 23 };
    expect(formatChartCrosshairTime(dayObj, "America/New_York")).toBe("2026-12-23");
    expect(formatChartCrosshairTime("2026-12-23", "Asia/Shanghai")).toBe("2026-12-23");

    expect(formatChartTickMark(dayObj, 0, "America/New_York")).toBe("2026");
    expect(formatChartTickMark(dayObj, 1, "America/New_York")).toBe("2026-12");
    expect(formatChartTickMark(dayObj, 2, "America/New_York")).toBe("12-23");
    expect(formatChartTickMark("2026-12-05", 0, "Asia/Shanghai")).toBe("2026");
    expect(formatChartTickMark("2026-12-05", 1, "Asia/Shanghai")).toBe("2026-12");
    expect(formatChartTickMark("2026-12-05", 2, "Asia/Shanghai")).toBe("12-05");
  });

  it("formats table timestamps with explicit timezone or local default", () => {
    const tsMs = Date.UTC(2026, 11, 23, 0, 15, 0);
    expect(formatMarketTime(tsMs, "zh-CN", "Asia/Shanghai")).toBe("12/23 08:15");
    expect(formatMarketTime(tsMs, "zh-CN", "America/New_York")).toBe("12/22 19:15");
    expect(formatMarketTime(tsMs, "zh-CN")).toMatch(/^\d{2}\/\d{2} \d{2}:\d{2}$/);
    expect(formatMarketTime(null, "zh-CN")).toBe("—");
  });
});

describe("mergeMarketChart", () => {
  function page(times: number[], close: number): MarketChartResponse {
    return {
      symbol: "QQQ", tf: "15m", ok: true, days: 7, levels: null, barCount: times.length,
      candles: times.map((time) => ({ time, open: 100, high: 110, low: 90, close, volume: 50 })),
      overlays: {
        superTrend: [], ema20: [], ema50: [],
        vwap24: times.map((time) => ({ time, value: close })),
      },
      signals: times.map((time) => ({ id: time, barTime: time, price: close })) as MarketChartResponse["signals"],
    };
  }

  it("keeps paged history and replaces the live candle, overlays and signals without duplicates", () => {
    const chart = mergeMarketChart(page([1, 2], 100), page([3, 4], 101));
    const updated = mergeMarketChart(chart, page([4, 5], 102));
    expect(updated.barCount).toBe(5);
    expect(updated.candles.map((c) => c.close)).toEqual([100, 100, 101, 102, 102]);
    expect(updated.overlays.vwap24.map((p) => p.value)).toEqual([100, 100, 101, 102, 102]);
    expect(updated.signals.map((s) => s.price)).toEqual([100, 100, 101, 102, 102]);
  });
});
