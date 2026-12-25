import { AI_ORIGIN } from '@hasbai/ai';
import { DEFAULT_SETTINGS, type ModelOption } from '../../shared/types';
import { contextLimit, explicitContextLimit, SummaryRetry } from '../../shared/context';
import { boundedBody } from '../../shared/http';
import { commit, read } from './database';

export type Model = { id: string; name: string; contextTokens: number | null };
export type Provider = {
  id: string;
  name: string;
  url: string;
  key: string;
  models: Model[];
  imageModel: string;
  extensions: boolean;
  tools: boolean;
  director: boolean;
};
export const gateway: Provider = {
  id: 'cloudflare', name: 'Cloudflare AI Gateway', url: AI_ORIGIN + '/v1', key: '',
  models: [{id: DEFAULT_SETTINGS.modelId, name: 'dynamic/rp', contextTokens: null}],
  imageModel: '', extensions: true, tools: true, director: true,
};
export async function providers() {
  const custom = await read<Provider[]>('providers', 'custom') ?? [];
  for (const provider of custom) provider.extensions ??= new URL(provider.url).hostname !== 'api.openai.com';
  return [gateway, ...custom];
}
export function options(items: Provider[]): ModelOption[] {
  return items.flatMap(provider => provider.models.map(model => ({
    ...model, provider: provider.name, available: true,
    parameters: { topK: provider.extensions, penalties: true, thinking: true, topKMax: 1000 },
  })));
}
export class ContextOverflow extends SummaryRetry {
  constructor(limit: number) {
    super(limit);
    this.message = '请求超过模型上下文容量';
  }
}

async function cachedLimit(id: string) {
  const entry = await read<{tokens: number; expires: number}>('preferences', 'limit:' + id);
  return entry && entry.expires > Date.now() ? entry.tokens : undefined;
}

export async function recordLimit(model: Model, tokens: number) {
  await navigator.locks.request('tavern:limit:' + model.id, async () => {
    const cached = await cachedLimit(model.id);
    model.contextTokens = Math.min(model.contextTokens ?? tokens, cached ?? tokens, tokens);
    if (cached === model.contextTokens) return;
    await commit(['preferences', 'limit:' + model.id, {tokens: model.contextTokens, expires: Date.now() + 3600000}]);
  });
}

export async function connection(id: string) {
  for (const provider of await providers()) {
    const model = provider.models.find(m => m.id === id);
    if (model) {
      const limit = await cachedLimit(id);
      const contextTokens = limit ? Math.min(limit, model.contextTokens ?? limit) : model.contextTokens;
      return {provider, model: {...model, contextTokens}};
    }
  }
  throw Error('此模型已移除，请在会话设置中重新选择模型');
}
export function baseUrl(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw Error('请填写完整的 API 地址'); }
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw Error('远程 API 地址需使用 HTTPS');
  if (url.username || url.password || url.search || url.hash) throw Error('API 地址中不能包含凭据、查询参数或锚点');
  return url.href.replace(/\/+$/, '');
}
export async function call(provider: Provider, path: 'models'|'chat/completions'|'images/generations', signal: AbortSignal, body?: unknown) {
  const headers = new Headers({Accept: 'application/json, text/event-stream'});
  if (provider.key) headers.set('Authorization', 'Bearer ' + provider.key.trim());
  if (body) headers.set('Content-Type', 'application/json');
  const url = baseUrl(provider.url) + '/' + path;
  const unavailable = '内置 RP 暂不可用，请添加模型服务后在会话设置中切换模型';
  let response: Response;
  try {
    response = await fetch(url, {method: body ? 'POST' : 'GET', headers, signal, credentials: 'omit',
      cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', body: body ? JSON.stringify(body) : undefined});
  } catch {
    signal.throwIfAborted();
    if (provider === gateway) throw Error(unavailable);
    throw Error('无法连接模型服务，请检查网络、API 地址和跨域设置');
  }
  if (!response.ok) {
    if (path === 'chat/completions' && [400, 413, 422].includes(response.status)) {
      const bytes = await boundedBody(response, 65536).catch(() => undefined);
      signal.throwIfAborted();
      if (bytes) {
        const text = new TextDecoder().decode(bytes);
        let limit: number | undefined;
        try { limit = contextLimit(JSON.parse(text)); } catch { limit = explicitContextLimit(text); }
        if (limit) throw new ContextOverflow(limit);
      }
    }
    await response.body?.cancel();
    if (provider === gateway) throw Error(unavailable);
    if ([401,403].includes(response.status)) throw Error('模型服务拒绝访问，请检查 API Key');
    throw Error('模型服务请求失败 (HTTP ' + response.status + ')');
  }
  return response;
}

export async function fetchModels(provider: Provider, signal: AbortSignal) {
  const response = await call(provider, 'models', signal);
  const {data} = await response.json() as {data?: unknown};
  if (!Array.isArray(data)) throw Error('模型列表格式无效，请手动填写模型 ID');
  const models = new Map<string, Model>();
  for (const item of data) {
    const name = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!name || /image|embed|whisper|tts|rerank|moderation|video/i.test(name)) continue;
    const capacity = item.context_tokens ?? item.context_length ?? item.max_model_len;
    const id = provider.models.find(m => m.name === name)?.id ?? 'local/' + crypto.randomUUID();
    models.set(name, {id, name, contextTokens: Number.isSafeInteger(capacity) && capacity >= 1024 ? capacity : null});
  }
  if (!models.size) throw Error('没有发现对话模型，请手动填写模型 ID');
  return [...models.values()];
}
