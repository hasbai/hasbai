import type { Auth0Client } from '@hasbai/auth';

export async function cloudRequest(client: Auth0Client, owner: string, signal: AbortSignal,
  path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('X-Sync-Account', encodeURIComponent(owner));
  headers.set('Authorization', 'Bearer ' + await client.getTokenSilently());
  const response = await fetch('/api/sync' + path, {...init, headers, cache:'no-store', redirect:'error', credentials:'omit',
    signal:AbortSignal.any([signal, AbortSignal.timeout(120000)])});
  if (!response.ok) {
    const result = await response.json().catch(() => null) as {message?: string} | null;
    throw Object.assign(Error(response.status === 413 ? '文件超过 96 MB' : result?.message || '云端暂时不可用，请稍后重试'),
      {status:response.status});
  }
  return response;
}
