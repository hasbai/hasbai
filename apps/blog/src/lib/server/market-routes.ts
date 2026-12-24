import { Hono } from "hono";
import { z } from "zod";
import type { BlogBindings } from "./http";

const symbolSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9.-]{0,9}$/)
  .default("QQQ");

const chartQuerySchema = z.object({
  symbol: symbolSchema,
  tf: z.enum(["5m", "15m", "1h", "1d"]).default("15m"),
  before: z.coerce.number().int().positive().max(253402300799).optional(),
  days: z.coerce.number().int().min(1).max(365).optional(),
});

const signalsQuerySchema = z.object({
  symbol: symbolSchema,
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const DEFAULT_TRADE_BOT_ORIGIN = "https://trade-bot.hasbai.xyz";

export async function fetchTradeBot(
  platform: App.Platform | undefined,
  pathWithQuery: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const envOrigin =
    typeof process !== "undefined" ? process.env?.TRADE_BOT_API_URL?.replace(/\/+$/, "") : undefined;
  if (envOrigin) {
    return fetchImpl(
      new Request(`${envOrigin}${pathWithQuery}`, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      }),
    );
  }
  const binding = (platform?.env as { TRADE_BOT_SERVICE?: { fetch: typeof fetch } } | undefined)
    ?.TRADE_BOT_SERVICE;
  const request = new Request(`${DEFAULT_TRADE_BOT_ORIGIN}${pathWithQuery}`, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  return binding ? binding.fetch(request) : fetchImpl(request);
}

async function proxyMarket(
  platform: App.Platform | undefined,
  pathWithQuery: string,
): Promise<{ status: number; body: unknown; cacheControl: string }> {
  try {
    const upstream = await fetchTradeBot(platform, pathWithQuery);
    if (!upstream.ok) {
      return {
        status: 503,
        body: { message: "行情数据暂时不可用" },
        cacheControl: "no-store",
      };
    }
    const body = await upstream.json();
    return {
      status: 200,
      body,
      cacheControl: "public, max-age=30, s-maxage=60",
    };
  } catch {
    return {
      status: 503,
      body: { message: "行情数据暂时不可用" },
      cacheControl: "no-store",
    };
  }
}

export const marketRoutes = new Hono<{ Bindings: BlogBindings }>();

marketRoutes.get("/api/market/overview", async (c) => {
  const res = await proxyMarket(c.env.platform, "/api/market/overview");
  c.header("Cache-Control", res.cacheControl);
  return c.json(res.body, res.status as 200 | 503);
});

marketRoutes.get("/api/market/chart", async (c) => {
  const parsed = chartQuerySchema.safeParse({
    symbol: c.req.query("symbol") || undefined,
    tf: c.req.query("tf") || undefined,
    before: c.req.query("before"),
    days: c.req.query("days") || undefined,
  });
  if (!parsed.success) {
    return c.json({ message: "图表参数无效" }, 400);
  }
  const qs = new URLSearchParams({
    symbol: parsed.data.symbol,
    tf: parsed.data.tf,
  });
  if (parsed.data.days !== undefined) qs.set("days", String(parsed.data.days));
  if (parsed.data.before !== undefined) qs.set("before", String(parsed.data.before));
  const res = await proxyMarket(c.env.platform, `/api/market/chart?${qs.toString()}`);
  c.header("Cache-Control", res.cacheControl);
  return c.json(res.body, res.status as 200 | 503);
});

marketRoutes.get("/api/market/signals", async (c) => {
  const parsed = signalsQuerySchema.safeParse({
    symbol: c.req.query("symbol") || undefined,
    limit: c.req.query("limit") || undefined,
  });
  if (!parsed.success) {
    return c.json({ message: "信号参数无效" }, 400);
  }
  const qs = new URLSearchParams({
    symbol: parsed.data.symbol,
    limit: String(parsed.data.limit),
  });
  const res = await proxyMarket(c.env.platform, `/api/market/signals?${qs.toString()}`);
  c.header("Cache-Control", res.cacheControl);
  return c.json(res.body, res.status as 200 | 503);
});
