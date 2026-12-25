<script lang="ts">
  import Tavern from './Tavern.svelte';
  import { createApi } from './lib/api';
  const api = createApi();
</script>

<Tavern {api} />
