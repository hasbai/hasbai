<script lang="ts">
  let { width = '100%', height = '1em' }: { width?: string; height?: string } = $props();
</script>
<div class="skeleton max-w-full rounded-(--radius-control) bg-muted" style:width style:height aria-hidden="true"></div>
