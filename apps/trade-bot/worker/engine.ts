import { formatSignalMessage, sendTelegramAlert } from './notify';
import { readSecret } from './secrets';
import { isMarketOpen24x5, utcDateOffset } from './session';
import { emptyEvalState, evaluateMarket, type TickerEvalState, type TickerMetricsSnapshot } from './signals';
import {
  acquireTickerLease,
  areAllTickersBootstrapped,
  backfillSignalOutcomes,
  commitEvaluation,
  getBars1dStats,
  getBars5mStats,
  getEnabledTickers,
  getNextBar5mTs,
  listPendingSignals,
  loadRecentBars1d,
  loadRecentBars5m,
  parseJson,
  readTickerState,
  recordTickerError,
  releaseTickerLease,
  saveIntradayCatchupDate,
  updateSignalDeliveryStatus,
  upsertBars1d,
  upsertBars5m,
} from './store';
import { fetchDailyEod, fetchIntraday5m, fetchSnapshot, TiingoError, type Bar, type QuoteSnapshot } from './tiingo';

const DAY_MS = 86_400_000;
const LOOKBACK_5M_MS = 14 * DAY_MS;
const MAX_INTRADAY_WINDOW_DAYS = 20;
const MAX_CATCHUP_WINDOWS_PER_TICK = 4;
const EVAL_CHUNK_MS = 7 * DAY_MS;
const MAX_EVAL_CHUNKS_PER_TICK = 4;
const LEASE_TTL_MS = 4 * 60_000;
const PENDING_DELIVERY_TTL_MS = 6 * 3_600_000;

