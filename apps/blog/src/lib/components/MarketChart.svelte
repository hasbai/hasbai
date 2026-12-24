<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { ui } from "$lib/i18n";
  import {
    formatChartCrosshairTime,
    formatChartTickMark,
    formatPct,
    formatPrice,
    getSignalMeta,
    type ChartCandle,
    type ChartOverlayPoint,
    type ChartTimeValue,
    type DailyLevels,
    type MarketSignal,
    type Timeframe,
  } from "$lib/market";
  import type {
    IChartApi,
    IPriceLine,
    ISeriesApi,
    ISeriesMarkersPluginApi,
    SeriesMarker,
    Time,
  } from "lightweight-charts";

  let {
    candles,
    overlays,
    levels = null,
    signals = [],
    tf,
    showSuperTrend = true,
    showVwap = true,
    showLevels = true,
    showSignals = true,
    focusedSignal = null,
    embedded = false,
    onSelectSignal,
    onLoadHistory,
  }: {
    candles: ChartCandle[];
    overlays: {
      superTrend: ChartOverlayPoint[];
      vwap24: ChartOverlayPoint[];
      ema20: ChartOverlayPoint[];
      ema50: ChartOverlayPoint[];
    };
    levels?: DailyLevels | null;
    signals?: MarketSignal[];
    tf: Timeframe;
    showSuperTrend?: boolean;
    showVwap?: boolean;
    showLevels?: boolean;
    showSignals?: boolean;
    focusedSignal?: MarketSignal | null;
    embedded?: boolean;
    onLoadHistory?: () => void;
    onSelectSignal?: (signal: MarketSignal) => void;
  } = $props();

  const t = ui();
  let container: HTMLDivElement | undefined = $state();
  let ready = $state(false);
  let dark = $state(false);
  let hoveredCandle: ChartCandle | null = $state(null);
  let hoveredSignals: MarketSignal[] = $state([]);

  let lcModule: typeof import("lightweight-charts") | null = null;
  let chart: IChartApi | null = null;
  let candleSeries: ISeriesApi<"Candlestick"> | null = null;
  let volumeSeries: ISeriesApi<"Histogram"> | null = null;
  let stSeries: ISeriesApi<"Line"> | null = null;
  let vwapSeries: ISeriesApi<"Line"> | null = null;
  let ema20Series: ISeriesApi<"Line"> | null = null;
  let ema50Series: ISeriesApi<"Line"> | null = null;
  let markersPlugin: ISeriesMarkersPluginApi<Time> | null = null;
  let priceLines: IPriceLine[] = [];
  let previousCandles: ChartCandle[] = [];

  const activeCandle = $derived(hoveredCandle ?? candles[candles.length - 1] ?? null);
  const candleChangePct = $derived(
    activeCandle && activeCandle.open > 0
      ? ((activeCandle.close - activeCandle.open) / activeCandle.open) * 100
      : null,
  );

  function palette(isDark: boolean) {
    return isDark
      ? {
          bg: "#242426",
          text: "#a9a9ad",
          grid: "#303033",
          border: "#3a3a3c",
          up: "#22c55e",
          down: "#ef4444",
          volUp: "rgba(34, 197, 94, 0.28)",
          volDown: "rgba(239, 68, 68, 0.28)",
          vwap: "#f59e0b",
          ema20: "#60a5fa",
          ema50: "#a78bfa",
          level: "#71717a",
        }
      : {
          bg: "#ffffff",
          text: "#666666",
          grid: "#f1f1ef",
          border: "#e8e8e8",
          up: "#16a34a",
          down: "#dc2626",
          volUp: "rgba(22, 163, 74, 0.22)",
          volDown: "rgba(220, 38, 38, 0.22)",
          vwap: "#d97706",
          ema20: "#2563eb",
          ema50: "#7c3aed",
          level: "#a1a1aa",
        };
  }

  function applyThemeOptions() {
    if (!chart || !candleSeries) return;
    const p = palette(dark);
    chart.applyOptions({
      layout: {
        background: { color: p.bg },
        textColor: p.text,
      },
      grid: {
        vertLines: { color: p.grid },
        horzLines: { color: p.grid },
      },
      rightPriceScale: { borderColor: p.border },
      timeScale: { borderColor: p.border, timeVisible: tf !== "1d", secondsVisible: false },
    });
    candleSeries.applyOptions({
      upColor: p.up,
      downColor: p.down,
      borderUpColor: p.up,
      borderDownColor: p.down,
      wickUpColor: p.up,
      wickDownColor: p.down,
    });
    vwapSeries?.applyOptions({ color: p.vwap });
    ema20Series?.applyOptions({ color: p.ema20 });
    ema50Series?.applyOptions({ color: p.ema50 });
  }

  function clearPriceLines() {
    if (!candleSeries) return;
    for (const line of priceLines) {
      candleSeries.removePriceLine(line);
    }
    priceLines = [];
  }

  function timeToNum(val: Time | number | string): string {
    return typeof val === "object" ? `${val.year}-${String(val.month).padStart(2, "0")}-${String(val.day).padStart(2, "0")}` : String(val);
  }

  function updateData() {
    if (!chart || !lcModule || !candleSeries || !volumeSeries || !stSeries || !vwapSeries || !ema20Series || !ema50Series) return;
    const p = palette(dark);

    const scale = chart.timeScale();
    const range = scale.getVisibleLogicalRange();
    candleSeries.setData(
      candles.map((c) => ({
        time: c.time as Time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );

    volumeSeries.setData(
      candles.map((c) => ({
        time: c.time as Time,
        value: c.volume,
        color: c.close >= c.open ? p.volUp : p.volDown,
      })),
    );

    if (showSuperTrend && overlays.superTrend.length > 0) {
      stSeries.setData(
        overlays.superTrend.map((pt) => ({
          time: pt.time as Time,
          value: pt.value,
          color: pt.dir === -1 ? p.down : p.up,
        })),
      );
      stSeries.applyOptions({ visible: true });
    } else {
      stSeries.setData([]);
      stSeries.applyOptions({ visible: false });
    }

    if (showVwap && overlays.vwap24.length > 0) {
      vwapSeries.setData(
        overlays.vwap24.map((pt) => ({
          time: pt.time as Time,
          value: pt.value,
        })),
      );
      vwapSeries.applyOptions({ visible: true });
    } else {
      vwapSeries.setData([]);
      vwapSeries.applyOptions({ visible: false });
    }

    if (showSuperTrend && overlays.ema20.length > 0) {
      ema20Series.setData(overlays.ema20.map((pt) => ({ time: pt.time as Time, value: pt.value })));
      ema20Series.applyOptions({ visible: true });
    } else {
      ema20Series.setData([]);
      ema20Series.applyOptions({ visible: false });
    }

    if (showSuperTrend && overlays.ema50.length > 0) {
      ema50Series.setData(overlays.ema50.map((pt) => ({ time: pt.time as Time, value: pt.value })));
      ema50Series.applyOptions({ visible: true });
    } else {
      ema50Series.setData([]);
      ema50Series.applyOptions({ visible: false });
    }

    clearPriceLines();
    if (showLevels && levels) {
      const entries: Array<[string, number | null, string]> = [
        ["昨高", levels.prevHigh, p.level],
        ["昨低", levels.prevLow, p.level],
        ["日线EMA20", levels.dailyEma20, p.ema20],
        ["日线EMA50", levels.dailyEma50, p.ema50],
      ];
      for (const [title, price, color] of entries) {
        if (price !== null && Number.isFinite(price)) {
          priceLines.push(
            candleSeries.createPriceLine({
              price,
              color,
              lineWidth: 1,
              lineStyle: lcModule.LineStyle.Dashed,
              axisLabelVisible: true,
              title,
            }),
          );
        }
      }
    }

    if (markersPlugin) {
      const sortedMarkers: SeriesMarker<Time>[] = showSignals
        ? [...signals]
            .sort((a, b) => {
              if (a.barTime === b.barTime) return a.id - b.id;
              return typeof a.barTime === "number" && typeof b.barTime === "number"
                ? a.barTime - b.barTime
                : String(a.barTime).localeCompare(String(b.barTime));
            })
            .map((sig) => {
              const meta = getSignalMeta(sig.kind);
              const isFocused = focusedSignal?.id === sig.id;
              return {
                time: sig.barTime as Time,
                position: meta.position,
                shape: meta.shape,
                color: dark ? meta.darkColor : meta.color,
                size: isFocused ? 2 : 1,
                text: isFocused ? `${t(meta.short)} ${formatPrice(sig.price)}` : t(meta.short),
              };
            })
        : [];
      markersPlugin.setMarkers(sortedMarkers);
    }

    if (!previousCandles.length || previousCandles[previousCandles.length - 1].time < candles[0].time) {
      if (candles.length <= 120) scale.fitContent();
      else scale.setVisibleLogicalRange({ from: candles.length - 120, to: candles.length + 3 });
    } else if (range && previousCandles !== candles) {
      // A prepend shifts logical indices. Follow appended bars only at the live edge.
      const prepended = candles.findIndex((c) => c.time === previousCandles[0].time);
      const offset = range.to >= previousCandles.length - 1
        ? candles.length - previousCandles.length
        : Math.max(0, prepended);
      scale.setVisibleLogicalRange({ from: range.from + offset, to: range.to + offset });
    }
    previousCandles = candles;
  }

  function focusOnSignal(sig: MarketSignal) {
    if (!chart || candles.length === 0) return;
    const idx = candles.findIndex((c) => String(c.time) === String(sig.barTime));
    if (idx < 0) return;
    const radius = 24;
    const fromIdx = Math.max(0, idx - radius);
    const toIdx = Math.min(candles.length - 1, idx + radius);
    chart.timeScale().setVisibleRange({
      from: candles[fromIdx].time as Time,
      to: candles[toIdx].time as Time,
    });
  }

  $effect(() => {
    void candles;
    void overlays;
    void levels;
    void signals;
    void tf;
    void showSuperTrend;
    void showVwap;
    void showLevels;
    void showSignals;
    void focusedSignal;
    void dark;
    if (ready) {
      applyThemeOptions();
      updateData();
    }
  });

  $effect(() => {
    const sig = focusedSignal;
    if (ready && sig) {
      untrack(() => focusOnSignal(sig));
    }
  });

  onMount(() => {
    let disposed = false;
    let resizeObserver: ResizeObserver | undefined;
    let themeObserver: MutationObserver | undefined;

    dark = document.documentElement.classList.contains("dark");

    (async () => {
      const lc = await import("lightweight-charts");
      if (disposed || !container) return;
      lcModule = lc;
      const p = palette(dark);

      chart = lc.createChart(container, {
        width: container.clientWidth || 800,
        height: container.clientHeight || 420,
        layout: {
          background: { color: p.bg },
          textColor: p.text,
          fontFamily: '"Instrument Sans", "Inter", "PingFang SC", "Microsoft YaHei", sans-serif',
          fontSize: 11,
          attributionLogo: false,
        },
        grid: {
          vertLines: { color: p.grid },
          horzLines: { color: p.grid },
        },
        crosshair: {
          mode: lc.CrosshairMode.Normal,
        },
        localization: {
          timeFormatter: (time: Time) => formatChartCrosshairTime(time as ChartTimeValue),
        },
        rightPriceScale: {
          borderColor: p.border,
          scaleMargins: { top: 0.1, bottom: 0.22 },
        },
        timeScale: {
          borderColor: p.border,
          timeVisible: tf !== "1d",
          secondsVisible: false,
          rightOffset: 4,
          fixLeftEdge: true,
          tickMarkFormatter: (time: Time, tickMarkType: number) =>
            formatChartTickMark(time as ChartTimeValue, tickMarkType),
        },
        kineticScroll: { touch: false, mouse: false },
      });

      candleSeries = chart.addSeries(lc.CandlestickSeries, {
        upColor: p.up,
        downColor: p.down,
        borderUpColor: p.up,
        borderDownColor: p.down,
        wickUpColor: p.up,
        wickDownColor: p.down,
      });

      volumeSeries = chart.addSeries(lc.HistogramSeries, {
        priceFormat: { type: "volume" },
        priceScaleId: "",
        lastValueVisible: false,
        priceLineVisible: false,
      });
      volumeSeries.priceScale().applyOptions({
        scaleMargins: { top: 0.82, bottom: 0 },
      });

      stSeries = chart.addSeries(lc.LineSeries, {
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });

      vwapSeries = chart.addSeries(lc.LineSeries, {
        color: p.vwap,
        lineWidth: 1,
        lineStyle: lc.LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });

      ema20Series = chart.addSeries(lc.LineSeries, {
        color: p.ema20,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });

      ema50Series = chart.addSeries(lc.LineSeries, {
        color: p.ema50,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });

      markersPlugin = lc.createSeriesMarkers(candleSeries, []);

      chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (range && range.from <= 16) untrack(() => onLoadHistory?.());
      });

      chart.subscribeCrosshairMove((param) => {
        if (!param.time) {
          hoveredCandle = null;
          hoveredSignals = [];
          return;
        }
        const key = timeToNum(param.time);
        hoveredCandle = candles.find((c) => String(c.time) === key) ?? null;
        hoveredSignals = signals.filter((s) => String(s.barTime) === key);
      });

      chart.subscribeClick((param) => {
        if (!param.time || !onSelectSignal) return;
        const key = timeToNum(param.time);
        const hit = signals.find((s) => String(s.barTime) === key);
        if (hit) onSelectSignal(hit);
      });

      resizeObserver = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        if (rect && rect.width > 0 && rect.height > 0 && chart) {
          chart.applyOptions({ width: Math.floor(rect.width), height: Math.floor(rect.height) });
        }
      });
      resizeObserver.observe(container);

      themeObserver = new MutationObserver(() => {
        dark = document.documentElement.classList.contains("dark");
      });
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

      ready = true;
    })();

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      clearPriceLines();
      chart?.remove();
      chart = null;
      candleSeries = null;
      volumeSeries = null;
      stSeries = null;
      vwapSeries = null;
      ema20Series = null;
      ema50Series = null;
      markersPlugin = null;
    };
  });
