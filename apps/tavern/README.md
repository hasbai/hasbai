# Tavern · 酒馆

酒馆是本地角色扮演对话 PWA。角色、世界书和会话存于 IndexedDB。浏览器直连 [模型服务](../../docs/tavern/MODELS.md#网页模型配置)。

仓库根运行 `pnpm dev:tavern` 启动网页。执行 `pnpm --filter tavern build` 后可独立托管 `dist/`。[云同步](../../docs/tavern/ARCHITECTURE.md#云同步)、Telegram 和旧版数据使用同仓 Worker。

开发前读 [边界与任务路由](../../docs/tavern/README.md)。产品、API 与角色来源见 [架构](../../docs/tavern/ARCHITECTURE.md)。状态、工具、恢复与删除见 [Agent 契约](../../docs/tavern/AGENT.md)。未解决的真实模型与日志验收见 [PROGRESS](../../docs/tavern/PROGRESS.md)。本地检查、Linux 截图、PR 与自动发布统一见 [TESTING](../../docs/TESTING.md)。
