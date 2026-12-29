import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { cloudflareToken } from '../../../scripts/lib/cloudflare-token.mjs';
import { CLOUDFLARE_ACCOUNT_ID } from '../../../scripts/ship/deploy.mjs';

export const DEFAULT_BAR_LIMIT = 16_500;
// Leave 20k of the Free plan's 100k account-wide daily writes for live traffic and analytics lag.
const MAINTENANCE_CEILING = 80_000;
const root = resolve(import.meta.dirname, '..');
const utcDay = () => new Date().toISOString().slice(0, 10);

export function accountWrites(report) {
  const groups = report.data?.viewer?.accounts?.[0]?.d1AnalyticsAdaptiveGroups;
  const used = groups?.length === 0 ? 0 : groups?.[0]?.sum?.rowsWritten;
  if (report.errors?.length || !Array.isArray(groups) || !Number.isSafeInteger(used) || used < 0) {
    throw new Error('Cannot verify Cloudflare account D1 usage. Check Account Analytics Read permission.');
  }
  return used;
}

// Reserve against the higher of Analytics and our own high-water mark. Concurrent runs and
// immediate retries must see previous reservations even before Cloudflare reports the import.
export async function reserveWrites(query, day, used, estimate) {
  const cost = estimate + 4; // one reservation and allowance for the first CREATE TABLE
  if (used + cost > MAINTENANCE_CEILING) {
    throw new Error(`D1 maintenance stopped: ${used} used + ${cost} planned exceeds ${MAINTENANCE_CEILING} on ${day} UTC.`);
  }
  await query(`CREATE TABLE IF NOT EXISTS maintenance_budget (
    id INTEGER PRIMARY KEY, day TEXT NOT NULL, reserved_through INTEGER NOT NULL
  )`);
  const [reservation] = await query(`INSERT INTO maintenance_budget (id, day, reserved_through)
    SELECT 1, '${day}', ${used + cost} WHERE date('now') = '${day}'
    ON CONFLICT(id) DO UPDATE SET day = excluded.day,
      reserved_through = MAX(IIF(day = excluded.day, reserved_through, 0), ${used}) + ${cost}
    WHERE day != excluded.day OR reserved_through + ${cost} <= ${MAINTENANCE_CEILING}
    RETURNING reserved_through`);
  if (!reservation) throw new Error('D1 maintenance budget already reserved or UTC day changed.');
}

export async function maintenanceDb(isRemote, persistDir) {
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
  const target = isRemote ? ['--remote'] : ['--local', '--persist-to', persistDir];
  function wrangler(...args) {
    const result = spawnSync('pnpm', ['exec', 'wrangler', ...args, '--json'], {
      cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Wrangler ${args[0]} ${args[1]} failed (exit ${result.status}).`);
    return JSON.parse(result.stdout);
  }
  // Keep the existing Cloudflare D1 database name `trade-bot` (D1 cannot be renamed in place).
  const execute = (...args) => wrangler('d1', 'execute', 'trade-bot', ...target, ...args);
  const query = (sql) => execute('--command', sql)[0].results;
  if (isRemote) {
    env.CLOUDFLARE_ACCOUNT_ID = CLOUDFLARE_ACCOUNT_ID;
    const token = await cloudflareToken();
    if (token) env.CLOUDFLARE_API_TOKEN = token;
  }
  async function apply(file, estimate) {
    if (isRemote) {
      const day = utcDay();
      const token = env.CLOUDFLARE_API_TOKEN ?? wrangler('auth', 'token').token;
      if (!token) throw new Error('D1 maintenance requires a Cloudflare API token or Wrangler login.');
      const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: `{ viewer { accounts(filter: {accountTag: "${CLOUDFLARE_ACCOUNT_ID}"}) {
          d1AnalyticsAdaptiveGroups(limit: 1, filter: {date: "${day}"}) { sum { rowsWritten } }
        } } }` }),
      });
      if (!response.ok) throw new Error(`Cloudflare D1 usage unavailable (HTTP ${response.status}).`);
      await reserveWrites(query, day, accountWrites(await response.json()), estimate);
      if (day !== utcDay()) throw new Error('UTC day changed. Rerun to recalculate the D1 budget.');
    }
    const results = execute('--file', file);
    if (!isRemote) return;
    const actual = results.length ? results.reduce((sum, r) => sum + r.meta.rows_written, 0) : NaN;
    console.error(`[d1] file applied: ${actual} rows written (budget ${estimate})`);
    if (!Number.isSafeInteger(actual) || actual > estimate) {
      throw new Error('File applied but D1 write cost is missing or above estimate. Stopping further imports.');
    }
  }
  return { query, apply };
}
