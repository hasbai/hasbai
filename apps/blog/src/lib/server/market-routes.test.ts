import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { BlogBindings } from "./http";
import { fetchTradeBot, marketRoutes } from "./market-routes";

function makeApp(platform?: App.Platform) {
  const app = new Hono<{ Bindings: BlogBindings }>();
  app.use("*", async (c, next) => {
    c.env = { platform };
    await next();
  });
  app.route("/", marketRoutes);
  return app;
}

describe("marketRoutes", () => {
  it("dispatches through TRADE_BOT_SERVICE binding when TRADE_BOT_API_URL is unset", async () => {
    const prev = process.env.TRADE_BOT_API_URL;
    delete process.env.TRADE_BOT_API_URL;
    try {
      const fetchMock = vi.fn(async (req: Request) => {
        expect(req.url).toBe("https://trade-bot.hasbai.xyz/api/market/chart?symbol=QQQ&tf=15m&days=7&before=1798071300");
        return Response.json({ ok: true, symbol: "QQQ", tf: "15m", candles: [] });
      });
      const platform = {
        env: { TRADE_BOT_SERVICE: { fetch: fetchMock } },
      } as unknown as App.Platform;

      const app = makeApp(platform);
      const res = await app.request("/api/market/chart?symbol=qqq&tf=15m&days=7&before=1798071300");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, symbol: "QQQ", tf: "15m", candles: [] });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      if (prev !== undefined) process.env.TRADE_BOT_API_URL = prev;
    }
  });

  it("rejects invalid query parameters with 400", async () => {
    const app = makeApp();
    expect((await app.request("/api/market/chart?before=-1")).status).toBe(400);
    expect((await app.request("/api/market/chart?tf=4h")).status).toBe(400);
    expect((await app.request("/api/market/chart?symbol=bad;sql")).status).toBe(400);
    expect((await app.request("/api/market/signals?limit=999")).status).toBe(400);
  });

  it("returns 503 when upstream trade-bot fails or throws", async () => {
    const prev = process.env.TRADE_BOT_API_URL;
    delete process.env.TRADE_BOT_API_URL;
    try {
      const platform = {
        env: {
          TRADE_BOT_SERVICE: {
            fetch: async () => new Response("boom", { status: 500 }),
          },
        },
      } as unknown as App.Platform;
      const app = makeApp(platform);
      const res = await app.request("/api/market/overview");
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ message: "行情数据暂时不可用" });

      const throwing = {
        env: {
          TRADE_BOT_SERVICE: {
            fetch: async () => {
              throw new Error("network down");
            },
          },
        },
      } as unknown as App.Platform;
      const res2 = await makeApp(throwing).request("/api/market/signals?symbol=QQQ");
      expect(res2.status).toBe(503);
    } finally {
      if (prev !== undefined) process.env.TRADE_BOT_API_URL = prev;
    }
  });

  it("falls back to TRADE_BOT_API_URL when service binding is absent", async () => {
    const prev = process.env.TRADE_BOT_API_URL;
    process.env.TRADE_BOT_API_URL = "http://127.0.0.1:4180/trade-bot";
    try {
      const fetchImpl = vi.fn(async (req: Request) => {
        expect(req.url).toBe("http://127.0.0.1:4180/trade-bot/api/market/overview");
        return Response.json({ ok: true });
      }) as unknown as typeof fetch;
      const res = await fetchTradeBot(undefined, "/api/market/overview", fetchImpl);
      expect(res.status).toBe(200);
    } finally {
      if (prev === undefined) delete process.env.TRADE_BOT_API_URL;
      else process.env.TRADE_BOT_API_URL = prev;
    }
  });

  it("prefers TRADE_BOT_API_URL over a stub TRADE_BOT_SERVICE when explicitly set", async () => {
    const prev = process.env.TRADE_BOT_API_URL;
    process.env.TRADE_BOT_API_URL = "http://127.0.0.1:4180/trade-bot";
    try {
      const bindingFetch = vi.fn(async () => new Response("stub error", { status: 503 }));
      const fetchImpl = vi.fn(async (req: Request) => {
        expect(req.url).toBe("http://127.0.0.1:4180/trade-bot/api/market/overview");
        return Response.json({ ok: true });
      }) as unknown as typeof fetch;
      const platform = {
        env: { TRADE_BOT_SERVICE: { fetch: bindingFetch } },
      } as unknown as App.Platform;
      const res = await fetchTradeBot(platform, "/api/market/overview", fetchImpl);
      expect(res.status).toBe(200);
      expect(bindingFetch).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.TRADE_BOT_API_URL;
      else process.env.TRADE_BOT_API_URL = prev;
    }
  });
});
