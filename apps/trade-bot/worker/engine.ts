import { formatSignalMessage, sendTelegramAlert } from './notify';
import { readSecret } from './secrets';
import { isMarketOpen24x5, utcDateOffset } from './session';
import { emptyEvalState, evaluateMarket, type TickerEvalState } from './signals';
import {
  backfillSignalOutcomes,
  commitEvaluation,
  countBars1d,
  getBars5mStats,
  getEnabledTickers,
  listPendingSignals,
  loadRecentBars1d,
  loadRecentBars5m,
  parseJson,
  readTickerState,
  recordTickerError,
  updateSignalDeliveryStatus,
  upsertBars1d,
  upsertBars5m,
} from './store';
import { fetchDailyEod, fetchIntraday5m, fetchSnapshot, TiingoError, type QuoteSnapshot } from './tiingo';

const DAY_MS = 86_400_000;
const LOOKBACK_5M_MS = 14 * DAY_MS;
const MAX_INTRADAY_WINDOW_DAYS = 20;
const MAX_CATCHUP_WINDOWS_PER_TICK = 4;
const PENDING_DELIVERY_TTL_MS = 6 * 3_600_000;

export function buildIntraday5mWindows(
  now: number,
  prevCount5m: number,
  latestBar5mTs: number | null,
): Array<{ startDate: string; endDate: string }> {
  const tomorrowUtc = utcDateOffset(now, 1);
  const bootstrapStart = utcDateOffset(now, -14);
  const defaultStart = utcDateOffset(now, -2);

  let startDate: string;
  if (prevCount5m < 500 || latestBar5mTs === null) {
    startDate =
      latestBar5mTs !== null && utcDateOffset(latestBar5mTs, -1) < bootstrapStart
        ? utcDateOffset(latestBar5mTs, -1)
        : bootstrapStart;
  } else {
    const resumeStart = utcDateOffset(latestBar5mTs, -1);
    startDate = resumeStart < defaultStart ? resumeStart : defaultStart;
  }

  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${tomorrowUtc}T00:00:00Z`);
  if (endMs <= startMs) {
    return [{ startDate, endDate: tomorrowUtc }];
  }

  const windows: Array<{ startDate: string; endDate: string }> = [];
  let cursorMs = startMs;
  while (cursorMs < endMs && windows.length < MAX_CATCHUP_WINDOWS_PER_TICK) {
    const nextMs = Math.min(cursorMs + MAX_INTRADAY_WINDOW_DAYS * DAY_MS, endMs);
    windows.push({
      startDate: utcDateOffset(cursorMs, 0),
      endDate: utcDateOffset(nextMs, 0),
    });
    cursorMs = nextMs;
  }
  return windows;
}

export type TickTickerResult = {
  symbol: string;
  ok: boolean;
  bars5mFetched: number;
  dailyFetched: number;
  signalsEmitted: number;
  signalsSent: number;
  outcomesUpdated: number;
  bootstrapped: boolean;
  error?: string;
};

export type TickAllResult = {
  ok: boolean;
  skipped?: 'market_closed' | 'missing_tiingo_key' | 'no_enabled_tickers';
  now: number;
  results: TickTickerResult[];
};

export async function tickAll(
  env: Env,
  opts?: { force?: boolean; notify?: boolean },
): Promise<TickAllResult> {
  const now = Date.now();
  const tiingoKey = await readSecret(env.TIINGO_API_KEY);
  if (!tiingoKey) {
    return { ok: false, skipped: 'missing_tiingo_key', now, results: [] };
  }

  const telegramToken = await readSecret(env.TELEGRAM_BOT_TOKEN);
  const telegramChatId = await readSecret(env.TELEGRAM_USER_ID);
  const baseUrl = env.TIINGO_BASE_URL || 'https://api.tiingo.com';
  const displayTz = env.ALERT_TIMEZONE || 'Asia/Shanghai';
  const shouldNotify = opts?.notify !== false;

  const symbols = await getEnabledTickers(env.DB, env.DEFAULT_TICKERS || 'QQQ');
  if (symbols.length === 0) {
    return { ok: true, skipped: 'no_enabled_tickers', now, results: [] };
  }
  const states = await Promise.all(symbols.map((sym) => readTickerState(env.DB, sym)));
  const allBootstrapped = states.every((s) => (s?.last_5m_ts ?? 0) > 0);

  if (!opts?.force && !isMarketOpen24x5(now) && allBootstrapped) {
    return { ok: true, skipped: 'market_closed', now, results: [] };
  }

  const todayUtc = utcDateOffset(now, 0);
  const tomorrowUtc = utcDateOffset(now, 1);
  const results: TickTickerResult[] = [];

  for (let idx = 0; idx < symbols.length; idx++) {
    const symbol = symbols[idx];
    const stateRow = states[idx];
    const result = await tickTicker(env.DB, symbol, stateRow, {
      baseUrl,
      tiingoKey,
      telegramToken,
      telegramChatId,
      displayTz,
      now,
      todayUtc,
      tomorrowUtc,
      shouldNotify,
    });
    results.push(result);
  }

  return {
    ok: results.every((r) => r.ok),
    now,
    results,
  };
}

async function tickTicker(
  db: D1Database,
  symbol: string,
  stateRow: Awaited<ReturnType<typeof readTickerState>>,
  ctx: {
    baseUrl: string;
    tiingoKey: string;
    telegramToken: string | null;
    telegramChatId: string | null;
    displayTz: string;
    now: number;
    todayUtc: string;
    tomorrowUtc: string;
    shouldNotify: boolean;
  },
): Promise<TickTickerResult> {
  const { baseUrl, tiingoKey, telegramToken, telegramChatId, displayTz, now, todayUtc, tomorrowUtc, shouldNotify } = ctx;
  let bars5mFetched = 0;
  let dailyFetched = 0;

  try {
    const [stats5m, prevCount1d] = await Promise.all([
      getBars5mStats(db, symbol),
      countBars1d(db, symbol),
    ]);

    const windows = buildIntraday5mWindows(now, stats5m.count, stats5m.latestTs);
    for (const w of windows) {
      const incoming5m = await fetchIntraday5m(baseUrl, tiingoKey, symbol, w.startDate, w.endDate);
      await upsertBars5m(db, symbol, incoming5m);
      bars5mFetched += incoming5m.length;
    }

    // If an extreme outage exceeded the per-tick catch-up cap, wait for the next tick to finish filling gaps before advancing state.
    if (windows[windows.length - 1].endDate < tomorrowUtc) {
      return {
        symbol,
        ok: true,
        bars5mFetched,
        dailyFetched,
        signalsEmitted: 0,
        signalsSent: 0,
        outcomesUpdated: 0,
        bootstrapped: false,
      };
    }

    let lastDailyFetchDate = stateRow?.last_daily_fetch_date ?? null;
    if (prevCount1d < 60 || lastDailyFetchDate !== todayUtc) {
      const incoming1d = await fetchDailyEod(baseUrl, tiingoKey, symbol, utcDateOffset(now, -120));
      await upsertBars1d(db, symbol, incoming1d);
      dailyFetched = incoming1d.length;
      lastDailyFetchDate = todayUtc;
    }

    let snapshot: QuoteSnapshot | null = parseJson<QuoteSnapshot | null>(stateRow?.snapshot_json ?? null, null);
    try {
      const fresh = await fetchSnapshot(baseUrl, tiingoKey, symbol);
      if (fresh) snapshot = fresh;
    } catch (snapError) {
      console.warn({
        event: 'tiingo_snapshot_failed',
        symbol,
        code: snapError instanceof TiingoError ? snapError.code : 'unknown',
        status: snapError instanceof TiingoError ? snapError.status : undefined,
      });
    }

    const prevEvalState: TickerEvalState = stateRow
      ? {
          last5mTs: stateRow.last_5m_ts,
          last15mTs: stateRow.last_15m_ts,
          last1hTs: stateRow.last_1h_ts,
          last1hDir: stateRow.last_1h_dir === 1 || stateRow.last_1h_dir === -1 ? stateRow.last_1h_dir : 0,
          cooldowns: parseJson<Record<string, number>>(stateRow.cooldowns_json, {}),
        }
      : emptyEvalState();

    const bootstrapped = prevEvalState.last5mTs === 0;
    const [bars5m, bars1d] = await Promise.all([
      loadRecentBars5m(db, symbol, now - LOOKBACK_5M_MS),
      loadRecentBars1d(db, symbol),
    ]);

    const { signals, nextState, metrics } = evaluateMarket({
      symbol,
      bars5m,
      bars1d,
      snapshot,
      prevState: prevEvalState,
    });

    await commitEvaluation(db, {
      symbol,
      state: nextState,
      lastDailyFetchDate,
      lastPollAt: now,
      snapshot,
      metrics,
      previousMetricsJson: stateRow?.metrics_json ?? null,
      signals,
      initialDeliveryStatus: shouldNotify ? 'pending' : 'dry_run',
      now,
    });

    let signalsSent = 0;
    if (shouldNotify) {
      const pending = await listPendingSignals(db, symbol);
      let rateLimitedUntil = 0;
      for (const item of pending) {
        if (now - item.createdAt > PENDING_DELIVERY_TTL_MS) {
          await updateSignalDeliveryStatus(db, item.id, 'expired');
          continue;
        }
        if (item.retryAfterMs !== null && item.retryAfterMs > now) {
          continue;
        }
        if (rateLimitedUntil > now) {
          await updateSignalDeliveryStatus(db, item.id, `retry:${rateLimitedUntil}`);
          continue;
        }
        const text = formatSignalMessage(item.signal, displayTz);
        const delivery = await sendTelegramAlert({ botToken: telegramToken, chatId: telegramChatId }, text);
        if (delivery.status === 'retry') {
          const nextRetryAt = now + delivery.retryAfterSeconds * 1000;
          rateLimitedUntil = Math.max(rateLimitedUntil, nextRetryAt);
          await updateSignalDeliveryStatus(db, item.id, `retry:${nextRetryAt}`);
        } else {
          await updateSignalDeliveryStatus(db, item.id, delivery.status);
          if (delivery.ok) signalsSent++;
        }
      }
    }

    const outcomesUpdated = await backfillSignalOutcomes(db, symbol, bars5m);

    return {
      symbol,
      ok: true,
      bars5mFetched,
      dailyFetched,
      signalsEmitted: signals.length,
      signalsSent,
      outcomesUpdated,
      bootstrapped,
    };
  } catch (error) {
    const safeError =
      error instanceof TiingoError
        ? `tiingo_${error.code}${error.status ? `_${error.status}` : ''}`
        : error instanceof Error
          ? error.name
          : 'unknown_error';
    console.warn({ event: 'trade_bot_ticker_error', symbol, error: safeError });
    await recordTickerError(db, symbol, now, safeError);
    return {
      symbol,
      ok: false,
      bars5mFetched,
      dailyFetched,
      signalsEmitted: 0,
      signalsSent: 0,
      outcomesUpdated: 0,
      bootstrapped: false,
      error: safeError,
    };
  }
}
