import { observeRequest } from '@hasbai/observability';
import { tickAll } from './engine';
import {
  getMarketChart,
  getMarketOverview,
  getMarketSignals,
  normalizeDays,
  normalizeSymbol,
  normalizeTimeframe,
} from './market';
import { isMarketOpen24x5 } from './session';
import { getHealthSummary } from './store';

const MARKET_CACHE_TTL_SEC = 60;

function json(data: unknown, status = 200, cacheControl = 'no-store'): Response {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': cacheControl },
  });
}

async function withEdgeCache(
  cacheKeyUrl: string,
  ctx: ExecutionContext,
  loader: () => Promise<Response>,
): Promise<Response> {
  let cache: Cache | null = null;
  try {
    cache = (caches as unknown as { default?: Cache }).default ?? null;
  } catch {
    cache = null;
  }
  const cacheReq = new Request(cacheKeyUrl, { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(cacheReq);
      if (hit) return hit;
    } catch {
      /* Continue without cache if unavailable in local test runtime. */
    }
  }
  const response = await loader();
  if (cache && response.status === 200) {
    try {
      ctx.waitUntil(cache.put(cacheReq, response.clone()));
    } catch {
      /* Ignore cache write errors in local test runtime. */
    }
  }
  return response;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return observeRequest(request, 'trade-bot', env.VERSION?.id, async () => {
      const url = new URL(request.url);
      const path = url.pathname;
      if (request.method !== 'GET') {
        return json({ error: '接口不存在' }, 404);
      }

      if (path === '/health') {
        const now = Date.now();
        try {
          const summary = await getHealthSummary(env.DB, env.DEFAULT_TICKERS || 'QQQ');
          return json({
            ok: true,
            service: 'trade-bot',
            version: env.VERSION?.id,
            marketOpen24x5: isMarketOpen24x5(now),
            ...summary,
          });
        } catch (error) {
          console.error({
            event: 'trade_bot_health_error',
            error: error instanceof Error ? error.name : 'unknown',
          });
          return json({ ok: false, service: 'trade-bot', version: env.VERSION?.id }, 503);
        }
      }

      if (path === '/api/market/overview') {
        const cacheKey = 'https://trade-bot.hasbai.xyz/api/market/overview';
        return withEdgeCache(cacheKey, ctx, async () => {
          try {
            const data = await getMarketOverview(env.DB, env.DEFAULT_TICKERS || 'QQQ');
            return json(data, 200, `public, max-age=${MARKET_CACHE_TTL_SEC}, s-maxage=${MARKET_CACHE_TTL_SEC}`);
          } catch (error) {
            console.error({
              event: 'trade_bot_overview_error',
              error: error instanceof Error ? error.name : 'unknown',
            });
            return json({ ok: false, error: '行情概览暂时不可用' }, 503);
          }
        });
      }

      if (path === '/api/market/chart') {
        const symbol = normalizeSymbol(url.searchParams.get('symbol'), 'QQQ');
        const tf = normalizeTimeframe(url.searchParams.get('tf'));
        const days = normalizeDays(tf, url.searchParams.get('days'));
        const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : undefined;
        if (before !== undefined && (!Number.isInteger(before) || before <= 0 || before > 253402300799)) {
          return json({ error: '图表参数无效' }, 400);
        }
        const cacheKey = `https://trade-bot.hasbai.xyz/api/market/chart?symbol=${encodeURIComponent(symbol)}&tf=${tf}&days=${days}${before ? `&before=${before}` : ''}`;
        return withEdgeCache(cacheKey, ctx, async () => {
          try {
            const data = await getMarketChart(env.DB, { symbol, tf, days, before });
            return json(data, 200, `public, max-age=${MARKET_CACHE_TTL_SEC}, s-maxage=${MARKET_CACHE_TTL_SEC}`);
          } catch (error) {
            console.error({
              event: 'trade_bot_chart_error',
              symbol,
              tf,
              error: error instanceof Error ? error.name : 'unknown',
            });
            return json({ ok: false, error: '图表数据暂时不可用' }, 503);
          }
        });
      }

      if (path === '/api/market/signals') {
        const symbol = normalizeSymbol(url.searchParams.get('symbol'), 'QQQ');
        const rawLimit = Number(url.searchParams.get('limit'));
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.max(1, Math.round(rawLimit))) : 100;
        const cacheKey = `https://trade-bot.hasbai.xyz/api/market/signals?symbol=${encodeURIComponent(symbol)}&limit=${limit}`;
        return withEdgeCache(cacheKey, ctx, async () => {
          try {
            const data = await getMarketSignals(env.DB, { symbol, limit });
            return json(data, 200, `public, max-age=${MARKET_CACHE_TTL_SEC}, s-maxage=${MARKET_CACHE_TTL_SEC}`);
          } catch (error) {
            console.error({
              event: 'trade_bot_signals_error',
              symbol,
              error: error instanceof Error ? error.name : 'unknown',
            });
            return json({ ok: false, error: '信号数据暂时不可用' }, 503);
          }
        });
      }

      return json({ error: '接口不存在' }, 404);
    });
  },

  scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    const BAR_SETTLE_DELAY_MS = 8_000;
    const msIntoBucket = Date.now() % 300_000;
    const settleWaitMs = msIntoBucket < BAR_SETTLE_DELAY_MS ? BAR_SETTLE_DELAY_MS - msIntoBucket : 0;

    const work = (settleWaitMs > 0
      ? new Promise<void>((resolve) => setTimeout(resolve, settleWaitMs))
      : Promise.resolve()
    )
      .then(() => tickAll(env))
      .then((res) => {
        console.info({
          event: 'trade_bot_tick',
          ok: res.ok,
          skipped: res.skipped ?? null,
          tickers: res.results.map((r) => ({
            symbol: r.symbol,
            ok: r.ok,
            bars5m: r.bars5mFetched,
            barRowsWritten: r.barRowsWritten,
            daily: r.dailyFetched,
            emitted: r.signalsEmitted,
            sent: r.signalsSent,
            outcomes: r.outcomesUpdated,
            bootstrapped: r.bootstrapped,
            ...(r.skipped ? { skipped: r.skipped } : {}),
            ...(r.error ? { error: r.error } : {}),
          })),
        });
      })
      .catch((error) => {
        console.error({
          event: 'trade_bot_tick_failed',
          error: error instanceof Error ? error.name : 'unknown',
        });
      });
    ctx.waitUntil(work);
  },
} satisfies ExportedHandler<Env>;
