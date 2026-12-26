# ADR 0095: 官方文章发布闭源适配包与主进程受控加载边界

- 状态：`accepted`（2026-12-26 用户确认接受）
- 日期：2026-12-26
- 关联文档：[docs/architecture.md](../architecture.md)、[ADR 0009](0009-single-studio-remote-service-boundary.md)、[ADR 0093](0093-isolated-managed-claude-sdk-worker.md)

## 背景

多平台文章发布（`src/main/article-publishing/`）包含多个内容平台的页面探测、DOM 选择器、受控写入器与提交回执监听逻辑。团队希望：

1. 将高维护成本、易被抄袭和滥用的平台适配实现与开源工作台底座解耦，逐步迁入独立私有仓库作为官方闭源适配包维护与授权；
2. 保持单一 Studio 安装包，避免退回已废除的“整文件覆盖层 / 双桌面分叉”（ADR 0009）；
3. 保证防重复发布安全闸、副作用账本与 `WebAffair` 唯一持久化所有权始终留在 Studio 宿主内。

由于团队完整持有 `cclink-studio` 版权，官方发行版可在主进程内合法加载团队自有闭源适配包；但在仓内解耦完成前，不提前引入外部动态加载或移除公开平台实现。

## 决策

### 1. 进程模型与窄例外边界
- 官方文章发布适配包采用 **主进程内受控加载**（允许适配包方法直接接收 Playwright `Page` 参数，避免引入重型跨进程浏览器操控协议）。
- 这是对 `docs/architecture.md` 中“能力插件须运行在无 Node 沙箱”的**窄例外**，仅限官方文章发布适配包，不扩展为第三方通用插件平台。
- 除方法参数中的 `Page` 外，适配包输入输出全部使用可序列化结构化数据；适配包**不得持有** Electron API、`WebAffairService` 或任何持久化存储写口。

### 2. 宿主与适配包职责切分
- **开源宿主独占**：
  - 防重复发布安全闸（`reserveSideEffect`、`consumeSideEffect`、`assertSideEffectDispatchAllowed`、`observeSideEffect`）与人工确认点；
  - 宿主独立复核发布按钮及平台例外白名单（如 `juejin-settings-entry.ts`、`zhihu-creator-entry.ts`），适配包无权注册或扩大例外；
  - `WebAffairService` 唯一存储、平台身份规则、v9 `.strict()` 磁盘格式与页面换代防漂移 `documentGeneration`；
  - 恢复协调骨架、账号租约、本地原稿/图片读取与平台元信息。
- **官方适配包独占**（仓内先收口至 `src/main/article-publishing/platforms/<id>/`，验收后迁入独立私有仓）：
  - 各平台页面探测（`probe`、`probeDraftList`、`verifyBody`）与选择器；
  - 平台专属受控写入器与提交/图片上传回执会话（发布提交与图片上传分会话建模）；
  - 提交前只读证据采集（`inspectComposer`）与平台专属 Agent 提示词。

### 3. 加载器落点与安全底线（Step 4 启用）
- 加载器独立建在 `src/main/article-publishing/pack/`，**不扩展**旧商业层兼容接缝 `src/main/official/`。
- 闭源适配包构建为单文件（禁用 `keepNames` 与 `bytenode`，避免破坏 `page.evaluate` 源码序列化）；每次加载前执行 Ed25519 验签与 SHA-256 校验，并**直接执行刚验过签的内存字节**。
- 禁止在活动发布任务中途热卸载/切换；无包、验签失败或版本不兼容时 Studio 正常启动，历史事务保持可读。

### 4. 分阶段门禁
- **Step 0～3（仓内解耦与离线安全网）**：纯内部架构重构，不改变现有产品行为与免费能力，可与本 `proposed` ADR 并行推进并提交本地 `main`。
- **Step 4（外部闭源包加载器合入 `main` 前）**：本 ADR 已于 2026-12-26 经用户确认转为 `accepted`。
- 实际平台可用性仍须按各平台真实账号公开发布与公开页核验分别验收，离线解耦通过不得宣称文章发布闭环完成。

## 后果

- **正向**：开源主仓与平台适配实现形成机器可校验的单向依赖边界（`pnpm verify:article-publishing-boundary`），并补齐 `page.evaluate` AST 静态检查与真 Electron 离线样本安全网，显著降低后续独立仓迁移与维护风险。
- **代价**：主进程加载的官方适配包属于受信任代码，签名私钥必须按正式发布密钥等级离线保管并支持轮换与版本撤回。
