<script lang="ts">
  import { Command as CommandPrimitive } from "bits-ui";
  import * as InputGroup from "@hasbai/ui/input-group/index.js";
  import { SearchIcon } from "@lucide/svelte";
  import { cn } from "@hasbai/ui/utils";

  let {
    ref = $bindable(null),
    class: className,
    value = $bindable(""),
    ...restProps
  }: CommandPrimitive.InputProps = $props();
</script>

<div data-slot="command-input-wrapper" class="p-0">
  <InputGroup.Root class="h-11 gap-2 bg-muted border-transparent">
    <CommandPrimitive.Input
      {value}
      data-slot="command-input"
      class={cn(
        "w-full text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...restProps}
    >
      {#snippet child({ props })}
        <InputGroup.Input {...props} bind:value bind:ref />
      {/snippet}
    </CommandPrimitive.Input>
    <InputGroup.Addon>
      <SearchIcon class="size-4 shrink-0 opacity-50" />
    </InputGroup.Addon>
  </InputGroup.Root>
</div>
