<script lang="ts">
 import { useImage } from '../local/media.svelte';
 let { imageId, name }: {imageId?:string;name:string}=$props();
 const image=useImage(() => imageId, 'avatar');
 const url=$derived(image.url);
 let failed=$state('');
</script>
<div class="avatar">{#if url&&failed!==url}<img src={url} alt={name} width="64" height="64" loading="lazy" decoding="async" onerror={()=>failed=url}/>{:else}<span aria-hidden="true">{name.slice(0,1)}</span>{/if}</div>
