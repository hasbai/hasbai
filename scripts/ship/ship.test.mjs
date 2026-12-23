import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from './cli.mjs';
import { buildCheckPlan, detectChangedApps, parseScope, resolveScope } from './checks.mjs';
import { matchTriggerPath, selectTriggeredWorkers } from './deploy.mjs';
import {
  buildPrBody,
  evaluateCodexReview,
  extractReviewFindings,
  findExcludedDirtyFiles,
  selectLatestCiRun,
} from './github.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

test('parseArgs strips leading --, parses flags, and rejects invalid options', () => {
  const parsed = parseArgs([
    '--', '-m', 'feat: test ship', '--scope', 'blog,financial',
    '--branch', 'feat/ship', '--no-merge', '--ci-timeout', '900',
  ]);
  assert.equal(parsed.message, 'feat: test ship');
  assert.equal(parsed.scope, 'blog,financial');
  assert.equal(parsed.branch, 'feat/ship');
  assert.equal(parsed.noMerge, true);
  assert.equal(parsed.ciTimeout, 900);
  assert.equal(parsed.stage, 'all');

  assert.throws(() => parseArgs(['--ci-timeout', '0']), /integer between 1 and 3600/);
  assert.throws(() => parseArgs(['--stage', 'bogus']), /--stage must be one of/);
  assert.throws(() => parseArgs(['--unknown-flag']), /Unknown option/);
});

test('parseScope maps none to empty labels and validates visual app labels', () => {
  assert.deepEqual(parseScope('blog, ci:financial, blog'), ['ci:blog', 'ci:financial']);
  assert.deepEqual(parseScope('all'), ['ci:all']);
  assert.deepEqual(parseScope('none'), []);
  assert.throws(() => parseScope(''), /Empty --scope/);
  assert.throws(() => parseScope('nonexistent'), /Unknown CI scope label/);
});

test('resolveScope requires explicit scope on new PR and reuses empty labels on existing PR', () => {
  assert.throws(
    () => resolveScope({ changedFiles: ['apps/blog/src/app.css'] }),
    /Missing required --scope/,
  );

  const nonUiNew = resolveScope({
    changedFiles: ['apps/trade-bot/worker/store.ts'],
    explicitScope: 'none',
  });
  assert.deepEqual(nonUiNew.labels, []);
  assert.deepEqual(nonUiNew.scopeProjects, []);
  assert.deepEqual(nonUiNew.changedApps, ['trade-bot']);
  assert.equal(nonUiNew.expectsCi, true);

  const reusedEmpty = resolveScope({
    changedFiles: ['apps/trade-bot/worker/store.ts'],
    hasExistingPr: true,
    existingLabels: ['enhancement'],
  });
  assert.deepEqual(reusedEmpty.labels, []);
  assert.deepEqual(reusedEmpty.scopeProjects, []);

  const reusedBlog = resolveScope({
    changedFiles: ['apps/blog/src/routes/+page.svelte'],
    hasExistingPr: true,
    existingLabels: ['ci:blog'],
  });
  assert.deepEqual(reusedBlog.labels, ['ci:blog']);
  assert.deepEqual(reusedBlog.scopeProjects, ['blog']);
});

test('detectChangedApps and buildCheckPlan cover Hasbai apps and tooling', () => {
  assert.deepEqual(
    detectChangedApps(['apps/blog/src/a.ts', 'apps/trade-bot/worker/store.ts', 'docs/README.md']),
    ['blog', 'trade-bot'],
  );

  const plan = buildCheckPlan({
    changedFiles: ['package.json', 'scripts/ship/cli.mjs', 'scripts/ci/scope.mjs', 'apps/blog/src/a.ts', 'apps/trade-bot/worker/store.ts'],
    scopeProjects: ['blog'],
    changedApps: ['blog', 'trade-bot'],
  }).map(s => s.name);
  for (const expected of [
    'git-diff-check',
    'check:dependencies',
    'ci-ship-tests',
    'ci-python-tests',
    'blog:check:visual-coverage',
    'blog:typecheck',
    'blog:test',
    'blog:build',
    'trade-bot:typecheck',
    'trade-bot:d1-migrate',
    'trade-bot:test',
    'trade-bot:test:runtime',
    'trade-bot:build',
  ]) {
    assert.ok(plan.includes(expected), `missing ${expected}`);
  }
});

test('buildPrBody explains empty labels cleanly', () => {
  const body = buildPrBody({ commits: ['fix: backend'], labels: [], scopeProjects: [] });
  assert.match(body, /none \(UI unaffected\)/);
  assert.match(body, /Visual CI skipped/);
});

test('selectLatestCiRun picks the highest matching run id', () => {
  const runs = [
    { id: 100, head_sha: SHA_A, conclusion: 'cancelled', pull_requests: [{ number: 1 }] },
    { id: 105, head_sha: SHA_B, conclusion: 'success', pull_requests: [{ number: 1 }] },
    { id: 104, head_sha: SHA_A, conclusion: 'success', pull_requests: [{ number: 2 }] },
    { id: 103, head_sha: SHA_A, conclusion: 'success', pull_requests: [{ number: 1 }] },
  ];
  assert.equal(selectLatestCiRun(runs, SHA_A, 0, 1)?.id, 103);
  assert.equal(selectLatestCiRun(runs, SHA_A, 103, 1), null);
});