</script>

<div class="chart-shell" class:embedded>
  {#if activeCandle}
    <div class="chart-legend" aria-live="off">
      <span class="ohlc-group">
        <span>O <strong>{formatPrice(activeCandle.open)}</strong></span>
        <span>H <strong>{formatPrice(activeCandle.high)}</strong></span>
        <span>L <strong>{formatPrice(activeCandle.low)}</strong></span>
        <span>C <strong class:up={candleChangePct !== null && candleChangePct >= 0} class:down={candleChangePct !== null && candleChangePct < 0}>{formatPrice(activeCandle.close)}</strong></span>
        {#if candleChangePct !== null}
          <span class="chg" class:up={candleChangePct >= 0} class:down={candleChangePct < 0}>{formatPct(candleChangePct)}</span>
        {/if}
        <span class="vol">V {activeCandle.volume.toLocaleString()}</span>
      </span>
      {#if hoveredSignals.length > 0}
        <span class="hover-sigs">
          {#each hoveredSignals as sig (sig.id)}
            <span class="sig-pill" style:--sig-color={dark ? getSignalMeta(sig.kind).darkColor : getSignalMeta(sig.kind).color}>
              {t(getSignalMeta(sig.kind).label)}
            </span>
          {/each}
        </span>
      {/if}
    </div>
  {/if}
  <div class="chart-canvas" bind:this={container} data-chart-ready={ready ? "true" : "false"}>
    {#if !ready}
      <div class="chart-loading">{t("图表加载中…")}</div>
    {/if}
  </div>
</div>

<style>
  .chart-shell {
    position: relative;
    width: 100%;
    height: 460px;
    border-radius: 12px;
    overflow: hidden;
    background: var(--card);
    border: 1px solid var(--border);
  }
  .chart-shell.embedded {
    border: none;
    border-radius: 0;
  }
  .chart-canvas {
    width: 100%;
    height: 100%;
  }
  .chart-loading {
    display: grid;
    place-items: center;
    height: 100%;
    font-size: 13px;
    color: var(--muted-foreground);
  }
  .chart-legend {
    position: absolute;
    z-index: 5;
    top: 10px;
    left: 12px;
    right: 68px;
    pointer-events: none;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: var(--muted-foreground);
  }
  .ohlc-group {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 4px 10px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--card) 86%, transparent);
    backdrop-filter: blur(8px);
    border: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
  }
  .ohlc-group strong {
    color: var(--foreground);
    font-weight: 500;
  }
  .ohlc-group .up {
    color: #16a34a;
  }
  :global(.dark) .ohlc-group .up {
    color: #34d399;
  }
  .ohlc-group .down {
    color: #dc2626;
  }
  :global(.dark) .ohlc-group .down {
    color: #f87171;
  }
  .hover-sigs {
    display: inline-flex;
    gap: 4px;
  }
  .sig-pill {
    padding: 2px 6px;
    border-radius: 999px;
    font-size: 10px;
    font-weight: 600;
    color: var(--sig-color);
    background: color-mix(in srgb, var(--sig-color) 14%, var(--card));
    border: 1px solid color-mix(in srgb, var(--sig-color) 35%, transparent);
  }
  @media (max-width: 639px) {
    .chart-shell {
      height: 340px;
    }
    .chart-legend {
      top: 6px;
      left: 6px;
      right: 54px;
      font-size: 10px;
    }
    .vol {
      display: none;
    }
  }
</style>
