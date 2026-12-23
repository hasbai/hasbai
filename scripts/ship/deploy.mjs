import { cloudflareToken } from '../lib/cloudflare-token.mjs';
import { readDeploymentStatus } from '../lib/worker-deployment.mjs';

export const CLOUDFLARE_ACCOUNT_ID = '5cecc63c78acf8f5473f8745f4244448';

export const WORKERS = [
  { project: 'financial', worker: 'financial' },
  { project: 'blog', worker: 'blog' },
  { project: 'zboard', worker: 'zboard' },
  { project: 'tavern', worker: 'tavern' },
  { project: 'images', worker: 'images' },
  { project: 'ai', worker: 'ai' },
  { project: 'wechat', worker: 'wechat' },
  { project: 'trade-bot', worker: 'trade-bot' },
];

/** Match a repo-relative file path against a Cloudflare Builds glob pattern. */
export function matchTriggerPath(filePath, pattern) {
  const escaped = String(pattern)
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(filePath);
}

/** Determine which Workers Builds are triggered by changedFiles. */
export function selectTriggeredWorkers(changedFiles, triggersByWorker) {
  const triggered = [];
  const manualNotes = [];
  for (const entry of WORKERS) {
    const triggers = triggersByWorker[entry.worker] ?? [];
    if (triggers.length === 0) {
      const appPrefix = `apps/${entry.project}/`;
      if (changedFiles.some(file => file.startsWith(appPrefix))) {
        const filterName = entry.project === 'ai' ? 'ai-service' : entry.project;
        manualNotes.push(
          `${entry.worker}: no Cloudflare Git trigger configured; deploy manually with pnpm --filter ${filterName} exec wrangler deploy`,
        );
      }
      continue;
    }
    const matches = triggers.some(t => {
      const branches = t.branch_includes ?? [];
      const branchOk = branches.length === 0 || branches.includes('main') || branches.includes('*');
      if (!branchOk) return false;
      const includes = t.path_includes ?? [];
      const excludes = t.path_excludes ?? [];
      return changedFiles.some(file => {
        const isIncluded = includes.length === 0 || includes.some(p => matchTriggerPath(file, p));
        const isExcluded = excludes.length > 0 && excludes.some(p => matchTriggerPath(file, p));
        return isIncluded && !isExcluded;
      });
    });
    if (matches) triggered.push(entry);
  }
  return { triggered, manualNotes };
}

async function fetchCfJson(path, token, fetchImpl) {
  const res = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json();
  if (!res.ok || !body.success) {
    throw new Error(`Cloudflare API failed on ${path} (HTTP ${res.status}).`);
  }
  return body.result;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const onlineOrRootFile = f =>
  f.startsWith('apps/') || f.startsWith('packages/')
  || ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml'].includes(f);

/** Poll Cloudflare Workers Builds & active deployments for the merged main commit. */
export async function verifyDeployments({
  commitSha,
  changedFiles,
  timeoutSeconds = 600,
  pollIntervalMs = 20_000,
  tokenLoader = cloudflareToken,
  readStatus = readDeploymentStatus,
  fetchImpl = fetch,
  log = msg => console.error(msg),
}) {
  const token = await tokenLoader();
  if (!token) {
    const needsOnline = changedFiles.some(onlineOrRootFile);
    return {
      status: needsOnline ? 'unverified' : 'skipped',
      reason: needsOnline ? 'CLOUDFLARE_API_TOKEN is unavailable.' : 'No online worker files changed.',
      workers: [],
      manualNotes: [],
    };
  }

  const scripts = await fetchCfJson('/workers/scripts', token, fetchImpl);
  const tagByWorker = Object.fromEntries(scripts.map(s => [s.id, s.tag]));
  const triggersByWorker = {};
  await Promise.all(WORKERS.map(async ({ worker }) => {
    const tag = tagByWorker[worker];
    triggersByWorker[worker] = tag ? await fetchCfJson(`/builds/workers/${tag}/triggers`, token, fetchImpl) : [];
  }));

  const { triggered, manualNotes } = selectTriggeredWorkers(changedFiles, triggersByWorker);
  if (!triggered.length) {
    if (manualNotes.length) {
      return {
        status: 'unverified',
        reason: 'Changed worker(s) lack Cloudflare Git auto-build triggers; manual deploy required.',
        workers: [],
        manualNotes,
      };
    }
    return { status: 'skipped', reason: 'No Cloudflare Git auto-builds triggered.', workers: [], manualNotes };
  }

  log(`[ship] verifying Cloudflare deployments for ${triggered.map(w => w.worker).join(', ')} at ${commitSha.slice(0, 7)}`);
  const deadline = Date.now() + timeoutSeconds * 1000;
  const results = new Map();

  while (true) {
    const pending = triggered.filter(w => {
      const s = results.get(w.worker)?.state;
      return s !== 'deployed' && s !== 'failed';
    });
    if (!pending.length) break;

    await Promise.all(pending.map(async ({ project, worker }) => {
      const status = await readStatus({
        account: CLOUDFLARE_ACCOUNT_ID,
        worker,
        commit: commitSha,
        token,
        fetchImpl,
      });
      results.set(worker, { project, worker, ...status });
    }));

    const statuses = [...results.values()];
    if (statuses.some(s => s.state === 'failed')) {
      return { status: 'failed', workers: statuses, manualNotes };
    }
    if (statuses.length === triggered.length && statuses.every(s => s.state === 'deployed')) {
      return { status: 'deployed', workers: statuses, manualNotes };
    }
    if (Date.now() >= deadline) {
      return { status: 'pending', workers: statuses, manualNotes };
    }
    await sleep(Math.min(pollIntervalMs, Math.max(1_000, deadline - Date.now())));
  }

  const finalWorkers = [...results.values()];
  const status = finalWorkers.every(s => s.state === 'deployed')
    ? 'deployed'
    : finalWorkers.some(s => s.state === 'failed')
      ? 'failed'
      : 'pending';
  return { status, workers: finalWorkers, manualNotes };
}
