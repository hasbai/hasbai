# Trade Bot 24×5 自动盯盘

`apps/trade-bot` 是无前端的 Cloudflare Worker（`trade-bot.hasbai.xyz`），通过 Tiingo 24×5 Consolidated Real-Time API 自动盯盘美股标的（默认 `QQQ`），将完整 K 线、告警信号与 `1h/4h/12h/24h` 方向性胜率回填结果持久化至 Cloudflare D1（`trade-bot`），并复用 Secrets Store 凭据经 `@hasbai/messaging` 向 Telegram 推送通知。

## 架构与约束

- **调度**：Cron Trigger `*/5 * * * *` 驱动 `tickAll()`。美东周五 `20:05` 至周日 `19:55` 自动跳过外部请求。
- **无管理令牌**：仅公开只读 `GET /health` 与 `GET /api/market/{overview,chart,signals}`（Edge 缓存 60s，不含密钥或内部 SuperTrend 种子），不暴露未鉴权写接口。
- **D1 读写优化**：`0003_optimize_indexes.sql` 移除冗余 `bars_5m_symbol_ts_idx`（复用主键 `(symbol, ts)` B-tree），新增待投递部分索引 `signals_pending_idx`；稳态轮询仅拉取与写入最近重叠窗口（`ON CONFLICT ... DO UPDATE ... WHERE` 仅在数值变更时写盘），使用 `ORDER BY ... DESC LIMIT 1` 替代全表 `COUNT(*)`，无新 K 线时短路跳过重算。
- **历史信号一次性回填**：`node scripts/backfill-signals.mjs --remote`（可先用 `--local --persist-to <dir>` 或 `--dry-run` 验证）以 `delivery_status = 'backfill'` 幂等写入最近信号与前向收益，不会触发 Telegram 补发。
- **不接管 Webhook**：复用 `saki_main_bot` 时仅做单向 `sendMessage` 推送，**严禁调用 `setWebhook`**（Webhook 归属 `tavern.hasbai.xyz`）。
- **Secrets Store 共享复用**（`default_secrets_store`）：
  - `TIINGO_API_KEY`
  - `TELEGRAM_BOT_TOKEN`
  - `TELEGRAM_USER_ID`
- **Traces 关闭**：因 Telegram Bot API URL 路径包含令牌，`observability.traces` 必须保持关闭。

## 四层指标与信号

| 层级 | 周期 | 规则 | 信号与 `direction` |
| --- | --- | --- | --- |
| 宏观背景 | `1D` | `EMA20 / EMA50`、`ATR14`、`RSI14`、昨高/昨低接近标注 | 仅附加为背景 |
| 主趋势 | `1H` | `SuperTrend(10, 3.0)`（已收盘 K 线） | `TREND_BULL (+1)` / `TREND_BEAR (-1)` |
| 顺势信号 | `15m` | 顺 `1H` + `24h VWAP` + `SuperTrend(10, 2.5)` 翻转或 `BB/KC Squeeze` 释放 + `RSI` 过滤 + 点差/最小量门控 + 2h 冷却 | `ENTRY_LONG (+1)` / `ENTRY_SHORT (-1)` |
| 异动与衰竭 | `5m` / `15m` | 分时段 `RVOL >= 2.0` + 最小量 + 点差过滤 + 1h 冷却；`15m RSI <= 24 / >= 78` 放量（4h 冷却） | `ANOMALY_UP (+1)` / `ANOMALY_DOWN (-1)`、`EXHAUSTION_HIGH (-1)` / `EXHAUSTION_LOW (+1)` |

首次建档（`last_5m_ts === 0`）静默初始化，不推送历史信号。

## D1 表与胜率分析 SQL

所有历史 `bars_5m`、`bars_1d` 与 `signals` 永久保留，不自动裁剪。`signals` 每次轮询会自动回填 `1h / 4h / 12h / 24h` 后价及顺向收益 `ret_*_pct`（`evaluated_24h = 1` 表示已完成 24h 评估）。

```sql
SELECT
  kind,
  COUNT(*) AS n,
  ROUND(AVG(CASE WHEN ret_12h_pct > 0 THEN 100.0 ELSE 0.0 END), 1) AS wr_12h_pct,
  ROUND(AVG(ret_12h_pct), 2) AS avg_12h_pct,
  ROUND(AVG(CASE WHEN ret_24h_pct > 0 THEN 100.0 ELSE 0.0 END), 1) AS wr_24h_pct,
  ROUND(AVG(ret_24h_pct), 2) AS avg_24h_pct
FROM signals
WHERE evaluated_24h = 1
GROUP BY kind
ORDER BY kind;
```

## 本地检查

```sh
pnpm --filter trade-bot typecheck
pnpm --filter trade-bot test
pnpm --filter trade-bot test:runtime
pnpm --filter trade-bot build
```
