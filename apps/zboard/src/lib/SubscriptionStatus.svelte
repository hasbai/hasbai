<script lang="ts">
  import { CircleAlert, CircleCheck, Clock3 } from "@lucide/svelte";
  import type { status } from "./types";

  let { value }: { value: ReturnType<typeof status> } = $props();
</script>

<span class="state" class:enabled={value === "使用中"}>
  {#if value === "使用中"}
    <CircleCheck size={16} aria-hidden="true" />
  {:else if value === "待启用"}
    <Clock3 size={16} aria-hidden="true" />
  {:else}
    <CircleAlert size={16} class="text-destructive" aria-hidden="true" />
  {/if}
  {value}
</span>
