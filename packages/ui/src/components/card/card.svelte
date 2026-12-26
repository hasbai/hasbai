<script lang="ts">
  import { cn, type WithElementRef } from "@hasbai/ui/utils";
  import type { HTMLAttributes } from "svelte/elements";

  let {
    ref = $bindable(null),
    class: className,
    children,
    size = "default",
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
    size?: "default" | "sm";
  } = $props();
</script>

<div
  bind:this={ref}
  data-slot="card"
  data-size={size}
  class={cn(
    "bg-card text-card-foreground ring-foreground/5 dark:ring-foreground/10 gap-(--card-spacing) overflow-hidden rounded-(--radius-panel) py-(--card-spacing) text-sm shadow-xs dark:shadow-none ring-1 [--card-spacing:--spacing(6)] has-[>img:first-child]:pt-0 data-[size=sm]:[--card-spacing:--spacing(4)] *:[img:first-child]:rounded-t-(--radius-panel) *:[img:last-child]:rounded-b-(--radius-panel) group/card flex flex-col",
    className,
  )}
  {...restProps}
>
  {@render children?.()}
</div>
