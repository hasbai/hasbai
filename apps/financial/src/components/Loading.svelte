<script lang="ts">
  import { Skeleton } from "@hasbai/ui/progress";
</script>

<div
  role="status"
  class="grid w-full max-w-full content-center gap-3 rounded-(--radius-panel) bg-card p-5 text-sm text-muted-foreground"
>
  正在加载…
  <Skeleton width="44%" height="1.5rem" />
  <Skeleton height="0.75rem" />
</div>
