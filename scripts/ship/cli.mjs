import { pathToFileURL } from 'node:url';
import { buildCheckPlan, resolveScope, runChecks, runPublicSafety } from './checks.mjs';
import { verifyDeployments } from './deploy.mjs';
import {
  buildPrBody,
  commitAndPush,
  detectRepoSlug,
  ensureFeatureBranch,
  ensurePr,
  fetchOriginMain,
  findExcludedDirtyFiles,
  findPr,
  getChangedFiles,
  getCommitChangedFiles,
  getCommitsAhead,
  getCurrentBranch,
  getHeadCommitIso,
  getHeadSha,
  getRepoRoot,
  getStatusPorcelain,
  getWorkingTreeDirtySets,
  mergePr,
  waitForCiAndReview,
} from './github.mjs';

const USAGE = `Usage: pnpm ship -- [options]

Automates local checks, public safety scan, commit & push, PR creation/update,
parallel CI + Codex/human review waiting, squash-merge, and Cloudflare deploy verification.

Options:
  -m, --message <msg>       Commit message (required if working tree has uncommitted changes)
      --title <title>       PR title (defaults to first commit message or branch name)
      --body <body>         PR body override
      --scope <list>        Explicit visual CI scope (required on initial PR / --check-only / --dry-run; reused from PR labels thereafter): financial,blog,zboard,tavern,images,ai | all | none
      --branch <name>       Feature branch to create/switch to when currently on main
      --stage <all|staged|files>  Staging mode (default: all)
      --files <a,b>         Comma-separated files when --stage files
      --reply <text>        Comment to post on an existing PR (e.g. summarizing review fixes)
      --check-only          Run local checks and public safety scan only
      --no-merge            Wait for CI & review, then exit without merging (required before user approval)
      --no-review           Skip waiting for Codex/human review
      --no-deploy-wait      Merge PR without waiting for Cloudflare Workers Builds
      --request-review      Immediately post @codex review if review has not started
      --ci-timeout <sec>    CI wait timeout in seconds (default: 1200)
      --review-timeout <sec> Review wait timeout in seconds (default: 600)
      --deploy-timeout <sec> Cloudflare deploy wait timeout in seconds (default: 600)
      --dry-run             Print planned scope, labels, and check commands as JSON
  -h, --help                Show this help
`;

function parseIntOpt(flag, value) {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1 || num > 3600) {
    throw new Error(`${flag} must be an integer between 1 and 3600.`);
  }
  return num;
}

/** Parse CLI argv (stripping optional pnpm `--` separator). */
export function parseArgs(argv) {
  const args = argv[0] === '--' ? argv.slice(1) : [...argv];
  const opts = {
    message: null,
    title: null,
    body: null,
    scope: null,
    branch: null,
    stage: 'all',
    files: [],
    reply: null,
    checkOnly: false,
    noMerge: false,
    noReview: false,
    noDeployWait: false,
    requestReview: false,
    ciTimeout: 1200,
    reviewTimeout: 600,
    deployTimeout: 600,
    dryRun: false,
    help: false,
  };

  const takeValue = (i, flag) => {
    if (i + 1 >= args.length) throw new Error(`Missing value for ${flag}.`);
    return args[i + 1];
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') continue;
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--check-only') opts.checkOnly = true;
    else if (arg === '--no-merge') opts.noMerge = true;
    else if (arg === '--no-review') opts.noReview = true;
    else if (arg === '--no-deploy-wait') opts.noDeployWait = true;
    else if (arg === '--request-review') opts.requestReview = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '-m' || arg === '--message') { opts.message = takeValue(i, arg); i++; }
    else if (arg === '--title') { opts.title = takeValue(i, arg); i++; }
    else if (arg === '--body') { opts.body = takeValue(i, arg); i++; }
    else if (arg === '--scope') { opts.scope = takeValue(i, arg); i++; }
    else if (arg === '--branch') { opts.branch = takeValue(i, arg); i++; }
    else if (arg === '--stage') { opts.stage = takeValue(i, arg); i++; }
    else if (arg === '--files') {
      opts.files = takeValue(i, arg).split(',').map(s => s.trim()).filter(Boolean);
      i++;
    } else if (arg === '--reply') { opts.reply = takeValue(i, arg); i++; }
    else if (arg === '--ci-timeout') { opts.ciTimeout = parseIntOpt(arg, takeValue(i, arg)); i++; }
    else if (arg === '--review-timeout') { opts.reviewTimeout = parseIntOpt(arg, takeValue(i, arg)); i++; }
    else if (arg === '--deploy-timeout') { opts.deployTimeout = parseIntOpt(arg, takeValue(i, arg)); i++; }
    else throw new Error(`Unknown option: ${arg}`);
  }

  if (!['all', 'staged', 'files'].includes(opts.stage)) {
    throw new Error(`--stage must be one of: all, staged, files (got ${opts.stage}).`);
  }
  return opts;
}

