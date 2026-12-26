<script lang="ts">
  import { onMount } from 'svelte';
  import { createBrowserClient, type User } from '@hasbai/auth';
  import { Button } from '@hasbai/ui/button';
  import * as Dialog from '@hasbai/ui/dialog';
  import { Notice } from '@hasbai/ui/notice';
  import { Spinner } from '@hasbai/ui/progress';
  import { Archive, ArchiveRestore, CloudDownload, CloudUpload, FileText, FileJson, RefreshCw, Trash2, Check } from '@lucide/svelte';
  import type { Backup, BackupPage } from '../../shared/sync';
  import type { Session } from '../../shared/types';
  import { packConversation, restoreConversation } from '../local/backups';
  import type { Api } from './api';
  import { cloudRequest } from './cloud';
  import Confirm from './Confirm.svelte';

  let {api, session, revision, count, onclose, onarchive, onrestore}: {
    api: Api; session?: Session; revision?: number; count: number; onclose: () => void;
    onarchive: (entry: Session) => Promise<void>; onrestore: (entry: Session) => Promise<void>;
  } = $props();
  const client = createBrowserClient(location.origin);
  const lifetime = new AbortController();
  let user = $state<User>(), busy = $state(''), error = $state(''), done = $state('');
  let items = $state<Backup[]>([]), cursor = $state<string>(), loaded = $state(false);
  let confirm = $state(false), question = $state('');
  let action: () => Promise<void>;
  const account = $derived(user?.email || user?.name || user?.nickname || '北极小站账号');
  const date = (item: Backup) => new Date(item.uploaded).toLocaleString('zh-CN', {hour12:false});

  onMount(() => {
    void run('load', refresh);
    return () => lifetime.abort();
  });
  async function run(name: string, task: () => Promise<void>) {
    if (busy) return;
    busy = name;
    error = done = '';
    try { await task(); }
    catch (e) { error = e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e.message : '操作失败，请重试或重新登录'; }
    finally { busy = ''; confirm = false; }
  }
  function ask(title: string, task: () => Promise<void>) {
    question = title;
    action = task;
    confirm = true;
  }
  function request(path = '', init?: RequestInit) {
    return cloudRequest(client, user!.sub!, lifetime.signal, '/backups' + path, init);
  }
  async function refresh() {
    items = [];
    cursor = undefined;
    loaded = false;
    user = await client.getUser();
    if (!session && user?.sub) await more();
  }
  async function more() {
    const page: BackupPage = await (await request(cursor ? '?cursor=' + encodeURIComponent(cursor) : '')).json();
    items = [...items, ...page.items];
    cursor = page.cursor;
    loaded = true;
  }
  async function archive() {
    if (!session) return;
    const updated = await api.request<Session>('sessions/' + session.id + '/archive', 'PATCH', {revision, archived:!session.archived});
    await onarchive(updated);
  }
  async function save(format: 'txt'|'jsonl') {
    if (!session) return;
    await api.download('sessions/' + session.id + '/export' + (format === 'txt' ? '?format=txt' : ''), session.title + '.' + format);
  }
  async function upload() {
    if (!session || revision === undefined) throw Error('请重新打开对话');
    const body = await packConversation(session.id, revision);
    await request('', {method:'POST', headers:{'X-Backup-Title':encodeURIComponent(session.title.slice(0,120).replace(/[\uD800-\uDFFF]/gu, '�'))}, body});
    done = '已备份，可在对话列表的「云端备份」中恢复';
  }
  async function restore(item: Backup) {
    const data = await (await request('/' + item.id)).formData();
    lifetime.signal.throwIfAborted();
    await onrestore(await restoreConversation(data));
  }
  async function remove(item: Backup) {
    await request('/' + item.id, {method:'DELETE'});
    items = items.filter(other => other.id !== item.id);
    done = '已删除云端备份';
  }
</script>

