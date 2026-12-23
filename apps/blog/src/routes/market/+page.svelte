<script lang="ts">
  import { onMount } from "svelte";
  import { ui, links } from "$lib/i18n";
  import { site } from "$lib/content";
  import { Button } from "@hasbai/ui/button";
  import { useNotifications } from "@hasbai/ui/notice";
  import {
    Activity,
    Crosshair,
    Minus,
    RefreshCw,
    TrendingDown,
    TrendingUp,
    X,
  } from "@lucide/svelte";
  import MarketChart from "$lib/components/MarketChart.svelte";
  import {
    MARKET_TIMEFRAMES,
    biasTextKey,
    formatMarketTime,
    formatPct,
    formatPrice,
    getSignalMeta,
    matchesSignalCategory,
    readMarketPrefs,
    sessionTextKey,
    writeMarketPrefs,
    type MarketChartResponse,
    type MarketOverviewResponse,
    type MarketSignal,
    type SignalCategory,
    type Timeframe,
  } from "$lib/market";

  let { data } = $props();
  const t = ui();
  const link = links();
  const notifications = useNotifications();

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
  let prefsHydrated = $state(false);
  let clientTimeZone = $state<string | undefined>(undefined);
  const activeTimeZone = $derived(clientTimeZone ?? "Asia/Shanghai");

  $effect(() => {
    if (data !== syncedData) {
      syncedData = data;
      overview = data.overview;
      chart = data.chart;
      loadError = data.error;
      const watchlist = data.overview?.watchlist ?? [];
      if (!prefsHydrated) {
        if (data.initialSymbol && (watchlist.length === 0 || watchlist.includes(data.initialSymbol))) {
          selectedSymbol = data.initialSymbol;
        } else if (watchlist[0]) {
          selectedSymbol = watchlist[0];
        }
        if (data.initialTf) {
          tf = data.initialTf;
        }
      } else if (watchlist.length > 0 && !watchlist.includes(selectedSymbol)) {
        selectedSymbol = watchlist[0];
      }
    }
  });

  onMount(() => {
    try {
      clientTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
    } catch {
      clientTimeZone = undefined;
    }
    const prefs = readMarketPrefs(window.localStorage);
    showSuperTrend = prefs.showSuperTrend;
    showVwap = prefs.showVwap;
    showLevels = prefs.showLevels;
    showSignals = prefs.showSignals;
    signalCategory = prefs.signalCategory;
    tf = prefs.tf;
    const watchlist = overview?.watchlist ?? [];
    const nextSymbol =
      prefs.symbol && (watchlist.length === 0 || watchlist.includes(prefs.symbol))
        ? prefs.symbol
        : (selectedSymbol || watchlist[0] || "QQQ");
    selectedSymbol = nextSymbol;
    prefsHydrated = true;
    if (overview && (chart?.symbol !== nextSymbol || chart?.tf !== prefs.tf)) {
      void fetchChart(nextSymbol, prefs.tf);
    }
  });

  $effect(() => {
    if (!prefsHydrated || typeof window === "undefined") return;
    writeMarketPrefs(
      {
        symbol: selectedSymbol,
        tf,
        showSuperTrend,
        showVwap,
        showLevels,
        showSignals,
        signalCategory,
      },
      window.localStorage,
    );
  });

  $effect(() => {
    if (!loadError) return;
    return notifications.show(t(loadError), "error");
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

  const timeframes = MARKET_TIMEFRAMES;

  const categories: Array<{ id: SignalCategory; label: string }> = [
    { id: "all", label: "全部" },
    { id: "trend", label: "趋势" },
    { id: "entry", label: "入场" },
    { id: "exit", label: "平仓" },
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
        loadError = "行情数据暂时不可用";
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
        loadError = "行情数据暂时不可用";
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
        loadError = "行情数据暂时不可用";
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
        loadError = "行情数据暂时不可用";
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

  function statColors(kind: string) {
    const meta = getSignalMeta(kind);
    return { color: meta.color, dark: meta.darkColor, label: meta.label };
  }
</script>

<svelte:head>
  <title>{t("看盘 ·")} {site.name}</title>
  <link rel="canonical" href={site.origin + link("/market")} />
</svelte:head>

<section class="wrap market-page">
  <header class="market-head entrance">
    <div class="head-title-row">
      <h1 class="serif">{t("看盘")}</h1>
      {#if overview}
        <span class="status-pill" class:live={overview.marketOpen24x5}>
          <span class="status-dot" aria-hidden="true"></span>
          <span>{overview.marketOpen24x5 ? t("盘面持续监控中") : t("休市中")}</span>
        </span>
      {/if}
    </div>

    <div class="head-right">
      {#if activeTicker?.lastPollAt}
        <span class="updated-at">{t("更新于")} {formatMarketTime(activeTicker.lastPollAt, data.locale, activeTimeZone)}</span>
      {/if}
      <Button
        variant="outline"
        size="sm"
        class="refresh-btn"
        onclick={refreshAll}
        disabled={loading}
        aria-label={t("刷新")}
      >
        <RefreshCw class={loading ? "size-3.5 spin" : "size-3.5"} aria-hidden="true" />
        <span>{t("刷新")}</span>
      </Button>
    </div>
  </header>

  {#if overview && (overview.watchlist.length > 0 || metrics)}
    <div class="ticker-card entrance">
      <div class="ticker-left">
        {#if overview.watchlist.length > 1}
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
        {:else if overview.watchlist[0]}
          <span class="symbol-badge">{overview.watchlist[0]}</span>
        {/if}

        {#if metrics}
          <strong class="quote-price">{formatPrice(metrics.price)}</strong>
          <div class="delta-group">
            <span
              class="delta-pill"
              class:up={metrics.m5.ret5mPct >= 0}
              class:down={metrics.m5.ret5mPct < 0}
            >
              <span class="delta-label">5m</span>
              <span>{formatPct(metrics.m5.ret5mPct)}</span>
            </span>
            {#if metrics.m5.ret15mPct !== null}
              <span
                class="delta-pill"
                class:up={metrics.m5.ret15mPct >= 0}
                class:down={metrics.m5.ret15mPct < 0}
              >
                <span class="delta-label">15m</span>
                <span>{formatPct(metrics.m5.ret15mPct)}</span>
              </span>
            {/if}
          </div>
        {/if}
      </div>

      {#if metrics}
        <div class="ticker-right">
          <span
            class="context-chip"
            class:bull={metrics.h1.superTrendDir === 1}
            class:bear={metrics.h1.superTrendDir === -1}
          >
            {#if metrics.h1.superTrendDir === 1}
              <TrendingUp size={13} class="chip-icon" aria-hidden="true" />
            {:else if metrics.h1.superTrendDir === -1}
              <TrendingDown size={13} class="chip-icon" aria-hidden="true" />
            {:else}
              <Minus size={13} class="chip-icon" aria-hidden="true" />
            {/if}
            <span>1H {dirText(metrics.h1.superTrendDir)}</span>
          </span>
          <span class="context-chip">
            <span>1D {t(biasTextKey(metrics.daily.bias))}</span>
          </span>
          <span class="context-chip muted-chip">
            <span>{t(sessionTextKey(metrics.session))}</span>
          </span>
        </div>
      {/if}
    </div>
  {/if}

  <div class="chart-panel entrance">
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
        <button
          type="button"
          class="toggle-chip"
          style:--dot-light="#16a34a"
          style:--dot-dark="#34d399"
          aria-pressed={showSuperTrend}
          onclick={() => (showSuperTrend = !showSuperTrend)}
        >
          <span class="indicator-dot" aria-hidden="true"></span>
          <span>{tf === "1d" ? "EMA" : "SuperTrend"}</span>
        </button>
        {#if tf === "5m" || tf === "15m"}
          <button
            type="button"
            class="toggle-chip"
            style:--dot-light="#d97706"
            style:--dot-dark="#f59e0b"
            aria-pressed={showVwap}
            onclick={() => (showVwap = !showVwap)}
          >
            <span class="indicator-dot" aria-hidden="true"></span>
            <span>VWAP</span>
          </button>
        {/if}
        <button
          type="button"
          class="toggle-chip"
          style:--dot-light="#71717a"
          style:--dot-dark="#a1a1aa"
          aria-pressed={showLevels}
          onclick={() => (showLevels = !showLevels)}
        >
          <span class="indicator-dot" aria-hidden="true"></span>
          <span>{t("关键位")}</span>
        </button>
        <button
          type="button"
          class="toggle-chip"
          style:--dot-light="var(--highlight)"
          style:--dot-dark="var(--highlight)"
          aria-pressed={showSignals}
          onclick={() => (showSignals = !showSignals)}
        >
          <span class="indicator-dot" aria-hidden="true"></span>
          <span>{t("信号")}</span>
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
        embedded
        onSelectSignal={focusSignal}
      />
    {:else if loading}
      <div class="chart-skeleton" aria-busy="true"></div>
    {:else}
      <div class="chart-empty">
        <span class="empty-icon" aria-hidden="true">
          <Activity size={20} />
        </span>
        <p class="empty-text">{loadError ? t(loadError) : t("暂无行情数据")}</p>
        {#if loadError}
          <Button variant="outline" size="sm" onclick={refreshAll} disabled={loading}>
            <RefreshCw class={loading ? "size-3.5 spin" : "size-3.5"} aria-hidden="true" />
            <span>{t("重试")}</span>
          </Button>
        {/if}
      </div>
    {/if}

    {#if focusedSignal}
      <div class="focus-banner">
        <div class="focus-body">
          <Crosshair size={14} class="focus-icon" aria-hidden="true" />
          <span
            class="kind-tag"
            style:--tag-color={getSignalMeta(focusedSignal.kind).color}
            style:--tag-dark={getSignalMeta(focusedSignal.kind).darkColor}
          >{t(getSignalMeta(focusedSignal.kind).label)}</span>
          <span class="mono">{formatMarketTime(focusedSignal.ts, data.locale, activeTimeZone)}</span>
          <span class="mono focus-price">@{formatPrice(focusedSignal.price)}</span>
          <span class="focus-reason">{focusedSignal.reason}</span>
        </div>
        <button
          type="button"
          class="clear-focus"
          onclick={() => (focusedSignal = null)}
          aria-label={t("已清除聚焦")}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
    {/if}
  </div>

  {#if metrics}
    <div class="layers-grid" aria-label={t("叠加指标")}>
      <article class="layer-card">
        <div class="layer-head">
          <span class="layer-dot" style:--accent-dot="#7c3aed" style:--accent-dot-dark="#a78bfa" aria-hidden="true"></span>
          <span class="layer-label">{t("1D 背景")}</span>
        </div>
        <strong class="layer-main">{t(biasTextKey(metrics.daily.bias))}</strong>
        <dl class="layer-kv">
          <div><dt>EMA20</dt><dd>{formatPrice(metrics.daily.ema20)}</dd></div>
          <div><dt>EMA50</dt><dd>{formatPrice(metrics.daily.ema50)}</dd></div>
          <div><dt>RSI14</dt><dd>{formatPrice(metrics.daily.rsi14, 1)}</dd></div>
          <div><dt>ATR%</dt><dd>{metrics.daily.atr14Pct !== null ? `${metrics.daily.atr14Pct.toFixed(2)}%` : "—"}</dd></div>
        </dl>
      </article>
      <article class="layer-card">
        <div class="layer-head">
          <span class="layer-dot" style:--accent-dot="#16a34a" style:--accent-dot-dark="#34d399" aria-hidden="true"></span>
          <span class="layer-label">{t("1H 趋势")}</span>
        </div>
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
        <div class="layer-head">
          <span class="layer-dot" style:--accent-dot="#d97706" style:--accent-dot-dark="#f59e0b" aria-hidden="true"></span>
          <span class="layer-label">{t("15m 结构")}</span>
        </div>
        <strong class="layer-main">{metrics.m15.inSqueeze ? t("挤压中") : t("常态")}</strong>
        <dl class="layer-kv">
          <div><dt>VWAP24</dt><dd>{formatPrice(metrics.m15.vwap24)}</dd></div>
          <div><dt>RSI14</dt><dd>{formatPrice(metrics.m15.rsi14, 1)}</dd></div>
          <div><dt>RVOL</dt><dd>{metrics.m15.rvol !== null ? `${metrics.m15.rvol.toFixed(2)}x` : "—"}</dd></div>
          <div><dt>ST</dt><dd>{dirText(metrics.m15.superTrendDir)}</dd></div>
        </dl>
      </article>
      <article class="layer-card">
        <div class="layer-head">
          <span class="layer-dot" style:--accent-dot="#2563eb" style:--accent-dot-dark="#60a5fa" aria-hidden="true"></span>
          <span class="layer-label">{t("5m 异动")}</span>
        </div>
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
        <h2 class="serif">{t("最近信号")}</h2>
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
          {@const meta = statColors(st.kind)}
          <div class="stat-chip" style:--chip-color={meta.color} style:--chip-dark={meta.dark}>
            <span class="chip-dot" aria-hidden="true"></span>
            <span class="stat-kind">{t(meta.label)}</span>
            <span class="stat-val">n={st.evaluated}</span>
            <span class="stat-val">12h <strong>{st.wr12hPct !== null ? `${st.wr12hPct}%` : "—"}</strong></span>
            <span class="stat-val">24h <strong>{st.wr24hPct !== null ? `${st.wr24hPct}%` : "—"}</strong></span>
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
                <td class="cell-time mono">{formatMarketTime(sig.ts, data.locale, activeTimeZone)}</td>
                <td class="cell-kind">
                  <span
                    class="kind-tag"
                    style:--tag-color={getSignalMeta(sig.kind).color}
                    style:--tag-dark={getSignalMeta(sig.kind).darkColor}
                  >{t(getSignalMeta(sig.kind).label)}</span>
                </td>
                <td class="cell-session muted">{t(sessionTextKey(sig.session))}</td>
                <td class="cell-price num mono">{formatPrice(sig.price)}</td>
                <td class="cell-reason reason-cell">{sig.reason}</td>
                <td
                  class="cell-ret num mono"
                  data-label="1h"
                  class:up={sig.ret1hPct !== null && sig.ret1hPct > 0}
                  class:down={sig.ret1hPct !== null && sig.ret1hPct < 0}
                >
                  {formatPct(sig.ret1hPct)}
                </td>
                <td
                  class="cell-ret num mono"
                  data-label="4h"
                  class:up={sig.ret4hPct !== null && sig.ret4hPct > 0}
                  class:down={sig.ret4hPct !== null && sig.ret4hPct < 0}
                >
                  {formatPct(sig.ret4hPct)}
                </td>
                <td
                  class="cell-ret num mono"
                  data-label="12h"
                  class:up={sig.ret12hPct !== null && sig.ret12hPct > 0}
                  class:down={sig.ret12hPct !== null && sig.ret12hPct < 0}
                >
                  {formatPct(sig.ret12hPct)}
                </td>
                <td
                  class="cell-ret num mono"
                  data-label="24h"
                  class:up={sig.ret24hPct !== null && sig.ret24hPct > 0}
                  class:down={sig.ret24hPct !== null && sig.ret24hPct < 0}
                >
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
    padding-top: 36px;
    padding-bottom: 24px;
    display: grid;
    gap: 20px;
  }

  /* Header */
  .market-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
  }
  .head-title-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
  }
  .head-title-row h1 {
    font-size: 30px;
    font-weight: 600;
    line-height: 1.2;
    margin: 0;
  }
  .status-pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--muted-foreground);
    font-size: 12px;
    font-weight: 500;
    line-height: 1;
  }
  .status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #a1a1aa;
    flex-shrink: 0;
  }
  .status-pill.live {
    color: #15803d;
    border-color: color-mix(in srgb, #16a34a 28%, var(--border));
    background: color-mix(in srgb, #16a34a 7%, var(--card));
  }
  :global(.dark) .status-pill.live {
    color: #34d399;
    border-color: color-mix(in srgb, #34d399 28%, var(--border));
    background: color-mix(in srgb, #34d399 10%, var(--card));
  }
  .status-pill.live .status-dot {
    background: #16a34a;
    box-shadow: 0 0 0 3px color-mix(in srgb, #16a34a 20%, transparent);
  }
  :global(.dark) .status-pill.live .status-dot {
    background: #34d399;
    box-shadow: 0 0 0 3px color-mix(in srgb, #34d399 22%, transparent);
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
  :global(.refresh-btn) {
    gap: 6px;
  }

  /* Hero Ticker Card */
  .ticker-card {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 14px 20px;
    padding: 16px 20px;
    border-radius: 14px;
    background: var(--card);
    border: 1px solid var(--border);
    box-shadow: var(--paper-shadow);
  }
  .ticker-left {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px 14px;
    font-variant-numeric: tabular-nums;
  }
  .symbol-badge {
    display: inline-flex;
    align-items: center;
    padding: 4px 10px;
    border-radius: 8px;
    background: var(--secondary);
    border: 1px solid var(--border);
    font-size: 13px;
    font-weight: 650;
    letter-spacing: 0.04em;
    line-height: 1.2;
  }
  .quote-price {
    font-size: 30px;
    font-weight: 600;
    letter-spacing: -0.025em;
    line-height: 1.1;
  }
  .delta-group {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .delta-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 9px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 500;
    line-height: 1;
    background: var(--secondary);
  }
  .delta-pill .delta-label {
    opacity: 0.72;
    font-size: 11px;
  }
  .delta-pill.up {
    background: color-mix(in srgb, #16a34a 11%, transparent);
  }
  :global(.dark) .delta-pill.up {
    background: color-mix(in srgb, #34d399 13%, transparent);
  }
  .delta-pill.down {
    background: color-mix(in srgb, #dc2626 11%, transparent);
  }
  :global(.dark) .delta-pill.down {
    background: color-mix(in srgb, #f87171 14%, transparent);
  }
  .ticker-right {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .context-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 10px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--secondary);
    color: var(--foreground);
    font-size: 12px;
    font-weight: 500;
    line-height: 1;
  }
  .context-chip.muted-chip {
    color: var(--muted-foreground);
  }
  .context-chip.bull {
    color: #15803d;
    border-color: color-mix(in srgb, #16a34a 24%, var(--border));
    background: color-mix(in srgb, #16a34a 8%, transparent);
  }
  :global(.dark) .context-chip.bull {
    color: #34d399;
    border-color: color-mix(in srgb, #34d399 24%, var(--border));
    background: color-mix(in srgb, #34d399 10%, transparent);
  }
  .context-chip.bear {
    color: #b91c1c;
    border-color: color-mix(in srgb, #dc2626 24%, var(--border));
    background: color-mix(in srgb, #dc2626 8%, transparent);
  }
  :global(.dark) .context-chip.bear {
    color: #f87171;
    border-color: color-mix(in srgb, #f87171 24%, var(--border));
    background: color-mix(in srgb, #f87171 10%, transparent);
  }
  :global(.chip-icon) {
    flex-shrink: 0;
  }

  .up { color: #16a34a; }
  :global(.dark) .up { color: #34d399; }
  .down { color: #dc2626; }
  :global(.dark) .down { color: #f87171; }

  /* Controls */
  .pill-group {
    display: inline-flex;
    flex-wrap: wrap;
    padding: 3px;
    gap: 2px;
    border-radius: 9px;
    background: var(--secondary);
    border: 1px solid var(--border);
  }
  .pill-group button {
    min-height: 30px;
    padding: 0 11px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 500;
    color: var(--muted-foreground);
    transition: background 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
  }
  .pill-group button:hover {
    color: var(--foreground);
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
  .toggle-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 0 11px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 500;
    line-height: 1;
    border: 1px solid var(--border);
    color: var(--muted-foreground);
    background: transparent;
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }
  .toggle-chip:hover {
    color: var(--foreground);
  }
  .indicator-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--muted-foreground);
    opacity: 0.45;
    transition: background 0.15s ease, opacity 0.15s ease;
  }
  .toggle-chip[aria-pressed="true"] {
    color: var(--foreground);
    border-color: var(--input);
    background: var(--card);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.04);
  }
  .toggle-chip[aria-pressed="true"] .indicator-dot {
    background: var(--dot-light);
    opacity: 1;
  }
  :global(.dark) .toggle-chip[aria-pressed="true"] .indicator-dot {
    background: var(--dot-dark);
  }

  /* Unified Chart Panel */
  .chart-panel {
    border-radius: 14px;
    border: 1px solid var(--border);
    background: var(--card);
    box-shadow: var(--paper-shadow);
    overflow: hidden;
  }
  .chart-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 12px;
    padding: 10px 14px;
    border-bottom: 1px solid var(--border);
    background: color-mix(in srgb, var(--muted) 52%, var(--card));
  }
  .chart-skeleton {
    height: 460px;
    background: linear-gradient(100deg, var(--secondary) 20%, var(--accent) 50%, var(--secondary) 80%);
    background-size: 200% 100%;
    animation: skeleton-shimmer 1.6s ease-in-out infinite;
  }
  .chart-empty {
    min-height: 300px;
    padding: 36px 20px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    text-align: center;
  }
  .empty-icon {
    display: inline-grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    background: var(--secondary);
    border: 1px solid var(--border);
    color: var(--muted-foreground);
  }
  .empty-text {
    margin: 0;
    font-size: 14px;
    color: var(--muted-foreground);
  }
  .focus-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    border-top: 1px solid var(--border);
    background: color-mix(in srgb, var(--highlight) 7%, var(--card));
    font-size: 12px;
  }
  .focus-body {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  :global(.focus-icon) {
    color: var(--highlight);
    flex-shrink: 0;
  }
  .focus-price {
    font-weight: 500;
  }
  .focus-reason {
    color: var(--muted-foreground);
  }
  .clear-focus {
    display: inline-grid;
    place-items: center;
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    border-radius: 7px;
    color: var(--muted-foreground);
    transition: background 0.15s ease, color 0.15s ease;
  }
  .clear-focus:hover {
    background: var(--accent);
    color: var(--foreground);
  }

  /* 4-Layer Indicator Cards */
  .layers-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px;
  }
  .layer-card {
    padding: 16px 18px;
    border-radius: 14px;
    background: var(--card);
    border: 1px solid var(--border);
    box-shadow: var(--paper-shadow);
    display: grid;
    gap: 10px;
  }
  .layer-head {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .layer-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--accent-dot);
  }
  :global(.dark) .layer-dot {
    background: var(--accent-dot-dark);
  }
  .layer-label {
    font-size: 11px;
    font-weight: 500;
    color: var(--muted-foreground);
    letter-spacing: 0.04em;
  }
  .layer-main {
    font-size: 19px;
    font-weight: 600;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--border);
  }
  .layer-kv {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px 16px;
    margin: 0;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .layer-kv div {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
  }
  .layer-kv dt {
    color: var(--muted-foreground);
    font-size: 11px;
  }
  .layer-kv dd {
    margin: 0;
    font-weight: 500;
    text-align: right;
  }

  /* Signals Section */
  .signals-section {
    display: grid;
    gap: 12px;
    margin-top: 6px;
  }
  .signals-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
  }
  .signals-head h2 {
    font-size: 22px;
    font-weight: 600;
    margin: 0;
  }
  .signals-hint {
    margin: 3px 0 0;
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
    gap: 7px;
    padding: 5px 11px;
    border-radius: 999px;
    background: var(--card);
    border: 1px solid var(--border);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .chip-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--chip-color);
  }
  :global(.dark) .chip-dot {
    background: var(--chip-dark);
  }
  .stat-kind {
    font-weight: 600;
  }
  .stat-val {
    color: var(--muted-foreground);
  }
  .stat-val strong {
    color: var(--foreground);
    font-weight: 500;
  }
  .signals-table-wrap {
    overflow-x: auto;
    border-radius: 14px;
    border: 1px solid var(--border);
    background: var(--card);
    box-shadow: var(--paper-shadow);
  }
  .signals-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    min-width: 720px;
  }
  .signals-table th,
  .signals-table td {
    padding: 10px 13px;
    border-bottom: 1px solid var(--border);
    text-align: left;
    white-space: nowrap;
  }
  .signals-table th {
    font-size: 11px;
    font-weight: 500;
    color: var(--muted-foreground);
    background: color-mix(in srgb, var(--muted) 70%, var(--card));
  }
  .signals-table tbody tr {
    cursor: pointer;
    transition: background 0.12s ease;
  }
  .signals-table tbody tr:hover {
    background: color-mix(in srgb, var(--muted) 65%, var(--card));
  }
  .signals-table tbody tr.focused {
    background: color-mix(in srgb, var(--highlight) 8%, var(--card));
    box-shadow: inset 3px 0 0 var(--highlight);
  }
  .signals-table tbody tr:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: -2px;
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
    line-height: 1.5;
    color: var(--muted-foreground);
  }
  .kind-tag {
    display: inline-flex;
    align-items: center;
    padding: 3px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    color: var(--tag-color);
    background: color-mix(in srgb, var(--tag-color) 11%, transparent);
    border: 1px solid color-mix(in srgb, var(--tag-color) 26%, transparent);
  }
  :global(.dark) .kind-tag {
    color: var(--tag-dark);
    background: color-mix(in srgb, var(--tag-dark) 14%, transparent);
    border-color: color-mix(in srgb, var(--tag-dark) 30%, transparent);
  }
  .signals-empty {
    padding: 32px;
    text-align: center;
    border-radius: 14px;
    border: 1px solid var(--border);
    background: var(--card);
    font-size: 13px;
    color: var(--muted-foreground);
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
  @media (max-width: 780px) {
    .market-page {
      padding-top: 76px;
    }
  }
  @media (max-width: 639px) {
    .market-page {
      padding-top: 76px;
      gap: 16px;
    }
    .head-title-row h1 {
      font-size: 26px;
    }
    .ticker-card {
      padding: 14px 16px;
      gap: 12px;
    }
    .quote-price {
      font-size: 26px;
    }
    .chart-toolbar {
      padding: 10px 12px;
    }
    .chart-skeleton {
      height: 340px;
    }
    .layer-card {
      padding: 13px 14px;
      gap: 8px;
    }
    .layer-kv {
      grid-template-columns: 1fr;
      gap: 5px;
    }

    /* Responsive signal cards on mobile while keeping table DOM */
    .signals-table-wrap {
      overflow-x: visible;
    }
    .signals-table {
      display: block;
      min-width: 0;
    }
    .signals-table thead {
      display: none;
    }
    .signals-table tbody {
      display: block;
    }
    .signals-table tbody tr {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      grid-template-areas:
        "kind kind time time"
        "price price session session"
        "reason reason reason reason"
        "r1 r2 r3 r4";
      align-items: center;
      gap: 8px 6px;
      padding: 14px;
      border-bottom: 1px solid var(--border);
    }
    .signals-table tbody tr:last-child {
      border-bottom: none;
    }
    .signals-table tbody td {
      padding: 0;
      border: none;
      white-space: normal;
      text-align: left !important;
    }
    .signals-table .cell-kind {
      grid-area: kind;
    }
    .signals-table .cell-time {
      grid-area: time;
      text-align: right !important;
      font-size: 11px;
      color: var(--muted-foreground);
    }
    .signals-table .cell-price {
      grid-area: price;
      font-size: 14px;
      font-weight: 600;
    }
    .signals-table .cell-session {
      grid-area: session;
      text-align: right !important;
      font-size: 11px;
    }
    .signals-table .cell-reason {
      grid-area: reason;
      min-width: 0;
      max-width: none;
      font-size: 12px;
      line-height: 1.5;
    }
    .signals-table .cell-ret {
      padding: 6px 4px;
      border-radius: 7px;
      background: color-mix(in srgb, var(--muted) 75%, var(--card));
      text-align: center !important;
      font-size: 11px;
      font-weight: 500;
    }
    .signals-table .cell-ret::before {
      content: attr(data-label);
      display: block;
      margin-bottom: 2px;
      font-size: 10px;
      font-weight: 400;
      color: var(--muted-foreground);
    }
    .signals-table .cell-ret:nth-of-type(6) { grid-area: r1; }
    .signals-table .cell-ret:nth-of-type(7) { grid-area: r2; }
    .signals-table .cell-ret:nth-of-type(8) { grid-area: r3; }
    .signals-table .cell-ret:nth-of-type(9) { grid-area: r4; }
  }
</style>
