# Tavern 架构与产品契约

边界与路由见 [README](README.md)，当前证据限制见 [PROGRESS](PROGRESS.md)，辅助图解见 [ARCHITECTURE.html](ARCHITECTURE.html)。源码相对 `apps/tavern`。

## 网页架构

从仓库根运行 `pnpm dev:tavern`。生产构建运行 `pnpm --filter tavern build`。将 `dist/` 托管在 HTTPS 站点根目录。浏览器从 `index.html` 启动，使用哈希路由。本机功能无需登录或本地 Worker。

- **离线运行**。首次联网打开后，Service Worker 按构建摘要缓存静态资源。新版本在旧页面关闭后接管。断网时可查看和编辑本机内容。推理和公开目录需要访问相应服务。
- **数据**。`src/lib/api.ts` 将页面操作交给 `src/local/`。IndexedDB 保存角色卡、原件、图片、世界书、设置和会话。创建会话时复制角色、图片和设置。删除会话时一起删除目录项、历史和图片。主题存于 localStorage。
- **作用域**。清理站点数据会删除本地记录。旧版云端数据和 Telegram 会话继续存于服务端。网页会话只读取本机记录。用户可导出对话、角色卡及世界书。
- **模型**。见 [模型配置](MODELS.md#网页模型配置)。关于页与运行时共用本机提示词。共享卡片解析、宏、世界书和工具规则位于 `shared/`。对话状态见 [本机会话](AGENT.md#本机会话)。
- **发现**。浏览器按需直连 Chub 和 TheatreLM。TheatreLM 首次加载固定版本的完整目录。校验 SHA-256 后在内存中搜索。来源必须支持跨域。用户也可直接导入 JSON、PNG 或 CHARX。

## 云同步

1. 在「设置 → 云同步」登录北极小站。登录本身不上传配置。
2. 保存本机修改，再选择「上传到云端」。确认后替换账号的云端配置。
3. 在另一台设备登录同一账号，选择「恢复到本机」。确认后替换本机配置。退出登录保留本机配置和明文 API Key。

同步范围包括角色卡、原件、头像、立绘、世界书、模型服务及 API Key、全局设置、提示词和主题。同步包上限为 96 MiB。配置同步不上传会话、历史、摘要、记忆、会话图片或模型容量缓存。恢复后，已有会话保留本机快照。如果原模型已移除，请在会话设置中重新选模。

网页通过同源 `GET/PUT /api/sync` 访问 Worker。开发时，Vite 把请求转发到 8787。Worker 校验[北极小站身份](../AUTHORIZATION.md)，按 `sub` 选择私有 R2 桶 `tavern` 中的独立对象。

GET 默认只返回更新时间和 ETag。下载与覆盖必须匹配 ETag。首次上传使用 `If-None-Match: *`。版本不符时，刷新后重新选择。

Worker 用 Secrets Store 的 `TAVERN_SYNC_KEY` 和账号标识派生 256 位密钥，调用 R2 SSE-C 加密存储。Worker 能读取同步内容。更换主密钥前须用旧密钥读取并重新加密已有对象。开发环境使用独立的本地密钥（32 个随机字节编码为小写十六进制）。

## 对话记录

在对话顶部打开「对话记录」。归档和导出无需登录。

- **归档**。归档的对话移入「已归档」。用户可继续对话或取消归档。归档不上传数据。
- **导出**。TXT 包含标题、发言人、时间和正文。JSONL 还包含消息状态和记忆快照。两种文件均为明文。
- **云端备份**。登录后选择「立即备份」，确认后上传当前对话。每次备份都生成独立副本，单份上限为 96 MiB。后续修改不会自动上传。

在对话列表顶部打开「云端备份」。用户可按标题和时间选择备份，恢复或删除。恢复会在本机新建对话，保留原记录。删除本机对话和删除云端备份互不影响。

备份包含消息、执行记录、摘要、记忆、会话设置、角色快照和会话图片。模型服务和独立世界书只保留引用。换设备后，可另行恢复配置或重新选择模型和世界书。

Worker 在 /api/sync/backups 路径下提供创建、分页列出、读取和删除操作。备份使用独立的 R2 前缀，沿用[云同步](#云同步)的身份校验和 SSE-C 加密。Worker 另用 HKDF 派生密钥，用 AES-GCM 加密元数据中的标题。Worker 能读取备份内容。

## 服务端兼容范围

下文记录旧版 API、客户端交互和部署契约。[辅助图解](ARCHITECTURE.html) 展示服务端流程。

## 产品与范围

Telegram 与旧版客户端共用同一会话 Agent（渠道契约见 [MESSAGING](MESSAGING.md)）。

| 页面 | 可执行功能 |
| --- | --- |
| 角色库 | 搜索已安装角色，导入 JSON/PNG/CHARX。创建与编辑共用表单（含头像与立绘上传及 AI 生图）。查看来源、导出原卡、删除、选开场白开聊。 |
| 发现 | 关键词与公开来源搜索（Chub 默认，支持排序、分类与标签。TheatreLM 只支持关键词与原序）。分页、查看作者与源页、内容去重安装。 |
| 世界书 | 独立 JSON 导入与导出、编辑原文、启停并绑定会话（内嵌角色书自动生效）。 |
| 对话 | 会话列表、右侧用户气泡、无气泡角色正文、单行自伸展输入、发送与停止。支持末尾复制、编辑、重生成（截断后续）、导出 JSONL 与删除。 |
| 关于 | 按阶段展示架构与提示词编辑。普通用户改个人系统提示，管理员改应用提示词。 |
| 设置 | 模型（平台目录）、思考开关与采样参数、persona、系统提示、主题、背景立绘开关与透明度。 |

应用不执行外来 JS、Lua、正则脚本或 ST 扩展工具，未知扩展只保留在原卡导出中。应用不提供群聊、语音、虚构推荐、评分或示例历史。

## 架构与边界

`apps/tavern` 是 Svelte 5 / Vite SPA（`@hasbai/ui` Luma、Lucide、`@hasbai/auth`）。Worker `tavern`（`tavern.hasbai.xyz`）负责 JWT、D1、R2、搜索适配器、Prompt 与推理。

```mermaid
flowchart LR
  Browser[浏览器 SPA] -->|Auth0 JWT| Worker[Tavern Worker]
  Worker --> DO[每用户会话 SQLite DO]
  DO --> PI[Pi Harness & Pi AI]
  PI --> AI[统一 AI Worker]
  Worker --> DB[(D1 目录 / 角色 / 世界书 / 设置)]
  Worker --> Files[(私有 R2 tavern)]
  Worker --> Sources[公开角色源]
  Worker -->|AI_SERVICE| AI
  AI -->|模型 ID / dynamic-rp| Gateway[AI Gateway default]
```

- **授权与存储**：JWT 与本人或管理员边界见 [AUTHORIZATION](../AUTHORIZATION.md)。DO 持久化、惰性迁移与删除契约见 [AGENT](AGENT.md#do与迁移一致性)。D1 `source_catalog` 与 `source_releases` 原子切换公开目录。私人表保存 `characters`、`worldbooks`、`sessions`、`messages`（旧迁移来源）与 `settings`。修改角色库不自动改动已有会话。可以使用 `PATCH /api/sessions/:id` 传 `characterId` 显式更新（生成中拒绝）。
- **导入与输入安全**：解析前校验文件大小、PNG chunk 与 CRC、ZIP 条目数、未压总量与路径遍历。远端安装 URL 只由适配器构造固定 HTTPS 主机，并逐跳校验重定向。聊天按纯文本转义 HTML，不自动抓取链接。

## 角色卡与世界书

- **表单与图片**：创建、编辑与生成共享表单。开场选择使用紧凑预览与随机或指定选项。头像与立绘上传支持 PNG、JPEG、WebP（≤ 5 MB）。生成经 `IMAGE_SERVICE` 存图床（头像 `gpt-image-2.5-flare`，立绘 `gpt-image-2.5-sunburst`）。取消或删卡不删除图床资产。
- **图片缓存**：图片经 `media.hasbai.xyz/cdn-cgi/image/` 输出 WebP（头像 160×160、立绘 ≤ 1024×1536）。边缘缓存 1 年，浏览器缓存 1 天，替换图片使用新 ID。
- **角色卡生成**：`POST /api/characters/generate` 用平台默认模型与 strict CCv2 JSON Schema（`task=character-generation`）生成草稿。只在可靠 `stop` 且 `parseCard` 通过后回填，不补模板、不重试，并保留用户填写姓名与作者元信息。
- **宏与世界书**：`system_prompt` 的 `{{original}}` 合并用户系统提示（`post_history_instructions` 置空）。系统支持 `{{char}}`、`{{user}}`、`<char>`、`<user>`（V3 nickname 优先）。`creator_notes`、标签与来源不进入 Prompt。世界书支持 V2/V3 book 与 ST entries 导入（支持禁用、constant、主与副关键词、`scan_depth`、`case_sensitive`、`priority`、`insertion_order`、`before_char`/`after_char`、有限递归）。TheatreLM 散文书导入时转为常驻条目。上下文估算与压缩见 [上下文与摘要](AGENT.md#上下文与摘要)。

## 生成、重试与编辑

`POST /api/sessions/:id/generate` 使用 UUID `requestId` 与每会话 DO。外层原生透传 SSE，断连后 DO 后台继续生成并保存。

浏览器先显示待确认的输入，再用 `start` 中的用户消息替换。流式正文只更新末条回复。成功后按 `done` 更新会话排序。断流、旧协议或生成前的 DO 版本号与本地不一致时，重新读取会话。恢复期间只轮询生成 ID，变化后再取详情。

编辑与删除截断原会话后续消息，并使受影响摘要失效（`continue:true` 返回 400）。流式展示、检查与恢复见 [正文流式契约](AGENT.md#正文流式展示与检查)。独立 Director 见 [MODELS](MODELS.md#续聊候选内容与-ui)。

## 应用提示词

Cloudflare KV `PROMPTS` 使用 `dialogue-v3`（缺失时兼容读取 `dialogue-v2` 转换，但不写回）。正文写作与事实边界已合入 `systemTemplate`，`tools` 存工具指导。候选、压缩与创作分别独立可编辑，运行不追加隐藏规则。

`GET /api/prompts` 登录可读，`PUT /api/prompts` 必须校验 `tavern.all:all`。每回合读取一次配置并在正文、工具、摘要与 Director 间共用快照（指纹变化使旧投影失效）。普通用户修改个人系统提示前，先读最新设置再更新。关于页必须同步维护（见 [同步维护](README.md#同步维护)）。

## 对话与发现 UI

- 界面遵守 [共享交互反馈](../DESIGN.md#组件与交互)。酒馆禁用焦点边框与光圈，保留悬浮、按下、选中与键盘可达。按钮触控 ≥ 44px。顶部加载条不用于后台轮询或正文流。品牌图标复用北极小站雪花 SVG。
- 聊天页按 `VisualViewport` 布局，消息与会话列表各自滚动。移动端进入具体对话后隐藏底栏，并保留安全区。桌面折叠按钮位于主导航，保留草稿、阅读位置与生成状态。
- 阅读列最大 740px。界面采用右侧用户气泡、无气泡角色正文与顶部头像。页面支持全局或会话背景立绘（`characterBackground` 默认关闭、`backgroundOpacity` 默认 20）。
- 发送与停止用 44px 圆形按钮。单行输入伸展至 200px，支持 `Enter` 发送、`Shift+Enter` 换行及中文 IME 保护。点击输入显示 `/compress`、`/status` 与 `/ooc` 命令。右下角显示上下文占用 `%`（含草稿，点击显示 `用量 / 容量 tokens`）。
- 流式增量与候选不抢焦点，也不强制滚底。执行记录按服务端顺序位于正文上方与下方，随后显示最多 3 张候选按钮。

## API 清单

- `GET /health`、`GET/PUT /api/prompts`、`GET/PUT /api/settings`、`GET /api/models`
- `POST /api/characters/generate`、`POST /api/characters/{avatar|portrait}/generate`、`GET/POST /api/characters`、`GET/PATCH/DELETE /api/characters/:id`、`GET /api/characters/:id/export`、`GET /api/characters/:id/{avatar|portrait}`
- `GET /api/discover`、`POST /api/install`
- `GET/POST /api/worldbooks`、`PATCH/DELETE /api/worldbooks/:id`、`GET /api/worldbooks/:id/export`
- `GET/POST /api/sessions`、`GET/PATCH/DELETE /api/sessions/:id`、`GET /api/sessions/:id/generation`、`POST /api/sessions/:id/{generate|stop|skip-candidates|command}`、`PATCH/DELETE /api/sessions/:id/messages`、`GET /api/sessions/:id/export`
- `GET /api/messaging/telegram`、`POST /api/messaging/telegram/{codes|bind|commands}`、`DELETE /api/messaging/telegram/:id`、`GET /api/messaging/telegram/:id/status`、`POST /api/messaging/telegram/:id/resolve`（详情见 [MESSAGING](MESSAGING.md)）

## 规范与公开来源

| 来源 | 契约与边界 |
| --- | --- |
| [CCv2](https://github.com/malfoyslastname/character-card-spec-v2/blob/main/spec_v2.md)、[CCv3](https://github.com/kwaroran/character-card-spec-v3/blob/main/SPEC_V3.md) | JSON、PNG、CHARX、未知扩展与原卡导出 |
| [SillyTavern World Info](https://docs.sillytavern.app/usage/core-concepts/worldinfo/) | 关键词、常驻、扫描深度、递归与排序 |
| [TheatreLM 目录](https://huggingface.co/datasets/G-reen/TheatreLM-v2.1-Characters) | 固定 revision `eb8597aec4e3e114b2d28b86c3e2496dd48c5af3`（5011 行校验、隔离 9 条损坏名后 5002 可用，保留 CC-BY-2.0 署名） |
| [Chub](https://docs.chub.ai/docs/the-basics/character-creation) | 固定适配器、排序与标签、标准 PNG 下载（不绕过保护） |
| [AI Gateway 统一 API](https://developers.cloudflare.com/ai-gateway/usage/chat-completion/) | 经 `AI_SERVICE` 调用统一 AI Worker（目录与日志契约见 [MODELS](MODELS.md)） |

首版未接入 RisuRealm 未文档化搜索或 CharaVault。

## 运行与兼容资源

本地前端 5176，独立 Worker API 8787（兼容日期 `2026-10-03`）。`pnpm --filter tavern test:session-runtime` 用真实 workerd 与 SQLite harness 验证会话生命周期（模型为夹具）。Workers Builds 从根运行 `pnpm --filter tavern build`。检查与交付见 [TESTING](../TESTING.md)。
