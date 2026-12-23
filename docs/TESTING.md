# 测试与交付

财务及历史命令在 `apps/financial` 运行。根 `pnpm` 脚本默认代理财务。线上 `ci.yml` 仅按 `ci:*` 标签调度对应前端应用的视觉 CI（`*-visual`），不再单独运行线上 `check` CI。

## 运行

提交代码前，必须在本地完成受影响应用的全部 checks 与本地测试（含构建验证）。检查或测试失败时先在本地修复，不得跳过本地检查直接提交。修改前，在仓库根或容器内运行 `pnpm install --frozen-lockfile`。提交前统一运行 `git diff --check`。

| 应用目录 | 本地提交前检查（不含完整 Playwright） |
| --- | --- |
| `apps/financial` | `pnpm test:ci-tools`、`pnpm check:visual-coverage`、`pnpm typecheck`、`pnpm test:coverage`、`pnpm build` |
| `apps/blog` | `node ../financial/scripts/check-visual-coverage.mjs`、`pnpm typecheck`、`pnpm test`、`pnpm build`（含 workerd 启动检查） |
| `apps/zboard` | `pnpm check:visual-coverage`、`pnpm typecheck`、隔离本地 D1 迁移、带 `MIHOMO_BIN` 的 `pnpm test`、`pnpm build` |
| `apps/ai` | `pnpm check:visual-coverage`、`pnpm typecheck`、`pnpm test`、`pnpm test:runtime`、`pnpm build` |
| `apps/wechat` | `pnpm typecheck`、`pnpm test`、`pnpm test:runtime`、`pnpm build`（无页面与视觉检查） |
| `apps/trade-bot` | `pnpm typecheck`、隔离本地 D1 迁移、`pnpm test`、`pnpm test:runtime`、`pnpm build`（无页面与视觉检查） |
| `apps/images` | `pnpm check:visual-coverage`、`pnpm typecheck`、`pnpm test`、`pnpm build` |
| `apps/tavern` | `pnpm check:visual-coverage`、`pnpm typecheck`、隔离本地 D1 迁移、`pnpm test`、`pnpm test:session-runtime`、`pnpm build` |

