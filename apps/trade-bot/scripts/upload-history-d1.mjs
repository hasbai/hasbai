// Safe-budget historical bar uploader for trade-bot D1.
// Uploads missing bars_1d first, then missing bars_5m strictly backward from MIN(ts)
// so historical coverage grows contiguously without gaps while staying under daily D1 write limits.
// Does NOT touch the signals table.
import { maintenanceDb, DEFAULT_BAR_LIMIT } from './d1-maintenance.mjs';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROWS_PER_STMT = 25;
const STMTS_PER_FILE = 40; // ~1,000 rows per SQL file chunk
const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);

const isRemote = args.includes('--remote');
const isLocal = args.includes('--local');
const isDryRun = args.includes('--dry-run');

function getArgValue(flag) {
  const idx = args.indexOf(flag);
  if (idx < 0 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

if (isRemote === isLocal) {
  console.error(
    'Usage: node scripts/upload-history-d1.mjs <--local --persist-to <dir> | --remote> [--file .local-trade-bot/QQQ-history.json] [--max-rows 16500] [--dry-run]',
  );
  process.exit(1);
}
const persistDir = getArgValue('--persist-to');
if (isLocal && !persistDir) {
  console.error('--local requires --persist-to <dir>');
  process.exit(1);
}

const filePath = resolve(getArgValue('--file') ?? join(root, '.local-trade-bot', 'QQQ-history.json'));
const maxRows = args.includes('--max-rows') ? Number(getArgValue('--max-rows')) : DEFAULT_BAR_LIMIT;
if (!Number.isSafeInteger(maxRows) || maxRows <= 0) throw new Error('--max-rows must be a positive integer.');

if (!existsSync(filePath)) {
  console.error(`History file not found: ${filePath}`);
  process.exit(1);
}

const dataset = JSON.parse(readFileSync(filePath, 'utf8'));
const symbol = String(dataset.symbol ?? 'QQQ').trim().toUpperCase();
if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) {
  console.error(`Invalid symbol in dataset: ${symbol}`);
  process.exit(1);
}
const bars5m = Array.isArray(dataset.bars5m) ? dataset.bars5m : [];
const bars1d = Array.isArray(dataset.bars1d) ? dataset.bars1d : [];

const { query: d1Query, apply } = await maintenanceDb(isRemote, persistDir);

function sqlVal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  return `'${String(v).replace(/'/g, "''")}'`;
}

function buildMultiRowInserts(table, cols, rows, toTuple) {
  const stmts = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_STMT) {
    const chunk = rows.slice(i, i + ROWS_PER_STMT);
    stmts.push({ rows: chunk.length, sql: `INSERT OR IGNORE INTO ${table} (${cols}) VALUES\n${chunk.map(toTuple).join(',\n')};` });
  }
  return stmts;
}

const existing1dRows = d1Query(`SELECT date FROM bars_1d WHERE symbol = ${sqlVal(symbol)} ORDER BY date ASC`);
const existing1dSet = new Set(existing1dRows.map((r) => r.date));
const range5m = d1Query(
  `SELECT ts AS min_ts FROM bars_5m WHERE symbol = ${sqlVal(symbol)} ORDER BY ts LIMIT 1`,
)[0] ?? { min_ts: null };

const missing1d = bars1d
  .filter((b) => !existing1dSet.has(b.date))
  .sort((a, b) => a.date.localeCompare(b.date));

const min5mTs = typeof range5m.min_ts === 'number' ? range5m.min_ts : null;
const candidate5m = (min5mTs !== null ? bars5m.filter((b) => b.ts < min5mTs) : bars5m).sort(
  (a, b) => b.ts - a.ts, // newest-first so coverage grows contiguously backward
);

const budget1d = Math.min(missing1d.length, maxRows);
const upload1d = missing1d.slice(0, budget1d);
const budget5m = Math.max(0, maxRows - upload1d.length);
// Keep newest-first order across SQL files so any partial failure never drops newer bars below MIN(ts).
const upload5m = candidate5m.slice(0, budget5m);
const remaining5mToUpload = Math.max(0, candidate5m.length - upload5m.length);

const upload5mOldest = upload5m.length > 0 ? upload5m[upload5m.length - 1] : null;
const upload5mNewest = upload5m.length > 0 ? upload5m[0] : null;
const newMin5mTs =
  upload5mOldest !== null
    ? min5mTs !== null
      ? Math.min(min5mTs, upload5mOldest.ts)
      : upload5mOldest.ts
    : min5mTs;

const tmpDir = mkdtempSync(join(tmpdir(), 'trade-bot-upload-'));
try {
  if (!isDryRun) {
    const allStmts = [
      ...buildMultiRowInserts(
        'bars_1d',
        'symbol, date, open, high, low, close, volume',
        upload1d,
        (b) => `(${sqlVal(symbol)}, ${sqlVal(b.date)}, ${sqlVal(b.open)}, ${sqlVal(b.high)}, ${sqlVal(b.low)}, ${sqlVal(b.close)}, ${sqlVal(b.volume)})`,
      ),
      ...buildMultiRowInserts(
        'bars_5m',
        'symbol, ts, open, high, low, close, volume',
        upload5m,
        (b) => `(${sqlVal(symbol)}, ${sqlVal(b.ts)}, ${sqlVal(b.open)}, ${sqlVal(b.high)}, ${sqlVal(b.low)}, ${sqlVal(b.close)}, ${sqlVal(b.volume)})`,
      ),
    ];

    let executedFiles = 0;
    for (let i = 0; i < allStmts.length; i += STMTS_PER_FILE) {
      const chunkFile = join(tmpDir, `chunk-${executedFiles}.sql`);
      const chunk = allStmts.slice(i, i + STMTS_PER_FILE);
      writeFileSync(chunkFile, chunk.map((stmt) => stmt.sql).join('\n') + '\n');
      // Table row plus the composite primary key index.
      await apply(chunkFile, 2 * chunk.reduce((sum, stmt) => sum + stmt.rows, 0));
      executedFiles++;
      console.error(`[upload] chunk ${executedFiles}/${Math.ceil(allStmts.length / STMTS_PER_FILE)} applied`);
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        mode: isRemote ? 'remote' : 'local',
        dryRun: isDryRun,
        symbol,
        maxRows,
        existing1dCount: existing1dRows.length,
        prevMin5mUtc: min5mTs !== null ? new Date(min5mTs).toISOString() : null,
        uploaded1d: upload1d.length,
        uploaded5m: upload5m.length,
        newMin5mUtc: newMin5mTs !== null ? new Date(newMin5mTs).toISOString() : null,
        upload5mRangeUtc:
          upload5mOldest && upload5mNewest
            ? [new Date(upload5mOldest.ts).toISOString(), new Date(upload5mNewest.ts).toISOString()]
            : null,
        remaining1dToUpload: Math.max(0, missing1d.length - upload1d.length),
        remaining5mToUpload,
        estimatedRowsWritten: 2 * (upload1d.length + upload5m.length),
        remainingRuns: Math.ceil((remaining5mToUpload + missing1d.length - upload1d.length) / maxRows),
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
