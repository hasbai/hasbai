import { expect, it, vi } from 'vitest';
import { syncConfiguration } from './sync';
import { MAX_SYNC_BYTES } from '../shared/sync';

function fixture() {
  const uploaded = new Date();
  const item = {httpEtag:'"abcd"', uploaded};
  const put = vi.fn(async (_path:string, _body:ReadableStream, _options:R2PutOptions) => item);
  const get = vi.fn(async (_path:string, _options:R2GetOptions) => ({...item,body:'fixture',httpMetadata:{contentType:'multipart/form-data; boundary=test'}}));
  const head = vi.fn(async () => item);
  const secret = vi.fn(async () => 'a'.repeat(64));
  const env = {FILES:{put,get,head},SYNC_KEY:{get:secret}} as unknown as Env;
  function call(owner:string,method:string,headers:Record<string,string>={}) {
    return syncConfiguration(new Request('https://tavern.test/api/sync?owner=ignored', {method,
      headers:{'X-Sync-Account':encodeURIComponent(owner),'Content-Type':'multipart/form-data; boundary=test','Content-Length':'7',...headers},
      body:method==='PUT'?'fixture':undefined}),env,owner);
  }
  return {put,get,head,secret,call};
}

it('isolates both the R2 path and SSE-C key by verified subject and never returns the key',async()=>{
  const {put,get,call}=fixture();
  for (const user of ['auth0|one','auth0|two']) {
    const saved=await call(user,'PUT',{'If-None-Match':'*'});
    expect(Object.keys(await saved.json() as object)).toEqual(['etag','uploaded']);
    const response=await call(user,'GET',{'If-Match':'"abcd"'});
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.text()).toBe('fixture');
  }
  const keyBytes = (key: R2PutOptions['ssecKey']) => new Uint8Array(key as ArrayBuffer);
  for(const [index,[path,,options]] of put.mock.calls.entries()) {
    expect(path).toMatch(/^sync\/v1\/[a-f0-9]{64}$/);
    expect(options.ssecKey).toHaveProperty('byteLength',32);
    expect(get.mock.calls[index][0]).toBe(path);
    expect(keyBytes(get.mock.calls[index][1].ssecKey)).toEqual(keyBytes(options.ssecKey));
  }
  expect(put.mock.calls[0][0]).not.toBe(put.mock.calls[1][0]);
  expect(keyBytes(put.mock.calls[0][2].ssecKey)).not.toEqual(keyBytes(put.mock.calls[1][2].ssecKey));
});

it('rejects account switches, unconditional writes, oversized data and missing encryption keys', async()=>{
  const {put,secret,call}=fixture();
  await expect(call('a','GET',{'X-Sync-Account':'b'})).rejects.toMatchObject({status:409});
  await expect(call('a','PUT')).rejects.toMatchObject({status:400});
  await expect(call('a','PUT',{'If-Match':'*'})).rejects.toMatchObject({status:400});
  await expect(call('a','PUT',{'If-None-Match':'*','Content-Length':String(MAX_SYNC_BYTES+1)})).rejects.toMatchObject({status:413});
  secret.mockResolvedValue('');
  await expect(call('a','PUT',{'If-None-Match':'*'})).rejects.toMatchObject({status:503});
  expect(put).not.toHaveBeenCalled();
});
