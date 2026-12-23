import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { declared, visualApps } from '../ci/scope.mjs';

const TAIL_LINES = 80;

export const ALL_APPS = ['financial', 'blog', 'zboard', 'tavern', 'images', 'ai', 'wechat', 'trade-bot'];

const APP_FILTER = {
  financial: 'financial',
  blog: 'blog',
  zboard: 'zboard',
  tavern: 'tavern',
  images: 'images',
  ai: 'ai-service',
  wechat: 'wechat',
  'trade-bot': 'trade-bot',
};

/** Trim command output to the trailing N lines for compact error reporting. */
export function tailLines(text, maxLines = TAIL_LINES) {
  if (!text) return '';
  const lines = String(text).trimEnd().split('\n');
  return lines.slice(-maxLines).join('\n');
}

/**
 * Parse comma-separated --scope values into validated ci:* labels.
 * In Hasbai, `--scope none` emits zero `ci:*` labels so non-UI PRs skip visual CI cleanly.
 */
export function parseScope(scopeStr) {
  const items = String(scopeStr ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (!items.length) throw new Error('Empty --scope value.');
  const rawLabels = [...new Set(items.map(item => (item.startsWith('ci:') ? item : `ci:${item}`)))];
  const scopeSet = declared(rawLabels);
  if (!scopeSet) return [];
  if (rawLabels.includes('ci:all')) return ['ci:all'];
  return [...scopeSet].map(app => `ci:${app}`);
}

const isRootCatalogOrLockChange = f =>
  ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml'].includes(f);

/** Detect changed app directories, expanding workspace package and root catalog changes to consumers. */
export function detectChangedApps(changedFiles, rootDir = null) {
  if (changedFiles.some(isRootCatalogOrLockChange)) {
    return [...ALL_APPS];
  }
  const apps = new Set();
  const changedPkgs = new Set();
  for (const file of changedFiles) {
    const appMatch = file.match(/^apps\/([^/]+)\//);
    if (appMatch && ALL_APPS.includes(appMatch[1])) apps.add(appMatch[1]);
    const pkgMatch = file.match(/^packages\/([^/]+)\//);
    if (pkgMatch) changedPkgs.add(pkgMatch[1]);
  }
  if (changedPkgs.size && rootDir) {
    const depNames = new Set();
    for (const dir of changedPkgs) {
      const pkgPath = join(rootDir, 'packages', dir, 'package.json');
      if (!existsSync(pkgPath)) continue;
      try {
        const parsed = JSON.parse(readFileSync(pkgPath, 'utf8'));
        if (parsed.name) depNames.add(parsed.name);
      } catch { /* ignore unreadable package.json */ }
    }
    const appsDir = join(rootDir, 'apps');
    if (depNames.size && existsSync(appsDir)) {
      for (const entry of readdirSync(appsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !ALL_APPS.includes(entry.name)) continue;
        const appPkgPath = join(appsDir, entry.name, 'package.json');
        if (!existsSync(appPkgPath)) continue;
        try {
          const parsed = JSON.parse(readFileSync(appPkgPath, 'utf8'));
          const allDeps = { ...parsed.dependencies, ...parsed.devDependencies };
          if ([...depNames].some(name => name in allDeps)) apps.add(entry.name);
        } catch { /* ignore unreadable package.json */ }
      }
    }
  }
  return ALL_APPS.filter(a => apps.has(a));
}

/** Resolve visual CI scope, PR labels, and changed apps from explicit --scope or existing PR labels. */
export function resolveScope({
  changedFiles,
  explicitScope = null,
  existingLabels = [],
  hasExistingPr = false,
  rootDir = null,
}) {
  let labels;
  if (explicitScope !== null && explicitScope !== undefined && String(explicitScope).trim() !== '') {
    labels = parseScope(explicitScope);
  } else if (hasExistingPr) {
    labels = existingLabels.filter(l => l.startsWith('ci:'));
  } else {
    throw new Error('Missing required --scope <list> (e.g. --scope blog | --scope all | --scope none). Agent must explicitly declare visual CI scope.');
  }
  const declaredSet = labels.length ? declared(labels) : new Set();
  const scopeProjects = visualApps.filter(p => declaredSet?.has(p));
  const changedApps = detectChangedApps(changedFiles, rootDir);
  return {
    labels,
    scopeProjects,
    changedApps,
    expectsCi: true,
  };
}

const isRootDepChange = f =>
  ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml'].includes(f)
  || /^apps\/[^/]+\/package\.json$/.test(f)
  || /^packages\/[^/]+\/package\.json$/.test(f);

/** Build the ordered local check plan matching docs/TESTING.md. */
export function buildCheckPlan({ changedFiles, scopeProjects, changedApps = [] }) {
  const steps = [
    { name: 'git-diff-check', cmd: 'git', args: ['diff', '--check'], cwd: '.' },
    { name: 'git-diff-cached-check', cmd: 'git', args: ['diff', '--cached', '--check'], cwd: '.' },
  ];

  if (changedFiles.some(isRootDepChange)) {
    steps.push({ name: 'check:dependencies', cmd: 'pnpm', args: ['check:dependencies'], cwd: '.' });
  }
  if (changedFiles.some(f =>
    f.startsWith('scripts/ci/')
    || f.startsWith('scripts/ship/')
    || f.startsWith('scripts/lib/')
    || f.startsWith('.github/workflows/'))) {
    steps.push({
      name: 'ci-ship-tests',
      cmd: 'node',
      args: ['--test', 'scripts/ci/*.test.mjs', 'scripts/ship/*.test.mjs'],
      cwd: '.',
    });
  }
  if (changedFiles.some(f => f.startsWith('scripts/ci/'))) {
    steps.push({
      name: 'ci-python-tests',
      cmd: 'python3',
      args: ['-m', 'unittest', 'discover', '-s', 'scripts/ci', '-p', '*_test.py', '-v'],
      cwd: '.',
    });
  }

  const appsToCheck = ALL_APPS.filter(a => scopeProjects.includes(a) || changedApps.includes(a));
  for (const app of appsToCheck) {
    const filter = APP_FILTER[app];
    if (app === 'financial') {
      steps.push(
        { name: 'financial:test:ci-tools', cmd: 'pnpm', args: ['--filter', filter, 'test:ci-tools'], cwd: '.' },
        { name: 'financial:check:visual-coverage', cmd: 'pnpm', args: ['--filter', filter, 'check:visual-coverage'], cwd: '.' },
        { name: 'financial:typecheck', cmd: 'pnpm', args: ['--filter', filter, 'typecheck'], cwd: '.' },
        { name: 'financial:test:coverage', cmd: 'pnpm', args: ['--filter', filter, 'test:coverage'], cwd: '.' },
        { name: 'financial:build', cmd: 'pnpm', args: ['--filter', filter, 'build'], cwd: '.' },
      );
    } else if (app === 'blog') {
      steps.push(
        { name: 'blog:check:visual-coverage', cmd: 'node', args: ['../financial/scripts/check-visual-coverage.mjs'], cwd: 'apps/blog' },
        { name: 'blog:typecheck', cmd: 'pnpm', args: ['--filter', filter, 'typecheck'], cwd: '.' },
        { name: 'blog:test', cmd: 'pnpm', args: ['--filter', filter, 'test'], cwd: '.' },
        { name: 'blog:build', cmd: 'pnpm', args: ['--filter', filter, 'build'], cwd: '.' },
      );
    } else if (app === 'zboard') {
      steps.push(
        { name: 'zboard:check:visual-coverage', cmd: 'pnpm', args: ['--filter', filter, 'check:visual-coverage'], cwd: '.' },
        { name: 'zboard:typecheck', cmd: 'pnpm', args: ['--filter', filter, 'typecheck'], cwd: '.' },
        { name: 'zboard:d1-migrate', cmd: 'node', args: ['scripts/ship/d1-migrate-check.mjs', 'zboard'], cwd: '.' },
        { name: 'zboard:test', cmd: 'pnpm', args: ['--filter', filter, 'test'], cwd: '.' },
        { name: 'zboard:build', cmd: 'pnpm', args: ['--filter', filter, 'build'], cwd: '.' },
      );
    } else if (app === 'ai') {
      steps.push(
        { name: 'ai:check:visual-coverage', cmd: 'pnpm', args: ['--filter', filter, 'check:visual-coverage'], cwd: '.' },
        { name: 'ai:typecheck', cmd: 'pnpm', args: ['--filter', filter, 'typecheck'], cwd: '.' },
        { name: 'ai:test', cmd: 'pnpm', args: ['--filter', filter, 'test'], cwd: '.' },
        { name: 'ai:test:runtime', cmd: 'pnpm', args: ['--filter', filter, 'test:runtime'], cwd: '.' },
        { name: 'ai:build', cmd: 'pnpm', args: ['--filter', filter, 'build'], cwd: '.' },
      );
    } else if (app === 'wechat') {
      steps.push(
        { name: 'wechat:typecheck', cmd: 'pnpm', args: ['--filter', filter, 'typecheck'], cwd: '.' },
        { name: 'wechat:test', cmd: 'pnpm', args: ['--filter', filter, 'test'], cwd: '.' },
        { name: 'wechat:test:runtime', cmd: 'pnpm', args: ['--filter', filter, 'test:runtime'], cwd: '.' },
        { name: 'wechat:build', cmd: 'pnpm', args: ['--filter', filter, 'build'], cwd: '.' },
      );
    } else if (app === 'images') {
      steps.push(
        { name: 'images:check:visual-coverage', cmd: 'pnpm', args: ['--filter', filter, 'check:visual-coverage'], cwd: '.' },
        { name: 'images:typecheck', cmd: 'pnpm', args: ['--filter', filter, 'typecheck'], cwd: '.' },
        { name: 'images:test', cmd: 'pnpm', args: ['--filter', filter, 'test'], cwd: '.' },
        { name: 'images:build', cmd: 'pnpm', args: ['--filter', filter, 'build'], cwd: '.' },
      );
    } else if (app === 'tavern') {
      steps.push(
        { name: 'tavern:check:visual-coverage', cmd: 'pnpm', args: ['--filter', filter, 'check:visual-coverage'], cwd: '.' },
        { name: 'tavern:typecheck', cmd: 'pnpm', args: ['--filter', filter, 'typecheck'], cwd: '.' },
        { name: 'tavern:d1-migrate', cmd: 'node', args: ['scripts/ship/d1-migrate-check.mjs', 'tavern'], cwd: '.' },
        { name: 'tavern:test', cmd: 'pnpm', args: ['--filter', filter, 'test'], cwd: '.' },
        { name: 'tavern:test:session-runtime', cmd: 'pnpm', args: ['--filter', filter, 'test:session-runtime'], cwd: '.' },
        { name: 'tavern:build', cmd: 'pnpm', args: ['--filter', filter, 'build'], cwd: '.' },
      );
    } else if (app === 'trade-bot') {
      steps.push(
        { name: 'trade-bot:typecheck', cmd: 'pnpm', args: ['--filter', filter, 'typecheck'], cwd: '.' },
        { name: 'trade-bot:d1-migrate', cmd: 'node', args: ['scripts/ship/d1-migrate-check.mjs', 'trade-bot'], cwd: '.' },
        { name: 'trade-bot:test', cmd: 'pnpm', args: ['--filter', filter, 'test'], cwd: '.' },
        { name: 'trade-bot:test:runtime', cmd: 'pnpm', args: ['--filter', filter, 'test:runtime'], cwd: '.' },
        { name: 'trade-bot:build', cmd: 'pnpm', args: ['--filter', filter, 'build'], cwd: '.' },
      );
    }
  }

  return steps;
}

const defaultExec = (cmd, args, cwd) => spawnSync(cmd, args, {
  cwd,
  encoding: 'utf8',
  maxBuffer: 16 * 1024 * 1024,
  stdio: ['ignore', 'pipe', 'pipe'],
});

/** Run scripts/ci/public-safety.py against the Git index. */
export function runPublicSafety(rootDir, exec = defaultExec) {
  const res = exec('python3', ['scripts/ci/public-safety.py'], rootDir);
  const ok = !res.error && res.status === 0;
  return {
    passed: ok,
    output: tailLines([res.stdout, res.stderr, res.error?.message].filter(Boolean).join('\n')),
  };
}

/** Run local verification steps sequentially, halting on the first failure. */
export function runChecks(steps, { rootDir, exec = defaultExec, log = msg => console.error(msg) }) {
  const results = [];
  for (const step of steps) {
    log(`[ship] running check: ${step.name}`);
    const started = Date.now();
    const res = exec(step.cmd, step.args, resolve(rootDir, step.cwd || '.'));
    const durationMs = Date.now() - started;
    const passed = !res.error && res.status === 0;
    const entry = { name: step.name, passed, durationMs };
    results.push(entry);
    if (!passed) {
      const output = tailLines([res.stdout, res.stderr, res.error?.message].filter(Boolean).join('\n'));
      return {
        passed: false,
        steps: results,
        failedStep: { ...entry, status: res.status ?? null, output },
      };
    }
  }
  return { passed: true, steps: results, failedStep: null };
}
