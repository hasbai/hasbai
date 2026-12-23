import { execFileSync, spawnSync } from 'node:child_process';
import { visualApps } from '../ci/scope.mjs';

const CODEX_LOGINS = new Set(['chatgpt-codex-connector', 'chatgpt-codex-connector[bot]']);
const GH_ENV = { ...process.env, GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat' };

const defaultExec = (cmd, args, cwd, env = process.env) => spawnSync(cmd, args, {
  cwd,
  encoding: 'utf8',
  maxBuffer: 16 * 1024 * 1024,
  stdio: ['ignore', 'pipe', 'pipe'],
  env,
});

function runOrThrow(cmd, args, cwd, env = process.env) {
  const res = defaultExec(cmd, args, cwd, env);
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || '').trim();
    throw new Error(`${cmd} ${args.join(' ')} failed (${res.status}): ${detail}`);
  }
  return res.stdout;
}

const git = (rootDir, ...args) => runOrThrow('git', args, rootDir).trim();
const gh = (rootDir, ...args) => runOrThrow('gh', args, rootDir, GH_ENV);

function ghJson(rootDir, ...args) {
  return JSON.parse(gh(rootDir, ...args));
}

function ghJsonPaginated(rootDir, endpoint) {
  const sep = endpoint.includes('?') ? '&' : '?';
  const pages = JSON.parse(gh(rootDir, 'api', '--paginate', '--slurp', `${endpoint}${sep}per_page=100`));
  return Array.isArray(pages) ? pages.flat() : [];
}

export function getRepoRoot(cwd = process.cwd()) {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trim();
}

export function getCurrentBranch(rootDir) {
  return git(rootDir, 'branch', '--show-current');
}

export function getHeadSha(rootDir) {
  return git(rootDir, 'rev-parse', 'HEAD');
}

export function getHeadCommitIso(rootDir) {
  return git(rootDir, 'show', '-s', '--format=%cI', 'HEAD');
}

export function getStatusPorcelain(rootDir) {
  return runOrThrow('git', ['status', '--porcelain'], rootDir).trimEnd();
}

/** List staged, unstaged tracked modifications, and untracked non-ignored files. */
export function getWorkingTreeDirtySets(rootDir) {
  const readNull = args => {
    const res = defaultExec('git', args, rootDir);
    if (res.error || res.status !== 0) return [];
    return res.stdout.split('\0').filter(Boolean);
  };
  return {
    staged: readNull(['diff', '--cached', '--name-only', '-z']),
    unstaged: readNull(['diff', '--name-only', '-z']),
    untracked: readNull(['ls-files', '--others', '--exclude-standard', '-z']),
  };
}

/** Identify dirty or pre-staged working-tree files excluded from a partial --stage selection. */
export function findExcludedDirtyFiles({ stageMode, files = [], staged = [], unstaged = [], untracked = [] }) {
  if (stageMode === 'all') return [];
  const workingDirty = [...new Set([...unstaged, ...untracked])];
  if (stageMode === 'staged') return workingDirty.sort();
  if (stageMode === 'files') {
    const selected = new Set(files);
    return [...new Set([...workingDirty, ...staged])].filter(f => !selected.has(f)).sort();
  }
  return [];
}

export function getCommitsAhead(rootDir, baseRef = 'origin/main') {
  const res = defaultExec('git', ['log', '--format=%s', `${baseRef}..HEAD`], rootDir);
  if (res.error || res.status !== 0) return [];
  return res.stdout.split('\n').map(s => s.trim()).filter(Boolean);
}

/** Collect changed files across origin/main...HEAD, unstaged, staged, and untracked files. */
export function getChangedFiles({ rootDir, baseRef = 'origin/main' }) {
  const files = new Set();
  const addNullList = args => {
    const res = defaultExec('git', args, rootDir);
    if (res.error || res.status !== 0) return;
    for (const entry of res.stdout.split('\0')) {
      if (entry) files.add(entry);
    }
  };
  addNullList(['diff', '--name-only', '-z', `${baseRef}...HEAD`]);
  addNullList(['diff', '--name-only', '-z']);
  addNullList(['diff', '--cached', '--name-only', '-z']);
  addNullList(['ls-files', '--others', '--exclude-standard', '-z']);
  return [...files].sort();
}

