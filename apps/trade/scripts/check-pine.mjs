import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_TARGET_DIR = resolve(SCRIPT_DIR, '../tradingview');
const TRANSLATE_LIGHT_URL =
  'https://pine-facade.tradingview.com/pine-facade/translate_light?user_name=admin&v=3';
const REQUEST_TIMEOUT_MS = 15_000;

function hasProxyEnv() {
  return Boolean(
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy
  );
}

function ensureProxyFlag() {
  if (
    hasProxyEnv() &&
    process.env.NODE_USE_ENV_PROXY !== '1' &&
    !process.execArgv.includes('--use-env-proxy')
  ) {
    const res = spawnSync(
      process.execPath,
      ['--use-env-proxy', ...process.argv.slice(1)],
      { stdio: 'inherit' }
    );
    process.exit(res.status ?? 1);
  }
}

function collectPineFiles(targetPath) {
  const abs = resolve(targetPath);
  const st = statSync(abs);
  if (st.isFile()) return [abs];
  const files = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const full = resolve(abs, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectPineFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.pine')) {
      files.push(full);
    }
  }
  return files.sort();
}

function parseArgs(argv) {
  const flags = { offline: false, allowWarnings: false };
  const paths = [];
  for (const arg of argv) {
    if (arg === '--') {
      continue;
    } else if (arg === '--offline') {
      flags.offline = true;
    } else if (arg === '--allow-warnings') {
      flags.allowWarnings = true;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      paths.push(arg);
    }
  }
  return { flags, paths };
}

function runOfflineChecks(source) {
  const issues = [];
  const lines = source.replace(/\r\n/g, '\n').split('\n');

  const topLines = lines.slice(0, 5).map(line => line.trim()).filter(Boolean);
  if (!topLines.some(line => /^\/\/@version=6\b/.test(line))) {
    issues.push({
      line: 1,
      column: 1,
      severity: 'error',
      code: 'LOCAL_VERSION',
      message: 'Missing //@version=6 directive near top of file',
    });
  }

  const stack = [];
  const openToClose = { '(': ')', '[': ']', '{': '}' };
  const closeToOpen = { ')': '(', ']': '[', '}': '{' };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const raw = lines[i];

    const indentMatch = raw.match(/^[ \t]*/);
    const indent = indentMatch ? indentMatch[0] : '';
    if (indent.includes('\t')) {
      issues.push({
        line: lineNum,
        column: indent.indexOf('\t') + 1,
        severity: 'error',
        code: 'LOCAL_TAB_INDENT',
        message: 'Hard tab character in indentation; use spaces',
      });
    }

    const parenOrBracketDepth = stack.filter(ch => ch.ch === '(' || ch.ch === '[').length;
    if (parenOrBracketDepth === 0 && !indent.includes('\t')) {
      const spaces = indent.length;
      const trimmed = raw.slice(spaces);
      if (spaces > 0 && spaces % 4 === 0 && /^(?:[?:](?=\s|$)|(?:and|or)\b)/.test(trimmed)) {
        issues.push({
          line: lineNum,
          column: spaces + 1,
          severity: 'error',
          code: 'LOCAL_CONTINUATION_INDENT',
          message:
            `Line-continuation token at column ${spaces + 1} is indented by a multiple of 4 spaces (${spaces}) outside parentheses/brackets`,
        });
      }
    }

    let inString = null;
    for (let col = 0; col < raw.length; col += 1) {
      const ch = raw[col];
      if (inString) {
        if (ch === '\\') {
          col += 1;
        } else if (ch === inString) {
          inString = null;
        }
        continue;
      }
      if (ch === '/' && raw[col + 1] === '/') {
        break;
      }
      if (ch === '"' || ch === "'") {
        inString = ch;
        continue;
      }
      if (ch in openToClose) {
        stack.push({ ch, line: lineNum, column: col + 1 });
      } else if (ch in closeToOpen) {
        const top = stack[stack.length - 1];
        if (!top || top.ch !== closeToOpen[ch]) {
          issues.push({
            line: lineNum,
            column: col + 1,
            severity: 'error',
            code: 'LOCAL_UNBALANCED',
            message: `Unmatched closing delimiter "${ch}"`,
          });
        } else {
          stack.pop();
        }
      }
    }
  }

  for (const unclosed of stack) {
    issues.push({
      line: unclosed.line,
      column: unclosed.column,
      severity: 'error',
      code: 'LOCAL_UNBALANCED',
      message: `Unclosed delimiter "${unclosed.ch}"`,
    });
  }

  return issues;
}

