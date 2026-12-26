<script lang="ts">
  import { Dialog as DialogPrimitive } from "bits-ui";
  import XIcon from "@lucide/svelte/icons/x";
  import { Button } from "@hasbai/ui/button/index.js";
  import { cn, type WithoutChildrenOrChild } from "@hasbai/ui/utils";
  import * as Dialog from "./index.js";
  import DialogPortal from "./dialog-portal.svelte";
  import type { Snippet } from "svelte";
  import type { ComponentProps } from "svelte";

  let {
    ref = $bindable(null),
    class: className,
    portalProps,
    children,
    showCloseButton = true,
    onOpenAutoFocus = (event) => {
      if (window.matchMedia("(max-width: 639px)").matches) {
        // Opening a picker should not summon the software keyboard or pan iOS
        // to an input before the sheet has reached its final position.
        event.preventDefault();
        ref?.focus({ preventScroll: true });
      }
    },
    ...restProps
  }: WithoutChildrenOrChild<DialogPrimitive.ContentProps> & {
    portalProps?: WithoutChildrenOrChild<ComponentProps<typeof DialogPortal>>;
    children: Snippet;
    showCloseButton?: boolean;
  } = $props();
</script>

<DialogPortal {...portalProps}>
  <Dialog.Overlay />
  <div data-slot="dialog-viewport">
    <DialogPrimitive.Content
      bind:ref
      {onOpenAutoFocus}
      data-slot="dialog-content"
      class={cn(
        "bg-popover text-popover-foreground data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 ring-foreground/5 dark:ring-foreground/10 grid max-w-[calc(100%_-_2rem)] gap-6 rounded-(--radius-panel) p-6 text-sm shadow-lg dark:shadow-none ring-1 duration-150 ease-out sm:max-w-md sm:fixed sm:top-1/2 sm:left-1/2 z-50 w-full sm:-translate-x-1/2 sm:-translate-y-1/2 outline-none",
        showCloseButton && "[&>[data-slot=dialog-header]>[data-slot=dialog-title]]:pe-10",
        className,
      )}
      {...restProps}
    >
      {@render children?.()}
      {#if showCloseButton}
        <DialogPrimitive.Close data-slot="dialog-close">
          {#snippet child({ props })}
            <Button
              variant="ghost"
              class="absolute top-3 right-3 text-muted-foreground"
              size="icon-sm"
              {...props}
            >
              <XIcon />
              <span class="sr-only">关闭弹窗</span>
            </Button>
          {/snippet}
        </DialogPrimitive.Close>
      {/if}
    </DialogPrimitive.Content>
  </div>
</DialogPortal>