/** Collect files changed in a specific commit (e.g. a squash-merge commit on main). */
export function getCommitChangedFiles(rootDir, commitSha) {
  const res = defaultExec('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', commitSha], rootDir);
  if (res.error || res.status !== 0) return [];
  return res.stdout.split('\0').filter(Boolean);
}

/** Detect owner/repo slug from gh or origin remote URL. */
export function detectRepoSlug(rootDir) {
  const res = defaultExec('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], rootDir, GH_ENV);
  if (!res.error && res.status === 0 && res.stdout.trim()) return res.stdout.trim();
  const remote = git(rootDir, 'remote', 'get-url', 'origin');
  const match = remote.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/);
  if (!match) throw new Error(`Cannot determine GitHub owner/repo from remote: ${remote}`);
  return match[1];
}

/** Best-effort fetch of origin/main before computing diffs. */
export function fetchOriginMain(rootDir) {
  const res = defaultExec('git', ['fetch', 'origin', 'main'], rootDir);
  return !res.error && res.status === 0;
}

/** Ensure working on a non-main branch; creates/switches to branchName if currently on main. */
export function ensureFeatureBranch(rootDir, branchName = null) {
  const current = getCurrentBranch(rootDir);
  if (!current) throw new Error('Detached HEAD is not supported; check out a feature branch first.');
  if (current !== 'main') return current;
  if (!branchName) throw new Error('Refusing to ship directly from main; pass --branch <name> or switch to a feature branch.');
  git(rootDir, 'checkout', '-b', branchName);
  return branchName;
}

/** Stage (if dirty), verify public safety on the index, commit, and push if ahead of origin. */
export function commitAndPush({ rootDir, branch, message, stageMode = 'all', files = [], runPublicSafetyFn, log = msg => console.error(msg) }) {
  const dirty = Boolean(getStatusPorcelain(rootDir));
  let committed = false;
  if (dirty) {
    if (!message) throw new Error('Working tree has uncommitted changes; pass -m "<commit message>" or commit manually first.');
    let didStage = false;
    if (stageMode === 'all') {
      git(rootDir, 'add', '-A');
      didStage = true;
    } else if (stageMode === 'files') {
      if (!files.length) throw new Error('--stage files requires --files <a,b>.');
      git(rootDir, 'add', '--', ...files);
      didStage = true;
    } else if (stageMode !== 'staged') {
      throw new Error(`Unsupported --stage mode: ${stageMode}`);
    }

    const staged = defaultExec('git', ['diff', '--cached', '--quiet'], rootDir);
    if (staged.status === 0) {
      throw new Error('No staged changes to commit.');
    }

    const safety = runPublicSafetyFn();
    if (!safety.passed) {
      if (didStage) defaultExec('git', ['reset'], rootDir);
      throw new Error(`Public safety check failed:\n${safety.output}`);
    }

    log('[ship] committing staged changes');
    git(rootDir, 'commit', '-m', message);
    committed = true;
  }

  const headSha = getHeadSha(rootDir);
  const remoteRes = defaultExec('git', ['rev-parse', '--verify', `refs/remotes/origin/${branch}`], rootDir);
  const remoteSha = !remoteRes.error && remoteRes.status === 0 ? remoteRes.stdout.trim() : null;
  let pushed = false;
  if (remoteSha !== headSha) {
    log(`[ship] pushing ${branch} (${headSha.slice(0, 7)}) to origin`);
    git(rootDir, 'push', '-u', 'origin', 'HEAD');
    pushed = true;
  }
  return {
    committed,
    pushed,
    headSha,
    headCommittedAt: getHeadCommitIso(rootDir),
  };
}

/** Find an open PR for branch->main, or a recently merged PR matching headSha. */
export function findPr({ rootDir, repo, branch, headSha }) {
  const open = ghJson(
    rootDir, 'pr', 'list', '--repo', repo, '--head', branch, '--base', 'main',
    '--state', 'open', '--limit', '5',
    '--json', 'number,url,state,isDraft,headRefOid,labels,mergeCommit,title',
  );
  if (open.length) return open[0];

  const merged = ghJson(
    rootDir, 'pr', 'list', '--repo', repo, '--head', branch, '--base', 'main',
    '--state', 'merged', '--limit', '5',
    '--json', 'number,url,state,isDraft,headRefOid,labels,mergeCommit,title',
  );
  return merged.find(pr => pr.headRefOid === headSha) ?? null;
}

