import { observeRequest } from '@hasbai/observability';
import { tickAll } from './engine';
import { isMarketOpen24x5 } from './session';
import { getHealthSummary } from './store';

function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return observeRequest(request, 'trade-bot', env.VERSION?.id, async () => {
      const path = new URL(request.url).pathname;
      if (path === '/health' && request.method === 'GET') {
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
      return json({ error: '接口不存在' }, 404);
    });
  },

  scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    const work = tickAll(env)
      .then((res) => {
        console.info({
          event: 'trade_bot_tick',
          ok: res.ok,
          skipped: res.skipped ?? null,
          tickers: res.results.map((r) => ({
            symbol: r.symbol,
            ok: r.ok,
            bars5m: r.bars5mFetched,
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