test('findExcludedDirtyFiles rejects partial staging with extra dirty files', () => {
  assert.deepEqual(findExcludedDirtyFiles({ stageMode: 'all', unstaged: ['a.ts'], untracked: ['b.ts'] }), []);
  assert.deepEqual(findExcludedDirtyFiles({ stageMode: 'staged', unstaged: ['a.ts'], untracked: ['b.ts'] }), ['a.ts', 'b.ts']);
  assert.deepEqual(
    findExcludedDirtyFiles({ stageMode: 'files', files: ['a.ts'], staged: ['c.ts'], unstaged: ['a.ts', 'b.ts'], untracked: [] }),
    ['b.ts', 'c.ts'],
  );
});

test('evaluateCodexReview and extractReviewFindings handle state comments, receipts, and threads', () => {
  const stateClean = {
    user: { login: 'chatgpt-codex-connector' },
    body: `<!-- codex-review-state:v1 ${JSON.stringify({
      code_review: { commit_sha: SHA_A, has_any_findings: false, has_unresolved_findings: false, status: 'completed' },
      security_review: null,
    })} -->`,
  };
  assert.deepEqual(evaluateCodexReview({ headSha: SHA_A, issueComments: [stateClean] }).status, 'completed');
  assert.equal(evaluateCodexReview({ headSha: SHA_A, issueComments: [stateClean] }).hasFindings, false);

  const threads = [
    {
      isResolved: true,
      isOutdated: true,
      path: 'a.ts',
      line: 1,
      comments: { nodes: [{ databaseId: 1, author: { login: 'chatgpt-codex-connector[bot]' }, commit: { oid: SHA_A }, body: 'Resolved' }] },
    },
    {
      isResolved: false,
      isOutdated: true,
      path: 'old-codex.ts',
      line: 15,
      comments: { nodes: [{ databaseId: 3, author: { login: 'chatgpt-codex-connector[bot]' }, commit: { oid: SHA_A }, originalCommit: { oid: SHA_B }, body: 'Old commit unresolved Codex finding' }] },
    },
    {
      isResolved: false,
      isOutdated: false,
      path: 'apps/blog/src/a.ts',
      line: 42,
      comments: {
        nodes: [{
          databaseId: 2,
          author: { login: 'chatgpt-codex-connector[bot]' },
          commit: { oid: SHA_A },
          body: '**<sub><sub>![P1 Badge](https://img.shields.io/badge/P1-orange?style=flat)</sub></sub>  Fix overflow**',
        }],
      },
    },
  ];
  const findings = extractReviewFindings({ headSha: SHA_A, threads });
  assert.equal(findings.length, 2);
  assert.equal(findings[0].id, 3);
  assert.equal(findings[1].severity, 'P1');
  assert.equal(findings[1].summary, 'Fix overflow');
});

test('detectChangedApps expands root catalog and lockfile edits to all apps', () => {
  assert.deepEqual(
    detectChangedApps(['pnpm-workspace.yaml', 'pnpm-lock.yaml']),
    ['financial', 'blog', 'zboard', 'tavern', 'images', 'ai', 'wechat', 'trade-bot'],
  );
  const plan = buildCheckPlan({
    changedFiles: ['pnpm-workspace.yaml'],
    scopeProjects: [],
    changedApps: detectChangedApps(['pnpm-workspace.yaml']),
  }).map(s => s.name);
  assert.ok(plan.includes('check:dependencies'));
  assert.ok(plan.includes('blog:build'));
  assert.ok(plan.includes('trade-bot:test:runtime'));
});

test('matchTriggerPath and selectTriggeredWorkers match Hasbai Cloudflare Builds triggers', () => {
  const triggersByWorker = {
    blog: [{ branch_includes: ['main'], path_includes: ['apps/blog/**', 'packages/**'], path_excludes: [] }],
    'trade-bot': [{ branch_includes: ['main'], path_includes: ['apps/trade-bot/**', 'packages/**'], path_excludes: [] }],
  };
  assert.equal(matchTriggerPath('apps/blog/src/routes/market/+page.svelte', 'apps/blog/**'), true);
  assert.deepEqual(
    selectTriggeredWorkers(['apps/blog/src/routes/market/+page.svelte'], triggersByWorker).triggered.map(w => w.worker),
    ['blog'],
  );
  assert.deepEqual(
    selectTriggeredWorkers(['packages/ui/src/button.svelte'], triggersByWorker).triggered.map(w => w.worker),
    ['blog', 'trade-bot'],
  );

  const missingTrigger = selectTriggeredWorkers(
    ['apps/trade-bot/worker/market.ts', 'apps/ai/worker/index.ts'],
    { blog: triggersByWorker.blog, 'trade-bot': [], ai: [] },
  );
  assert.deepEqual(missingTrigger.triggered, []);
  assert.deepEqual(missingTrigger.manualNotes, [
    'ai: no Cloudflare Git trigger configured; deploy manually with pnpm --filter ai-service exec wrangler deploy',
    'trade-bot: no Cloudflare Git trigger configured; deploy manually with pnpm --filter trade-bot exec wrangler deploy',
  ]);
});
