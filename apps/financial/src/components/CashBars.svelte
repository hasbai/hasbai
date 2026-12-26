<script lang="ts">
  import { money } from "$lib/finance";
  import { cashDate, type CashBar } from "$lib/cashflow";
  let { data, daily = false }: { data: CashBar[]; daily?: boolean } = $props();
  let max = $derived(
    Math.max(1, ...data.flatMap((d) => [Number(d.inflow), Number(d.outflow)])),
  );
  const height = (v: string) => (Number(v) / max) * 100;
  const tick = (ratio: number) =>
    new Intl.NumberFormat("zh-CN", {
      maximumFractionDigits: 1,
      notation: "compact",
    }).format(max * ratio);
</script>

<div class="space-y-4 tabular-nums">
  <div
    class="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground"
  >
    <span>¥</span>
    <div class="flex gap-4">
      <span class="flex items-center gap-2"
        ><span class="size-2 rounded-[2px] bg-cash-in"></span>流入</span
      >
      <span class="flex items-center gap-2"
        ><span
          class="size-2 rounded-[2px] border border-cash-out bg-cash-out/65"
        ></span>流出</span
      >
    </div>
  </div>
  <div
    class="flex h-48 gap-2 sm:h-56"
    role="img"
    aria-label="每日现金流入与流出柱状图"
  >
    <div
      class="flex w-12 shrink-0 flex-col justify-between pb-8 text-right text-xs leading-none text-muted-foreground"
      aria-hidden="true"
    >
      <span class="-translate-y-1/2">{tick(1)}</span><span>{tick(0.5)}</span
      ><span class="translate-y-1/2">0</span>
    </div>
    <div
      class="cash-plot relative grid min-w-0 flex-1 grid-rows-[1fr_2rem]"
      style:grid-template-columns={`repeat(${data.length}, minmax(0, 1fr))`}
      aria-hidden="true"
    >
      <div
        class="pointer-events-none absolute inset-x-0 top-0 bottom-8 flex flex-col justify-between"
      >
        <div class="border-t border-dashed"></div>
        <div class="border-t border-dashed"></div>
        <div class="border-t"></div>
      </div>
      {#each data as bar, i}
        <div
          class="relative row-start-1 flex min-w-0 items-end justify-center gap-[min(8%,4px)]"
        >
          <div
            class="w-[40%] max-w-6 rounded-t-[3px] bg-cash-in"
            style:height={`${height(bar.inflow)}%`}
          ></div>
          <div
            class="w-[40%] max-w-6 rounded-t-[3px] bg-cash-out/65 inset-ring inset-ring-cash-out"
            style:height={`${height(bar.outflow)}%`}
          ></div>
        </div>
        {#if i % Math.max(1, Math.ceil(data.length / 6)) === 0}
          <span
            class="cash-day row-start-2 flex items-end justify-center whitespace-nowrap text-[11px] text-muted-foreground sm:text-xs"
            style:grid-column={i + 1}>{cashDate(bar.start)}</span
          >
        {/if}
      {/each}
    </div>
  </div>
  {#if daily}<div class="overflow-x-auto">
      <table class="report-table">
        <caption class="sr-only">现金流明细</caption>
        <thead><tr><th>日期</th><th>流入</th><th>流出</th></tr></thead>
        <tbody
          >{#each data as bar}<tr
              ><td
                ><a
                  class="text-primary underline underline-offset-4"
                  href={"/transactions?" +
                    new URLSearchParams({
                      start: bar.start,
                      end: bar.end,
                      posted: "true",
                      cash: "true",
                    })}>{cashDate(bar.start)}</a
                ></td
              ><td class="money">{money(bar.inflow)}</td><td class="money"
                >{money(bar.outflow)}</td
              ></tr
            >{/each}</tbody
        >
      </table>
    </div>{/if}
</div>
