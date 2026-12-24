export type Timeframe = "5m" | "15m" | "1h" | "1d";

export type SignalKind =
  | "TREND_BULL"
  | "TREND_BEAR"
  | "ENTRY_LONG"
  | "ENTRY_SHORT"
  | "EXIT_LONG"
  | "EXIT_SHORT"
  | "ANOMALY_UP"
  | "ANOMALY_DOWN"
  | "EXHAUSTION_HIGH"
  | "EXHAUSTION_LOW";

export type SignalCategory = "all" | "trend" | "entry" | "exit" | "anomaly" | "exhaustion";

export type ChartCandle = {
  time: number | string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type ChartOverlayPoint = {
  time: number | string;
  value: number;
  dir?: 1 | -1;
};

export type DailyLevels = {
  prevHigh: number | null;
  prevLow: number | null;
  dailyEma20: number | null;
  dailyEma50: number | null;
};

export type MarketSignal = {
  id: number;
  symbol: string;
  ts: number;
  barTime: number | string;
  kind: SignalKind;
  direction: 1 | -1;
  session: string;
  price: number;
  reason: string;
  deliveryStatus: string;
  price1h: number | null;
  ret1hPct: number | null;
  price4h: number | null;
  ret4hPct: number | null;
  price12h: number | null;
  ret12hPct: number | null;
  price24h: number | null;
  ret24hPct: number | null;
  evaluated24h: boolean;
};

export type SignalStat = {
  kind: string;
  total: number;
  evaluated: number;
  wr12hPct: number | null;
  avg12hPct: number | null;
  wr24hPct: number | null;
  avg24hPct: number | null;
};

export type TickerMetrics = {
  price: number;
  session: string;
  barTs: number;
  daily: {
    bias: string;
    ema20: number | null;
    ema50: number | null;
    atr14: number | null;
    atr14Pct: number | null;
    rsi14: number | null;
    prevHigh: number | null;
    prevLow: number | null;
    nearLevel: string | null;
  };
  h1: {
    superTrendDir: -1 | 0 | 1;
    superTrendLine: number | null;
    ema20: number | null;
    ema50: number | null;
    adx14: number | null;
    rsi14: number | null;
  };
  m15: {
    superTrendDir: -1 | 0 | 1;
    vwap24: number | null;
    rsi14: number | null;
    inSqueeze: boolean;
    rvol: number | null;
  };
  m5: {
    ret5mPct: number;
    ret15mPct: number | null;
    atr14: number;
    rvol: number | null;
    volume: number;
  };
  spreadBps: number | null;
};

export type TickerOverview = {
  symbol: string;
  lastPollAt: number | null;
  last5mTs: number;
  last1hDir: number;
  lastError: string | null;
  metrics: TickerMetrics | null;
  signalStats: SignalStat[];
};

export type MarketOverviewResponse = {
  ok: boolean;
  generatedAt: number;
  marketOpen24x5: boolean;
  watchlist: string[];
  tickers: TickerOverview[];
};

export type MarketChartResponse = {
  ok: boolean;
  symbol: string;
  tf: Timeframe;
  days: number;
  barCount: number;
  last5mTs?: number;
  candles: ChartCandle[];
  overlays: {
    superTrend: ChartOverlayPoint[];
    vwap24: ChartOverlayPoint[];
    ema20: ChartOverlayPoint[];
    ema50: ChartOverlayPoint[];
  };
  levels: DailyLevels | null;
  signals: MarketSignal[];
};

export const SIGNAL_META: Record<
  SignalKind,
  {
    label: string;
    short: string;
    category: Exclude<SignalCategory, "all">;
    color: string;
    darkColor: string;
    position: "aboveBar" | "belowBar";
    shape: "arrowUp" | "arrowDown" | "circle" | "square";
  }
> = {
  TREND_BULL: {
    label: "趋势多",
    short: "趋势多",
    category: "trend",
    color: "#15803d",
    darkColor: "#34d399",
    position: "belowBar",
    shape: "arrowUp",
  },
  TREND_BEAR: {
    label: "趋势空",
    short: "趋势空",
    category: "trend",
    color: "#b91c1c",
    darkColor: "#f87171",
    position: "aboveBar",
    shape: "arrowDown",
  },
  ENTRY_LONG: {
    label: "入场多",
    short: "入场多",
    category: "entry",
    color: "#0f766e",
    darkColor: "#2dd4bf",
    position: "belowBar",
    shape: "arrowUp",
  },
  ENTRY_SHORT: {
    label: "入场空",
    short: "入场空",
    category: "entry",
    color: "#be123c",
    darkColor: "#fb7185",
    position: "aboveBar",
    shape: "arrowDown",
  },
  EXIT_LONG: {
    label: "平多",
    short: "平多",
    category: "exit",
    color: "#0369a1",
    darkColor: "#38bdf8",
    position: "aboveBar",
    shape: "square",
  },
  EXIT_SHORT: {
    label: "平空",
    short: "平空",
    category: "exit",
    color: "#0369a1",
    darkColor: "#38bdf8",
    position: "belowBar",
    shape: "square",
  },
  ANOMALY_UP: {
    label: "异动↑",
    short: "异动↑",
    category: "anomaly",
    color: "#b45309",
    darkColor: "#fbbf24",
    position: "belowBar",
    shape: "circle",
  },
  ANOMALY_DOWN: {
    label: "异动↓",
    short: "异动↓",
    category: "anomaly",
    color: "#b45309",
    darkColor: "#fbbf24",
    position: "aboveBar",
    shape: "circle",
  },
  EXHAUSTION_LOW: {
    label: "超卖",
    short: "超卖",
    category: "exhaustion",
    color: "#4338ca",
    darkColor: "#818cf8",
    position: "belowBar",
    shape: "square",
  },
  EXHAUSTION_HIGH: {
    label: "超买",
    short: "超买",
    category: "exhaustion",
    color: "#7e22ce",
    darkColor: "#c084fc",
    position: "aboveBar",
    shape: "square",
  },
};

export function getSignalMeta(kind: string) {
  return (
    SIGNAL_META[kind as SignalKind] ?? {
      label: kind,
      short: kind,
      category: "all" as const,
      color: "#71717a",
      darkColor: "#a1a1aa",
      position: "aboveBar" as const,
      shape: "circle" as const,
    }
  );
}

export function matchesSignalCategory(kind: SignalKind | string, category: SignalCategory): boolean {
  if (category === "all") return true;
  return SIGNAL_META[kind as SignalKind]?.category === category;
}

export function formatPrice(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value.toFixed(digits);
}

export function formatPct(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)}%`;
}

// Pages are ordered oldest first. Replace the entire overlapping tail, including
// corrections to an in-progress 15m/1h candle, its indicators and signal outcomes.
export function mergeMarketChart(older: MarketChartResponse, newer: MarketChartResponse): MarketChartResponse {
  const start = newer.candles[0]?.time;
  if (start === undefined) return older;
  if (older.symbol !== newer.symbol || older.tf !== newer.tf) return newer;
  const join = <T extends { time: number | string }>(left: T[], right: T[]) =>
    left.filter((point) => point.time < start).concat(right);
  const candles = join(older.candles, newer.candles);
  const ids = new Set(newer.signals.map((signal) => signal.id));
  return {
    ...newer,
    candles,
    barCount: candles.length,
    overlays: {
      superTrend: join(older.overlays.superTrend, newer.overlays.superTrend),
      vwap24: join(older.overlays.vwap24, newer.overlays.vwap24),
      ema20: join(older.overlays.ema20, newer.overlays.ema20),
      ema50: join(older.overlays.ema50, newer.overlays.ema50),
    },
    signals: older.signals.filter((s) => s.barTime < start && !ids.has(s.id)).concat(newer.signals),
  };
}

export const MARKET_TIMEFRAMES: ReadonlyArray<{ id: Timeframe; label: string; days: number }> = [
  { id: "5m", label: "5m", days: 3 },
  { id: "15m", label: "15m", days: 7 },
  { id: "1h", label: "1H", days: 14 },
  { id: "1d", label: "1D", days: 120 },
];

export const MARKET_PREFS_STORAGE_KEY = "hasbai:market:prefs:v1";

export type MarketPrefs = {
  symbol: string | null;
  tf: Timeframe;
  showSuperTrend: boolean;
  showVwap: boolean;
  showLevels: boolean;
  showSignals: boolean;
  signalCategory: SignalCategory;
};

export const DEFAULT_MARKET_PREFS: MarketPrefs = {
  symbol: null,
  tf: "15m",
  showSuperTrend: true,
  showVwap: true,
  showLevels: true,
  showSignals: true,
  signalCategory: "all",
};

const VALID_TIMEFRAMES = new Set<Timeframe>(["5m", "15m", "1h", "1d"]);
const VALID_CATEGORIES = new Set<SignalCategory>(["all", "trend", "entry", "exit", "anomaly", "exhaustion"]);
const SYMBOL_RE = /^[A-Z][A-Z0-9.-]{0,9}$/;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readMarketPrefs(storage: StorageLike | null = getDefaultStorage()): MarketPrefs {
  if (!storage) return { ...DEFAULT_MARKET_PREFS };
  try {
    const raw = storage.getItem(MARKET_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MARKET_PREFS };
    const parsed = JSON.parse(raw) as Partial<Record<keyof MarketPrefs, unknown>> | null;
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_MARKET_PREFS };

    const rawSym = typeof parsed.symbol === "string" ? parsed.symbol.trim().toUpperCase() : "";
    const symbol = SYMBOL_RE.test(rawSym) ? rawSym : null;
    const tf =
      typeof parsed.tf === "string" && VALID_TIMEFRAMES.has(parsed.tf as Timeframe)
        ? (parsed.tf as Timeframe)
        : DEFAULT_MARKET_PREFS.tf;
    const signalCategory =
      typeof parsed.signalCategory === "string" &&
      VALID_CATEGORIES.has(parsed.signalCategory as SignalCategory)
        ? (parsed.signalCategory as SignalCategory)
        : DEFAULT_MARKET_PREFS.signalCategory;

    return {
      symbol,
      tf,
      showSuperTrend:
        typeof parsed.showSuperTrend === "boolean"
          ? parsed.showSuperTrend
          : DEFAULT_MARKET_PREFS.showSuperTrend,
      showVwap:
        typeof parsed.showVwap === "boolean" ? parsed.showVwap : DEFAULT_MARKET_PREFS.showVwap,
      showLevels:
        typeof parsed.showLevels === "boolean" ? parsed.showLevels : DEFAULT_MARKET_PREFS.showLevels,
      showSignals:
        typeof parsed.showSignals === "boolean"
          ? parsed.showSignals
          : DEFAULT_MARKET_PREFS.showSignals,
      signalCategory,
    };
  } catch {
    return { ...DEFAULT_MARKET_PREFS };
  }
}

export function writeMarketPrefs(
  prefs: MarketPrefs,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(MARKET_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export type ChartTimeValue = number | string | { year: number; month: number; day: number };

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function extractDateTimeParts(unixSec: number, timeZone?: string) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    ...(timeZone ? { timeZone } : {}),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(new Date(unixSec * 1000));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}

function formatDateParts(year: string | number, month: string | number, day: string | number, tickMarkType: number): string {
  const y = String(year);
  const m = pad2(Number(month));
  const d = pad2(Number(day));
  if (tickMarkType === 0) return y;
  if (tickMarkType === 1) return `${y}-${m}`;
  return `${m}-${d}`;
}

export function formatChartCrosshairTime(time: ChartTimeValue, timeZone?: string): string {
  if (typeof time === "string") return time;
  if (typeof time === "object" && time !== null) {
    return `${time.year}-${pad2(time.month)}-${pad2(time.day)}`;
  }
  const { month, day, hour, minute } = extractDateTimeParts(time, timeZone);
  return `${month}-${day} ${hour}:${minute}`;
}

export function formatChartTickMark(
  time: ChartTimeValue,
  tickMarkType: number,
  timeZone?: string,
): string {
  if (typeof time === "object" && time !== null) {
    return formatDateParts(time.year, time.month, time.day, tickMarkType);
  }
  if (typeof time === "string") {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(time);
    if (!match) return time;
    return formatDateParts(match[1], match[2], match[3], tickMarkType);
  }
  const { year, month, day, hour, minute } = extractDateTimeParts(time, timeZone);
  if (hour === "00" && minute === "00") return `${month}-${day}`;
  if (tickMarkType === 0) return `${year}-${month}-${day}`;
  if (tickMarkType === 1) return `${month}-${day}`;
  if (tickMarkType === 2) return `${month}-${day} ${hour}:${minute}`;
  return `${hour}:${minute}`;
}

export function formatMarketTime(
  tsMs: number | null | undefined,
  locale: string,
  timeZone?: string,
): string {
  if (!tsMs || !Number.isFinite(tsMs)) return "—";
  return new Date(tsMs).toLocaleString(locale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(timeZone ? { timeZone } : {}),
  });
}

export function sessionTextKey(session: string): string {
  switch (session) {
    case "RTH":
      return "常规盘";
    case "PRE":
      return "盘前";
    case "POST":
      return "盘后";
    default:
      return "夜盘";
  }
}

export function biasTextKey(bias: string): string {
  switch (bias) {
    case "BULL":
      return "多头";
    case "BEAR":
      return "空头";
    case "MIXED":
      return "震荡";
    default:
      return "未知";
  }
}
