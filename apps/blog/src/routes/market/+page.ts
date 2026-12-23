import type { PageLoad } from "./$types";
import type { MarketChartResponse, MarketOverviewResponse } from "$lib/market";

export const load: PageLoad = async ({ fetch }) => {
  try {
    const overviewRes = await fetch("/api/market/overview");
    if (!overviewRes.ok) {
      return { overview: null as MarketOverviewResponse | null, chart: null as MarketChartResponse | null, error: "行情数据暂时不可用" };
    }
    const overview = (await overviewRes.json()) as MarketOverviewResponse;
    const symbol = overview.watchlist?.[0] ?? "QQQ";
    const chartRes = await fetch(`/api/market/chart?symbol=${encodeURIComponent(symbol)}&tf=15m&days=7`);
    const chart = chartRes.ok ? ((await chartRes.json()) as MarketChartResponse) : null;
    return {
      overview,
      chart,
      error: chartRes.ok ? null : "行情数据暂时不可用",
    };
  } catch {
    return { overview: null as MarketOverviewResponse | null, chart: null as MarketChartResponse | null, error: "行情数据暂时不可用" };
  }
};
