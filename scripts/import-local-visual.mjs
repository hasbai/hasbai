import { publish } from './lib/visual-baselines.mjs';
import { sourceDigest } from './lib/visual-source.mjs';
import { readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const directory = resolve(process.argv[2] ?? '');
if (process.argv[3] !== '--reviewed' || !directory.startsWith(join(repo, 'apps') + sep)
  || !directory.includes(`${sep}.local-visual${sep}`)) {
  throw new Error('Usage: node scripts/import-local-visual.mjs <app-local-run-directory> --reviewed');
}
const metadata = JSON.parse(readFileSync(join(directory, 'candidate.json'), 'utf8'));
if (!['financial', 'blog', 'zboard', 'tavern', 'images', 'ai'].includes(metadata.app)
  || !directory.startsWith(join(repo, 'apps', metadata.app, '.local-visual') + sep)) throw new Error('Invalid app candidate');
if (sourceDigest(repo) !== metadata.sourceDigest) throw new Error('Source changed after capture; regenerate screenshots');
if (!metadata.screenshots?.length) throw new Error('No screenshots to import');
const prefix = 'apps/' + metadata.app + '/';
const candidates = metadata.screenshots.map(entry => {
  if (!entry.baseline.startsWith(prefix) || !/^review\/(?:[\w.-]+\/)+[\w.-]+\.png$/.test(entry.review)
    || entry.review.split('/').includes('..')) throw new Error('Invalid candidate path');
  return { path: entry.baseline.slice(prefix.length), bytes: readFileSync(join(directory, entry.review)), hash: entry.sha256 };
});
await publish(join(repo, prefix), candidates);
console.log('Published reviewed Linux baselines. Inspect and commit ' + prefix + 'visual-baselines.json.');
