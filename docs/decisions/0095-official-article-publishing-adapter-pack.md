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

## 契约边界澄清（proposed，待用户最终确认）

本节仅澄清决策第 1 节中的可序列化范围，原决定仍为 `accepted`，维持 `apiVersion: 1`。

- 除既有的 Playwright `Page` 参数外，外置包接口遵循“业务数据可序列化 + 显式列明的宿主同步安全能力回调”。回调和会话句柄只用于本次操作，不得写入业务数据、持久化或跨会话复用。
- **同步安全回调**：包括 `PublicationHost.isCurrent`、`isReceiptCurrent`、恢复时的 `assertCurrent` 和最终派发许可 `DispatchPermit`。宿主先通过 `assertSideEffectDispatchAllowed` 异步完成预检和派发登记，再将其返回的同步检查纳入许可。许可通过后必须立即调用对应页面动作，中间禁止插入 `await`、排队或消息往返。许可抛错时必须停止派发，不得将同步安全闸降级为异步消息。
- **派发前复核与后续派发回调**：`revalidate` 由宿主提供，可异步回读冻结内容；`FollowupDispatchRequest` 中的 `recheck`（页面状态复查）和 `markAttempted`（尝试记录回调）仅用于本次提交会话，实际后续点击仍须经由 `PublicationHost.authorizeFollowupDispatch` 校验并返回同步 `DispatchPermit` 后方可派发；`recordProgress` 只向宿主提交观察证据，进度和回执仍由宿主核验并持久化。
- **宿主只读查询回调**：`openPublicationResult` 接收的 `getAccountChildPageUrls` 仅提供受控账号子页 URL 的只读列表，供适配包判断新开页归属，不暴露任意标签页或浏览历史。
- **本地图片受控读取回调**：宿主在需要时为每张已核验的本地图片分别提供一个无参数、一次性的 `readImageBytes`（掘金单图粘贴为单张绑定，B 站等多图预览可为每张本地图各自绑定），适配包不能指定或替换读取路径。图片读取须在最终同步许可之前完成；该回调在对应的外层操作结束时立即撤销，且仅在关闭文件句柄后再次校验未过期才返回字节。适配包不获得文件系统、子进程、网络模块或通用宿主服务入口。
