# TradingView ICT 核心指标（极速版）

`ict-core.pine` 是面向 TradingView 免费版计算时间限制设计的 **Pine Script v6** 极简指标脚本，支持**MSS/BOS 市场结构 + FVG/CE 公允价值缺口 + 流动性高低点（BSL/SSL）、PDH/PDL 与 DOL**。

## 使用方法

1. 打开 TradingView 图表，展开底部 **Pine Editor**。
2. 新建空白指标，将 [ict-core.pine](ict-core.pine) 全部内容粘贴进去并保存。
3. 点击 **Add to chart**（添加到图表）。

## 本地编译检查

在粘贴进 TradingView 前，可先在本地运行检查脚本：

```sh
pnpm --filter trade check:pine
```

该脚本会先执行离线静态检查（`//@version=6`、制表符缩进、括号配对、括号外 4 倍数空格续行陷阱），再调用 TradingView 官方 `translate_light` 编译接口返回精确的行列号报错与警告（`CE*` / `CW*`）。

- 仅运行离线检查（不联网）：`pnpm --filter trade check:pine -- --offline`
- 忽略编译器警告：`pnpm --filter trade check:pine -- --allow-warnings`
- 指定单个或多个文件：`pnpm --filter trade check:pine -- tradingview/ict-core.pine`

## 使用 Pine Profiler 测速

1. 在 Pine Editor 右上角打开菜单 **More** -> 开启 **Profiler mode**。
2. 观察顶部总执行耗时及每行热点，重点确认历史 K 线总耗时远低于免费版超时阈值。
3. 如需继续压低耗时或扩展到更大图表周期，可先将 `calc_bars_count` 从 `1500` 下调至 `800`，或把 `fvgMaxActive` 调至 `4`。

## 核心模块与默认参数

| 模块 | 图表表现 | 关键参数 |
| --- | --- | --- |
| 结构与流动性 | 实线 `MSS`（趋势反转）、虚线 `BOS`（趋势延续）、右侧延伸 `BSL` / `SSL` 水平线、原生小三角扫流动性标记 | `swingLen = 5`、`maxStructDraw = 16`、`showSweep = true` |
| FVG + CE 50% | 看涨/看跌三根 K 线缺口矩形与中轴点线 `CE`；按回补规则自动删除或冻结变淡 | `fvgMaxActive = 6`、`fvgMinAtr = 0.1`、`fvgMitigation = "Close beyond"` |
| PDH / PDL | 日内用单次非重绘 `request.security` 元组调用 `[high[1], low[1]]` 获取完整昨高/昨低；1D 图直接取前一根 K 线；>1D 周期自动隐藏；触及后标注 `✓` | `showPdhPdl = true`、`extendBars = 12` |
| DOL（Draw on Liquidity） | 在图表右侧标出上方和下方的候选目标、来源及价格 | `showDol = true` |

### FVG 的确认与失效

第三根 K 线收盘后，脚本按第一根和第三根的影线确定缺口。中间一根实体须与缺口同向。默认最小宽度为 0.1 倍 ATR14。设为 0 可关闭宽度过滤。

- `Close beyond`（默认）只在收盘价低于看涨缺口下沿或高于看跌缺口上沿时失效。影线穿过或收在边界时保留缺口。
- `Touch`、`CE 50%` 和 `Full` 分别在价格触及近端、中线和远端时失效。
- 活跃缺口达到上限时，新缺口替换最早的缺口。

旧图表若保留原参数，请在指标设置中核对最小宽度和失效规则。

### DOL 的选择

1. 上方优先标双顶 `EQH`，下方优先标双底 `EQL`。脚本比较相邻两个同类摆动点。第二个摆动点右侧收满 `swingLen` 根 K 线后确认。两点之间若已触及第一个价位，则不配对。
2. 两点价差不得超过第二个摆动点处的 `eqAtr × ATR14`。默认 `eqAtr = 0.1`。设为 0 时，两点必须同价。双顶取较高价，双底取较低价。每侧只保留最近确认的一组。确认后，影线触及外沿即移除目标。
3. 该侧没有双顶或双底时，脚本选较近的未触及价位。上方候选为最近确认的摆动高点和昨高。下方候选为最近确认的摆动低点和昨低。

同价目标合并显示。某侧没有候选时，该侧不显示 DOL。箭头表示目标所在方向。显示优先级不代表命中率。

日内图的计算窗口若从盘中开始，首日的 DOL 候选不含昨高和昨低。下一交易日恢复。

隐藏 BSL/SSL 或 PDH/PDL 时，DOL 仍显示所选目标。关闭 `Show DOL` 可隐藏这些标记。

### 告警

告警已内置 `alertcondition`（`Bullish MSS`、`Bearish MSS`、`Bullish FVG`、`Bearish FVG`、`BSL Sweep`、`SSL Sweep`），不增加额外计算开销。

## 性能优化原则（后续扩展须遵守）

- **限定历史窗口**：通过 `calc_bars_count = 1500` 截断超长历史重算，并显式声明 `max_bars_back(time, 1500)` 及锚点钳制防止 `RE10143` 实时绘图缓冲越界。
- **最小化 `request.security()`**：日内周期开启 `showPdhPdl` 或 `showDol` 时发起 **1 次** 合并元组请求（`[high[1], low[1]]` + `barmerge.lookahead_on`），确保 `1m` 24 小时图也拿到完整昨高/昨低而不重绘。
- **零历史回看循环**：所有状态按 `O(1)` 推进；FVG 失效阈值在创建时预计算，每根 K 线最多检查 `fvgMaxActive` 个缺口。
- **延迟渲染**：活跃 FVG 右边界、`BSL/SSL` 与 `PDH/PDL` 线/标签仅在 `barstate.islast` 统一更新，并复用持久化对象而非每 tick 删除重建。
- **对象配额隔离**：历史结构突破受 `maxStructDraw`（≤ 30）限制；关闭 `fvgDeleteMitigated` 时已回补 FVG 另入独立 `fvgMitigatedBoxes`（上限 `40 - fvgMaxActive`）确保总数 ≤ 40、绝不挤占活跃 FVG；流动性扫荡使用零 label 配额的 `plotshape`。
- **Pine v6 惰性求值安全**：`ta.pivothigh`、`ta.pivotlow`、`ta.atr` 与 `timeframe.change` 均置于顶层无条件调用。
