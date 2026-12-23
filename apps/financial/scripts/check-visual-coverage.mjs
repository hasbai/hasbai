import { readIndex } from '../../../scripts/lib/visual-baselines.mjs';
import { readJson, validateManifest } from './visual-coverage.mjs';
const candidate = process.argv.includes('--candidate');
const summary = validateManifest(readJson('visual-coverage.json'), process.cwd(), {
  allowMissingBaselines: candidate,
  baselines: candidate ? undefined : readIndex(process.cwd()),
});
console.log(JSON.stringify(summary, null, 2));
