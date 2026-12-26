import { HttpError, json } from './http';
import { MAX_SYNC_BYTES } from '../shared/sync';

const version = ({httpEtag, uploaded}: R2Object) => ({etag: httpEtag, uploaded});

const encoder = new TextEncoder();

export async function account(request: Request, owner: string) {
  const {headers} = request;
  // A different tab may have switched accounts since the user opened Settings.
  if (headers.get('X-Sync-Account') !== encodeURIComponent(owner)) throw new HttpError(409, '登录账号已变化，请刷新页面');
  const subject = encoder.encode(owner);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', subject));
  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}

export async function accountKey(env: Env, owner: string) {
  // R2 SSE-C needs the same 256-bit key on every read and write. Never send it to the browser.
  const secret = await env.SYNC_KEY.get();
  if (!/^[a-f0-9]{64}$/.test(secret)) throw new HttpError(503, '云同步密钥不可用');
  const master = await crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  return crypto.subtle.sign('HMAC', master, encoder.encode(owner));
}

export function uploadBody(request: Request) {
  const {headers} = request;
  const contentType = headers.get('Content-Type') ?? '';
  const bytes = Number(headers.get('Content-Length'));
  if (!/^multipart\/form-data; boundary=[\w-]+$/.test(contentType) || !request.body || !Number.isSafeInteger(bytes) || bytes <= 0)
    throw new HttpError(400, '同步文件无效');
  if (bytes > MAX_SYNC_BYTES) throw new HttpError(413, '同步文件超过 96 MB');
  return {body:request.body, httpMetadata:{contentType}};
}

export function download(item: R2ObjectBody) {
  return new Response(item.body, {headers: {
    'Content-Type': item.httpMetadata!.contentType!, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  }});
}

export async function syncConfiguration(request: Request, env: Env, owner: string) {
  const {method, headers} = request;
  const path = 'sync/v1/' + await account(request, owner);
  if (method !== 'PUT' && method !== 'GET') throw new HttpError(405, '不支持的操作');
  if (method === 'GET' && !headers.has('If-Match')) {
    const item = await env.FILES.head(path);
    return json(item ? version(item) : null);
  }
  const match = headers.get('If-Match');
  const create = method === 'PUT' && headers.get('If-None-Match') === '*' && !match;
  if (!create && !/^"[a-f0-9]+"$/i.test(match ?? '')) throw new HttpError(400, '请先获取云端版本');
  const onlyIf = new Headers(create ? {'If-None-Match': '*'} : {'If-Match': match!});
  const changed = new HttpError(412, '云端配置已更新，请刷新后重新选择');
  const ssecKey = await accountKey(env, owner);
  if (method === 'GET') {
    const item = await env.FILES.get(path, {onlyIf, ssecKey});
    if (!item || !('body' in item)) throw changed;
    return download(item);
  }
  const {body, httpMetadata} = uploadBody(request);
  const saved = await env.FILES.put(path, body, {onlyIf, ssecKey, httpMetadata});
  if (!saved) throw changed;
  return json(version(saved));
}
