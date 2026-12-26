<script lang="ts">
  import { Input } from "@hasbai/ui/input";
  import { Label } from "@hasbai/ui/label";
  import type { HTMLInputAttributes } from "svelte/elements";
  let {
    label,
    value = $bindable(""),
    compact = false,
    ...rest
  }: Omit<HTMLInputAttributes, "value" | "type" | "files"> & {
    label: string;
    value?: string;
    type?: "text" | "date" | "month" | "datetime-local" | "search";
    compact?: boolean;
  } = $props();
  const id = $props.id();
</script>

<div
  class={compact ? "min-w-0" : "min-w-0 space-y-2"}
  class:flex-1={compact && rest.type === "search"}
>
  <Label for={id} class={compact ? "sr-only" : ""}>{label}</Label><Input
    {id}
    bind:value
    class={[
      compact && "border-transparent bg-transparent shadow-none",
      compact && rest.type === "month" && "bg-card px-2 tabular-nums",
      compact && rest.type === "search" && "px-1",
      compact && rest.inputmode === "decimal" && "bg-muted/60 px-2 font-medium",
    ]}
    {...rest}
  />
</div>
