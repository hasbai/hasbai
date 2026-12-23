import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { parseEnv } from 'node:util';

/** Resolve Cloudflare API token from env or the shared untracked .env file without logging it. */
export async function cloudflareToken() {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN;
  if (process.env.CLOUDFLARE_AGENT_TOKEN) return process.env.CLOUDFLARE_AGENT_TOKEN;
  const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim();
  try {
    const parsed = parseEnv(await readFile(resolve(dirname(common), '.env'), 'utf8'));
    return parsed.CLOUDFLARE_API_TOKEN || parsed.CLOUDFLARE_AGENT_TOKEN;
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}