/** Generate PR body declaring visual CI label scope and rationale for omitted labels. */
export function buildPrBody({ commits, labels, scopeProjects }) {
  const summaryLines = commits.length
    ? commits.map(c => `- ${c}`)
    : ['- Automated delivery via `pnpm ship`'];
  const skipped = visualApps.filter(p => !scopeProjects.includes(p));
  const labelDesc = labels.length ? labels.map(l => `\`${l}\``).join(', ') : 'none (UI unaffected)';
  const scopeDesc = scopeProjects.length
    ? `Visual CI enabled for: ${scopeProjects.join(', ')}`
    : 'Visual CI skipped (no `ci:*` labels set).';
  const skippedDesc = skipped.length
    ? `Skipped (${skipped.join(', ')}): UI unaffected by current diff.`
    : 'Skipped: none (all visual apps covered).';
  return [
    '## Summary',
    ...summaryLines,
    '',
    '## CI Scope',
    `- Labels: ${labelDesc}`,
    `- ${scopeDesc}`,
    `- ${skippedDesc}`,
  ].join('\n');
}

/** Create PR if absent, or sync ci:* labels (when explicit) and post optional reply comment. */
export function ensurePr({
  rootDir, repo, branch, headSha, title, body, labels, explicitScope, reply, commits, scopeProjects,
  log = msg => console.error(msg),
}) {
  let pr = findPr({ rootDir, repo, branch, headSha });
  if (!pr) {
    const prTitle = title || commits[0] || branch;
    const prBody = body || buildPrBody({ commits, labels, scopeProjects });
    log(`[ship] creating PR for ${branch} (labels: ${labels.length ? labels.join(', ') : 'none'})`);
    const args = ['pr', 'create', '--repo', repo, '--base', 'main', '--head', branch, '--title', prTitle, '--body', prBody];
    for (const label of labels) args.push('--label', label);
    gh(rootDir, ...args);
    pr = findPr({ rootDir, repo, branch, headSha });
    if (!pr) throw new Error('PR was created but could not be retrieved.');
    return { pr, created: true, labelsUpdated: false, minCiRunId: 0 };
  }

  let labelsUpdated = false;
  let minCiRunId = 0;
  if (pr.state === 'OPEN') {
    if (pr.isDraft) throw new Error(`PR #${pr.number} is a Draft; mark it ready for review before shipping.`);
    if (explicitScope) {
      const existingCi = (pr.labels ?? []).map(l => l.name).filter(n => n.startsWith('ci:'));
      const toAdd = labels.filter(l => !existingCi.includes(l));
      const toRemove = existingCi.filter(l => !labels.includes(l));
      if (toAdd.length || toRemove.length) {
        const runsPayload = ghJson(
          rootDir, 'api',
          `repos/${repo}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${headSha}&per_page=100`,
        );
        minCiRunId = selectLatestCiRun(runsPayload.workflow_runs, headSha, 0, pr.number)?.id ?? 0;
        log(`[ship] updating CI labels on PR #${pr.number}: ${labels.length ? labels.join(', ') : 'none'}`);
        const editArgs = ['pr', 'edit', String(pr.number), '--repo', repo];
        for (const l of toAdd) editArgs.push('--add-label', l);
        for (const l of toRemove) editArgs.push('--remove-label', l);
        gh(rootDir, ...editArgs);
        labelsUpdated = true;
        pr = findPr({ rootDir, repo, branch, headSha }) ?? pr;
      }
    }
    if (reply) {
      log(`[ship] posting reply comment on PR #${pr.number}`);
      gh(rootDir, 'pr', 'comment', String(pr.number), '--repo', repo, '--body', reply);
    }
  }
  return { pr, created: false, labelsUpdated, minCiRunId };
}

