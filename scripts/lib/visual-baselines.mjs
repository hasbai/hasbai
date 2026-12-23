import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cloudflareToken } from './cloudflare-token.mjs';
import { CLOUDFLARE_ACCOUNT_ID } from '../ship/deploy.mjs';

const indexName = 'visual-baselines.json';
const publicUrl = 'https://visual.hasbai.xyz/';
const api = 'https://api.cloudflare.com/client/v4/accounts/' + CLOUDFLARE_ACCOUNT_ID + '/r2/buckets/hasbai-visual-baselines/objects/';
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function validate(path, hash) {
  if (!/^e2e\/__screenshots__\/linux-ci(?:\/[\w-]+|-[\w-]+\/[\w-]+\.spec\.ts)\/[\w.-]+\.png$/.test(path)) {
    throw new Error('Invalid baseline path: ' + path);
  }
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid baseline SHA-256: ' + path);
}

export function readIndex(root) {
  const index = JSON.parse(readFileSync(join(root, indexName), 'utf8'));
  if (!Object.keys(index).length) throw new Error('Empty visual baseline index');
  for (const [path, hash] of Object.entries(index)) validate(path, hash);
  return index;
}

async function parallel(entries, action) {
  const queue = entries[Symbol.iterator]();
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (const entry of queue) await action(entry);
  }));
}

async function download(hash) {
  const response = await fetch(publicUrl + hash + '.png', { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error('R2 GET ' + hash + ': HTTP ' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== hash) throw new Error('R2 checksum mismatch: ' + hash);
  return bytes;
}

export async function restore(root) {
  const index = readIndex(root);
  const base = join(root, 'e2e/__screenshots__');
  await parallel(Object.entries(index), async ([path, hash]) => {
    const file = join(root, path);
    if (existsSync(file) && sha256(readFileSync(file)) === hash) return;
    const bytes = await download(hash);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file + '.tmp', bytes);
    renameSync(file + '.tmp', file);
  });
  // A cached PNG from another branch must never satisfy a missing assertion.
  for (const file of readdirSync(base, { recursive: true })) {
    const path = 'e2e/__screenshots__/' + file.replaceAll('\\', '/');
    if (file.startsWith('linux-ci') && file.endsWith('.png') && !index[path]) rmSync(join(base, file));
  }
}

export async function publish(root, candidates, token) {
  const index = readIndex(root);
  const changed = new Map();
  const paths = new Set();
  for (const { path, bytes, hash } of candidates) {
    validate(path, hash);
    if (paths.has(path)) throw new Error('Duplicate candidate path: ' + path);
    paths.add(path);
    if (sha256(bytes) !== hash || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
      throw new Error('Invalid PNG or checksum mismatch: ' + path);
    }
    if (index[path] === hash) continue;
    index[path] = hash;
    changed.set(hash, bytes);
  }
  if (!changed.size) return;
  token ??= await cloudflareToken();
  if (!token) throw new Error('Set CLOUDFLARE_API_TOKEN to publish reviewed R2 baselines');
  await parallel(changed, async ([hash, bytes]) => {
    const response = await fetch(api + hash + '.png', {
      method: 'PUT', body: bytes, signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'image/png' },
    });
    if (!response.ok) throw new Error('R2 PUT ' + hash + ': HTTP ' + response.status);
    await download(hash);
  });
  const file = join(root, indexName);
  writeFileSync(file + '.tmp', JSON.stringify(index, Object.keys(index).sort(), 2) + '\n');
  renameSync(file + '.tmp', file);
}