function emit(payload, exitCode) {
  console.log(JSON.stringify(payload, null, 2));
  return exitCode;
}

export async function runCli(argv) {
  const log = msg => console.error(msg);
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    return emit({ status: 'error', next_action: 'fix_input', error: error.message }, 1);
  }

  if (opts.help) {
    console.log(USAGE);
    return 0;
  }

  const rootDir = getRepoRoot();
  fetchOriginMain(rootDir);

  let branch = getCurrentBranch(rootDir);
  if (!branch) {
    return emit({ status: 'error', next_action: 'fix_input', error: 'Detached HEAD is not supported.' }, 1);
  }
  if (!opts.checkOnly && !opts.dryRun && branch === 'main') {
    try {
      branch = ensureFeatureBranch(rootDir, opts.branch);
    } catch (error) {
      return emit({ status: 'error', next_action: 'fix_input', error: error.message }, 1);
    }
  }

  const dirtyBefore = Boolean(getStatusPorcelain(rootDir));
  const changedFiles = getChangedFiles({ rootDir });
  const headShaInitial = getHeadSha(rootDir);

  let repo = null;
  let existingPr = null;
  if (!opts.checkOnly && !opts.dryRun && branch !== 'main') {
    repo = detectRepoSlug(rootDir);
    existingPr = findPr({ rootDir, repo, branch, headSha: headShaInitial });
  }

  const existingLabels = (existingPr?.labels ?? []).map(l => l.name);
  let scopeInfo;
  try {
    scopeInfo = resolveScope({
      changedFiles,
      explicitScope: opts.scope,
      existingLabels,
      hasExistingPr: Boolean(existingPr),
      rootDir,
    });
  } catch (error) {
    return emit({
      status: 'error',
      next_action: 'fix_input',
      branch,
      error: error.message,
    }, 1);
  }
  const checkSteps = buildCheckPlan({
    changedFiles,
    scopeProjects: scopeInfo.scopeProjects,
    changedApps: scopeInfo.changedApps,
  });

  if (opts.dryRun) {
    return emit({
      status: 'dry_run',
      next_action: 'none',
      branch,
      dirty: dirtyBefore,
      changed_files: changedFiles,
      changed_apps: scopeInfo.changedApps,
      scope: scopeInfo.scopeProjects,
      labels: scopeInfo.labels,
      expects_ci: scopeInfo.expectsCi,
      check_steps: checkSteps.map(s => ({ name: s.name, cmd: `${s.cmd} ${s.args.join(' ')}`, cwd: s.cwd })),
      pr_action: existingPr ? `update #${existingPr.number}` : 'create',
    }, 0);
  }

  if (dirtyBefore && !opts.checkOnly && !opts.message) {
    return emit({
      status: 'error',
      next_action: 'fix_input',
      branch,
      error: 'Working tree has uncommitted changes; pass -m "<commit message>" to commit and ship.',
    }, 1);
  }

  if (dirtyBefore && !opts.checkOnly && opts.stage !== 'all') {
    if (opts.stage === 'files' && !opts.files.length) {
      return emit({
        status: 'error',
        next_action: 'fix_input',
        branch,
        error: '--stage files requires --files <a,b>.',
      }, 1);
    }
    const { staged, unstaged, untracked } = getWorkingTreeDirtySets(rootDir);
    const excluded = findExcludedDirtyFiles({
      stageMode: opts.stage,
      files: opts.files,
      staged,
      unstaged,
      untracked,
    });
    if (excluded.length) {
      return emit({
        status: 'error',
        next_action: 'fix_input',
        branch,
        error: `Partial staging (--stage ${opts.stage}) cannot verify excluded working-tree changes; clean, stash, or include these files, or use --stage all.`,
        excluded_files: excluded,
      }, 1);
    }
  }

  const checkSummary = runChecks(checkSteps, { rootDir, log });
  if (!checkSummary.passed) {
    return emit({
      status: 'checks_failed',
      next_action: 'fix_checks',
      branch,
      scope: scopeInfo.scopeProjects,
      labels: scopeInfo.labels,
      checks: checkSummary,
    }, 1);
  }

  if (!dirtyBefore && getStatusPorcelain(rootDir)) {
    return emit({
      status: 'checks_failed',
      next_action: 'fix_checks',
      branch,
      error: 'Local checks left dirty or generated files in a clean working tree.',
      dirty_files: getStatusPorcelain(rootDir).split('\n'),
    }, 1);
  }

  if (opts.checkOnly || !dirtyBefore) {
    const safety = runPublicSafety(rootDir);
    if (!safety.passed) {
      return emit({
        status: 'checks_failed',
        next_action: 'fix_checks',
        branch,
        error: `Public safety check failed:\n${safety.output}`,
      }, 1);
    }
  }

  if (opts.checkOnly) {
    return emit({
      status: 'checks_passed',
      next_action: 'none',
      branch,
      changed_apps: scopeInfo.changedApps,
      scope: scopeInfo.scopeProjects,
      labels: scopeInfo.labels,
      checks: checkSummary.steps,
    }, 0);
  }

  let gitResult;
  try {
    gitResult = commitAndPush({
      rootDir,
      branch,
      message: opts.message,
      stageMode: opts.stage,
      files: opts.files,
      runPublicSafetyFn: () => runPublicSafety(rootDir),
      log,
    });
  } catch (error) {
    return emit({
      status: 'error',
      next_action: 'fix_checks',
      branch,
      error: error.message,
    }, 1);
  }

  const commits = getCommitsAhead(rootDir);
  let prInfo;
  try {
    prInfo = ensurePr({
      rootDir,
      repo,
      branch,
      headSha: gitResult.headSha,
      title: opts.title,
      body: opts.body || (existingPr ? null : buildPrBody({
        commits,
        labels: scopeInfo.labels,
        scopeProjects: scopeInfo.scopeProjects,
      })),
      labels: scopeInfo.labels,
      explicitScope: Boolean(opts.scope),
      reply: opts.reply,
      commits,
      scopeProjects: scopeInfo.scopeProjects,
      log,
    });
  } catch (error) {
    return emit({
      status: 'error',
      next_action: 'fix_input',
      branch,
      head_sha: gitResult.headSha,
      error: error.message,
    }, 1);
  }

  const pr = prInfo.pr;
  let mergeCommitSha = pr.mergeCommit?.oid ?? null;
  let waitOutcome = null;

  if (pr.state === 'OPEN') {
    try {
      waitOutcome = await waitForCiAndReview({
        rootDir,
        repo,
        prNumber: pr.number,
        headSha: gitResult.headSha,
        headCommittedAt: gitResult.headCommittedAt ?? getHeadCommitIso(rootDir),
        expectsCi: scopeInfo.expectsCi,
        waitReview: !opts.noReview,
        ciTimeout: opts.ciTimeout,
        reviewTimeout: opts.reviewTimeout,
        requestReview: opts.requestReview,
        newlyPushed: gitResult.pushed || prInfo.created || prInfo.labelsUpdated,
        minCiRunId: prInfo.minCiRunId ?? 0,
        log,
      });
    } catch (error) {
      return emit({
        status: 'poll_error',
        next_action: 'retry_ship',
        branch,
        head_sha: gitResult.headSha,
        pr: { number: pr.number, url: pr.url, state: pr.state },
        error: error.message,
      }, 2);
    }

    if (scopeInfo.expectsCi && waitOutcome.ci.status === 'completed' && waitOutcome.ci.conclusion !== 'success') {
      return emit({
        status: 'ci_failed',
        next_action: 'fix_ci',
        branch,
        head_sha: gitResult.headSha,
        pr: { number: pr.number, url: pr.url, state: pr.state },
        ci: waitOutcome.ci,
        review: waitOutcome.review,
      }, 1);
    }

    if (!opts.noReview && waitOutcome.review.hasFindings) {
      return emit({
        status: 'review_changes_requested',
        next_action: 'address_review',
        branch,
        head_sha: gitResult.headSha,
        pr: { number: pr.number, url: pr.url, state: pr.state },
        ci: waitOutcome.ci,
        review: waitOutcome.review,
      }, 1);
    }

    if (scopeInfo.expectsCi && waitOutcome.ci.status === 'timeout') {
      return emit({
        status: 'ci_pending',
        next_action: 'retry_ship',
        branch,
        head_sha: gitResult.headSha,
        pr: { number: pr.number, url: pr.url, state: pr.state },
        ci: waitOutcome.ci,
        review: waitOutcome.review,
      }, 2);
    }

    if (!opts.noReview && waitOutcome.review.status === 'timeout') {
      return emit({
        status: 'review_pending',
        next_action: 'retry_ship',
        branch,
        head_sha: gitResult.headSha,
        pr: { number: pr.number, url: pr.url, state: pr.state },
        ci: waitOutcome.ci,
        review: waitOutcome.review,
      }, 2);
    }

    if (opts.noMerge) {
      return emit({
        status: 'ready_to_merge',
        next_action: 'none',
        branch,
        head_sha: gitResult.headSha,
        pr: { number: pr.number, url: pr.url, state: pr.state },
        ci: waitOutcome.ci,
        review: waitOutcome.review,
      }, 0);
    }

    try {
      const merged = mergePr({
        rootDir,
        repo,
        prNumber: pr.number,
        headSha: gitResult.headSha,
        log,
      });
      if (!merged.merged || !merged.mergeCommitSha) {
        return emit({
          status: 'merge_failed',
          next_action: 'resolve_merge',
          branch,
          head_sha: gitResult.headSha,
          pr: { number: pr.number, url: pr.url, state: pr.state },
          ci: waitOutcome.ci,
          review: waitOutcome.review,
          error: 'PR merge did not yield a merge commit SHA.',
        }, 1);
      }
      mergeCommitSha = merged.mergeCommitSha;
    } catch (error) {
      return emit({
        status: 'merge_failed',
        next_action: 'resolve_merge',
        branch,
        head_sha: gitResult.headSha,
        pr: { number: pr.number, url: pr.url, state: pr.state },
        ci: waitOutcome.ci,
        review: waitOutcome.review,
        error: error.message,
      }, 1);
    }
  }

  if (opts.noDeployWait) {
    return emit({
      status: 'merged',
      next_action: 'none',
      branch,
      head_sha: gitResult.headSha,
      merge_commit: mergeCommitSha,
      pr: { number: pr.number, url: pr.url, state: 'MERGED' },
      ci: waitOutcome?.ci ?? null,
      review: waitOutcome?.review ?? null,
    }, 0);
  }

  fetchOriginMain(rootDir);
  const deployFiles = mergeCommitSha ? getCommitChangedFiles(rootDir, mergeCommitSha) : changedFiles;
  let deployResult;
  try {
    deployResult = await verifyDeployments({
      commitSha: mergeCommitSha,
      changedFiles: deployFiles.length ? deployFiles : changedFiles,
      timeoutSeconds: opts.deployTimeout,
      log,
    });
  } catch (error) {
    return emit({
      status: 'deploy_unverified',
      next_action: 'retry_ship',
      branch,
      head_sha: gitResult.headSha,
      merge_commit: mergeCommitSha,
      pr: { number: pr.number, url: pr.url, state: 'MERGED' },
      ci: waitOutcome?.ci ?? null,
      review: waitOutcome?.review ?? null,
      deploy: {
        status: 'unverified',
        reason: error.message,
        workers: [],
        manualNotes: [],
      },
    }, 2);
  }

  if (deployResult.status === 'failed') {
    return emit({
      status: 'deploy_failed',
      next_action: 'investigate_deploy',
      branch,
      head_sha: gitResult.headSha,
      merge_commit: mergeCommitSha,
      pr: { number: pr.number, url: pr.url, state: 'MERGED' },
      ci: waitOutcome?.ci ?? null,
      review: waitOutcome?.review ?? null,
      deploy: deployResult,
    }, 1);
  }

  if (deployResult.status === 'pending' || deployResult.status === 'unverified') {
    return emit({
      status: deployResult.status === 'pending' ? 'deploy_pending' : 'deploy_unverified',
      next_action: 'retry_ship',
      branch,
      head_sha: gitResult.headSha,
      merge_commit: mergeCommitSha,
      pr: { number: pr.number, url: pr.url, state: 'MERGED' },
      ci: waitOutcome?.ci ?? null,
      review: waitOutcome?.review ?? null,
      deploy: deployResult,
    }, 2);
  }

  return emit({
    status: 'done',
    next_action: 'none',
    branch,
    head_sha: gitResult.headSha,
    merge_commit: mergeCommitSha,
    pr: { number: pr.number, url: pr.url, state: 'MERGED' },
    ci: waitOutcome?.ci ?? null,
    review: waitOutcome?.review ?? null,
    deploy: deployResult,
  }, 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2)).then(
    code => { process.exitCode = code; },
    err => {
      console.error(err?.stack || err?.message || String(err));
      process.exitCode = 1;
    },
  );
}
