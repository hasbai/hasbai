<script lang="ts">
  import { onMount } from 'svelte';
  import { createBrowserClient, type User, type Auth0Client } from '@hasbai/auth';
  import { Button } from '@hasbai/ui/button';
  import { Notice } from '@hasbai/ui/notice';
  import { Spinner } from '@hasbai/ui/progress';
  import { Cloud, CloudUpload, CloudDownload, RefreshCw, Check } from '@lucide/svelte';
  import type { CloudVersion } from '../../shared/sync';
  import { localVersion, packConfiguration, restoreConfiguration } from '../local/sync';
  import Confirm from './Confirm.svelte';

  let {disabled}: {disabled: boolean} = $props();
  let client: Auth0Client;
  let user = $state<User>();
  let cloud = $state<CloudVersion | null>();
  let busy = $state(''), error = $state(''), done = $state('');
  let confirm = $state(false), direction = $state<'upload' | 'restore'>('upload');
  let expected: Awaited<ReturnType<typeof localVersion>>;
  const lifetime = new AbortController();

  onMount(() => {
    void run('refresh', refresh);
    return () => lifetime.abort();
  });

  async function run(action: string, task: () => Promise<void>) {
    if (busy) return;
    busy = action;
    error = done = '';
    try { await task(); }
    catch (e) {
      error = e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e.message : '云同步失败，请检查网络或重新登录';
    } finally { busy = ''; confirm = false; }
  }

  async function request(version?: CloudVersion | null, body?: FormData) {
    const headers = new Headers({'X-Sync-Account': encodeURIComponent(user!.sub!),
      Authorization: 'Bearer ' + await client.getTokenSilently()});
    if (version) headers.set('If-Match', version.etag);
    else if (body) headers.set('If-None-Match', '*');
    const response = await fetch('/api/sync', {method: body ? 'PUT' : 'GET', headers, body,
      cache: 'no-store', redirect: 'error', credentials: 'omit', signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(120000)])});
    if (!response.ok) {
      if ([409,412].includes(response.status)) cloud = undefined;
      if (response.status === 413) throw Error('同步文件超过 96 MB');
      const result = await response.json().catch(() => null) as {message?: string} | null;
      throw Error(result?.message || '云同步暂时不可用，请稍后重试');
    }
    return response;
  }

  async function refresh() {
    client ??= createBrowserClient(location.origin);
    if (location.pathname === '/auth/callback') {
      try { await client.handleRedirectCallback(); }
      catch { throw Error('登录未完成，请重新登录'); }
      finally { history.replaceState({}, '', '/#settings'); }
    }
    user = await client.getUser();
    cloud = undefined;
    if (user?.sub) cloud = await (await request()).json();
  }

  async function choose(action: 'upload' | 'restore') {
    direction = action;
    try { expected = await localVersion(); confirm = true; }
    catch { error = '无法读取本机配置'; }
  }

  async function sync() {
    if (direction === 'upload') {
      const form = await packConfiguration();
      cloud = await (await request(cloud, form)).json();
      done = '已上传';
    } else if (cloud) {
      const form = await (await request(cloud)).formData();
      lifetime.signal.throwIfAborted();
      await restoreConfiguration(form, expected);
      location.reload();
    }
  }
</script>

<section class="settings-section" aria-labelledby="sync-heading">
  <div class="section-heading">
    <div><Cloud size={18}/><h2 id="sync-heading">云同步</h2></div>
    {#if user?.sub}
      <Button type="button" variant="ghost" disabled={disabled || !!busy} onclick={() => run('logout', () => client.logout({logoutParams:{returnTo:location.origin}}))}>
        {#if busy === 'logout'}<Spinner/>{/if}退出登录
      </Button>
    {:else}
      <Button type="button" variant="outline" disabled={disabled || !!busy} onclick={() => run('login', () => client.loginWithRedirect())}>
        {#if busy}<Spinner/>{/if}登录北极小站
      </Button>
    {/if}
  </div>
  <p class="muted">手动同步角色卡、世界书、模型服务（含 API Key）、提示词和设置。云端加密保存，对话不同步。</p>
  {#if user?.sub}
    <div class="account">{user.email || user.name || user.nickname || '北极小站账号'}
      <p class="muted">{cloud ? '云端更新于 ' + new Date(cloud.uploaded).toLocaleString('zh-CN') : cloud === null ? '尚未上传配置' : '未获取云端版本'}</p>
    </div>
    <div class="actions">
      <Button type="button" disabled={disabled || !!busy || cloud === undefined} onclick={() => choose('upload')}>
        <CloudUpload size={16}/>上传到云端
      </Button>
      <Button type="button" variant="outline" disabled={disabled || !!busy || !cloud} onclick={() => choose('restore')}><CloudDownload size={16}/>恢复到本机</Button>
      <Button type="button" variant="ghost" size="icon" aria-label="刷新云端版本" disabled={disabled || !!busy} onclick={() => run('refresh', refresh)}>
        {#if busy === 'refresh'}<Spinner/>{:else}<RefreshCw size={16}/>{/if}
      </Button>
    </div>
    {#if done}<span role="status"><Check size={16}/>{done}</span>{/if}
    <p class="muted">退出登录后，本机仍保留配置和密钥。</p>
  {/if}
  {#if error}<Notice variant="error">{error}</Notice>{/if}
</section>
<Confirm bind:open={confirm} title={direction === 'restore'
  ? '用云端配置替换本机全部角色卡、世界书、模型服务和设置？未保存的修改会丢失，本机对话会保留。'
  : '将本机已保存的配置和 API Key 上传到当前账号' + (cloud ? '，覆盖已有的云端配置？' : '？')}
  busy={!!busy} onconfirm={() => run(direction, sync)}/>
<style>
  .account { font-size: 14px; overflow-wrap: anywhere; }
  span[role="status"] { display:flex; align-items:center; gap:6px; font-size:14px; }
  .account p { margin-top: 4px; }
</style>