function formatMessage(message, ctx) {
  if (typeof message !== 'string') return String(message ?? '');
  if (!ctx || typeof ctx !== 'object') return message;
  return message.replace(/\{([^}]+)\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(ctx, key) ? String(ctx[key]) : match
  );
}

function formatDiagnostic(relPath, severity, entry) {
  const line = entry.start?.line ?? entry.line ?? 1;
  const col = entry.start?.column ?? entry.column ?? 1;
  const code = entry.code ?? 'PINE';
  const msg = formatMessage(entry.message, entry.ctx);
  return `${relPath}:${line}:${col} [${severity}] ${code}: ${msg}`;
}

async function compileWithTradingView(source) {
  const form = new FormData();
  form.append('source', source);

  const res = await fetch(TRANSLATE_LIGHT_URL, {
    method: 'POST',
    headers: {
      Origin: 'https://www.tradingview.com',
      Referer: 'https://www.tradingview.com/',
    },
    body: form,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`TradingView compiler HTTP ${res.status} ${res.statusText}`);
  }

  const data = await res.json();
  if (!data || data.success !== true || typeof data.result !== 'object' || data.result === null) {
    throw new Error('TradingView compiler returned an unexpected response payload');
  }

  return data.result;
}

async function main() {
  ensureProxyFlag();

  const { flags, paths } = parseArgs(process.argv.slice(2));
  const targets = paths.length > 0 ? paths : [DEFAULT_TARGET_DIR];
  const files = targets.flatMap(collectPineFiles);

  if (files.length === 0) {
    console.error('No .pine files found.');
    process.exit(1);
  }

  let hasFailure = false;

  for (const absPath of files) {
    const relPath = relative(process.cwd(), absPath) || absPath;
    const source = readFileSync(absPath, 'utf8');

    const offlineIssues = runOfflineChecks(source);
    for (const issue of offlineIssues) {
      console.error(formatDiagnostic(relPath, issue.severity, issue));
    }
    if (offlineIssues.length > 0) {
      hasFailure = true;
    }

    if (flags.offline) {
      if (offlineIssues.length === 0) {
        console.log(`OK ${relPath} (offline checks passed)`);
      }
      continue;
    }

    let result;
    try {
      result = await compileWithTradingView(source);
    } catch (err) {
      console.error(`${relPath}:1:1 [error] COMPILER_UNAVAILABLE: ${err.message}`);
      hasFailure = true;
      continue;
    }

    const errors = Array.isArray(result.errors) ? result.errors : [];
    const warnings = Array.isArray(result.warnings) ? result.warnings : [];

    for (const err of errors) {
      console.error(formatDiagnostic(relPath, 'error', err));
    }
    for (const warn of warnings) {
      console.error(formatDiagnostic(relPath, 'warning', warn));
    }

    if (errors.length > 0 || (!flags.allowWarnings && warnings.length > 0)) {
      hasFailure = true;
      continue;
    }

    if (offlineIssues.length === 0) {
      const varsCount = Array.isArray(result.variables) ? result.variables.length : 0;
      const scopesCount = Array.isArray(result.scopes) ? result.scopes.length : 0;
      console.log(
        `OK ${relPath} (0 errors, ${warnings.length} warnings, ${varsCount} vars, ${scopesCount} scopes)`
      );
    }
  }

  if (hasFailure) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