- **容器与工具固定**：CI 与本地截图使用 `docker/visual-ci/Dockerfile` 固定的镜像。镜像包含 Ubuntu Noble、Node `24.20.0`、pnpm `10.33.2`、Playwright `1.63.0`（仅 Chromium headless）、CJK 字体与 Mihomo `v1.19.32`（`/usr/local/bin/mihomo`）。Apple Silicon 与视觉 CI（`.github/workflows/visual-image.yml`）使用 Linux ARM64 镜像。Linux x86_64 云环境统一使用 [AGENTS](../AGENTS.md#环境与运行) 中的 AMD64 `cloud-dev.mjs`，不得运行 QEMU 模拟。
- **隔离 D1 迁移**：每次新建临时目录，运行 `pnpm exec wrangler d1 migrations apply <zboard|tavern> --local --persist-to <临时目录>`。验证后清理该临时目录。不得写入生产或既有开发存储。
- **Workers Builds**：`main` 合并后由 Cloudflare Workers Builds 自动发布。GitHub Actions 不执行部署。

## 轻量任务与本地迭代

主代理在本地完成修改与全部非 Playwright 检查，不拆分子任务或多轮复核。源码与环境未变且检查已通过时，不重复执行。大计划、重复失败与长任务保留 architect 审查要求。

## 交付入口：`pnpm ship`

在仓库根目录运行单个命令完成本地检查、安全扫描、依赖校验、提交推送、PR 创建/更新、并行等待 `Hasbai CI` 与 Review，并在用户明确批准合并前停在 `ready_to_merge`：

```sh
pnpm ship -- -m "<commit message>" --scope <financial,blog,zboard,tavern,images,ai|all|none> --no-merge [--branch <name>]
```

- **严禁自动合并 PR**：Agent 交付 PR 时必须传入 `--no-merge`，待 CI 与 Review 通过后向用户汇报 PR 链接、检查与审阅状态并请求明确批准合并。获批后再运行 `pnpm ship`（不带 `--no-merge`）执行 squash 合并与 Cloudflare 自动部署核验。
- **处理审核意见必须 Resolve Conversation**：收到 `address_review` 后，除针对 `review.findings` 修复并附 `--reply` 说明外，必须通过 GraphQL `resolveReviewThread` 逐条关闭所有已处理的 inline review thread。
- 常用选项：`--check-only`、`--dry-run`、`--no-merge`、`--no-review`、`--no-deploy-wait`、`--reply "<说明>"`、`--request-review`、`--stage staged|files --files a,b`。
- 退出码与 `next_action`（stdout 输出结构化 JSON）：
  - `0`：`ready_to_merge`（停在合并前等待用户批准）、`merged` / `done`（获批合并后）、`checks_passed` / `dry_run`，`next_action: "none"`。
  - `1`：失败，按 `next_action` 处理后重跑 `pnpm ship -- --no-merge`：`fix_checks`、`fix_ci`、`address_review`、`resolve_merge`、`investigate_deploy`、`fix_input`。
  - `2`：等待超时（`ci_pending` / `review_pending` / `deploy_pending` / `deploy_unverified`），`next_action: "retry_ship"`，重跑续等。
- 根级共享校验：`pnpm check:dependencies`（校验 `pnpm-workspace.yaml` 精确 catalog 与单锁文件）、`python3 scripts/ci/public-safety.py`（扫描索引防凭据与本地环境文件入库）。

## 按需 PR、Code Review 与合并请求

只有代码变更必须走 PR。纯文档、skills 及不影响前端输出的数据库或维护脚本改动见 [直推](#直推)。

- **声明 CI 范围**：开 PR 时，由 Agent 自行判断修改是否实际涉及前端代码且会导致 UI 变化，严禁滥用标签扩大范围，也不得使用脚本、自动打标 workflow 或路径规则约束判断。
  - **UI 会变**：使用 `gh pr create --label ci:<应用>`（可传多个）声明受影响前端应用；标签支持 `ci:financial`、`ci:blog`、`ci:zboard`、`ci:tavern`、`ci:images`、`ci:ai`；仅当共享变更确实影响全部前端 UI 时才用 `ci:all`。
  - **UI 不变**：如纯后端、Worker、API、D1、`apps/wechat`、非 UI 重构、文档或配置改动，不打任何 `ci:*` 标签。PR 无 `ci:` 标签时，`ci.yml` 跳过全部 `*-visual` job 并直接通过 `Hasbai CI`；手动 `workflow_dispatch` 运行全部前端视觉 CI。
  - PR 描述必须写明打标或不打标的判断依据。
- **同一功能同一 PR**：同一功能的修改、补充、CI 修复与 Code Review 修复必须推至同一分支与同一个 PR，尽量不要反复开多个 PR。仅在合并后开启新功能或独立任务时另开 PR。
- **必需状态与禁止自动合并**：仓库保护唯一必需状态为 `Hasbai CI`（`ci.yml` 的 `gate` job 核对计划内 `success`、计划外 `skipped`）。仓库不启用自动合并，Agent 不得开启 `--auto` 或自行执行 `gh pr merge`。
- **等待 CI 与处理 Code Review**：项目已启用 GitHub 自动 Code Review。每次提交推送或新开 PR 后，按以下步骤完成验收：
  1. 等待 `Hasbai CI` 与 GitHub 自动 Code Review 均完成（按合理间隔查看 checks 与 PR review 状态，避免高频空转；CI 失败时只下载当前失败 job 日志与截图或 trace 一次并定位根因，无修改且无基础设施故障证据时不得盲目重跑）。
  2. 审阅全部 Code Review 意见与未解决会话，在本地完成必要修复并复跑 checks 与测试后推回同一 PR（产生新提交后重新等待 CI 与 Code Review）。
  3. 确认问题已处理完毕后，对应点掉（resolve）所有 review conversation。
  4. 确认 `Hasbai CI` 通过、自动 Code Review 完成且全部 conversation 已 resolve、无遗留错误后，再向用户汇报结果并请求合并。
- **合并后**：用户完成合并后，核验 `main` 合并 SHA、Cloudflare 自动构建提交、部署结果与线上版本。不得重跑 `main` 全量 CI。

## 直推

纯文档、skills 及确认不影响前端输出的脚本改动可以直推。本地检查通过后，从最新 `origin/main` 快进推送。推送后必须核对远端 SHA（依赖管理员绕过 `main` 保护，保护配置变更后必须复核）：

```sh
git push origin HEAD:main
git ls-remote origin refs/heads/main
```

共享 UI、页面、测试门禁、`.github/`、API 契约、页面数据形状与共享配置必须走 PR。

## 视觉变更的提交前准备

修改 UI 后、提交前，必须在固定 Linux 镜像生成并审阅受影响截图。审阅项包含布局、留白、层级、对齐、桌面/移动/深色/短屏、聚焦与滚动边界。日常只维护 `linux-ci` 基线：

```sh
pnpm visual:local --page src/pages/Overview.svelte
# Blog: pnpm visual:blog --page src/routes/+page.svelte
# Zboard: pnpm visual:zboard --page src/pages/Overview.svelte
# Tavern: pnpm visual:tavern --all
# AMD64 容器也可生成候选截图
node scripts/cloud-dev.mjs run node scripts/visual-capture.mjs financial overview
pnpm visual:baseline:import-local apps/financial/.local-visual/<时间> --reviewed
```

修改共享组件、样式、夹具或 `packages/` 时，必须传入 `--page` 或 `--all`。审阅 `review/` 中的截图后，才可运行 `import-local`。

### R2 截图基线

每个应用用 `visual-baselines.json` 记录截图路径和 SHA-256。R2 桶 `hasbai-visual-baselines` 按 `<SHA-256>.png` 保存截图。`visual.hasbai.xyz` 允许公开读取。截图只能使用合成数据。

- `check:visual-coverage` 离线核对覆盖清单与基线索引。普通 Playwright 测试启动时校验 `e2e/__screenshots__/` 中的缓存。缺失或损坏时，测试从 R2 下载并校验截图。下载或校验失败会中止测试。
- 本地采集使用独立目录。导入时，脚本先核对源码摘要和每张 PNG 的 SHA-256，再上传变更的截图。脚本读回并校验全部变更后才更新索引。写入凭据使用环境变量或仓库根目录未跟踪的 `.env` 中的 `CLOUDFLARE_API_TOKEN`。令牌需有目标桶的对象写入权限。
- 导入脚本不会自动提交。删除截图断言时，同步移除对应索引项。开 PR 前，检查并提交索引差异。不要提交 PNG。普通 CI 无需写入凭据，固定使用 `updateSnapshots: none`，禁止自动更新或重试掩盖抖动。

## 页面覆盖清单门禁

各应用 `visual-coverage.json` 登记页面、URL 场景、状态、设备与测试标题。`check:visual-coverage` 校验页面无遗漏。全量 CI 设 `VISUAL_COVERAGE_GATE=1`，核对所列文件名的 `toHaveScreenshot` 实际执行与通过（仅 `page.screenshot`、跳过或删测试不计覆盖）。现有缺口必须写明豁免原因，修改对应页面时重新评估。

## 分层边界与浏览器范围

| 层 | 责任 | 不承担 |
| --- | --- | --- |
| Vitest 纯函数 | Decimal、金额合法性、日期半开边界、分录分配、原 ID、安全返回路径 | 浏览器布局 |
| Vitest 组件/API | 保存载荷、退款、冲突与不确定保存、筛选分页、会话缓存、HTTP 协议 | CSS 类、源码文本、第三方组件实现 |
| Playwright | 真实组件/CSS/路由、触控目标、焦点、截图差异（独立合成夹具） | 生产凭据、真实数据库、Auth0 契约 |
| 数据库脚本 | 三表边界、原子保存、权限、退款报表、余额历史连续性 | 固定个人账本行数 |
| JWT/API 脚本 | 本人真实登录、网关拒绝非法身份、生产读取与数值核对 | 像素布局、真机体验 |

所有浏览器检查只使用 Chromium（`iphone` 与 `iphone-se` 使用 Chrome 移动 UA，不代表 iOS Safari）。软键盘、PWA 安装、系统返回、安全区及真实代理或模型链路必须单独验收。不得用截图或构建成功替代上述验收。

## 数据迁移与发布核验

必要的隔离验证、生产迁移、真实 API 核验、提交与推送属于同一次已授权交付。Neon 迁移先在隔离分支验证，再应用生产（测试连接串从 stdin 传入，测试写入在事务回滚）。Zboard 与 Tavern D1 先在隔离资源验证。Tavern 另必须验证 [DO 与迁移一致性](tavern/AGENT.md#do与迁移一致性)。涉及新旧兼容的变更，先做兼容迁移，再自动部署，最后清理旧对象。

合并或直推后，必须核验远端 SHA、Cloudflare 自动 Build 提交、部署结果与线上版本（不手动重复部署）。未命中路径过滤时记录原因，不得声称应用版本已更新。自动化、真实 JWT/API、浏览器、真实上游与部署证据分别报告。

## 文档检查

纯文档改动只执行以下检查与 `git diff --check`，不重跑业务测试、构建或截图：

- 新入口可以到达相关规则。当前约束未因拆分或去重丢失。历史证据与当前规则分开。
- Markdown 与 HTML 本地链接及章节锚点可以解析。代码注释中的文档入口仍然有效。
- 命令、工作目录及 script 名称与 `package.json`、workflow 和维护脚本一致。
- 最终差异只包含任务文件，无凭据、私人内容或无关未跟踪文件。
