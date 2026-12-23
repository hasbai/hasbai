import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const visualApps = ['financial', 'blog', 'zboard', 'tavern', 'images', 'ai'];
export const projects = visualApps;

/** Parse and validate explicit ci:* PR labels into a set of visual app names. */
export function declared(labels) {
  const scope = new Set();
  const scoped = labels.filter(l => l.startsWith('ci:'));
  let hasBaseScope = false;
  for (const label of scoped) {
    const name = label.slice(3);
    if (name === 'none') {
      hasBaseScope = true;
      continue;
    }
    if (name === 'all') {
      visualApps.forEach(p => scope.add(p));
      hasBaseScope = true;
    } else if (visualApps.includes(name)) {
      scope.add(name);
      hasBaseScope = true;
    } else {
      throw new Error(`Unknown CI scope label: ${label}`);
    }
  }
  if (!scoped.length) return null;
  if (!hasBaseScope) {
    throw new Error('At least one valid ci:* label is required.');
  }
  return scope;
}

/**
 * Resolve the visual CI matrix from explicit ci:* labels.
 * Unlike Eastmoney, omitting ci:* labels in Hasbai skips all visual jobs (non-UI PRs).
 * workflow_dispatch (all=true) runs all six visual apps.
 */
export function resolvePlan(labels, all = false) {
  if (all) {
    return Object.fromEntries(visualApps.map(p => [p, true]));
  }
  const scope = declared(labels);
  if (!scope) {
    return Object.fromEntries(visualApps.map(p => [p, false]));
  }
  return Object.fromEntries(visualApps.map(p => [p, scope.has(p)]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const all = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  const labels = (process.env.CI_LABELS ?? '').split(/[\n,]/).map(l => l.trim()).filter(Boolean);
  const plan = resolvePlan(labels, all);
  if (process.env.GITHUB_OUTPUT) {
    for (const [name, value] of Object.entries(plan)) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
  }
  console.log(JSON.stringify(plan));
}
