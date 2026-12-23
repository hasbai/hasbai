import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const target = process.argv[2];
if (!['zboard', 'tavern', 'trade-bot'].includes(target)) {
  console.error('Usage: node scripts/ship/d1-migrate-check.mjs <zboard|tavern|trade-bot>');
  process.exit(1);
}

const dir = mkdtempSync(join(tmpdir(), `hasbai-d1-${target}-`));
try {
  const res = spawnSync(
    'pnpm',
    ['--dir', `apps/${target}`, 'exec', 'wrangler', 'd1', 'migrations', 'apply', target, '--local', '--persist-to', dir],
    {
      input: 'y\n',
      stdio: ['pipe', 'inherit', 'inherit'],
      env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' },
    },
  );
  if (res.error) throw res.error;
  if (res.status !== 0) process.exit(res.status ?? 1);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
