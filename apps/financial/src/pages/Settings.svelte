<script lang="ts">
  import { ChevronRight, ListTree } from "@lucide/svelte";
</script>

<div class="page">
  <div class="page-heading"><h1>设置</h1></div>
  <a
    href="/accounts"
    class="finance-card flex min-h-16 items-center gap-3 px-4 py-3 transition-colors hover:bg-accent sm:px-5"
  >
    <ListTree class="size-5 text-muted-foreground" aria-hidden="true" />
    <span class="flex-1 font-medium">科目</span>
    <ChevronRight class="size-4 text-muted-foreground" aria-hidden="true" />
  </a>
</div>