/** Select the newest CI workflow run matching headSha, prNumber (when provided), and id above minRunId. */
export function selectLatestCiRun(runs, headSha, minRunId = 0, prNumber = null) {
  return [...(runs ?? [])]
    .filter(r => (
      r.head_sha === headSha
      && r.id > minRunId
      && (!prNumber || r.pull_requests?.some(p => p.number === prNumber))
    ))
    .sort((a, b) => b.id - a.id)[0] ?? null;
}

/** Collect failed job logs (up to 3 jobs, 80 lines each) for a completed non-success CI run. */
export function fetchCiFailureDetails({ rootDir, repo, runId }) {
  const jobsRes = ghJson(rootDir, 'api', `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`);
  const failedJobs = (jobsRes.jobs ?? []).filter(
    j => j.status === 'completed' && !['success', 'skipped', 'neutral'].includes(j.conclusion),
  );
  return failedJobs.slice(0, 3).map(job => {
    const logRes = defaultExec(
      'gh', ['run', 'view', String(runId), '--repo', repo, '--job', String(job.id), '--log-failed'],
      rootDir, GH_ENV,
    );
    const lines = (logRes.stdout || logRes.stderr || '').trimEnd().split('\n').slice(-80).join('\n');
    return { id: job.id, name: job.name, conclusion: job.conclusion, url: job.html_url, logTail: lines };
  });
}

/** Parse JSON payload from Codex's hidden codex-review-state:v1 comment marker. */
export function parseCodexStateComment(body) {
  const match = String(body ?? '').match(/<!--\s*codex-review-state:v1\s+(\{[\s\S]*?\})\s*-->/);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

/** Parse reviewed commit prefix and clean-receipt signal from codex-review-receipt:v1. */
export function parseCodexReceipt(body) {
  const text = String(body ?? '');
  if (!text.includes('codex-review-receipt:v1')) return null;
  const commitMatch = text.match(/\*\*Reviewed commit:\*\*\s*`([a-f0-9]+)`/i);
  const clean = text.includes("Didn't find any major issues");
  return {
    commitPrefix: commitMatch?.[1] ?? null,
    clean,
  };
}

/** Evaluate Codex automated review status for headSha from PR comments, reviews, and reactions. */
export function evaluateCodexReview({ headSha, issueComments = [], reviews = [], reactions = [], headCommittedAt = null }) {
  const botComments = issueComments.filter(c => CODEX_LOGINS.has(c.user?.login));
  const stateComments = botComments
    .map(c => ({ comment: c, state: parseCodexStateComment(c.body) }))
    .filter(x => x.state);

  for (let i = stateComments.length - 1; i >= 0; i--) {
    const { state } = stateComments[i];
    const code = state.code_review;
    const sec = state.security_review;
    const matchesCode = code?.commit_sha === headSha;
    const matchesSec = sec?.commit_sha === headSha;
    if (matchesCode || matchesSec) {
      const codeStatus = matchesCode ? code.status : null;
      const secStatus = matchesSec ? sec.status : null;
      if (codeStatus === 'running' || secStatus === 'running') {
        return { status: 'running', hasFindings: false, raw: state };
      }
      if (codeStatus === 'completed' || secStatus === 'completed') {
        const hasFindings = Boolean(
          (matchesCode && (code.has_unresolved_findings ?? code.has_any_findings))
          || (matchesSec && (sec.has_unresolved_findings ?? sec.has_any_findings)),
        );
        return { status: 'completed', hasFindings, raw: state };
      }
    }
  }

  const botReceipts = [
    ...botComments.map(c => ({ body: c.body })),
    ...reviews.filter(r => CODEX_LOGINS.has(r.user?.login)).map(r => ({ body: r.body, commit: r.commit_id })),
  ];
  for (let i = botReceipts.length - 1; i >= 0; i--) {
    const parsed = parseCodexReceipt(botReceipts[i].body);
    if (!parsed) continue;
    const matches = (parsed.commitPrefix && headSha.startsWith(parsed.commitPrefix))
      || botReceipts[i].commit === headSha;
    if (matches) {
      return { status: 'completed', hasFindings: !parsed.clean, raw: parsed };
    }
  }

  const botReactions = reactions.filter(r => CODEX_LOGINS.has(r.user?.login));
  if (botReactions.some(r => r.content === 'eyes')) {
    return { status: 'running', hasFindings: false, raw: { reaction: 'eyes' } };
  }

  return { status: 'not_started', hasFindings: false, raw: null };
}

function parseSeverityAndSummary(body) {
  const text = String(body ?? '').trim();
  const badgeMatch = text.match(/Badge\b[^)]*\)\s*(?:<\/sub><\/sub>)?\s*\*{0,2}\s*([^\n]+)/i);
  const sevMatch = text.match(/badge\/(P[0-3])-/i) || text.match(/\b(P[0-3])\b/);
  const firstLine = badgeMatch?.[1]?.replace(/\*\*$/, '').trim()
    || text.split('\n').map(l => l.trim()).find(Boolean)
    || '';
  return {
    severity: sevMatch?.[1] ?? null,
    summary: firstLine.slice(0, 140),
  };
}

