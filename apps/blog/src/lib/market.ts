export type Timeframe = "5m" | "15m" | "1h" | "1d";

export type SignalKind =
  | "TREND_BULL"
  | "TREND_BEAR"
  | "ENTRY_LONG"
  | "ENTRY_SHORT"
  | "ANOMALY_UP"
  | "ANOMALY_DOWN"
  | "EXHAUSTION_HIGH"
  | "EXHAUSTION_LOW";

export type SignalCategory = "all" | "trend" | "entry" | "anomaly" | "exhaustion";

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

export function matchesSignalCategory(kind: SignalKind, category: SignalCategory): boolean {
  if (category === "all") return true;
  return SIGNAL_META[kind]?.category === category;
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

export function formatMarketTime(tsMs: number | null | undefined, locale: string): string {
  if (!tsMs || !Number.isFinite(tsMs)) return "—";
  return new Date(tsMs).toLocaleString(locale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Shanghai",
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