export function buildIntraday5mWindows(
  now: number,
  prevCount5m: number,
  latestBar5mTs: number | null,
  catchupDate?: string | null,
): Array<{ startDate: string; endDate: string }> {
  const tomorrowUtc = utcDateOffset(now, 1);
  const bootstrapStart = utcDateOffset(now, -14);
  const defaultStart = utcDateOffset(now, -2);

  let baseStart: string;
  if (prevCount5m < 500 || latestBar5mTs === null) {
    baseStart =
      latestBar5mTs !== null && utcDateOffset(latestBar5mTs, -1) < bootstrapStart
        ? utcDateOffset(latestBar5mTs, -1)
        : bootstrapStart;
  } else {
    const resumeStart = utcDateOffset(latestBar5mTs, -1);
    baseStart = resumeStart < defaultStart ? resumeStart : defaultStart;
  }

  let startDate = baseStart;
  if (catchupDate && /^\d{4}-\d{2}-\d{2}$/.test(catchupDate) && catchupDate > baseStart) {
    startDate = catchupDate < defaultStart ? catchupDate : defaultStart;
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

export function computeDailyStartDate(now: number, _prevCount1d: number, latestDate: string | null): string {
  const defaultStart = utcDateOffset(now, -120);
  if (!latestDate) return defaultStart;
  const latestMs = Date.parse(`${latestDate}T00:00:00Z`);
  if (!Number.isFinite(latestMs)) return defaultStart;
  const resumeStart = utcDateOffset(latestMs, -5);
  return resumeStart < defaultStart ? resumeStart : defaultStart;
}

export type TickTickerResult = {
  symbol: string;
  ok: boolean;
  skipped?: 'locked';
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

  if (!opts?.force && !isMarketOpen24x5(now)) {
    const allBootstrapped = await areAllTickersBootstrapped(env.DB, symbols);
    if (allBootstrapped) {
      return { ok: true, skipped: 'market_closed', now, results: [] };
    }
  }

  const todayUtc = utcDateOffset(now, 0);
  const tomorrowUtc = utcDateOffset(now, 1);
  const results: TickTickerResult[] = [];

  for (const symbol of symbols) {
    const result = await tickTicker(env.DB, symbol, {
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
  const leaseOwner = crypto.randomUUID();
  const acquired = await acquireTickerLease(db, symbol, leaseOwner, now, LEASE_TTL_MS);
  if (!acquired) {
    return {
      symbol,
      ok: true,
      skipped: 'locked',
      bars5mFetched: 0,
      dailyFetched: 0,
      signalsEmitted: 0,
      signalsSent: 0,
      outcomesUpdated: 0,
      bootstrapped: false,
    };
  }

  let bars5mFetched = 0;
  let dailyFetched = 0;

  try {
    const stateRow = await readTickerState(db, symbol);
    const prevMetrics = parseJson<TickerMetricsSnapshot | null>(stateRow?.metrics_json ?? null, null);
    let previousMetricsJson = stateRow?.metrics_json ?? null;
    const [stats5m, stats1d] = await Promise.all([
      getBars5mStats(db, symbol),
      getBars1dStats(db, symbol),
    ]);

    const windows = buildIntraday5mWindows(
      now,
      stats5m.count,
      stats5m.latestTs,
      prevMetrics?.intradayCatchupDate ?? null,
    );
    for (const w of windows) {
      const incoming5m = await fetchIntraday5m(baseUrl, tiingoKey, symbol, w.startDate, w.endDate);
      await upsertBars5m(db, symbol, incoming5m);
      bars5mFetched += incoming5m.length;
      if (w.endDate < tomorrowUtc) {
        previousMetricsJson = await saveIntradayCatchupDate(
          db,
          symbol,
          leaseOwner,
          w.endDate,
          previousMetricsJson,
          now,
        );
      }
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

    if (prevMetrics?.intradayCatchupDate) {
      const { intradayCatchupDate: _cleared, ...rest } = prevMetrics;
      previousMetricsJson = JSON.stringify(rest);
    }

    let lastDailyFetchDate = stateRow?.last_daily_fetch_date ?? null;
    if (stats1d.count < 60 || lastDailyFetchDate !== todayUtc) {
      const dailyStart = computeDailyStartDate(now, stats1d.count, stats1d.latestDate);
      const incoming1d = await fetchDailyEod(baseUrl, tiingoKey, symbol, dailyStart);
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

    let cursorState: TickerEvalState = stateRow
      ? {
          last5mTs: stateRow.last_5m_ts,
          last15mTs: stateRow.last_15m_ts,
          last1hTs: stateRow.last_1h_ts,
          last1hDir: stateRow.last_1h_dir === 1 || stateRow.last_1h_dir === -1 ? stateRow.last_1h_dir : 0,
          cooldowns: parseJson<Record<string, number>>(stateRow.cooldowns_json, {}),
          st1h: prevMetrics?.st1h,
          st15m: prevMetrics?.st15m,
        }
      : emptyEvalState();

    const bootstrapped = cursorState.last5mTs === 0;
    const dailySinceDate = utcDateOffset(bootstrapped ? now : Math.min(cursorState.last5mTs, now), -120);
    const bars1d = await loadRecentBars1d(db, symbol, dailySinceDate);
    let totalSignalsEmitted = 0;
    let latestChunkBars5m: Bar[] = [];
    let leaseLost = false;

    if (bootstrapped) {
      const bars5m = await loadRecentBars5m(db, symbol, now - LOOKBACK_5M_MS);
      const { signals, nextState, metrics } = evaluateMarket({
        symbol,
        bars5m,
        bars1d,
        snapshot,
        prevState: cursorState,
      });
      const committed = await commitEvaluation(db, {
        symbol,
        state: nextState,
        lastDailyFetchDate,
        lastPollAt: now,
        snapshot,
        metrics,
        previousMetricsJson,
        signals,
        initialDeliveryStatus: shouldNotify ? 'pending' : 'dry_run',
        now,
        leaseOwner,
      });
      if (!committed) leaseLost = true;
      latestChunkBars5m = bars5m;
    } else {
      for (let chunk = 0; chunk < MAX_EVAL_CHUNKS_PER_TICK; chunk++) {
        const sinceTs = cursorState.last5mTs - LOOKBACK_5M_MS;
        let targetEndTs = cursorState.last5mTs + EVAL_CHUNK_MS;
        let isFinalChunk = targetEndTs >= now;
        let chunkBars = await loadRecentBars5m(db, symbol, sinceTs, isFinalChunk ? undefined : targetEndTs);

        if (!isFinalChunk && (chunkBars.length === 0 || chunkBars[chunkBars.length - 1].ts <= cursorState.last5mTs)) {
          const nextTs = await getNextBar5mTs(db, symbol, cursorState.last5mTs);
          if (nextTs === null) {
            isFinalChunk = true;
            chunkBars = await loadRecentBars5m(db, symbol, sinceTs);
          } else {
            targetEndTs = nextTs + EVAL_CHUNK_MS;
            isFinalChunk = targetEndTs >= now;
            chunkBars = await loadRecentBars5m(db, symbol, sinceTs, isFinalChunk ? undefined : targetEndTs);
          }
        }

        const { signals, nextState, metrics } = evaluateMarket({
          symbol,
          bars5m: chunkBars,
          bars1d,
          snapshot,
          prevState: cursorState,
        });
        const committed = await commitEvaluation(db, {
          symbol,
          state: nextState,
          lastDailyFetchDate,
          lastPollAt: now,
          snapshot,
          metrics,
          previousMetricsJson,
          signals,
          initialDeliveryStatus: shouldNotify ? 'pending' : 'dry_run',
          now,
          leaseOwner,
        });
        if (!committed) {
          leaseLost = true;
          break;
        }
        totalSignalsEmitted += signals.length;
        latestChunkBars5m = chunkBars;
        previousMetricsJson = metrics ? JSON.stringify(metrics) : previousMetricsJson;
        cursorState = nextState;

        if (isFinalChunk) break;
        const moreTs = await getNextBar5mTs(db, symbol, cursorState.last5mTs);
        if (moreTs === null) break;
      }
    }

    if (leaseLost) {
      return {
        symbol,
        ok: true,
        skipped: 'locked',
        bars5mFetched,
        dailyFetched,
        signalsEmitted: totalSignalsEmitted,
        signalsSent: 0,
        outcomesUpdated: 0,
        bootstrapped,
      };
    }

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

    const outcomesUpdated = await backfillSignalOutcomes(db, symbol, latestChunkBars5m);

    return {
      symbol,
      ok: true,
      bars5mFetched,
      dailyFetched,
      signalsEmitted: totalSignalsEmitted,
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
    await recordTickerError(db, symbol, now, safeError, leaseOwner);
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
  } finally {
    await releaseTickerLease(db, symbol, leaseOwner).catch(() => {});
  }
}
