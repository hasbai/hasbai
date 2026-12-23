import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function sourceFiles(repo) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: repo });
  return [...new Set(files.toString().split('\0').filter(path => path && existsSync(join(repo, path))))].sort();
}

export function sourceDigest(repo, files = sourceFiles(repo)) {
  const digest = createHash('sha256');
  for (const path of files) digest.update(path).update('\0').update(readFileSync(join(repo, path)));
  return digest.digest('hex');
}
