# Trade Bot 24×5 自动盯盘

`apps/trade-bot` 是无前端的 Cloudflare Worker（`trade-bot.hasbai.xyz`），通过 Tiingo 24×5 Consolidated Real-Time API 自动盯盘美股标的（默认 `QQQ`）。Worker 将完整 K 线、告警信号与 `1h/4h/12h/24h` 方向性胜率回填结果持久化至 Cloudflare D1（`trade-bot`）。Worker 复用 Secrets Store 凭据经 `@hasbai/messaging` 向 Telegram 推送通知。

## 架构与约束

- **调度与时效**：Cron Trigger `*/5 * * * *` 驱动 `tickAll()`，整点后等待至 `8s`（`BAR_SETTLE_DELAY_MS`）再拉取并仅持久化/评估已收盘 `5m` K 线（`bar.ts + 5m <= now`），延迟约 `8–10s`；末尾无成交的静默大周期柱子在边界后 `< 10m` 内立即封口（避免晚 5 分钟）。美东周五 `20:05` 至周日 `19:55` 自动跳过外部请求。
- **无管理令牌**：仅公开只读 `GET /health` 与 `GET /api/market/{overview,chart,signals}`（Edge 缓存 60s，不含密钥或内部 SuperTrend 种子），不暴露未鉴权写接口。
- **D1 读写优化**：`0003_optimize_indexes.sql` 移除冗余 `bars_5m_symbol_ts_idx`（复用主键 `(symbol, ts)` B-tree），新增待投递部分索引 `signals_pending_idx`；稳态轮询仅拉取与写入最近重叠窗口（`ON CONFLICT ... DO UPDATE ... WHERE` 仅在数值变更时写盘），使用 `ORDER BY ... DESC LIMIT 1` 替代全表 `COUNT(*)`，无新 K 线时短路跳过重算。
- **本地研究与回填脚本**：`scripts/fetch-history.mjs` 拉取/导出历史 K 线至 `.local-trade-bot/`；`scripts/backtest.mjs` 执行零未来信息回测（下一根开盘成交、双边滑点、止损优先）；`scripts/upload-history-d1.mjs` 按安全日写预算倒序补齐 D1；`scripts/backfill-signals.mjs [--replace-backfill]` 以 `delivery_status = 'backfill'` 幂等写入信号、前向收益与 `openPosition`，不会触发 Telegram 补发。
- **不接管 Webhook**：复用 `saki_main_bot` 时仅做单向 `sendMessage` 推送，**严禁调用 `setWebhook`**（Webhook 归属 `tavern.hasbai.xyz`）。
- **Secrets Store 共享复用**（`default_secrets_store`）：
  - `TIINGO_API_KEY`
  - `TELEGRAM_BOT_TOKEN`
  - `TELEGRAM_USER_ID`
- **Traces 关闭**：因 Telegram Bot API URL 路径包含令牌，`observability.traces` 必须保持关闭。

## D1 写入额度

