<script lang="ts">
  import { onMount } from "svelte";
  import { Button } from "@hasbai/ui/button";
  import { ArrowLeftRight, ChevronRight, MonitorSmartphone, Server } from "@lucide/svelte";
  import { type Api, type Node, type Report } from "../lib/types";
  let { api }: { api: Api } = $props();
  let nodes = $state<Node[]>([]),
    reports = $state<Report[]>([]),
    node = $state(""),
    loading = $state(true),
    error = $state("");
  onMount(() => {
    void init();
  });
  async function init() {
    try {
      nodes = (await api.request<{ nodes: Node[] }>("/admin/nodes")).nodes;
      await load();
    } catch (e) {
      error = (e as Error).message;
      loading = false;
    }
  }
  async function load() {
    loading = true;
    error = "";
    try {
      reports = (
        await api.request<{ reports: Report[] }>(
          `/admin/reports?limit=100${node ? "&node_id=" + node : ""}`,
        )
      ).reports;
    } catch (e) {
      error = (e as Error).message;
    } finally {
      loading = false;
    }
  }
  function payload(raw: string) {
    try {
      return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      return raw;
    }
  }
</script>

<div class="toolbar">
  <label for="report-node">节点</label><select
    id="report-node"
    class="select"
    bind:value={node}
    onchange={load}
    ><option value="">全部节点</option>{#each nodes as n}<option
        value={String(n.id)}>{n.name}</option
      >{/each}</select
  ><span class="count">最近 {reports.length} 条</span>
</div>
{#if error}<div class="empty">
    <p class="error" role="alert">{error}</p>
    <Button onclick={init}>重试</Button>
  </div>{:else if loading}<div
    class="skeleton"
    role="status"
    aria-label="正在加载报告"
  ></div>
{:else}
  <div class="panel">
    {#each reports as report}
      <details>
        <summary>
          <span class="event">
            {#if report.event === "report.traffic"}
              <ArrowLeftRight size={16} aria-hidden="true" />流量
            {:else if report.event === "node.status"}
              <Server size={16} aria-hidden="true" />节点状态
            {:else}
              <MonitorSmartphone size={16} aria-hidden="true" />设备报告
            {/if}
          </span>
          <strong class="wrap">{nodes.find((n) => n.id === report.node_id)?.name ?? "#" + report.node_id}</strong>
          <time class="muted">{new Date(report.created_at * 1000).toLocaleString("zh-CN")}</time>
          <span class="indicator"><ChevronRight size={16} aria-hidden="true" /></span>
        </summary>
        <pre class="mono">{payload(report.payload_json)}</pre>
      </details>
    {:else}
      <div class="empty"><h2>暂无报告</h2></div>
    {/each}
  </div>
{/if}

<style>
  details + details {
    border-top: 1px solid var(--row-divider);
  }
  summary {
    display: grid;
    grid-template-columns: 7em minmax(0, 1fr) auto 16px;
    align-items: center;
    gap: 4px 16px;
    padding: 12px var(--panel-padding);
    min-height: 56px;
    border-radius: var(--radius-control);
    cursor: pointer;
    list-style: none;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  summary:hover {
    background: var(--background);
  }
  details[open] summary {
    background: var(--muted);
  }
  .event,
  .indicator {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--muted-foreground);
  }
  details[open] .indicator {
    transform: rotate(90deg);
    color: var(--foreground);
  }
  time {
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
  pre {
    max-height: 300px;
    overflow: auto;
    white-space: pre-wrap;
    padding: 16px var(--panel-padding);
    font-size: 13px;
    line-height: 1.65;
  }
  @media (max-width: 640px) {
    summary {
      grid-template-columns: 6em minmax(0, 1fr) 16px;
      padding-inline: 8px;
      column-gap: 12px;
    }
    time {
      grid-column: 1 / 3;
    }
    .indicator {
      grid-area: 1 / 3 / 3;
    }
  }
</style>
