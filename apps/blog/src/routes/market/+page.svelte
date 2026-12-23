<script lang="ts">
  import { ui, links } from "$lib/i18n";
  import { site } from "$lib/content";
  import { Button } from "@hasbai/ui/button";
  import { Badge } from "@hasbai/ui/badge";
  import { Notice } from "@hasbai/ui/notice";
  import { RefreshCw, TrendingUp, TrendingDown, Minus, X, Crosshair } from "@lucide/svelte";
  import MarketChart from "$lib/components/MarketChart.svelte";
  import {
    SIGNAL_META,
    biasTextKey,
    formatMarketTime,
    formatPct,
    formatPrice,
    matchesSignalCategory,
    sessionTextKey,
    type MarketChartResponse,
    type MarketOverviewResponse,
    type MarketSignal,
    type SignalCategory,
    type Timeframe,
  } from "$lib/market";

  let { data } = $props();
  const t = ui();
  const link = links();

  let overview = $state<MarketOverviewResponse | null>(null);
  let chart = $state<MarketChartResponse | null>(null);
  let loadError = $state<string | null>(null);
  let loading = $state(false);

  let selectedSymbol = $state("QQQ");
  let tf = $state<Timeframe>("15m");
  let showSuperTrend = $state(true);
  let showVwap = $state(true);
  let showLevels = $state(true);
  let showSignals = $state(true);
  let signalCategory = $state<SignalCategory>("all");
  let focusedSignal = $state<MarketSignal | null>(null);

  let requestSeq = 0;
  let activeController: AbortController | null = null;
  let syncedData: typeof data | null = null;

  $effect(() => {
    if (data !== syncedData) {
      syncedData = data;
      overview = data.overview;
      chart = data.chart;
      loadError = data.error;
      const first = data.overview?.watchlist?.[0];
      if (first) selectedSymbol = first;
    }
  });

  const activeTicker = $derived(
    overview?.tickers.find((item) => item.symbol === selectedSymbol) ?? overview?.tickers[0] ?? null,
  );
  const metrics = $derived(activeTicker?.metrics ?? null);

  const visibleSignals = $derived(
    (chart?.signals ?? []).filter((s) => matchesSignalCategory(s.kind, signalCategory)),
  );
  const signalList = $derived([...visibleSignals].reverse());

  const evaluatedStats = $derived(
    (activeTicker?.signalStats ?? []).filter((s) => s.evaluated > 0),
  );

  const timeframes: Array<{ id: Timeframe; label: string; days: number }> = [
    { id: "5m", label: "5m", days: 3 },
    { id: "15m", label: "15m", days: 7 },
    { id: "1h", label: "1H", days: 14 },
    { id: "1d", label: "1D", days: 120 },
  ];

  const categories: Array<{ id: SignalCategory; label: string }> = [
    { id: "all", label: "全部" },
    { id: "trend", label: "趋势" },
    { id: "entry", label: "入场" },
    { id: "anomaly", label: "异动" },
    { id: "exhaustion", label: "衰竭" },
  ];

  async function fetchChart(nextSymbol: string, nextTf: Timeframe) {
    const spec = timeframes.find((item) => item.id === nextTf) ?? timeframes[1];
    const seq = ++requestSeq;
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    loading = true;
    loadError = null;
    try {
      const res = await fetch(
        `/api/market/chart?symbol=${encodeURIComponent(nextSymbol)}&tf=${nextTf}&days=${spec.days}`,
        { signal: controller.signal },
      );
      if (seq !== requestSeq || controller.signal.aborted) return;
      if (!res.ok) {
        if (chart && (chart.symbol !== nextSymbol || chart.tf !== nextTf)) {
          chart = null;
          focusedSignal = null;
        }
        loadError = t("行情数据暂时不可用");
        return;
      }
      const nextChart = (await res.json()) as MarketChartResponse;
      if (seq !== requestSeq || controller.signal.aborted) return;
      chart = nextChart;
      focusedSignal = null;
    } catch {
      if (seq === requestSeq && !controller.signal.aborted) {
        if (chart && (chart.symbol !== nextSymbol || chart.tf !== nextTf)) {
          chart = null;
          focusedSignal = null;
        }
        loadError = t("行情数据暂时不可用");
      }
    } finally {
      if (seq === requestSeq) {
        loading = false;
      }
    }
  }

  async function refreshAll() {
    const seq = ++requestSeq;
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    loading = true;
    loadError = null;
    try {
      const [ovRes, chRes] = await Promise.all([
        fetch("/api/market/overview", { signal: controller.signal }),
        fetch(
          `/api/market/chart?symbol=${encodeURIComponent(selectedSymbol)}&tf=${tf}&days=${timeframes.find((x) => x.id === tf)?.days ?? 7}`,
          { signal: controller.signal },
        ),
      ]);
      if (seq !== requestSeq || controller.signal.aborted) return;
      if (!ovRes.ok || !chRes.ok) {
        loadError = t("行情数据暂时不可用");
        return;
      }
      const [nextOv, nextCh] = (await Promise.all([ovRes.json(), chRes.json()])) as [
        MarketOverviewResponse,
        MarketChartResponse,
      ];
      if (seq !== requestSeq || controller.signal.aborted) return;
      overview = nextOv;
      chart = nextCh;
    } catch {
      if (seq === requestSeq && !controller.signal.aborted) {
        loadError = t("行情数据暂时不可用");
      }
    } finally {
      if (seq === requestSeq) {
        loading = false;
      }
    }
  }

  function selectSymbol(sym: string) {
    if (sym === selectedSymbol) return;
    selectedSymbol = sym;
    void fetchChart(sym, tf);
  }

  function selectTimeframe(nextTf: Timeframe) {
    if (nextTf === tf) return;
    tf = nextTf;
    void fetchChart(selectedSymbol, nextTf);
  }

  function focusSignal(sig: MarketSignal) {
    showSignals = true;
    focusedSignal = sig;
  }

  function dirText(dir: number) {
    return dir === 1 ? t("多头") : dir === -1 ? t("空头") : t("震荡");
  }
