<script lang="ts">
  import * as Dialog from "@hasbai/ui/dialog";
  import { Button } from "@hasbai/ui/button";
  let {
    open = $bindable(false),
    title,
    busy = false,
    onconfirm,
  }: {
    open?: boolean;
    title: string;
    busy?: boolean;
    onconfirm: () => void;
  } = $props();
</script>

<Dialog.Root bind:open
  ><Dialog.Content
    class="relative ring-0 p-5 sm:max-w-sm sm:p-6"
    showCloseButton={!busy}
    onInteractOutside={(e) => {
      if (busy) e.preventDefault();
    }}
    onEscapeKeydown={(e) => {
      if (busy) e.preventDefault();
    }}
    ><Dialog.Header><Dialog.Title class="text-lg leading-relaxed [overflow-wrap:anywhere]">{title}</Dialog.Title></Dialog.Header
    ><Dialog.Footer
      ><Button variant="ghost" disabled={busy} onclick={() => (open = false)}
        >取消</Button
      ><Button variant="destructive" disabled={busy} onclick={onconfirm}
        >{busy ? "处理中…" : "确认"}</Button
      ></Dialog.Footer
    ></Dialog.Content
  ></Dialog.Root
>