[Cloudflare D1 免费额度](https://developers.cloudflare.com/d1/platform/pricing/)按账户合计，每天可写 100,000 行，在 UTC 00:00 重置。新增一根 K 线会写入数据表和复合主键索引，共计 2 行。轮询日志中的 `barRowsWritten` 只统计 K 线写入，不包括租约、状态和信号。

- `upload-history-d1.mjs` 默认每次最多导入 16,500 根 K 线。`--max-rows` 限制 K 线数量。`--dry-run` 只查询和估算，不预留额度。
- 历史导入和信号回填在远程写入前查询账户当日用量。凭据须有 D1 写入和账户分析读取权限。查询失败时脚本停止写入。
- 脚本首次远程写入时创建 `maintenance_budget` 表。每个文件按账户用量和已预留总量中的较大值计算。预计超过 80,000 行时，脚本停止，给日常业务留出 20,000 行。
- 已完成的批次会保留。失败批次预留的额度在下一个 UTC 日重置。脚本按 `meta.rows_written` 核对每个文件的实际用量。其他应用可继续写入，统计也可能延迟。

## 四层指标与信号

| 层级 | 周期 | 规则 | 信号与 `direction` |
| --- | --- | --- | --- |
| 宏观背景 | `1D` | 严格因果（`d.date < etDate`），`EMA20 / EMA50`、`ATR14`、`RSI14`、昨高/昨低接近标注 | 仅附加为背景 |
| 主趋势与平仓 | `1H` | `SuperTrend(10, 3.0)`（已收盘 K 线，24×5）；反向翻转时若有持仓先发平仓信号；叠加 `1H EMA50` 确认后开新趋势持仓 | `EXIT_LONG (-1)` / `EXIT_SHORT (+1)`、`TREND_BULL (+1)` / `TREND_BEAR (-1)` |
| 顺势入场 | `15m` | 顺 `1H SuperTrend` + `1H EMA50` + `24h VWAP` + `SuperTrend(10, 2.5)` 翻转 + `RSI` 过滤 + 跳过 `OVERNIGHT` + 点差/最小量门控 + 2h 冷却（空仓时同步开启持仓跟踪） | `ENTRY_LONG (+1)` / `ENTRY_SHORT (-1)` |
| 异动与衰竭 | `5m` / `15m` | 分时段 `RVOL >= 2.0` + 最小量 + 点差过滤 + 1h 冷却；`15m RSI <= 24 / >= 78` 放量（4h 冷却） | `ANOMALY_UP (+1)` / `ANOMALY_DOWN (-1)`、`EXHAUSTION_HIGH (-1)` / `EXHAUSTION_LOW (+1)` |

首次建档（`last_5m_ts === 0`）静默初始化，不推送历史信号。

### 浮盈离场实验（仅限本地回测）

已收盘的 `15m SuperTrend(10, 2.5)` 反向翻转时，检查当前持仓。多仓收盘价高于跟踪入场价，或空仓收盘价低于跟踪入场价时，发出平仓信号。浮盈按信号价格计算，未扣滑点。平本或浮亏时保留持仓，仍执行 `1H` 反转平仓规则。同一时刻先处理 `1H` 事件，新仓不在同一根柱子上提前平仓。离场后可按原规则重新入场。

在 `apps/trade-bot` 目录运行以下命令。先只读导出 D1 快照，再用同一文件比较两档单边滑点。

```sh
node scripts/fetch-history.mjs --source d1-remote --symbol QQQ
node scripts/backtest.mjs --file .local-trade-bot/QQQ-d1-snapshot.json --slippage-bps 2
node scripts/backtest.mjs --file .local-trade-bot/QQQ-d1-snapshot.json --slippage-bps 5
```

Worker 默认仅在 `1H` 反转时平仓，对应 `0_BASELINE_1H_EXIT`。`0_EXPERIMENT_15M_EXIT` 启用浮盈离场。两组独立跟踪持仓，均按下一根可用 K 线的开盘价模拟成交。数据跨度达到 90 天时，按时间中点所在 UTC 日的零点分段。后半段继承指标，清空持仓和冷却记录。交易胜率与下方 SQL 按信号统计的方向胜率口径不同。

### 支撑与压力位实验（仅限本地回测）

回测表的 `D1` 至 `D4` 四组沿用趋势和顺势入场信号，保留 `1H` 反转平仓。各组单独跟踪持仓，停用 `15m` 浮盈反转平仓。实验不改变 Worker 提醒。

用连续五根已收盘的 `15m` 柱确认价位。中间柱的低点须低于其余四根，或高点须高于其余四根。确认超过七天或被 `5m` 收盘价穿越的价位失效。

多仓在最近支撑下方设止损，空仓在最近压力上方设止损。缓冲距离为入场时 `15m ATR14` 的四分之一。缺少有效止损位时只按 `1H` 反转平仓。信号收盘价到初始止损位的距离记为 `1R`。

| 组别 | 离场条件 |
| --- | --- |
| `D1_pivot_stop` | 只增加固定止损。 |
| `D2_pivot_nearest` | 固定止损，在最近的对侧价位止盈。没有对侧价位时不设止盈。 |
| `D3_pivot_min_2R` | 固定止损，在距离不小于 `2R` 的最近对侧价位止盈。没有合适价位时使用 `2R`。 |
| `D4_pivot_trail` | 用入场后形成的新支撑或压力收紧止损，缓冲按确认时的 ATR 计算。不设固定止盈。 |

止盈和止损均在 `5m` 收盘时判断，按下一根可用柱的开盘价模拟成交。跳空和滑点可能使亏损超过 `1R`。`PAYOFF` 是平均盈利除以平均亏损绝对值，`PF` 是总盈利除以总亏损绝对值。使用 `--json --include-trades` 可查看逐笔成交和离场时的止损、止盈位。

### 入场频率实验（仅限本地回测）

以下三组沿用 `D3` 的止损、止盈和 `1H` 反转平仓规则。过滤条件只限制开仓。每组独立跟踪持仓。

| 组别 | 开仓条件 |
| --- | --- |
| `E1_trend_2R` | 只接受 `1H TREND`。忽略 `15m ENTRY`。 |
| `E2_trend_atr_2R` | 在 E1 基础上，要求已收盘的 `1H ATR14` 至少为该小时收盘价的 0.5%。 |
| `E3_cooldown_24h_2R` | 接受两类信号。平仓成交后，等待 24 小时才接受新信号。同一时刻不能反手开仓。 |

`TREND` 和 `ENTRY` 分别统计两类信号。`TRD` 只统计已完成的模拟交易，含期末平仓。`GROSS%` 是同一批交易按零滑点计算的复合收益，`TOT%` 扣除进出场滑点。两者均未计佣金和借券费。使用 `--json --include-trades` 可按 `entryKind` 核对每笔交易的入场信号。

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