/** Extract unresolved inline review threads (or REST fallback) and human CHANGES_REQUESTED reviews. */
export function extractReviewFindings({ headSha, threads = null, restComments = [], reviews = [] }) {
  const findings = [];
  if (Array.isArray(threads)) {
    for (const t of threads) {
      if (t.isResolved) continue;
      const first = t.comments?.nodes?.[0] ?? t.comments?.[0];
      if (!first) continue;
      const author = first.author?.login ?? null;
      const originalCommit = first.originalCommit?.oid ?? first.commit?.oid ?? null;
      const commit = first.commit?.oid ?? originalCommit;
      if (headSha && CODEX_LOGINS.has(author) && originalCommit && originalCommit !== headSha) continue;
      const { severity, summary } = parseSeverityAndSummary(first.body);
      findings.push({
        id: first.databaseId ?? first.id ?? null,
        author,
        path: t.path ?? null,
        line: t.line ?? null,
        commit,
        isOutdated: Boolean(t.isOutdated),
        severity,
        summary,
        body: first.body,
        url: first.url ?? null,
      });
    }
  } else {
    for (const c of restComments) {
      if (c.in_reply_to_id) continue;
      const author = c.user?.login ?? null;
      const originalCommit = c.original_commit_id ?? c.commit_id ?? null;
      if (headSha && CODEX_LOGINS.has(author) && originalCommit && originalCommit !== headSha) continue;
      const { severity, summary } = parseSeverityAndSummary(c.body);
      findings.push({
        id: c.id ?? null,
        author,
        path: c.path ?? null,
        line: c.line ?? c.original_line ?? null,
        commit: c.commit_id ?? originalCommit,
        isOutdated: false,
        severity,
        summary,
        body: c.body,
        url: c.html_url ?? null,
      });
    }
  }

  const latestHumanDecision = new Map();
  for (const r of reviews) {
    const login = r.user?.login;
    if (!login || CODEX_LOGINS.has(login)) continue;
    if (!['CHANGES_REQUESTED', 'APPROVED', 'DISMISSED'].includes(r.state)) continue;
    latestHumanDecision.set(login, r);
  }
  for (const r of latestHumanDecision.values()) {
    if (r.state === 'CHANGES_REQUESTED') {
      const { severity, summary } = parseSeverityAndSummary(r.body);
      findings.push({
        id: r.id ?? null,
        author: r.user?.login ?? null,
        path: null,
        line: null,
        commit: r.commit_id ?? null,
        isOutdated: false,
        severity,
        summary: summary || 'Changes requested by reviewer',
        body: r.body ?? '',
        url: r.html_url ?? null,
      });
    }
  }
  return findings;
}

