import { HttpError, json } from './http';
import { account, accountKey, download, uploadBody } from './sync';

const encoder = new TextEncoder();
// SSE-C covers the body only. Keep readable names out of R2 keys and metadata.
async function titleKey(ssecKey: ArrayBuffer) {
  const base = await crypto.subtle.importKey('raw', ssecKey, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({name:'HKDF', hash:'SHA-256', salt:new Uint8Array(), info:encoder.encode('tavern/backup-title/v1')},
    base, {name:'AES-GCM', length:256}, false, ['encrypt','decrypt']);
}

async function encodeTitle(key: CryptoKey, path: string, header: string | null) {
  let title: string;
  try { title = decodeURIComponent(header ?? '').trim(); }
  catch { throw new HttpError(400, '备份名称无效'); }
  if (!title || title.length > 120) throw new HttpError(400, '备份名称无效');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData:encoder.encode(path)}, key, encoder.encode(title));
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(bytes)));
}

async function decodeTitle(key: CryptoKey, item: R2Object) {
  try {
    const bytes = Uint8Array.from(atob(item.customMetadata?.title ?? ''), c => c.charCodeAt(0));
    const decoded = await crypto.subtle.decrypt({name:'AES-GCM', iv:bytes.subarray(0,12), additionalData:encoder.encode(item.key)}, key, bytes.subarray(12));
    return new TextDecoder().decode(decoded);
  } catch { return '无法读取备份名称'; }
}

export async function backups(request: Request, env: Env, owner: string, id?: string) {
  const prefix = 'backups/v1/' + await account(request, owner) + '/';
  const {method} = request;
  if (id) {
    if (!/^[0-9]{13}-[a-f0-9-]{36}$/.test(id)) throw new HttpError(400, '备份编号无效');
    if (method === 'DELETE') {
      await env.FILES.delete(prefix + id);
      return json({ok:true});
    }
    if (method === 'GET') {
      const item = await env.FILES.get(prefix + id, {ssecKey:await accountKey(env, owner)});
      if (!item) throw new HttpError(404, '找不到这份备份，请刷新列表');
      return download(item);
    }
  } else if (method === 'POST' || method === 'GET') {
    const ssecKey = await accountKey(env, owner);
    const key = await titleKey(ssecKey);
    if (method === 'POST') {
      const {body, httpMetadata} = uploadBody(request);
      // Reverse timestamp sorts newest first. Clients cannot overwrite an existing snapshot.
      const path = prefix + String(9999999999999 - Date.now()).padStart(13,'0') + '-' + crypto.randomUUID();
      const title = await encodeTitle(key, path, request.headers.get('X-Backup-Title'));
      await env.FILES.put(path, body, {ssecKey, httpMetadata, customMetadata:{title}});
      return json({ok:true}, 201);
    }
    const cursor = new URL(request.url).searchParams.get('cursor') || undefined;
    const page = await env.FILES.list({prefix, cursor, limit:50, include:['customMetadata']});
    const items = await Promise.all(page.objects.map(async item => ({id:item.key.slice(prefix.length), uploaded:item.uploaded,
      size:item.size, title:await decodeTitle(key, item)})));
    return json({items, cursor:page.truncated ? page.cursor : undefined});
  }
  throw new HttpError(405, '不支持的操作');
}
