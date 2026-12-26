<script lang="ts">
  import type { Snippet } from "svelte";
  import { NotebookPen } from "@lucide/svelte";
  let { title, children }: { title: string; children?: Snippet } = $props();
</script>

<div
  class="space-y-3 rounded-(--radius-panel) bg-card px-4 py-10 text-center sm:py-12"
>
  <NotebookPen
    class="mx-auto size-8 text-muted-foreground"
    aria-hidden="true"
  />
  <h2 class="font-semibold">{title}</h2>
  {@render children?.()}
</div>
