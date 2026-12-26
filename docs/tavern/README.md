# Tavern · 酒馆开发入口

酒馆网页是 Svelte 5 PWA。本机功能可独立运行。财务三表边界只适用于 Financial。

## 网页边界

- 网页直接读写当前站点的 IndexedDB。会话与模型密钥按浏览器配置文件隔离。
- 用户可登录北极小站，手动[同步配置](ARCHITECTURE.md#云同步)。网页会话不参与配置同步。用户可单独[归档、导出或备份对话](ARCHITECTURE.md#对话记录)。
- 浏览器直连所选模型服务。内置 Cloudflare AI Gateway 使用 `dynamic/rp`。配置见 [MODELS](MODELS.md)。
- 角色扩展只作为数据保存。导入、导出和公开来源见 [ARCHITECTURE](ARCHITECTURE.md)。

## 服务端兼容边界

同仓 Worker 处理云同步、Telegram 和旧版服务端数据。以下规则适用于该 Worker。

- 登录、JWT claims、`username` 与 audience 复用 [共享 AUTHORIZATION](../AUTHORIZATION.md)。业务接口按 `sub` 隔离本人资源。`tavern.all:all` 只用于全站敏感操作。
- 对话模型目录经 `AI_SERVICE` 读取 AI 平台，客户端只保存逻辑 ID。模型参数与候选见 [MODELS](MODELS.md)。
- Telegram 和旧版会话由服务端持久化，不执行角色扩展脚本。不得虚构推荐、评分、历史或候选。
- 公开角色目录固定 revision，完成校验后原子切换。上游失败时明确报错。
- Gateway 保存完整请求与回复，元数据仅含 `app` 和 `task`。当前证据缺口见 [PROGRESS](PROGRESS.md)。
- 会话删除必须清空对应 DO 全部存储与 alarm 后再返回。D1 删除标记阻止复活，详见 [DO 与迁移一致性](AGENT.md#do与迁移一致性)。

## 按任务读取

| 任务 | 文档 | 代码入口（相对 `apps/tavern`） |
| --- | --- | --- |
| 本机数据、模型请求、PWA | [网页架构](ARCHITECTURE.md#网页架构) | `src/local`、`src/lib/api.ts`、`src/sw.js`、`vite.config.ts` |
| 卡片、来源、UI 与兼容 API | [ARCHITECTURE](ARCHITECTURE.md) | `shared`、`worker/index.ts`、`worker/discovery.ts`、`src/pages` |
| Telegram、Saki 卡片、绑定与收发 | [MESSAGING](MESSAGING.md) | `worker/channels.ts`、`worker/message-inbox.ts`、`packages/messaging` |
| 状态、工具、检索、摘要、DO 一致性 | [AGENT](AGENT.md) | `worker/agent.ts`、`worker/session-object.ts`、`worker/session-store.ts` |
| 长程语义与实际缓存评测 | [评测入口](AGENT.md#长程与缓存评测) | `scripts/evaluate-agent.mjs`、`scripts/agent-evaluation-cases.mjs` |
| 正文流式响应、复读检查与恢复 | [流式契约](AGENT.md#正文流式展示与检查) | `worker/generation.ts`、`worker/narrative.ts` |
| 参数、模型白名单、独立 Director | [MODELS](MODELS.md) | `shared/settings.ts`、`worker/inference.ts`、`worker/gateway.ts`、`worker/director.ts` |
| 当前实现与未解决验收 | [PROGRESS](PROGRESS.md) | 当前 `main` 与逐层证据 |
| 服务端图解 | [ARCHITECTURE.html](ARCHITECTURE.html) | 文档辅助图（非运行时证据） |
| 历史与排查 | [UI 排查](UI-AUDIT.md)、[交付历史](history/DELIVERY.md)、[Agent 演进](history/AGENT-ITERATIONS.md)、[候选试验](history/CANDIDATE-EXPERIMENT.md) | 历史证据 |

本地启动见 [AGENTS](../../AGENTS.md#先定位应用)。检查、隔离 D1/workerd、Linux 截图与交付统一见 [TESTING](../TESTING.md)。

## 同步维护

- 修改对话架构、上下文顺序、工具、状态或记忆机制时，必须在同一变更同步更新相关文档与 `src/pages/About.svelte`。
- 网页提示词存于 IndexedDB。服务端提示词存于 Cloudflare KV（默认在 `shared/instructions.ts` 与 `shared/prompts.ts`）。运行请求与关于页面共用同一配置。新增字段时必须同步文档与页面用例。在线编辑规则见 [应用提示词](ARCHITECTURE.md#应用提示词)。
- 页面只保留功能标题、实际流程与必要说明。不得添加装饰性英文副标题、口号或自我解释横幅。
