<script lang="ts">
  import { cn, type WithElementRef } from "@hasbai/ui/utils";
  import type { HTMLAttributes } from "svelte/elements";

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLSpanElement>> = $props();
</script>

<span
  bind:this={ref}
  data-slot="command-shortcut"
  class={cn(
    "text-muted-foreground group-data-selected/command-item:text-foreground ml-auto rounded-sm border px-1.5 py-0.5 text-xs tabular-nums",
    className,
  )}
  {...restProps}
>
  {@render children?.()}
</span>
