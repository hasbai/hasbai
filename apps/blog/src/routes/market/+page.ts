import { browser } from "$app/environment";
import type { PageLoad } from "./$types";
import {
  MARKET_TIMEFRAMES,
  readMarketPrefs,
  type MarketChartResponse,
  type MarketOverviewResponse,
  type Timeframe,
} from "$lib/market";

export const load: PageLoad = async ({ fetch }) => {
  const defaultTf: Timeframe = "15m";
  try {
    const overviewRes = await fetch("/api/market/overview");
    if (!overviewRes.ok) {
      return {
        overview: null as MarketOverviewResponse | null,
        chart: null as MarketChartResponse | null,
        error: "行情数据暂时不可用",
        initialSymbol: "QQQ",
        initialTf: defaultTf,
      };
    }
    const overview = (await overviewRes.json()) as MarketOverviewResponse;
    const prefs = browser ? readMarketPrefs(window.localStorage) : null;
    const watchlist = overview.watchlist ?? [];
    const symbol =
      prefs?.symbol && watchlist.includes(prefs.symbol)
        ? prefs.symbol
        : (watchlist[0] ?? "QQQ");
    const tf: Timeframe = prefs?.tf ?? defaultTf;
    const days = MARKET_TIMEFRAMES.find((x) => x.id === tf)?.days ?? 7;
    const chartRes = await fetch(`/api/market/chart?symbol=${encodeURIComponent(symbol)}&tf=${tf}&days=${days}`);
    const chart = chartRes.ok ? ((await chartRes.json()) as MarketChartResponse) : null;
    return {
      overview,
      chart,
      error: chartRes.ok ? null : "行情数据暂时不可用",
      initialSymbol: symbol,
      initialTf: tf,
    };
  } catch {
    return {
      overview: null as MarketOverviewResponse | null,
      chart: null as MarketChartResponse | null,
      error: "行情数据暂时不可用",
      initialSymbol: "QQQ",
      initialTf: defaultTf,
    };
  }
};
