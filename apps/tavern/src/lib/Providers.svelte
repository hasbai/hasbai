<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { Button } from '@hasbai/ui/button';
  import { Input } from '@hasbai/ui/input';
  import { Notice } from '@hasbai/ui/notice';
  import * as Dialog from '@hasbai/ui/dialog';
  import { Plus, Pencil, Trash2, Server, RefreshCw } from '@lucide/svelte';
  import { providers, options, fetchModels, baseUrl, gateway, type Provider } from '../local/providers';
  import { commit } from '../local/database';
  import type { ModelOption } from '../../shared/types';
  import Confirm from './Confirm.svelte';

  let { disabled, current, onupdate }: { disabled: boolean; current: string; onupdate: (models: ModelOption[], selected?: string) => void } = $props();
  let items = $state<Provider[]>([]), draft = $state<Provider>(), removing = $state<Provider>();
  let open = $state(false), confirm = $state(false), saving = $state(false), loading = $state(false);
  let error = $state(''), manual = $state(''), selected = $state('');
  let controller: AbortController | undefined;
  onMount(() => { providers().then(value => items = value).catch(e => error = e.message); });
  onDestroy(() => controller?.abort());

  function edit(item?: Provider) {
    error = '';
    manual = '';
    draft = item ? $state.snapshot(item) : {
      id: crypto.randomUUID(), name: '', url: '', key: '', models: [], imageModel: '', extensions: false, tools: true, director: true,
    };
    loading = false;
    selected = draft.models.find(m => m.id === current)?.id ?? draft.models[0]?.id ?? '';
    open = true;
  }
  function resetEndpoint() {
    if (!draft) return;
    draft.key = '';
    draft.models = [];
    draft.extensions = false;
    selected = '';
  }
  async function discover() {
    if (!draft) return;
    const request = new AbortController();
    controller = request;
    loading = true;
    error = '';
    try {
      const models = await fetchModels(draft, AbortSignal.any([request.signal, AbortSignal.timeout(30000)]));
      if (request.signal.aborted) return;
      draft.models = models;
      if (!models.some(m => m.id === selected)) selected = models[0].id;
      manual = '';
    } catch (e) {
      if (!request.signal.aborted) error = (e as Error).message;
    } finally {
      if (controller === request) loading = false;
    }
  }
  async function save(remove = false) {
    const item = remove ? removing : draft;
    if (!item) return;
    saving = true;
    error = '';
    try {
      const value = $state.snapshot(item);
      if (!remove) {
        value.url = baseUrl(value.url);
        value.name = value.name.trim() || new URL(value.url).hostname;
        value.key = value.key.trim();
        value.imageModel = value.imageModel.trim();
        const name = manual.trim();
        if (name) {
          const model = value.models.find(m => m.name === name);
          selected = model?.id ?? 'local/' + crypto.randomUUID();
          if (!model) value.models.push({id: selected, name, contextTokens: null});
        }
        if (!value.models.length) throw Error('请获取模型列表或填写模型 ID');
      }
      await navigator.locks.request('tavern:providers', async () => {
        const next = (await providers()).filter(p => p.id !== value.id && p.id !== gateway.id);
        if (!remove) {
          if ([gateway, ...next].some(p => p.name === value.name)) throw Error('服务名称已存在，请换一个名称');
          next.push(value);
        }
        await commit(['providers', 'custom', next]);
        items = [gateway, ...next];
        onupdate(options(items), remove ? undefined : selected);
      });
      open = false;
    } catch (e) { error = (e as Error).message; }
    finally { saving = false; confirm = false; }
  }
</script>