</script>

<svelte:head>
  <title>{t("看盘 ·")} {site.name}</title>
  <link rel="canonical" href={site.origin + link("/market")} />
</svelte:head>

<section class="wrap market-page">
  <header class="market-head entrance">
    <div class="head-left">
      <div class="head-title-row">
        <h1>{t("看盘")}</h1>
        {#if overview && overview.watchlist.length > 0}
          <div class="pill-group" role="tablist" aria-label={t("标的选择")}>
            {#each overview.watchlist as sym}
              <button
                type="button"
                role="tab"
                aria-selected={selectedSymbol === sym}
                class:active={selectedSymbol === sym}
                onclick={() => selectSymbol(sym)}
              >{sym}</button>
            {/each}
          </div>
        {/if}
        {#if overview}
          <Badge variant="outline">
            {overview.marketOpen24x5 ? t("盘面持续监控中") : t("休市中")}
          </Badge>
        {/if}
      </div>

      {#if metrics}
        <div class="quote-row">
          <strong class="quote-price">{formatPrice(metrics.price)}</strong>
          <span class="quote-chg" class:up={metrics.m5.ret5mPct >= 0} class:down={metrics.m5.ret5mPct < 0}>
            5m {formatPct(metrics.m5.ret5mPct)}
          </span>
          {#if metrics.m5.ret15mPct !== null}
            <span class="quote-chg" class:up={metrics.m5.ret15mPct >= 0} class:down={metrics.m5.ret15mPct < 0}>
              15m {formatPct(metrics.m5.ret15mPct)}
            </span>
          {/if}
          <span class="quote-meta">
            {#if metrics.h1.superTrendDir === 1}
              <TrendingUp size={14} />
            {:else if metrics.h1.superTrendDir === -1}
              <TrendingDown size={14} />
            {:else}
              <Minus size={14} />
            {/if}
            1H {dirText(metrics.h1.superTrendDir)}
          </span>
          <span class="quote-meta">1D {t(biasTextKey(metrics.daily.bias))}</span>
          <span class="quote-meta">{t(sessionTextKey(metrics.session))}</span>
        </div>
      {/if}
    </div>

    <div class="head-right">
      {#if activeTicker?.lastPollAt}
        <span class="updated-at">{t("更新于")} {formatMarketTime(activeTicker.lastPollAt, data.locale)}</span>
      {/if}
      <Button variant="outline" size="sm" onclick={refreshAll} disabled={loading} aria-label={t("刷新")}>
        <RefreshCw size={14} class={loading ? "spin" : ""} />
        <span>{t("刷新")}</span>
      </Button>
    </div>
  </header>

  {#if loadError}
    <div class="notice-wrap">
      <Notice variant="error">
        <div class="notice-row">
          <span>{t(loadError)}</span>
          <Button variant="outline" size="sm" onclick={refreshAll}>{t("重试")}</Button>
        </div>
      </Notice>
    </div>
  {/if}

  <div class="chart-section">
    <div class="chart-toolbar">
      <div class="pill-group" role="tablist" aria-label={t("周期")}>
        {#each timeframes as item}
          <button
            type="button"
            role="tab"
            aria-selected={tf === item.id}
            class:active={tf === item.id}
            onclick={() => selectTimeframe(item.id)}
          >{item.label}</button>
        {/each}
      </div>

      <div class="toggle-group" aria-label={t("叠加指标")}>
        <button type="button" aria-pressed={showSuperTrend} onclick={() => (showSuperTrend = !showSuperTrend)}>
          {tf === "1d" ? "EMA" : "SuperTrend"}
        </button>
        {#if tf === "5m" || tf === "15m"}
          <button type="button" aria-pressed={showVwap} onclick={() => (showVwap = !showVwap)}>
            VWAP
          </button>
        {/if}
        <button type="button" aria-pressed={showLevels} onclick={() => (showLevels = !showLevels)}>
          {t("关键位")}
        </button>
        <button type="button" aria-pressed={showSignals} onclick={() => (showSignals = !showSignals)}>
          {t("信号")}
        </button>
      </div>
    </div>

    {#if chart && chart.candles.length > 0}
      <MarketChart
        candles={chart.candles}
        overlays={chart.overlays}
        levels={chart.levels}
        signals={visibleSignals}
        {tf}
        {showSuperTrend}
        {showVwap}
        {showLevels}
        {showSignals}
        {focusedSignal}
        onSelectSignal={focusSignal}
      />
    {:else if loading}
      <div class="chart-skeleton" aria-busy="true"></div>
    {:else}
      <div class="chart-empty">{t("暂无行情数据")}</div>
    {/if}

    {#if focusedSignal}
      <div class="focus-banner">
        <div class="focus-body">
          <Crosshair size={14} />
          <strong>{t(SIGNAL_META[focusedSignal.kind].label)}</strong>
          <span>{formatMarketTime(focusedSignal.ts, data.locale)}</span>
          <span>@{formatPrice(focusedSignal.price)}</span>
          <span class="focus-reason">{focusedSignal.reason}</span>
        </div>
        <button type="button" class="clear-focus" onclick={() => (focusedSignal = null)} aria-label={t("已清除聚焦")}>
          <X size={14} />
        </button>
      </div>
    {/if}
  </div>

  {#if metrics}
    <div class="layers-grid" aria-label={t("叠加指标")}>
      <article class="layer-card">
        <span class="layer-label">{t("1D 背景")}</span>
        <strong class="layer-main">{t(biasTextKey(metrics.daily.bias))}</strong>
        <dl class="layer-kv">
          <div><dt>EMA20</dt><dd>{formatPrice(metrics.daily.ema20)}</dd></div>
          <div><dt>EMA50</dt><dd>{formatPrice(metrics.daily.ema50)}</dd></div>
          <div><dt>RSI14</dt><dd>{formatPrice(metrics.daily.rsi14, 1)}</dd></div>
          <div><dt>ATR%</dt><dd>{metrics.daily.atr14Pct !== null ? `${metrics.daily.atr14Pct.toFixed(2)}%` : "—"}</dd></div>
        </dl>
      </article>
      <article class="layer-card">
        <span class="layer-label">{t("1H 趋势")}</span>
        <strong class="layer-main" class:up={metrics.h1.superTrendDir === 1} class:down={metrics.h1.superTrendDir === -1}>
          {dirText(metrics.h1.superTrendDir)}
        </strong>
        <dl class="layer-kv">
          <div><dt>ST</dt><dd>{formatPrice(metrics.h1.superTrendLine)}</dd></div>
          <div><dt>ADX14</dt><dd>{formatPrice(metrics.h1.adx14, 1)}</dd></div>
          <div><dt>RSI14</dt><dd>{formatPrice(metrics.h1.rsi14, 1)}</dd></div>
          <div><dt>EMA20</dt><dd>{formatPrice(metrics.h1.ema20)}</dd></div>
        </dl>
      </article>
      <article class="layer-card">
        <span class="layer-label">{t("15m 结构")}</span>
        <strong class="layer-main">{metrics.m15.inSqueeze ? t("挤压中") : t("常态")}</strong>
        <dl class="layer-kv">
          <div><dt>VWAP24</dt><dd>{formatPrice(metrics.m15.vwap24)}</dd></div>
          <div><dt>RSI14</dt><dd>{formatPrice(metrics.m15.rsi14, 1)}</dd></div>
          <div><dt>RVOL</dt><dd>{metrics.m15.rvol !== null ? `${metrics.m15.rvol.toFixed(2)}x` : "—"}</dd></div>
          <div><dt>ST</dt><dd>{dirText(metrics.m15.superTrendDir)}</dd></div>
        </dl>
      </article>
      <article class="layer-card">
        <span class="layer-label">{t("5m 异动")}</span>
        <strong class="layer-main" class:up={metrics.m5.ret5mPct >= 0} class:down={metrics.m5.ret5mPct < 0}>
          {formatPct(metrics.m5.ret5mPct)}
        </strong>
        <dl class="layer-kv">
          <div><dt>15m</dt><dd>{formatPct(metrics.m5.ret15mPct)}</dd></div>
          <div><dt>RVOL</dt><dd>{metrics.m5.rvol !== null ? `${metrics.m5.rvol.toFixed(2)}x` : "—"}</dd></div>
          <div><dt>ATR14</dt><dd>{formatPrice(metrics.m5.atr14, 3)}</dd></div>
          <div><dt>Spread</dt><dd>{metrics.spreadBps !== null ? `${metrics.spreadBps.toFixed(1)}bp` : "—"}</dd></div>
        </dl>
      </article>
    </div>
  {/if}

  <section class="signals-section" aria-label={t("最近信号")}>
    <div class="signals-head">
      <div>
        <h2>{t("最近信号")}</h2>
        <p class="signals-hint">{t("点击信号可在图表中定位")}</p>
      </div>
      <div class="pill-group" role="tablist" aria-label={t("信号筛选")}>
        {#each categories as cat}
          <button
            type="button"
            role="tab"
            aria-selected={signalCategory === cat.id}
            class:active={signalCategory === cat.id}
            onclick={() => (signalCategory = cat.id)}
          >{t(cat.label)}</button>
        {/each}
      </div>
    </div>

    {#if evaluatedStats.length > 0}
      <div class="stats-strip" aria-label={t("方向胜率")}>
        {#each evaluatedStats as st (st.kind)}
          <div class="stat-chip">
            <span class="stat-kind">{t(SIGNAL_META[st.kind as keyof typeof SIGNAL_META]?.label ?? st.kind)}</span>
            <span class="stat-val">n={st.evaluated}</span>
            <span class="stat-val">12h {st.wr12hPct !== null ? `${st.wr12hPct}%` : "—"}</span>
            <span class="stat-val">24h {st.wr24hPct !== null ? `${st.wr24hPct}%` : "—"}</span>
          </div>
        {/each}
      </div>
    {/if}

    {#if signalList.length > 0}
      <div class="signals-table-wrap">
        <table class="signals-table">
          <thead>
            <tr>
              <th>{t("时间")}</th>
              <th>{t("类型")}</th>
              <th>{t("时段")}</th>
              <th class="num">{t("价格")}</th>
              <th>{t("触发说明")}</th>
              <th class="num">1h</th>
              <th class="num">4h</th>
              <th class="num">12h</th>
              <th class="num">24h</th>
            </tr>
          </thead>
          <tbody>
            {#each signalList as sig (sig.id)}
              <tr
                class:focused={focusedSignal?.id === sig.id}
                tabindex="0"
                onclick={() => focusSignal(sig)}
                onkeydown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    focusSignal(sig);
                  }
                }}
              >
                <td class="mono">{formatMarketTime(sig.ts, data.locale)}</td>
                <td>
                  <span
                    class="kind-tag"
                    style:--tag-color={SIGNAL_META[sig.kind].color}
                    style:--tag-dark={SIGNAL_META[sig.kind].darkColor}
                  >{t(SIGNAL_META[sig.kind].label)}</span>
                </td>
                <td class="muted">{t(sessionTextKey(sig.session))}</td>
                <td class="num mono">{formatPrice(sig.price)}</td>
                <td class="reason-cell">{sig.reason}</td>
                <td class="num mono" class:up={sig.ret1hPct !== null && sig.ret1hPct > 0} class:down={sig.ret1hPct !== null && sig.ret1hPct < 0}>
                  {formatPct(sig.ret1hPct)}
                </td>
                <td class="num mono" class:up={sig.ret4hPct !== null && sig.ret4hPct > 0} class:down={sig.ret4hPct !== null && sig.ret4hPct < 0}>
                  {formatPct(sig.ret4hPct)}
                </td>
                <td class="num mono" class:up={sig.ret12hPct !== null && sig.ret12hPct > 0} class:down={sig.ret12hPct !== null && sig.ret12hPct < 0}>
                  {formatPct(sig.ret12hPct)}
                </td>
                <td class="num mono" class:up={sig.ret24hPct !== null && sig.ret24hPct > 0} class:down={sig.ret24hPct !== null && sig.ret24hPct < 0}>
                  {formatPct(sig.ret24hPct)}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else}
      <div class="signals-empty">{t("暂无信号记录")}</div>
    {/if}
  </section>
</section>

<style>
  .market-page {
    padding-top: 40px;
    padding-bottom: 24px;
    display: grid;
    gap: 24px;
  }
  .market-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 16px;
  }
  .head-left {
    display: grid;
    gap: 10px;
  }
  .head-title-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
  }
  .head-title-row h1 {
    font-family: var(--font-serif);
    font-size: 32px;
    font-weight: 600;
    line-height: 1.2;
    margin: 0;
  }
  .head-right {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .updated-at {
    font-size: 12px;
    color: var(--muted-foreground);
    font-variant-numeric: tabular-nums;
  }
  .quote-row {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 12px;
    font-variant-numeric: tabular-nums;
  }
  .quote-price {
    font-size: 28px;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  .quote-chg {
    font-size: 13px;
    font-weight: 500;
  }
  .quote-meta {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 13px;
    color: var(--muted-foreground);
  }
  .up { color: #16a34a; }
  :global(.dark) .up { color: #34d399; }
  .down { color: #dc2626; }
  :global(.dark) .down { color: #f87171; }
  .pill-group {
    display: inline-flex;
    flex-wrap: wrap;
    padding: 3px;
    gap: 2px;
    border-radius: 8px;
    background: var(--secondary);
    border: 1px solid var(--border);
  }
  .pill-group button {
    min-height: 32px;
    padding: 0 11px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 500;
    color: var(--muted-foreground);
    transition: background 0.15s ease, color 0.15s ease;
  }
  .pill-group button.active {
    background: var(--card);
    color: var(--foreground);
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.08);
  }
  .toggle-group {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .toggle-group button {
    min-height: 34px;
    padding: 0 11px;
    border-radius: 999px;
    font-size: 12px;
    border: 1px solid var(--border);
    color: var(--muted-foreground);
    background: var(--card);
  }
  .toggle-group button[aria-pressed="true"] {
    color: var(--foreground);
    border-color: var(--highlight);
    background: color-mix(in srgb, var(--highlight) 10%, var(--card));
  }
  .chart-section {
    display: grid;
    gap: 10px;
  }
  .chart-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .chart-skeleton {
    height: 440px;
    border-radius: 12px;
    background: linear-gradient(100deg, var(--secondary) 20%, var(--accent) 50%, var(--secondary) 80%);
    background-size: 200% 100%;
    animation: skeleton-shimmer 1.6s ease-in-out infinite;
  }
  .chart-empty {
    height: 300px;
    display: grid;
    place-items: center;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--card);
    font-size: 14px;
    color: var(--muted-foreground);
  }
  .focus-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    border-radius: 10px;
    border: 1px solid color-mix(in srgb, var(--highlight) 35%, var(--border));
    background: color-mix(in srgb, var(--highlight) 8%, var(--card));
    font-size: 12px;
  }
  .focus-body {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .focus-reason {
    color: var(--muted-foreground);
  }
  .clear-focus {
    display: inline-grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 6px;
    color: var(--muted-foreground);
  }
  .layers-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px;
  }
  .layer-card {
    padding: 14px 16px;
    border-radius: 12px;
    background: var(--card);
    border: 1px solid var(--border);
    display: grid;
    gap: 8px;
  }
  .layer-label {
    font-size: 11px;
    color: var(--muted-foreground);
    letter-spacing: 0.04em;
  }
  .layer-main {
    font-size: 18px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .layer-kv {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px 10px;
    margin: 0;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .layer-kv div {
    display: flex;
    justify-content: space-between;
    gap: 4px;
  }
  .layer-kv dt {
    color: var(--muted-foreground);
  }
  .layer-kv dd {
    margin: 0;
    font-weight: 500;
  }
  .signals-section {
    display: grid;
    gap: 12px;
  }
  .signals-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
  }
  .signals-head h2 {
    font-family: var(--font-serif);
    font-size: 22px;
    margin: 0;
  }
  .signals-hint {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--muted-foreground);
  }
  .stats-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .stat-chip {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 5px 10px;
    border-radius: 999px;
    background: var(--secondary);
    border: 1px solid var(--border);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .stat-kind {
    font-weight: 600;
  }
  .stat-val {
    color: var(--muted-foreground);
  }
  .signals-table-wrap {
    overflow-x: auto;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--card);
  }
  .signals-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    min-width: 720px;
  }
  .signals-table th,
  .signals-table td {
    padding: 9px 12px;
    border-bottom: 1px solid var(--border);
    text-align: left;
    white-space: nowrap;
  }
  .signals-table th {
    font-size: 11px;
    font-weight: 500;
    color: var(--muted-foreground);
    background: var(--muted);
  }
  .signals-table tbody tr {
    cursor: pointer;
    transition: background 0.12s ease;
  }
  .signals-table tbody tr:hover,
  .signals-table tbody tr.focused {
    background: color-mix(in srgb, var(--highlight) 8%, var(--card));
  }
  .signals-table tbody tr:last-child td {
    border-bottom: none;
  }
  .num {
    text-align: right !important;
  }
  .mono {
    font-variant-numeric: tabular-nums;
  }
  .muted {
    color: var(--muted-foreground);
  }
  .reason-cell {
    white-space: normal !important;
    min-width: 220px;
    max-width: 360px;
    color: var(--muted-foreground);
  }
  .kind-tag {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    color: var(--tag-color);
    background: color-mix(in srgb, var(--tag-color) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--tag-color) 28%, transparent);
  }
  :global(.dark) .kind-tag {
    color: var(--tag-dark);
    background: color-mix(in srgb, var(--tag-dark) 14%, transparent);
    border-color: color-mix(in srgb, var(--tag-dark) 30%, transparent);
  }
  .signals-empty {
    padding: 28px;
    text-align: center;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--card);
    font-size: 13px;
    color: var(--muted-foreground);
  }
  .notice-wrap {
    max-width: 560px;
  }
  .notice-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  :global(.spin) {
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to { transform: rotate(360deg); }
  }
  @media (max-width: 900px) {
    .layers-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @media (max-width: 639px) {
    .market-page {
      padding-top: 56px;
      gap: 16px;
    }
    .head-title-row h1 {
      font-size: 26px;
    }
    .quote-price {
      font-size: 24px;
    }
    .chart-skeleton {
      height: 330px;
    }
    .layer-card {
      padding: 12px 14px;
    }
    .layer-kv {
      grid-template-columns: 1fr;
    }
  }
</style>