<Dialog.Root open={true} onOpenChange={open => { if (!open && !busy) onclose(); }}>
  <Dialog.Content class="records" showCloseButton={!busy}
    onInteractOutside={event => {if (busy) event.preventDefault();}}
    onEscapeKeydown={event => {if (busy) event.preventDefault();}}>
    <Dialog.Header class="min-w-0 pr-8 [overflow-wrap:anywhere]">
      <Dialog.Title>{session ? '对话记录' : '云端备份'}</Dialog.Title>
      <Dialog.Description>{session ? session.title + ' · ' + count + ' 条消息' : '恢复会新建本机对话，保留已有记录。'}</Dialog.Description>
    </Dialog.Header>
    {#if session}
      <div class="row">
        <div><strong>{session.archived ? '已归档' : '本机对话'}</strong><p>归档后仍可查看和继续对话。</p></div>
        <Button variant="outline" disabled={!!busy} onclick={() => run('archive', archive)}>
          {#if busy === 'archive'}<Spinner/>{:else if session.archived}<ArchiveRestore size={16}/>{:else}<Archive size={16}/>{/if}
          {session.archived ? '取消归档' : '归档'}
        </Button>
      </div>
      <div class="block">
        <strong>导出到本机</strong>
        <p>TXT 只含对话正文和时间。JSONL 还包含消息状态和记忆快照。</p>
        <div class="exports">
          <Button variant="outline" disabled={!!busy} onclick={() => run('txt', () => save('txt'))}>
            {#if busy === 'txt'}<Spinner/>{:else}<FileText size={16}/>{/if}导出 TXT
          </Button>
          <Button variant="outline" disabled={!!busy} onclick={() => run('jsonl', () => save('jsonl'))}>
            {#if busy === 'jsonl'}<Spinner/>{:else}<FileJson size={16}/>{/if}导出 JSONL
          </Button>
        </div>
      </div>
      <div class="block"><strong>云端备份</strong>
        <p>手动备份当前对话、记忆、角色快照、图片和会话设置。云端加密保存，不含模型服务密钥。</p>
      </div>
    {/if}
    {#if user?.sub}
      <div class="row">
        <p>{account}</p>
        {#if session}
          <Button disabled={!!busy} onclick={() => ask('将「' + session?.title + '」备份到 ' + account + '？已有备份会保留。', upload)}><CloudUpload size={16}/>立即备份</Button>
        {:else}
          <Button variant="ghost" size="icon" disabled={!!busy} aria-label="刷新备份" onclick={() => run('load', refresh)}>
            {#if busy === 'load'}<Spinner/>{:else}<RefreshCw size={16}/>{/if}
          </Button>
        {/if}
      </div>
    {:else if busy === 'load'}<Spinner/>
    {:else}<Button variant="outline" href="#settings">前往设置登录北极小站</Button>{/if}
    {#if error}<Notice variant="error">{error}</Notice>{/if}
    {#if done}<span role="status"><Check size={16}/>{done}</span>{/if}
    {#if loaded}
      {#each items as item (item.id)}
        <div class="row entry">
          <div><strong>{item.title}</strong><p>{date(item)} · {Math.ceil(item.size/1024)} KB</p></div>
          <div class="actions">
            <Button variant="outline" disabled={!!busy} onclick={() => ask('将「' + item.title + '」的备份恢复为新的本机对话？', () => restore(item))}><CloudDownload size={16}/>恢复</Button>
            <Button variant="ghost" size="icon" aria-label={'删除备份 ' + item.title + ' ' + date(item)} disabled={!!busy} onclick={() => ask('永久删除「' + item.title + '」在 ' + date(item) + ' 的云端备份？本机对话会保留。', () => remove(item))}><Trash2 size={16}/></Button>
          </div>
        </div>
      {:else}<p>暂无云端备份。打开一条对话，在「对话记录」中选择「立即备份」。</p>{/each}
      {#if cursor}<Button variant="outline" disabled={!!busy} onclick={() => run('more', more)}>{#if busy === 'more'}<Spinner/>{/if}加载更多</Button>{/if}
    {/if}
  </Dialog.Content>
</Dialog.Root>
<Confirm bind:open={confirm} title={question} busy={!!busy} onconfirm={() => run('confirm', action)}/>
<style>
  :global(.records button[data-slot="button"]) { min-width:44px; }
  .block, .entry { border-top:1px solid var(--border); padding-top:16px; }
  .row, .exports, span { display:flex; align-items:center; gap:10px; }
  .row { justify-content:space-between; }
  .row > div, p, strong { min-width:0; overflow-wrap:anywhere; }
  .actions { flex-shrink:0; gap:4px; }
  .exports { margin-top:12px; flex-wrap:wrap; }
  strong, span { font-size:14px; }
  p { font-size:13px; color:var(--muted-foreground); line-height:1.6; }
  strong + p { margin-top:4px; }
  @media(max-width:380px){ .entry { flex-wrap:wrap; } }
</style>