<section class="settings-section" aria-labelledby="providers-heading">
  <div class="section-heading">
    <div><Server size={18}/><h2 id="providers-heading">模型服务</h2></div>
    <Button type="button" variant="outline" {disabled} onclick={() => edit()}><Plus size={16}/>添加服务</Button>
  </div>
  {#each items as item (item.id)}
    <div class="provider-row">
      <div class="grow"><strong>{item.name}</strong><div class="muted">{item.id === gateway.id ? '内置 · dynamic/rp · 暂不可用' : new URL(item.url).host + ' · ' + item.models.length + ' 个模型'}</div></div>
      {#if item.id !== gateway.id}
        <Button type="button" variant="ghost" size="icon" {disabled} aria-label={'编辑服务 ' + item.name} onclick={() => edit(item)}><Pencil size={16}/></Button>
        <Button type="button" variant="ghost" size="icon" {disabled} aria-label={'删除服务 ' + item.name} onclick={() => { removing = item; confirm = true; }}><Trash2 size={16}/></Button>
      {/if}
    </div>
  {/each}
  {#if error && !open}<Notice variant="error">{error}</Notice>{/if}
  <p class="muted">生成时，浏览器将对话上下文发给所选服务。</p>
</section>
<Confirm bind:open={confirm} title={'删除模型服务「' + removing?.name + '」？'} busy={saving} onconfirm={() => save(true)}/>
<Dialog.Root bind:open onOpenChange={value => { if (!value) controller?.abort(); }}>
  <Dialog.Content class="session-settings-dialog">
    <Dialog.Header><Dialog.Title>OpenAI 兼容服务</Dialog.Title></Dialog.Header>
    {#if draft}
      <form id="provider-form" class="detail-body" onsubmit={e => {e.preventDefault(); void save();}}>
        <div class="field"><label for="provider-name">服务名称</label><Input id="provider-name" bind:value={draft.name} placeholder="默认使用域名" disabled={saving || loading}/></div>
        <div class="field"><label for="provider-url">API 地址</label><Input type="url" id="provider-url" bind:value={draft.url} oninput={resetEndpoint} placeholder="https://example.com/v1" required disabled={saving || loading}/></div>
        <div class="field"><label for="provider-key">API Key</label><Input type="password" autocomplete="off" id="provider-key" bind:value={draft.key} disabled={saving || loading}/></div>
        <div class="field">
          <div class="field-heading"><label for="manual-model">模型 ID</label><Button type="button" variant="outline" disabled={saving || loading || !draft.url} onclick={discover}><RefreshCw size={16}/>{loading ? '获取中' : '获取模型'}</Button></div>
          {#if draft.models.length}
            <select aria-label="选择服务模型" disabled={saving || loading} bind:value={selected} onchange={() => manual = ''}>
              {#each draft.models as model}<option value={model.id}>{model.name}</option>{/each}
            </select>
          {/if}
          <Input id="manual-model" placeholder="或手动填写模型 ID" bind:value={manual} disabled={saving || loading}/>
        </div>
        <div class="field"><label for="image-model">生图模型 ID（可选）</label><Input id="image-model" bind:value={draft.imageModel} disabled={saving || loading}/></div>
        <div class="provider-options">
          <label><input type="checkbox" bind:checked={draft.tools}/> 启用工具调用</label>
          <label><input type="checkbox" bind:checked={draft.director}/> 生成续聊候选</label>
          <label><input type="checkbox" bind:checked={draft.extensions}/> 扩展采样参数</label>
        </div>
        <p class="muted">服务支持 Top K、Min P、重复惩罚和思考模板时，可开启扩展采样参数。</p>
        <p class="muted">密钥以明文保存在本机。保存服务后，点击「保存设置」应用到新会话。</p>
      </form>
    {/if}
    {#if error}<Notice variant="error">{error}</Notice>{/if}
    <Dialog.Footer>
      <Button type="button" variant="outline" disabled={saving} onclick={() => {controller?.abort(); open = false;}}>取消</Button>
      <Button form="provider-form" type="submit" disabled={saving || loading}>保存服务</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
<style>
  .provider-row, .provider-options, .provider-options label {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
  }
  .provider-row + .provider-row {
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }
  .provider-row .grow { overflow-wrap: anywhere; }
  .provider-row strong { font-weight: 600; }
  .provider-row .muted, form .muted { font-size: 13px; line-height: 1.6; }
  .provider-options { flex-wrap: wrap; gap: 0 20px; flex-shrink: 0; }
  .provider-options input { width: 18px; height: 18px; }
</style>
