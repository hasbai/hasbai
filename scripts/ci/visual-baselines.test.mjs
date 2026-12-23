import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { publish, readIndex, restore, sha256 } from '../lib/visual-baselines.mjs';

test('Git tracks only baseline indexes, never the PNG cache', () => {
  const tracked = execFileSync('git', ['ls-files', 'apps/*/e2e/__screenshots__/*'], { encoding: 'utf8' });
  assert.equal(tracked, '');
});

const path = 'e2e/__screenshots__/linux-ci/desktop/home.png';
const bytes = Buffer.from('89504e470d0a1a0a01', 'hex');
const hash = sha256(bytes);
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'visual-r2-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, 'visual-baselines.json'), JSON.stringify({ [path]: hash }));
  return root;
}

test('restore validates cached PNGs, replaces corrupt files and drops stale screenshots', async t => {
  const root = setup(t);
  const stale = join(root, path.replace('home', 'old'));
  writeFileSync(stale, bytes);
  const get = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'https://visual.hasbai.xyz/' + hash + '.png');
    return new Response(bytes);
  });
  await restore(root);
  assert.equal(existsSync(stale), false);
  await restore(root);
  assert.equal(get.mock.callCount(), 1);
  writeFileSync(join(root, path), 'bad');
  await restore(root);
  assert.equal(get.mock.callCount(), 2);
  assert.deepEqual(readFileSync(join(root, path)), bytes);
});

test('missing or corrupt R2 objects fail before Playwright can compare', async t => {
  const root = setup(t);
  const get = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  await assert.rejects(restore(root), /HTTP 404/);
  get.mock.mockImplementation(async () => new Response('bad'));
  await assert.rejects(restore(root), /checksum mismatch/);
  assert.equal(existsSync(join(root, path)), false);
});

test('publish validates every candidate and verifies R2 before changing the index', async t => {
  const root = setup(t);
  const next = { path: 'e2e/__screenshots__/linux-ci-iphone/mobile.spec.ts/new.png', bytes, hash };
  const put = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
  await assert.rejects(publish(root, [next, { ...next, path: '../bad.png' }], 'test'), /Invalid baseline/);
  await assert.rejects(publish(root, [{ ...next, bytes: Buffer.from('bad') }], 'test'), /checksum/);
  await assert.rejects(publish(root, [next, next], 'test'), /Duplicate candidate/);
  assert.equal(put.mock.callCount(), 0);
  await assert.rejects(publish(root, [next], 'test'), /HTTP 403/);
  put.mock.mockImplementation(async () => new Response('corrupt'));
  await assert.rejects(publish(root, [next], 'test'), /checksum/);
  assert.deepEqual(readIndex(root), { [path]: hash });
  put.mock.mockImplementation(async (url, options) => {
    if (options.method === 'PUT') {
      assert.equal(new URL(url).hostname, 'api.cloudflare.com');
      assert.deepEqual(options.body, bytes);
    } else assert.equal(options.headers, undefined);
    return new Response(bytes);
  });
  await publish(root, [next], 'test');
  assert.deepEqual(readIndex(root), { [path]: hash, [next.path]: hash });
});
