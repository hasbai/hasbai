import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = rel => readFileSync(join(root, rel), 'utf8');

const workspace = parse(read('pnpm-workspace.yaml'));
assert.deepEqual(workspace.packages, ['apps/*', 'packages/*']);
assert.equal(JSON.parse(read('package.json')).packageManager, 'pnpm@10.33.2');

for (const [name, version] of Object.entries(workspace.catalog)) {
  assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/, `${name} must have an exact catalog version`);
}

function listPackageDirs(parent) {
  const abs = join(root, parent);
  if (!existsSync(abs)) return [];
  return readdirSync(abs, { withFileTypes: true })
    .filter(d => d.isDirectory() && existsSync(join(abs, d.name, 'package.json')))
    .map(d => `${parent}/${d.name}`)
    .sort();
}

const members = [...listPackageDirs('apps'), ...listPackageDirs('packages')];
for (const member of ['.', ...members]) {
  const pkg = JSON.parse(read(`${member}/package.json`));
  if (member !== '.') {
    assert.equal(pkg.packageManager, undefined, `${member}: root owns packageManager`);
    for (const file of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
      assert.equal(existsSync(join(root, member, file)), false, `${member}: nested ${file} is forbidden`);
    }
  }
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [name, specifier] of Object.entries(pkg[section] ?? {})) {
      if (specifier === 'workspace:*') continue;
      assert.equal(specifier, 'catalog:', `${member} (${section}): ${name} must use catalog: or workspace:* (got ${specifier})`);
      assert.ok(workspace.catalog[name], `${member}: ${name} is missing from pnpm-workspace.yaml catalog`);
    }
  }
}

console.log(`All ${members.length} workspace packages share exact catalog versions and one lockfile.`);