function readReviewThreadsGraphQL(rootDir, repo, prNumber) {
  const [owner, name] = repo.split('/');
  const query = `query($owner:String!, $name:String!, $pr:Int!, $endCursor:String) {
    repository(owner:$owner, name:$name) {
      pullRequest(number:$pr) {
        reviewThreads(first:100, after:$endCursor) {
          pageInfo {
            hasNextPage
            endCursor
          }
          nodes {
            isResolved
            isOutdated
            path
            line
            comments(first:10) {
              nodes {
                databaseId
                author { login }
                commit { oid }
                originalCommit { oid }
                body
                url
              }
            }
          }
        }
      }
    }
  }`;
  const res = defaultExec(
    'gh',
    ['api', 'graphql', '--paginate', '--slurp', '-f', `query=${query}`, '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `pr=${prNumber}`],
    rootDir, GH_ENV,
  );
  if (res.error || res.status !== 0) return null;
  try {
    const pages = JSON.parse(res.stdout);
    if (!Array.isArray(pages) || !pages.length) return null;
    if (!pages.every(p => Array.isArray(p.data?.repository?.pullRequest?.reviewThreads?.nodes))) return null;
    return pages.flatMap(p => p.data.repository.pullRequest.reviewThreads.nodes);
  } catch {
    return null;
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function readReviewSnapshot({ rootDir, repo, prNumber, headSha, headCommittedAt }) {
  const [issueComments, reviews, reactions] = [
    ghJsonPaginated(rootDir, `repos/${repo}/issues/${prNumber}/comments`),
    ghJsonPaginated(rootDir, `repos/${repo}/pulls/${prNumber}/reviews`),
    ghJsonPaginated(rootDir, `repos/${repo}/issues/${prNumber}/reactions`),
  ];
  const evaluated = evaluateCodexReview({ headSha, issueComments, reviews, reactions, headCommittedAt });
  const commitMs = headCommittedAt ? Date.parse(headCommittedAt) : 0;
  const alreadyRequested = issueComments.some(
    c => String(c.body ?? '').trim().startsWith('@codex review') && (!commitMs || Date.parse(c.created_at) >= commitMs),
  );
  const threads = readReviewThreadsGraphQL(rootDir, repo, prNumber);
  const restComments = threads === null
    ? ghJsonPaginated(rootDir, `repos/${repo}/pulls/${prNumber}/comments`)
    : [];
  const findings = extractReviewFindings({ headSha, threads, restComments, reviews });
  return { evaluated, alreadyRequested, findings };
}

/** Poll GitHub Actions CI and Codex/human reviews in parallel until both reach terminal states or timeout. */
export async function waitForCiAndReview({
  rootDir, repo, prNumber, headSha, headCommittedAt,
  expectsCi, waitReview, ciTimeout, reviewTimeout, requestReview, newlyPushed,
  minCiRunId = 0, pollIntervalMs = 15_000, log = msg => console.error(msg),
}) {
  const startMs = Date.now();
  const ciDeadline = startMs + ciTimeout * 1000;
  const reviewDeadline = startMs + reviewTimeout * 1000;
  let requestedManualReview = false;
  let cancelledSinceMs = null;
  let consecutivePollErrors = 0;
  let lastStateKey = '';

  let ciResult = expectsCi
    ? { status: 'pending', conclusion: null, runId: null, url: null, failedJobs: [] }
    : { status: 'skipped', conclusion: 'skipped', runId: null, url: null, failedJobs: [] };
  let reviewResult = waitReview
    ? { status: 'not_started', hasFindings: false, findings: [] }
    : { status: 'skipped', hasFindings: false, findings: [] };

  if (newlyPushed || minCiRunId > 0) await sleep(3_000);

  while (true) {
    const now = Date.now();
    const elapsedSec = Math.round((now - startMs) / 1000);
    const prevCiStatus = ciResult.status;

    try {
      if (expectsCi && ciResult.status === 'pending') {
        const runsPayload = ghJson(
          rootDir, 'api',
          `repos/${repo}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${headSha}&per_page=100`,
        );
        const run = selectLatestCiRun(runsPayload.workflow_runs, headSha, minCiRunId, prNumber);
        if (run) {
          if (run.status === 'completed') {
            if (run.conclusion === 'cancelled') {
              if (!cancelledSinceMs) cancelledSinceMs = now;
              if (now - cancelledSinceMs >= 30_000) {
                ciResult = {
                  status: 'completed',
                  conclusion: 'cancelled',
                  runId: run.id,
                  url: run.html_url,
                  failedJobs: fetchCiFailureDetails({ rootDir, repo, runId: run.id }),
                };
              }
            } else {
              cancelledSinceMs = null;
              const failedJobs = run.conclusion === 'success'
                ? []
                : fetchCiFailureDetails({ rootDir, repo, runId: run.id });
              ciResult = {
                status: 'completed',
                conclusion: run.conclusion,
                runId: run.id,
                url: run.html_url,
                failedJobs,
              };
            }
          } else {
            cancelledSinceMs = null;
            ciResult = { status: 'pending', conclusion: null, runId: run.id, url: run.html_url, failedJobs: [] };
          }
        }
        if (ciResult.status === 'pending' && now >= ciDeadline) {
          ciResult = { ...ciResult, status: 'timeout' };
        }
      }

      const ciJustCompleted = prevCiStatus === 'pending' && ciResult.status !== 'pending';

      if (waitReview && (['not_started', 'running'].includes(reviewResult.status) || ciResult.status === 'pending' || ciJustCompleted)) {
        const snapshot = readReviewSnapshot({ rootDir, repo, prNumber, headSha, headCommittedAt });
        if (
          snapshot.evaluated.status === 'not_started'
          && !requestedManualReview
          && !snapshot.alreadyRequested
          && (requestReview || elapsedSec >= 45)
        ) {
          log(`[ship] requesting Codex review on PR #${prNumber}`);
          gh(rootDir, 'pr', 'comment', String(prNumber), '--repo', repo, '--body', '@codex review');
          requestedManualReview = true;
        }

        reviewResult = {
          status: snapshot.evaluated.status,
          hasFindings: snapshot.evaluated.hasFindings || snapshot.findings.length > 0,
          findings: snapshot.findings,
        };

        if (['not_started', 'running'].includes(reviewResult.status) && now >= reviewDeadline) {
          reviewResult = { ...reviewResult, status: 'timeout' };
        }
      }
      consecutivePollErrors = 0;
    } catch (error) {
      consecutivePollErrors += 1;
      if (consecutivePollErrors > 3) throw error;
      log(`[ship] transient GitHub poll error (${consecutivePollErrors}/3): ${error.message.split('\n')[0]}`);
      await sleep(pollIntervalMs);
      continue;
    }

    const stateKey = `${ciResult.status}:${ciResult.conclusion ?? ''}:${reviewResult.status}`;
    if (stateKey !== lastStateKey) {
      log(`[ship] wait status -> ci=${ciResult.status}(${ciResult.conclusion ?? 'pending'}) review=${reviewResult.status}`);
      lastStateKey = stateKey;
    }

    const ciDone = !expectsCi || ciResult.status === 'completed' || ciResult.status === 'timeout';
    const reviewDone = !waitReview || reviewResult.status === 'completed' || reviewResult.status === 'timeout';
    if (ciDone && reviewDone) break;

    if (
      expectsCi && ciResult.status === 'completed' && ciResult.conclusion !== 'success'
      && waitReview && reviewResult.status === 'not_started' && elapsedSec >= 60
    ) {
      break;
    }

    const nextWaitMs = Math.min(
      pollIntervalMs,
      expectsCi && ciResult.status === 'pending' ? Math.max(1_000, ciDeadline - Date.now()) : pollIntervalMs,
      waitReview && ['not_started', 'running'].includes(reviewResult.status) ? Math.max(1_000, reviewDeadline - Date.now()) : pollIntervalMs,
    );
    await sleep(Math.max(500, nextWaitMs));
  }

  return { ci: ciResult, review: reviewResult };
}

/** Squash-merge the PR matching headSha without touching local branches/worktrees. */
export function mergePr({ rootDir, repo, prNumber, headSha, log = msg => console.error(msg) }) {
  log(`[ship] squash-merging PR #${prNumber} at ${headSha.slice(0, 7)}`);
  gh(rootDir, 'pr', 'merge', String(prNumber), '--repo', repo, '--squash', '--match-head-commit', headSha);
  const view = ghJson(rootDir, 'pr', 'view', String(prNumber), '--repo', repo, '--json', 'state,mergeCommit,url');
  return {
    merged: view.state === 'MERGED',
    mergeCommitSha: view.mergeCommit?.oid ?? null,
    url: view.url,
  };
}
