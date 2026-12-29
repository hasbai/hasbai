# TradingView ICT 核心指标（极速版）

`ict-core.pine` 是面向 TradingView 免费版计算时间限制设计的 **Pine Script v6** 极简指标脚本，只保留最核心的 3 项 ICT 概念：**MSS/BOS 市场结构 + FVG/CE 公允价值缺口 + 流动性高低点（BSL/SSL）与 PDH/PDL**。

## 使用方法

1. 打开 TradingView 图表，展开底部 **Pine Editor**。
2. 新建空白指标，将 [ict-core.pine](ict-core.pine) 全部内容粘贴进去并保存。
3. 点击 **Add to chart**（添加到图表）。

## 使用 Pine Profiler 测速

1. 在 Pine Editor 右上角打开菜单 **More** -> 开启 **Profiler mode**。
2. 观察顶部总执行耗时及每行热点，重点确认历史 K 线总耗时远低于免费版超时阈值。
3. 如需继续压低耗时或扩展到更大图表周期，可先将 `calc_bars_count` 从 `1500` 下调至 `800`，或把 `fvgMaxActive` 调至 `4`。

## 核心模块与默认参数

| 模块 | 图表表现 | 关键参数 |
| --- | --- | --- |
| 结构与流动性 | 实线 `MSS`（趋势反转）、虚线 `BOS`（趋势延续）、右侧延伸 `BSL` / `SSL` 水平线、原生小三角扫流动性标记 | `swingLen = 5`、`maxStructDraw = 16`、`showSweep = true` |
| FVG + CE 50% | 看涨/看跌三根 K 线缺口矩形与中轴点线 `CE`；按回补规则自动删除或冻结变淡 | `fvgMaxActive = 6`、`fvgMinAtr = 0.2`、`fvgMitigation = "CE 50%"` |
| PDH / PDL | 零 `request.security()` 增量计算的昨高/昨低虚线，触及后标注 `✓` | `showPdhPdl = true`、`extendBars = 12` |

告警已内置 `alertcondition`（`Bullish MSS`、`Bearish MSS`、`Bullish FVG`、`Bearish FVG`、`BSL Sweep`、`SSL Sweep`），不增加额外计算开销。

## 性能优化原则（后续扩展须遵守）

- **限定历史窗口**：通过 `calc_bars_count = 1500` 截断超长历史重算。
- **零 `request.security()`**：日内图表用 `timeframe.change("D")` 增量维护 `PDH/PDL`，避免跨周期上下文切换开销。
- **零历史回看循环**：所有状态按 `O(1)` 推进；FVG 失效阈值在创建时预计算，每根 K 线仅做最多 `fvgMaxActive` 次浮点比较。
- **延迟渲染**：活跃 FVG 右边界、`BSL/SSL` 与 `PDH/PDL` 线/标签仅在 `barstate.islast` 统一更新，并复用持久化对象而非每 tick 删除重建。
- **对象配额隔离**：历史结构突破严格受 `maxStructDraw`（≤ 30）限制，流动性扫荡使用零 label 配额的 `plotshape`，确保活跃关键位绝不被 TradingView FIFO GC 误删。
- **Pine v6 惰性求值安全**：`ta.pivothigh`、`ta.pivotlow`、`ta.atr` 与 `timeframe.change` 均置于顶层无条件调用。
