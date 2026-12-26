import { HttpError, json } from './http';
import { MAX_SYNC_BYTES } from '../shared/sync';

const version = ({httpEtag, uploaded}: R2Object) => ({etag: httpEtag, uploaded});

export async function syncConfiguration(request: Request, env: Env, owner: string) {
  const {method, headers} = request;
  // A different tab may have switched accounts since the user opened Settings.
  if (headers.get('X-Sync-Account') !== encodeURIComponent(owner)) throw new HttpError(409, '登录账号已变化，请刷新页面');
  if (method !== 'PUT' && method !== 'GET') throw new HttpError(405, '不支持的操作');
  const encoder = new TextEncoder();
  const subject = encoder.encode(owner);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', subject));
  const path = 'sync/v1/' + Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
  if (method === 'GET' && !headers.has('If-Match')) {
    const item = await env.FILES.head(path);
    return json(item ? version(item) : null);
  }
  const match = headers.get('If-Match');
  const create = method === 'PUT' && headers.get('If-None-Match') === '*' && !match;
  if (!create && !/^"[a-f0-9]+"$/i.test(match ?? '')) throw new HttpError(400, '请先获取云端版本');
  const onlyIf = new Headers(create ? {'If-None-Match': '*'} : {'If-Match': match!});
  const changed = new HttpError(412, '云端配置已更新，请刷新后重新选择');
  // R2 SSE-C needs the same 256-bit key on every read and write. Never send it to the browser.
  const secret = await env.SYNC_KEY.get();
  if (!/^[a-f0-9]{64}$/.test(secret)) throw new HttpError(503, '云同步密钥不可用');
  const master = await crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const ssecKey = await crypto.subtle.sign('HMAC', master, subject);
  if (method === 'GET') {
    const item = await env.FILES.get(path, {onlyIf, ssecKey});
    if (!item || !('body' in item)) throw changed;
    return new Response(item.body, {headers: {
      'Content-Type': item.httpMetadata!.contentType!, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    }});
  }
  const contentType = headers.get('Content-Type') ?? '';
  const bytes = Number(headers.get('Content-Length'));
  if (!/^multipart\/form-data; boundary=[\w-]+$/.test(contentType) || !request.body || !Number.isSafeInteger(bytes) || bytes <= 0)
    throw new HttpError(400, '同步文件无效');
  if (bytes > MAX_SYNC_BYTES) throw new HttpError(413, '同步文件超过 96 MB');
  const saved = await env.FILES.put(path, request.body, {onlyIf, ssecKey, httpMetadata: {contentType}});
  if (!saved) throw changed;
  return json(version(saved));
}
