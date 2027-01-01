# CCLink Studio · Google Drive 20 TB 云存储接入开发计划

2027-01-01 · 依据[已确认交互原型](./index.html)与本机 main 工作树（初稿核对时 HEAD `5e32d0f99`，修订版按 `ecd391bb1` 重新核对落点）。本文是开发与验收计划。文中的「新增」「拟」均指后续改动，路径相对仓库根目录，`R/` 代表 `src/renderer/src/`。

## 修订记录（2027-01-01，用户已确认）

用户确认原型，并接受只读审查提出的 2 条 P1 阻断修正与 6 条 P2 建议，本文已按下列结论修订，冲突处以本节为准：

- **P1-1 权限红线。** 删除原第 5.1 节第 6 条与 P4 中的「腾空间意图校验 / `agentGoal` 原始指令比对 / `types.ts` 意图范围扩展 / receipts 意图来源类别」。`moveToTrash` 是 `drive_upload` 的普通参数，带它时 `getExecutionPolicy` 报 `destructive`，由主进程 `AgentToolAuthorizationBroker` 统一决定。完全访问下六个入口（本机 Codex、Studio 内置 Claude、本机 Claude、OpenCode、本机 agy、项目 Bot）全部直接执行，零模块审批、无模块目录围栏；自动与严格档走宿主既有策略。业务前提只保留「完整 MD5 一致 + 源文件未改 + 未取消」。
- **P1-2 ADR 门槛。** 用户已批准窄例外，落盘为 [ADR 0111](../../decisions/0111-native-cloud-storage.md)（accepted）：Google Drive Desktop OAuth 使用系统外部浏览器 + `127.0.0.1` loopback PKCE 回调，继续零钥匙串；独立 `cloud-storage` 域（预留 NAS / S3 / WebDAV Provider）；续传 session URI 复用 `CredentialService`；持久传输任务恢复边界。
- **P2-1** 目录打包只用 `tar-stream` + `node:zlib` Zstd（`.tar.zst`），删除 ZIP64 兜底，不引入 zip 依赖；加运行时能力断言和测试锁住 Node 24 Zstd 行为，缺能力时目录打包模式明确不可用（原目录模式仍可用）。
- **P2-2** `src/main/credentials/credentials-ipc.ts` 的 `protectedId` 拦截报错按前缀分流，Google Drive 凭证提示「请在 设置 → 素材与云服务 → Google Drive 管理」。
- **P2-3** 补单测：凭证库接近 256 条 / 1 MiB 上限时 Drive 进入暂停（`credential_capacity`），不挤掉、不改写其他服务凭证。
- **P2-4** P0/P1 授权矩阵只跑只读行，写入行从 P2 起随工具加入。
- **P2-5** 执行前按最新 `main`（`git rev-parse HEAD`）重新核对全部落点，落点不存在时按实际调用链调整并在实现记录说明。
- **P2-6** P0 的 OAuth 只写可核验验收条件，不把内部实现写死。

## 1. 架构与状态所有者

### 1.1 先用两台 Mac 定义完成

1. 在小硬盘 Mac A 打开普通项目，不登录 CCLink、不装 Drive 客户端和 rclone。用个人 Desktop OAuth Client 连接，在项目文件树右键上传超过本项目 Git 50 MB 门槛的宣发视频，断网、重启后续传。再上传修改版，网页端仍是原 `fileId`。只有明确选了腾空间且完整校验通过，原件才进入 Finder 废纸篓。
2. Mac B 共用同一组 Client ID/Secret，独立授权同一 Google 账号，选回同一云端目录。无需克隆素材或同步文件，即可从云盘 Tab 找到 A 的视频、其他项目的 STEP 和网页/Colab 新写的权重。只下载选中项，磁盘不足时连临时内容都不写。切项目不影响队列，能核对文件和校验值。
3. 让任一本机 Agent 或项目 Bot 在完全访问下跨项目查找素材，执行与界面相同的上传、归档、下载、指定腾空间、查任务和云端回收。对照同一任务、同一 Drive 对象和本地结果，全程没有云盘额外审批。换档后下一轮立即走新档。

Git 继续管理源码、文稿和配置。Google One 20 TB 承接大素材和早期 NAS 需求，给 Colab 留中转路径。50 MB 属于现有工作流背景，不设上传下限。仅按需列元数据，不建挂载盘、占位文件、全盘本地索引、自动镜像或双向同步。不改 Git 规则，不做图床、公开链接、CDN、Google Docs 转换和编辑，不启动 GPU 或代跑 Notebook。二期只保留 NAS / S3 / WebDAV 的接口扩展点。

### 1.2 原型场景如何落到现有入口

| 原型现场 | 已核对的现状 | 本期交付 |
|---|---|---|
| ④ OAuth、左下设置、连接状态 | `SettingsPage.tsx` 的 `connections` 现在叫「素材与云服务」，`settings-search.ts` 已收录「其他服务连接」。裸 `connections` 可能转到服务商与密钥 | 保留原型的连接卡与引导，通过 `connections:google-drive` 精确定位。兼容两种搜索词，返回来源工作空间 |
| ② 集中浏览、首页卡片、侧栏圆点、Tab 数量、底栏 | `stores/capability-layout.ts#migratePanelId` 把旧 `cloud-services` 迁到 `backend-hosting`。`WorkbenchContent.tsx` 中 `CloudPage` 是部署页面 | 新能力和 Tab 同用 `cloud-storage`，保留文件树。三范围、搜索筛选、面包屑、云容量/上传量/本机余量、Colab、列表与队列都从主进程读事实 |
| ① 右键或 ⋯、两项上传、上传弹窗 | `FileTree.tsx` 已有 `buildFileTarget/fileTreeMenuEvents`，`file-context-actions.ts` 已负责文件命令和菜单贡献 | 主页、云盘页和文件树共用上传命令与表单。源、大小、可选全盘目标、冲突策略、目录方式、校验后移废纸篓、取消与开始均可操作 |
| ③ 对话里的四条示例 | 原型 `triggerAgentPrompt` 生成示例，`executeAgentAction` 直接改内存，未覆盖内置 Claude 的真实调用 | 把查项目、传片腾空间、拉权重、跨项目检索下载作为真实对话用例。复用 AgentPanel、当前算力位和统一权限设置，不另设 Drive 权限选择器 |

原型顶部场景栏、模拟断网/限流/外部写入、写死的账号容量、定时器进度与随机摘要只用于演示。真机用刷新、真实响应、故障注入和读回替代。云盘查询只从云盘入口和已授权工具发起，不把云端内容灌进全局搜索。0 B 指浏览未下载任何文件正文，凭证、绑定、任务元数据和显式传输临时文件会占空间。

### 1.3 分层、复用与持久化

`UI → preload → 可信 IPC` 和 `Agent → McpToolHost → Broker → ToolModule` 汇入同一个 `CloudStorageService`。后者统一处理绑定、目标解析、版本冲突、传输和结果核验。只有 Google Provider 使用主进程 HTTPS 调用 Drive API v3。任何适配器均不直接上传或另记成功。

| 事实 | 唯一所有者及落点 | 存储与清理 |
|---|---|---|
| 凭证 | 复用 `src/main/runtime/core-services.ts` 创建的 `CredentialService`、`src/main/credentials/credential-service.ts` 和 `plaintext-credential-store.ts` | 唯一 `{userData}/credentials/credentials.json`，目录 0700、文件 0600。拟用 `extension:google-drive:<connectionId>`、`generic`，同条记录的 `clientId/clientSecret/refreshToken` 成组写，未授权时省略令牌字段。禁止系统钥匙串、其他凭证文件、项目配置、设置同步及 Git |
| 认证与连接 | 新增 `src/main/cloud-storage/google/oauth.ts` 和 `connection.ts`。服务持有连接代次与按连接合并的刷新请求 | accessToken、过期时间、授权码、PKCE verifier、state、回调监听器只在主进程内存。完成、失败、超时、取消、断开和退出都释放。更换客户端或账号使旧请求失效 |
| 对象、版本、回收状态、配额 | Drive 是事实源。新增 `src/main/cloud-storage/provider.ts`、`google/drive-provider.ts`、`google/http.ts` | `files.list/get/update`、`about.get` 按需读回。短时分页缓存按连接、账号代次、目录、查询隔离。刷新、写入、断开或切号时失效。不持久化全盘清单 |
| 连接描述、工作空间绑定 | 新增 `src/main/cloud-storage/service.ts`、`store.ts`。`connectionId` 对应别名、账号稳定标识、根目录 ID，`workspaceKey + 目录身份 + connectionId + accountKey` 对应云端文件夹 ID | 拟用 `{userData}/cloud-storage/storage.sqlite` 的 connections / bindings 表，不存密钥。按机绑定，路径和显示名可变，跨机显式选同一 ID。断开保留，切号隔离，重建同路径项目须核实身份 |
| 传输、断点、校验回执、本机副本线索 | 新增 `src/main/cloud-storage/transfer-queue.ts`，同一 store 的 jobs / items / checkpoints / receipts 表。一个宿主调度，项目仅做归属 | 按任务持久化字节、版本、关联 ID、阶段、原因、时间与本机路径。上传 session URI 具有续传能力，单独放同一 CredentialService 内受保护的 `extension:google-drive:upload:<jobId>`，数据库只存引用。每个活动上传会话一条，目录待传项不预占记录。暂停时保留仍有效的 URI，终态、失效和断开时清除 |
| 本地数据、文件系统操作 | 共用 `src/main/fs/file-service.ts`、`machine-access.ts`、`projected-realpath.ts` 的目标验证与废纸篓能力，新增长流适配，路径始终由宿主核实 | 下载在目标卷同目录写独占 `.part`，归档暂存 `{userData}/cloud-storage/staging/<jobId>/`。只清理记录可证明归属的临时文件。不得把用户原件当缓存 |
| 界面、工作空间与对话 | `WorkspaceState`、`tab-store`、`app-page-store`、现有 Agent runtime 各管原状态。新增 `R/features/cloud-storage/cloud-storage-store.ts` 只投影查询与进度 | 布局仍走 `layout.capabilities`。Tab 仅保存可恢复的视图定位，凭证、断点、任务和权限不进 Tab。切换清旧视图、丢弃过期返回，重挂重新取快照 |

**复用边界。** `src/main/cloud-services/service.ts` 的 `CloudService` 管 Cloudflare 资源、部署和声明式绑定，`provider.ts#request` 限定 GitHub/Cloudflare 且按 JSON 处理。保留这条链，沿用其受保护凭证、可信入口、服务读回和错误脱敏做法，不放宽旧请求域名或套用 `cloud_manage`。`src/main/colab-compute/` 管 CLI、算力和实例文件，Drive 不读取其登录态。共用工作空间身份、FileService、凭证、运行时、授权和 UI 基础设施，存储业务只实现一次。

**Provider 最小面。** 以 `CloudStorageProvider` 定义 `identity/quota/list/search/stat/createFolder/allocateId/beginUpload/probeUpload/putChunk/readRange/trash` 及能力描述。标准对象包括不透明 ID、父 ID、名称、类型、字节、修改时间、版本、可用摘要、下载/编辑/回收能力。Google 的查询语法、会话地址、HTTP 状态、`appProperties` 留在适配器。Provider 不决定权限档、是否动本地、项目边界或调度。后续 Provider 缺摘要时明确不支持相应核验，禁止降低腾空间条件。

**落盘与恢复。** 参照 `src/main/usage/model-usage-store.ts` 已用的 `node:sqlite`，目录 0700，库及附属文件限本机用户。版本化 schema、事务迁移、单写者、分批短事务，进度合并写，关键状态立即提交。存储损坏或版本超前保留原库，停写、停自动恢复并给诊断，禁止清库重建后重传。凭证库与任务库不能跨文件原子提交，按「先登记任务 → 保存 URI → 绑定引用 → 发片」执行。启动对账，丢失引用先核对远端，孤儿仅在确认无引用后清理。凭证库现有限制 1 MiB、256 条，限并发并回收已失效会话，容量不足先暂停，不挤掉其他服务凭证，不另建文件。

**运行时。** 在 `src/main/runtime/app-runtime.ts` 加可选引用，`bootstrap-runtime.ts` 在 `main-process-services` 后、`automation-runtime` 前注册新增 `src/main/cloud-storage/runtime.ts#createCloudStorageRuntime`。参考 `src/main/colab-compute/runtime.ts` 与 `runtime/service-registry.ts`。启动只装配本地服务、注册 IPC、异步恢复队列，未配置时云盘不联网，失败在本模块回滚并报告 `ready/degraded/unavailable/failed`，不让异常触发全局启动回滚。窗口重建重绑订阅，注册表 restart 则先落盘后恢复。停止时拒收新任务、停调度、撤销注册及定时器、关闭 loopback、abort 请求、等流关闭、冲刷检查点、关闭库、清空令牌和引用。失败回滚、重启、退出共用幂等 stop。

## 2. 是否需要 ADR

**已落盘 [ADR 0111](../../decisions/0111-native-cloud-storage.md)，状态 accepted（2027-01-01 用户确认）。** 产品原型确认与架构例外批准分别记录。

- `docs/architecture.md` 宪法第 2 条对校验浏览器完整性的第三方登录规定应用内独立认证子进程。明确 Desktop OAuth 是系统外部浏览器授权，Studio 只接收一次性回调，不接管网页会话。将此适用边界和必要的窄例外写入 ADR，获确认后再落 P0 的对应实现。禁止以 WebView、认证子窗口或 CDP 代替系统浏览器。
- 明确独立云存储域、持久任务如何越过前台切换、续传 URI 的保管和跨库恢复。依从 ADR 0003、0094、0098，维持凭证唯一所有者，绝不增加钥匙串例外。
- 依据宪法第 7 条、`docs/decisions/0062-agent-full-access.md` 的统一授权修订与 `docs/decisions/0080-permission-next-turn.md`，移废纸篓是 `drive_upload` 的 `moveToTrash` 普通参数，按 `destructive` 交 Broker 统一决定；已入队任务按固定对象在队列内完成。永久删除、扩展目标、代替本人 OAuth 均不提供。无需新权限档、Drive 审批器、意图校验或按后端设置白名单。

## 3. 纵向可验收分批

按 P0 → P1 → P2 → P3 → P4 → P5 交付。P2 建成共用队列，P3 先证明能取回，再开放 P4 的本地移除。P5 复用以上链路处理整个目录。每批都先写本批共享 schema 和测试，再接主进程、IPC、UI 与 Agent。未实现的动作不出现在可执行工具表或成功文案里。

| 批次 | 本批用户能独立完成 | 同批 Agent 增量 |
|---|---|---|
| P0 | 连接、核验、看真实账号容量和根目录首屏、断开重连 | `drive_status`、`drive_list` 根目录分页 |
| P1 | 绑定项目、三范围找素材、复制 Colab 代码并刷新看外部写入 | 扩展 `drive_list`，增加 `drive_search`、`drive_bind`、`drive_colab_path` |
| P2 | 右键大文件原样上传、同名更新、暂停续传、查结果，保留原件 | `drive_upload`、`drive_transfers`、`drive_transfer_control` |
| P3 | 在另一台 Mac 按需下载、预检空间、断点取回并核验 | `drive_download`，共用查询和控制 |
| P4 | 明确指令后校验再移本机废纸篓，独立回收云端文件 | `drive_upload` 增加明确腾空间选项，新增 `drive_trash` |
| P5 | 目录打包或逐文件上传，整体验证、按需取回和安全腾空间 | `drive_upload` 增加 `archive/tree`，目录子项仍走同一队列 |

### P0 · 在设置中连接，核实看到了自己的盘

**真人验收。** Mac A 从设置搜索「其他服务连接」进入 Google Drive，填别名、默认根名（默认 `CCLink Studio`）、个人 Client ID 和 Secret。系统默认浏览器同意后回到 Studio，核对账号、已用/总量及网页端预先放在根目录的文件。重启后重新核验，Agent 查到相同根目录。断开后刷新和工具都提示未连接，云端文件仍在。再用相同客户端在 Mac B 单独授权，两机互不复制令牌。

**实现顺序与文件。**

1. 新增 `src/shared/cloud-storage.ts`、`src/shared/ipc/cloud-storage.ts` 和第 1 节运行时。先接 `about.get(fields=user(permissionId,emailAddress,displayName),storageQuota)` 和 `files.list`。以返回的稳定账号 ID 隔离连接，邮箱用于用户核对。总量缺失显示未知，不推断已买套餐。见 [About 字段](https://developers.google.com/workspace/drive/api/reference/rest/v3/about)。
2. `R/components/settings/SettingsPage.tsx` 保持现有路由，扩展同目录 `api-connections-settings.tsx` 的 `SERVICES`、`MEDIA_CLOUD_SERVICE_IDS`、独立详情分支和类型排除项，接 `settings-search.ts`。新增 `GoogleDriveSettings.tsx`，沿用 `CloudflareSettings.tsx` 和 `api-connections-settings.css` 的连接状态、忙碌、未保存切换保护和反馈。登录、重新核验、断开令牌分开。保存过的字段只显示已配置，输入仅在表单短暂存在，提交或离开即清空。NAS 等只做预留说明。
3. 设置内提供 BYO 免绑卡指引，新建个人 GCP 项目、启用 Drive API、设置受众与测试用户、创建 Desktop app 客户端。不要求开通计费。请求 `https://www.googleapis.com/auth/drive`，说明这是受限的全盘读写范围，`drive.file` 不覆盖任意网页/Colab 外部写入。核对实际 granted scopes，缺范围不报全盘就绪。提示 External + Testing 使用 Drive 范围时刷新令牌通常 7 天到期，按 Google 实际政策处理个人使用、发布和验证，不能承诺永久免审或永不失效。见 [Drive 授权范围](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)、[令牌失效条件](https://developers.google.com/identity/protocols/oauth2#expiration)。
4. OAuth（`google/oauth.ts`）以可核验条件验收，内部实现不写死：系统默认浏览器授权（禁止 WebView/认证子窗口/CDP）；回调只监听 `127.0.0.1` 随机端口；PKCE S256 + 一次性高熵 state；错误 state、重放、超时、取消、晚到回调全部拒绝且不覆盖原可用连接；令牌交换只在主进程、只发往固定 Google 端点；任何结束路径都释放监听、定时器与临时材料；无 refreshToken 时不得伪报已连接。见 [Google 原生应用 OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)。
5. `src/main/credentials/credentials-ipc.ts#protectedId` 覆盖整个新前缀，禁止通用 reveal/copy/set/remove，拦截报错按前缀分流，Google Drive 前缀给出「设置 → 素材与云服务 → Google Drive」的正确入口提示，原有前缀提示不变。扩展 `credential-service.ts` 的消费者说明，复用 `ensureLoaded/resolveCredential/setCredential/getMutationState`，令牌轮换串行且检查代次。断开只重写保留客户端字段，清理 refreshToken、内存 token 和续传能力，保留非密绑定、任务历史与云端数据。不得默认远程撤销共用授权。clearAll、reload、外部修改冲突也须使旧缓存失效。

**失败与清理。** 拒绝同意、开浏览器失败、端口异常、回调超时均可重试，销毁监听器、计时器和临时材料，不能覆盖原可用连接。401 合并刷新一次，`invalid_grant` 转待重连。账号信息不可核实时不跨号沿用旧绑定。设置页未打开时不触发 OAuth，服务离线不影响本地工作台。

**自动化。** 新增 `src/main/cloud-storage/google/oauth.test.ts`、`connection.test.ts`、`runtime.test.ts` 和 `GoogleDriveSettings.test.tsx`，覆盖错误 state、并发登录、晚到回调、换号、刷新竞争、无 token、凭证容量与冲突、重建端口回收。另加单测：凭证库接近 256 条 / 1 MiB 上限时 Drive 暂停并报 `credential_capacity`，其他服务凭证逐字不变。补 `credentials-ipc.test.ts`、`SettingsPage.test.tsx`、IPC 清单、工具状态和 Electron 设置往返。执行凭证门禁。模拟授权只能验证程序状态。

### P1 · 打开独立云盘，跨项目找到外部文件

**真人验收。** A 从侧栏点「云盘」并绑定 `MyDrive/CCLink Studio/蓝牙戒指宣发/`。B 选择同一已存在目录。分别进入当前项目、全部 Studio、我的云端硬盘，按名称、文件夹和类型查视频、权重、数据集、归档与 CAD。让 Agent 找到 Studio 根之外的公共素材。复制代码到 Colab，写入一份测试权重，手动刷新看到新增文件，确认未产生本机副本。关 Tab、重开、切项目再返回，原工作空间现场正确。

**实现顺序与文件。**

1. `R/components/activity-bar/ActivityBar.tsx` 新增 `Capability`，复用 `capability-grid.tsx`、`stores/capability-layout.ts` 和布局保存，支持置顶、隐藏、排序与「全部」。点击直接开 Tab，不另造 Sidebar 状态。`R/types/index.ts#TabType`、`stores/tab-store.ts` 增加按 workspace scope 去重和恢复校验，`components/workbench/WorkbenchContent.tsx` 挂载新增 `features/cloud-storage/CloudStoragePage.tsx`。核查 `components/workbench/TabBar.tsx`、`utils/workspace-runtime.ts`、`utils/workspace-restore.ts`、`features/tab-recovery/recently-closed-model.ts` 的标题、最近关闭与恢复。保留现有 Tab 会话绑定，打开云盘不切到其他项目。
2. `R/features/workspace-open/WorkspaceHome.tsx → StudioHome.tsx` 的本地项目首页挂共用摘要与打开命令，沿用 `R/stores/app-page-store.ts#openSettings`、`settingsReturnTarget` 和 `components/settings/settings-workspace-navigation.ts` 处理设置往返。`R/components/status-bar/StatusBar.tsx` 与侧栏读取同一连接投影。首页只展示已核实的清单数量和大小，未翻完标明部分结果，不为统计后台遍历全盘或全机。
3. 新增 `src/main/cloud-storage/directories.ts`。连接不自动在 Drive 写文件。用户发起绑定时选已有目录，或明确创建根目录和项目目录。默认根按父 ID 精确查找，项目同名不自动认领，多个候选列出 ID 让发起方指定。标准根按 ID 浏览所有 Studio 项目，含另一台 Mac 创建但本机未绑定的目录。项目绑定是默认导航与上传目标，所有操作仍能选择整个已连接 My Drive。未绑定仍可全盘浏览。改根、项目重命名或移动不自动搬云文件。
4. 三范围共用 `files.list`，按 `trashed=false`、父 ID、游标和最小字段分页，转义引号和反斜杠。当前目录可下钻，跨层查找按需遍历或候选项回溯父链验证范围。名称/目录包含匹配与类型筛选覆盖后续页，不能只筛当前页。对空页带 token、失效 token、`incompleteSearch`、重复 ID 和快捷方式循环有界处理。区分未搜完、空结果、失权。外部文件按 Google 返回的时间和来源展示，未知来源不猜设备名。
5. 新增 `features/cloud-storage/ColabSnippet.tsx` 和共享纯格式化函数。按实时父链生成 `/content/drive/MyDrive/<实际根>/<实际项目>`，包含 `from google.colab import drive`、`drive.mount('/content/drive')`、`PROJECT_ROOT`、`DATA_DIR`、`OUT_DIR`、`EXPORTS_DIR`，后缀分别为 `datasets/weights/exports`。路径作为安全转义的 Python 字符串，展示与复制同源。遇到斜杠、歧义同名、父链不全或非 MyDrive 对象时说明无法唯一映射，保留 ID 定位。复制失败不报成功，不代用户授权 Colab。

**持久化与失败。** 只写 bindings 和工作台视图，账号切换立即清旧列表与分页，解绑不删除云文件。挂载时取快照、按需订阅并释放，切目录/切项目取消过期查询，目录失权或入回收站显示重新定位。Google 文档可显示元数据，不提供导出转换。

**自动化。** 新增 `directories.test.ts`、`CloudStoragePage.test.tsx` 和片段转义测试，扩展 `ActivityBar.test.tsx`、`capability-layout.test.ts`、`tab-workspace.test.ts`、`workspace-runtime.test.ts`。Electron 覆盖侧栏→Tab→设置→返回、跨工作空间隔离、恢复单实例，记录浏览期间 `alt=media` 请求数为零和下载目录无变化。

### P2 · 右键上传一条 4K 成片，切换、断网和重启后继续

**真人验收。** 用 2.8 GB 测试片从文件树打开上传弹窗，默认落在项目 `exports/`，也能选公共目录。上传中切项目并从底栏找到原任务，断网后重启再续传。对照网页端对象 ID、字节和完整 MD5。再次上传修改版保持同一 ID，另存与跳过分别验证。再让 Agent 发起一次，界面用同一任务 ID 查询和取消。本批默认保留所有原件。

**实现顺序与文件。**

1. `R/features/context-actions/domains/file-context-actions.ts` 按 `docs/features/context-action-system.md` 在 `createFileContextCommands` 和 `fileMenuContributions` 加稳定命令 `fileTree.uploadToDrive`，继续由 `context-action-catalog.ts`、`use-register-context-actions.ts` 和 `ContextMenuHost.tsx` 装配。`R/components/sidebar/FileTree.tsx`、`file-tree-row.tsx` 的右键、键盘及 ⋯ 共用命中目标。复用 `requireFileTarget`，再核工作空间代次、选中条目和真实路径，失效返回 `stale-target`。不新增菜单宿主、document 监听或门禁豁免。
2. 新增 `R/features/cloud-storage/UploadDialog.tsx`、`upload-command.ts`、`TransferPanel.tsx`。主页和云盘页先走已有文件选择授权，再调同一命令。未连接跳精确设置路径，返回重验源，不能静默开传。表单列源、字节、目标账号与目录、冲突策略。状态栏、Tab 数量、忙碌点、文件树标记和队列均读真实状态。侧栏磁盘条与首页待归档占盘按已枚举的本地条目汇总，未扫描完整时显示统计范围，不把未知记为零。上传成功标记附来源指纹，文件改动或云版本变化后作废。
3. 新增 `src/main/cloud-storage/upload.ts`、`conflicts.ts`。冻结来源实体、大小、mtime 和内容摘要，Google 侧按账号、父 ID、完整原名、未回收精确查完所有页。默认唯一同名二进制可写则 `PATCH files/{fileId}?uploadType=resumable`，不删除再建。无匹配则先 `files.generateIds` 并落库，再以预分配 ID 创建。另存时间戳名称一次生成并固定，跳过写 `skipped`，不得算校验成功。多同名、文件/目录冲突、快捷方式、不可写或版本漂移返回候选与冲突，不猜一个覆盖。
4. 按账号、父 ID、名称串行化本机冲突。跨机并发没有全局名称唯一锁，开传前和完成后复查 ID、版本和重复项。提交响应丢失或 409 先按预分配 ID / 原 ID 读回，证据不足转待核实，不重复创建、不移除本地。见 [预生成文件 ID](https://developers.google.com/workspace/drive/api/guides/create-file)。
5. `google/drive-provider.ts` 使用原生 HTTPS 流和背压，默认 16 MiB 分片，非末片按 256 KiB 对齐。校验 `Location` 的规范 HTTPS 来源，禁止任意重定向携带认证。以 `PUT + Content-Range` 上传，308 按服务端 Range 末字节加一推进，缺 Range 以零处理。中断后用空 PUT 和 `bytes */总长` 探测，200/201 进入读回，308 续传。专测空文件和整片边界。会话失效或上传 4xx 按原因先处理再按原对象重建会话，明确重传字节。见 [断点协议与过期规则](https://developers.google.com/workspace/drive/api/guides/manage-uploads)。
6. 完成后独立取 `id,parents,name,size,version,md5Checksum,trashed`，用本地完整文件与远端 32 位 MD5 核对，读回失败进入待核验。续传时重读已有前缀或重算全量摘要，禁止只算末片。来源变更停止，保留原件和远端真实结果。

**持久化与失败。** 先提交任务和目标再返回 taskId。限速、断网、鉴权、云容量分别按第 4 节处理。切换只换订阅，任务仍以原工作空间和目标运行。取消先持久化并中断流，清本任务会话引用。若最后一片已提交，单列「云端已写入，本地保留」，禁止为模拟回滚而删除云端对象。终态释放句柄与锁，清失效 URI。失败重试复用 taskId 与幂等键。

**自动化。** 扩展 `file-context-actions.test.ts`、`context-actions.test.ts`，执行上下文与凭证门禁。新增 `upload.test.ts`、`transfer-queue.test.ts`、`conflicts.test.ts` 覆盖乱序事件、服务器落后/领先、断电、会话过期、末片响应丢失、同名三策略、并发两机、错摘要和取消竞态。Electron 跑真实文件树入口与持久化重启，注入 308/403/429/5xx。

### P3 · Mac B 只下载需要的素材，空间不足时安全停止

**真人验收。** B 浏览 A 的视频、网页 STEP、Colab 权重，本地不出现文件。选择「下载到项目」并指定 `weights/`，断网、切项目、重启再续传。核对完整文件摘要与实际路径，同名本地文件未被静默覆盖。用受限测试卷验证剩余空间不足时无内容请求、无残片，Agent 也收到相同原因。复现「在我的云端硬盘找其他项目的 hero-demo-60fps.mp4 并下载到当前项目」。

**实现顺序与文件。**

1. 新增 `src/main/cloud-storage/download.ts`、`disk-budget.ts`。扩展 `CloudStoragePage.tsx`、`TransferPanel.tsx`、`R/components/status-bar/StatusBar.tsx`。文件行显示文件名、来源/更新时间、大小、摘要和已核实的本机状态。仅把有有效落盘回执且文件仍匹配的项目副本标为已有，未知不冒充同步成功。
2. 从目标最近已存在父目录定位实际卷，复用 FileService 的可写边界与受保护路径判断。按 `statfs.bavail × bsize ≥ 未写字节 + 同卷其他任务的未写预留 + 2,000,000,000 B` 准入，沿用原型 2 GB 缓冲。按卷串行预留，已落盘部分不重复扣减。入队、开流、续传与传输过程中复查，空间未知先停，返回所需、可用和差额。云文件名只作为单段名称，拒绝路径穿越、链接替换、卷变化和大小写/Unicode 冲突。
3. 固定账号、`fileId`、版本、期望长度及摘要。`files.get?alt=media` 配 `Range: bytes=N-`，只接受起点、总长、编码一致的 206 追加，N 取可信检查点和磁盘长度中已验证的前缀。非零偏移遇 200 不能拼接，隔离旧片并重新预检。416 先查版本，长度已满则全量核验，其他情况重新定位。远端变更、能力不足或 Google 在线文档均不得拼接旧内容。见 [部分下载](https://developers.google.com/workspace/drive/api/guides/manage-downloads)。
4. 写同卷独占临时文件，flush 后校验长度与可得 SHA-256/MD5，重新核版本，再以无覆盖语义原子发布到目标路径。若无可信摘要，单列「待核验」和缺失原因，不显示摘要一致。目标已存在时已有同一内容可复用，否则返回冲突供另存。发布后刷新实际文件树及副本记录，不自动解压或执行。

**持久化与清理。** jobs 记目标卷与文件身份、已刷盘长度和远端版本，恢复时复查目录与临时文件归属。断网或 ENOSPC 保留可恢复部分，暂停释放未用预留。取消只清本任务的 `.part`，遇替换或不可删除显示残留位置，完成、失败和取消均释放流、锁和预留。

**自动化。** `download.test.ts`、`disk-budget.test.ts` 覆盖临界值、并发预留、未知容量、外接卷拔出、超 4 GiB、206 错位、200、416、文件变版、取消和发布前撞名。Electron 双工作空间及重启核对最终摘要和无多余落盘。

### P4 · 选择上传后移入本机废纸篓，也能单独回收云端文件

**真人验收。** 先用可丢弃测试视频，普通上传保留本地。再从第二个右键命令进入，确认勾选后上传，用网页端对象、Finder 废纸篓与任务详情三方核对。断网、取消、上传中改写源文件、返回错误 MD5 四种情况下原件均留在原位。让 Agent 分别执行「只上传」和「上传并核对后移入本机废纸篓」，核对差别。最后对另一份测试文件执行云端回收，网页端可见且本地副本未动。

**实现顺序与文件。**

1. 在 `file-context-actions.ts` 增加 `fileTree.uploadToDriveAndTrash`，只负责带预选进入原 `upload-command.ts`。普通入口默认不选。`UploadDialog.tsx` 显示源、账号、目标、MD5 条件和可恢复语义。Agent 通过 `drive_upload` 的普通参数 `moveToTrash` 触发同一选项，风险报 `destructive` 由 Broker 统一授权，见第 5 节。
2. 新增 `src/main/cloud-storage/verification.ts`，统一返回 `remoteWrite / checksum / localTrash / observedFreeBytes` 四项结果。上传前固定文件身份、来源内容与预期目标。传完由主进程复读远端及本地，核账号、父目录、fileId、版本稳定、未回收、大小、完整 MD5、来源未变。MD5 用于传输一致性，不作身份认证。[Drive 文件字段](https://developers.google.com/workspace/drive/api/reference/rest/v3/files) 说明 MD5 只适用于二进制内容。
3. 移动前重验源路径、实体、已保存状态、目标和任务代次。取消、失联、权限失效、跳过、源替换、未保存编辑、摘要缺失/不符及任何不确定结果都保留原件。事务争取唯一执行权并落 `trash_pending`，最后检查取消信号后调用 `FileService.trashPath`。项目外已获宿主授权的目标若现有方法只支持工作空间，提取受同一机器路径校验的公共执行方法，既有调用保持原边界。沿用 `shell.trashItem`，不得回退到 unlink、递归删除或清空废纸篓。
4. 操作系统受理前取消必须赢，受理后不能声称撤销，显示正在核实并依据系统结果结算。崩溃后对 `trash_pending` 先查原路径和回执，缺证据标结果待核实，不按路径重放删除。上传成功但移动失败显示「已上传，本地保留」，允许独立重验，不能重复上传。刷新磁盘真实余量，提示废纸篓仍可能占盘，绝不按文件大小直接增加可用容量。见 [Apple 废纸篓说明](https://support.apple.com/guide/mac-help/delete-files-and-folders-on-mac-mchlp1093/mac)。
5. `CloudStoragePage.tsx` 文件行与 `drive_trash` 走 `service.trash`。核对账号、目标 ID、版本和 `canTrash`，只做 `files.update(trashed=true)` 并回读。已回收幂等返回，404/超时不猜成功。刷新父目录，作废旧版本核验；同对象正在执行的迁移先串行核对。禁用永久删除 API，云端回收不触碰本机文件。

**持久化与清理。** receipts 记录每一阶段实际结果、发起入口、版本和核验时间，不保存原始对话。易变条件失效时取消旧移除资格，恢复只能在原任务范围内重新联网全验。任务取消后禁止任何迟到回调触发移动。文件树通过已有刷新链更新，不留虚拟占位行。

**自动化。** 新增 `verification.test.ts`，扩展 `src/main/fs/file-service.test.ts` 和工具授权测试。逐条件注入不符、源在最后时刻替换、软链接、断连、取消与崩溃，断言 trash 调用为零或合法目标恰好一次。Electron 用隔离样本验证 Finder 行为和云、本地互不联删。

### P5 · 一次归档整个拍摄目录，或按原树交给 Colab

**真人验收。** 选择含多级目录、空目录、中文文件名和多个大文件的 `raw-footage/`，先按推荐方式上传 `.tar.zst`，在 B 下载、独立解包并逐项核 SHA-256。再选「保持原目录」，在网页及 Colab 按原层级打开子文件。上传中新增一个本地文件或让一个子项失败，整个源目录保留。最后以明确腾空间指令验证全成功时只移动一次原目录，Agent 重复两种模式。

**实现顺序与文件。**

1. 新增 `src/main/cloud-storage/folder-transfer.ts`、`archive.ts`，扩展 `upload.ts`、`verification.ts`、`UploadDialog.tsx`、`TransferPanel.tsx`。复用相同源选择、冲突策略、队列、进度和取消。单文件不打包。只用 `.tar.zst`：仓库已有 `tar-stream` + `node:zlib` Zstd 流（Electron 43 / Node 24）。不做 ZIP64 兜底、不引入 zip 依赖或外装命令。`archive.ts` 启动时做运行时能力断言（`createZstdCompress/createZstdDecompress` 存在且往返一致），缺能力时打包模式明确不可用、原目录模式仍可用，并用测试锁住该行为。
2. 枚举稳定快照，记录相对路径、条目类型、大小、文件身份、时间和逐文件 SHA-256。纳入空目录和隐藏项，列清不可读项、特殊文件、符号链接、受保护内容或跨挂载异常，不悄悄漏项后整目录移除。禁止跟随链接扩大范围。对遗漏、不能保存的扩展属性或资源叉给出风险并保留源。加锁只限制本机调度，收尾还须重枚举。
3. 打包前按实际暂存卷预检保守上界、同卷预留与缓冲，流式写独占暂存包，清单放入包内保留路径并防撞名。空间不足明确提示改用原目录模式，不能自动改模式。重读包验证归档条目、清单和逐项 SHA-256，然后按单文件链核云端包 MD5。中断后只续传身份及摘要稳定的同一包，重打包即废止旧断点。
4. 原目录模式以父任务冻结相对路径到远端目录 ID 的映射，目录幂等创建，每个子文件走 P2 的同名策略和独立断点。限并发，进度按已确认字节汇总，同时列已核、失败、跳过和待处理项。只重试未完成项，空目录要回读。支持 P3 按需下载其中的单项或归档包。
5. 移原目录前同时满足源树与快照完全一致、明确选中整目录和所有远端证据依然有效。归档模式核「原目录 ↔ 清单 ↔ 包内容」及「包 MD5 ↔ 云端 MD5」。原树模式逐文件全部核 MD5 和远端父子关系。存在跳过、取消、断网、摘要缺失、失败或增删改，一项即阻止整体移动。禁止边传边移子文件。

**持久化与清理。** items 按页写入清单和子任务，staging 留可恢复成品，未完成包取消后清理。终态回收临时包和会话记录，清理失败独立报告。已上传的有效子项保留并给清单，取消不扩大为云端批量删除。

**自动化。** `archive.test.ts`、`folder-transfer.test.ts` 测大文件、海量小文件、空目录、不可读条目、软链接、同名和清单冲突、包损坏、低空间、断点过期、部分成功和整目录移动门槛。Electron 比较两种模式重启后任务树、内存峰值与暂存回收，真实 Colab 读取和 Mac B 解包另验。

## 4. 契约、IPC 与门禁清单

### 4.1 从同一声明生成输入和结果

以下名称均为拟新增。共享领域 schema 在 `src/shared/cloud-storage.ts`，主进程私有断点和凭证字段不导出为 renderer 类型。`src/shared/ipc/cloud-storage.ts` 引用 `contract.ts#defineIpcInvoke`，采用固定 arity、`z.strictObject` 和判别联合。一次只增加当批可执行的 action。

| 契约 | 调用面与最小输入 | 返回与拒绝条件 |
|---|---|---|
| `cloudStorageIpc.connection` | 受信设置 UI 的 configure / authorize / cancelAuth / verify / disconnect，含 connectionId、预期代次、必要的一次性表单输入 | 状态、别名、授权范围、脱敏账号、容量。不得接受调用方指定认证 URL、回调端口、token 或 credentialRef |
| `cloudStorageIpc.query` | status / list / search / colabPath / transfers，连接、范围、folderId、查询条件、分页或 taskId | 有界元数据页、游标、是否完整、快照 revision。无账号时 status 返回未连接。游标不跨账号、范围复用 |
| `cloudStorageIpc.command` | bind / upload / download / resume / cancel / trash，指明目标 ID、预期版本、来源或落点、策略、请求幂等键 | 绑定回执、任务 ID 或云端读回。内含本地资源的调用由宿主捕获工作空间或选择器凭据。禁止任意请求、原始字节、大块 base64、任意路径授权和外部 URL |
| `cloudStorageIpcEvents.changed` | 主进程合并发无载荷失效通知，UI `onChanged` 后按需拉取 | 先订阅再读快照，以 revision 去旧，丢事件靠重挂/手动刷新补齐。不广播账号、文件名和路径，无进度定时造数 |

- **主进程**在新增 `src/main/cloud-storage/cloud-storage-ipc.ts` 以 `registerTrustedIpcContract` 注册，复用 `src/main/ipc/trusted-renderer-guard.ts`、`TrustedIpcRegistrationScope.dispose`。先核 sender、主框架和角色。工作空间写入在入队前用 `captureForegroundWorkspace` 与 `src/main/workspace/project-scope.ts#captureProjectScope` 核 origin、激活代次、目录身份，设置固定空间不能冒充来源项目。列全盘不要求先绑定本项目。Agent 走宿主可信目标，不伪造 renderer 事件。
- **桥和类型**新增 `src/preload/cloud-storage-api.ts`，通过 `ipc-contract-client.ts#invokeIpcContract` 调用。`src/preload/index.ts`、`index.d.ts` 仅暴露 `window.cclinkStudio.cloudStorage` 的约定方法与取消订阅函数。不向网页或其他低信任 preload 暴露。
- **清单**在 `src/main/ipc/ipc-contract-legacy-inventory.ts` 的 `ipcInvokeContractInventory` 以 `expandInvokeGroup` 登记定义、handler 与 preload 文件，不能塞入 legacy 豁免。`src/main/ipc/ipc-event-flow-inventory.ts` 用 `expandEventGroup` 登记 `changed` 的 producer `runtime.ts`、bridge `cloud-storage-api.ts`、consumer `cloud-storage-store.ts`、no-payload 及实际 disposer 证据。`ipc-contract.test.ts` 补多余参数、未知字段、错类型、伪造作用域和事件覆盖，新运行时测试补非法 sender、销毁后无监听。
- **错误模型**统一为 `{ok:false, code, stage, retryable, nextAction, taskId?, retryAfterMs?, safeMessage}`。容量和字节跨 IPC 使用经校验十进制串，内部用整数精确计算。诊断保留 taskId、工作空间匿名标识、阶段、代次、HTTP 状态、规范化 reason、已确认字节、重试时间和清理结果。禁止记录请求体、完整路径、原始错误响应、OAuth 参数、Authorization、session URI、令牌及原始提示词。UI 和工具只接收各自需要的投影。

### 4.2 一个传输状态机

任务状态以主进程提交的事务为准，断点只认提供方确认的上传偏移或本机已刷盘的下载前缀。任务持久字段至少包括 `taskId/requestId/parentId`、来源入口、workspaceKey 和目录身份、连接/账号/绑定代次、方向、模式、源和目标指纹、策略、已核字节、当前阶段、尝试代次、时间、暂停原因、下一步、摘要与本地处置回执。唯一约束拦重复请求。每次工作线程回写带预期代次，终态不能被旧请求覆盖。建议初始每账号两路文件传输、一路打包，可按实测调整，不按 Agent 分配配额。

| 状态或事件 | 事实与允许的下一步 |
|---|---|
| `queued → preparing → running → verifying` | 资源与磁盘预检后才开流。进度取服务端已收或本地已刷盘的字节。100% 仍可能在核验。恢复时先对账，禁止把旧 running 直接设 done |
| `paused` | 区分 offline、用户暂停和意外退出。普通任务自动恢复队列，重启的未完成任务可从面板或工具续传。显式暂停保持暂停，断网后按原型提供「断点续传」。先核身份、指纹、会话与实际偏移 |
| `quota_paused` | 确认上传量受限时按账号暂停新上传和在途后续片，不停下载。保留已核进度、原因、重试窗口，恢复时先探测。有效会话按断点继续，失效会话重建并据实显示回退 |
| `retry_wait` / `blocked` | 短期限流及 5xx 按 Retry-After 或带抖动指数退避，达到上限暂停。缺授权、空间不足、账号错配、目标冲突、源变化分别给「重新连接、腾空间、切回原账号、指定对象、重新发起」。不得自动转到当前账号或新目录 |
| `trash_pending` / `needs_verification` | 前者只用于已通过全部条件的一次本机移动，后者表示远端提交或本地结果不确定。仅可读回核对，禁止盲目重做副作用 |
| `done / skipped / failed / cancelled` | 明确展示远端提交、校验、本机移动三项独立结果。跳过不计成功，部分失败可定位子项，取消不承诺撤销已完成写入。终态释放句柄和预约，临时清理失败可重试 |

**限额判定。** [Google 官方配额说明](https://developers.google.com/workspace/drive/api/guides/quotas) 对 Google Workspace 列出每日 750 GB 上传/复制限制。个人 Google One 20 TB 是容量背景，`about.storageQuota` 不提供跨机当日上传剩余量。原型卡片保留 750 GB 参考线及滚动 24 小时本机已确认量估算，显示估算来源。禁止据本机数字硬停或承诺固定解限时刻。按 [Drive API 错误原因](https://developers.google.com/workspace/drive/api/guides/handle-errors) 区分 `storageQuotaExceeded`、权限不足、短暂请求频率与上传量限制。单一 403、429 或 `userRateLimitExceeded` 不能证明 750 GB 已用尽。仅上传持续受限且缺精确证据时，在有限退避和受控探测后可进入 `quota_paused`，标明「疑似上传配额，原因待确认」，可手动重试。禁止靠测试上传 750 GB 制造证据。

**任务寿命。** 入队前绑定本轮授权并响应取消，持久提交为交接点。入队后只允许同一任务按固定目标和条件继续，关闭面板、对话正常结束或切项目不撤销已交接任务。显式取消、账号断开或任务来源已被撤销时停止新副作用并保留可核结果。重启不持久化或重放 Broker grant，只恢复已接收的具体业务工作。新调用包括手动续传走当轮授权，不能借任务 ID 更换对象、开启腾空间或扩大任务。工作树被回收、机器路径变更或原约束无法重建就暂停。清理失败不得妨碍本地工作台启动。

### 4.3 工程准备度与命令

工程验证按批执行，以下是未来命令，当前计划任务未跑应用门禁。各批先跑新增域的定向用例，再按影响选择下表已有回归。

| 门禁 | 何时及验证内容 |
|---|---|
| `pnpm typecheck`、`pnpm exec vitest run src/main/ipc/ipc-contract.test.ts` | 合约或桥变化时验证两端类型、invoke 解析和推送清单 |
| `pnpm verify:credential-boundary`、`pnpm exec vitest run src/main/credentials` | P0、P2 及任何凭证改动。`scripts/verify-credential-boundary.mjs` 扫禁用接口和共享实例，另加哨兵值测试 IPC、Agent、日志、数据库、设置导出与诊断无秘密 |
| `pnpm verify:context-actions`、`pnpm exec vitest run src/renderer/src/features/context-actions` | P2、P4、P5。`scripts/verify-context-action-boundary.mjs` 检查菜单实现归属，组件测试另验触发、顺序、失效目标和两入口一致 |
| `pnpm exec vitest run src/main/cloud-storage src/main/mcp/modules/cloud-storage src/renderer/src/features/cloud-storage` | 新目录建立后按批选择实际测试文件。使用本机临时库、可控 HTTP 传输替身、真实文件流和故障注入，禁止在产品中开放任意 endpoint |
| `pnpm exec vitest run src/main/agent-core/tools/tool-host.test.ts src/main/agent-core/tools/agent-tool-authorization-broker.test.ts src/main/mcp/permission.test.ts src/main/bot-supervisor/bot-supervisor-permission-matrix.test.ts` | 每批新增工具或改风险都跑。另跑第 5 节新增矩阵及受影响的后端测试 |
| 定向 Electron | 拟参照 `scripts/local-backend-hosting-smoke.mjs` 新增 `scripts/cloud-storage-smoke.mjs` 和 `package.json` 的 `smoke:cloud-storage`，按批支持 settings / browse / upload / restore / download / trash / folder。现有 `pnpm smoke:sidebar-nav`、`pnpm smoke:tab-recovery`、`pnpm smoke:restore` 按影响选用。新命令注册前不可声称可运行 |
| 集成与发版 | 开发会话做所涉定向验证。独立发版会话按仓库规则执行 `pnpm verify` 和受影响 smoke。verify 经 build 包含 typecheck，也包含凭证、上下文、lint、测试等门禁，不替代新增定向 Electron 与真人验收 |

Electron 使用单一隔离临时目录、独立 userData、测试工作空间和可控 Drive 响应。`finally` 或 `trap` 先关本次子进程和监听，再回收副本、临时数据与残片，检查回收结果。失败需复现时仅保留必要的脱敏证据并记录位置和大小。真实授权与多机验收单独记录，禁止把测试凭证放入仓库。

## 5. 统一授权回归矩阵

### 5.1 一次授权如何到达业务服务

1. 新增 `src/main/mcp/modules/cloud-storage/index.ts`，在 `src/main/runtime/automation-runtime.ts` 注册同一 `ToolModule`，`runtime/agent-capabilities.ts#MODULE_CATALOG` 登记名称、说明和风险。沿用模块启停、工具清单和 `onDisabled` 清理。`src/main/agent-core/tools/` 是通用授权层，禁止把 Google 客户端写进去。工具名沿用原型 `drive_*`，内部映射同一个存储服务，无第二套 Provider 和状态机。
2. `src/main/agent/agent-bridge.ts` 下发 `startedRun.permissionMode`、`trustedWorkspace` 对应的运行上下文、会话/轮次、任务范围和用户目标。`src/main/agent-core/tools/tool-host.ts` 的 `getToolsVisibleTo/createToolSession`、`tools/list`、`tools/call` 和实际执行共用 `runDenial`、`run-access.ts#canUseTool` 与宿主模块开关。按需扩展共用运行目标解析，参考 `colabWorkspace`。不得把 Drive 加进只对完全访问交互轮开放的 `directTools`，不得复用 `requireToolGrant('cloud_manage')`、`isInteractiveRun` 或以后台身份筛掉项目 Bot。未连接时保留可诊断的状态和连接指引。
3. `getExecutionPolicy` 经共享 schema 解析动作，计算真实风险和去敏摘要，锁定账号代次、任务/文件 ID、版本、本地实体及请求幂等键。`AgentToolAuthorizationBroker.authorizeInternalTool` 是权限结论唯一来源。`ToolHost` 在异步决策后复查模块、取消、会话及目标，`execute` 对照快照才调用服务。可借鉴 `src/main/mcp/modules/colab-compute/index.ts` 在主进程按单次参数对象暂存快照的方式。没有风险分类拒绝调用。禁止模型提交 permissionMode、fullLocalAccess、confirmationGranted、用户身份或授权凭据。
4. `projectIdentity` 选云端项目绑定，`executionRoot` 解析本地相对路径，见 `workspace-identity.ts`。项目 Bot 用宿主核验的所属工作空间与实际执行目录，不能把临时 worktree 当新项目。`workspace-access-policy.ts` 会识别 path/dir/destination 等字段，云端用 `folderId/fileId`，本机读写用可识别路径。核查 `tool-target-paths.ts`、`automatic-access-policy.ts`、`space-source-protection.ts` 和 `work-task-write-policy.ts` 识别本地目标。现有内部工具调用不会自动替新动作传 `fileTargets`，需要时在 ToolHost 将**宿主解析**的真实写入目标交给 Broker，并保留上传外发风险。不得信任模型传入物理路径列表或通过字段改名绕过检查。
5. **完全访问就是完全访问。** 只要宿主授权覆盖目标，当前项目、其他项目与 Studio 根之外的已连接 My Drive 目录都可直接执行。绑定只决定默认位置。不得追加弹窗、AI 复审、只读降级、仅提案、目录围栏、后端白名单或强制先切项目。文件真实归属、平台能力、本人 OAuth、用户禁用和明确任务范围仍有效。只问「有哪些」「给方案」只读。受限任务的本地路径约束不转化为云端项目围栏。
6. **腾空间是普通参数。** `moveToTrash` 是 `drive_upload` 的普通参数，带它时 `getExecutionPolicy` 报 `destructive`，由 `AgentToolAuthorizationBroker` 统一决定：完全访问下六个入口直接执行，零模块审批、无模块目录围栏；自动与严格档走宿主既有策略。模块不做意图校验、不比对 `agentGoal`、不扩展 `types.ts`。业务前提只有「完整 MD5 一致 + 源文件未改 + 未取消」，不满足则保留原件并如实返回。
7. 只读动作设 `readOnlyHint`。绑定、普通上传、下载、续传按实际写入/外发分类，覆盖更新、移除原件和云端回收按 destructive，控制类按实际目标与副作用分类。读写分工具，写动作声明风险、`requireConfirmation` 和必要的 `allowAlways:false`，自动/严格由 Broker 与 `src/main/mcp/permission.ts` 统一处理。常规 Drive 动作不设 `humanOnly`、`confirmEvenInFull`，不自行短路 `authorizationSatisfied`。不能要求所有合法读取都带 `confirmationGranted`，宿主允许的普通读取可能没有该字段。

### 5.2 同一组行为跑六种执行入口

每行都跑本机 Codex、Studio 内置 Claude、本机 Claude、OpenCode、本机 agy、项目 Bot。**P0/P1 只跑只读行**（状态、列举/搜索、Colab 路径、禁用/越界拒绝、未连接）；写入行（绑定除外的上传/下载/覆盖/腾空间/回收/控制）从 P2 起随对应工具加入。P1 的 `drive_bind` 只在模块单测中锁定其风险分类与 full 直执，六入口矩阵写入行（含绑定）统一从 P2 起加。每个动作至少覆盖「列出 → 直接调用 → 续接再调用 → 核对服务副作用」。全权限成功必须观察真实业务调用和结果，拒绝场景必须证明无意外写入。表中严格档基于无历史记忆的新会话，既有记忆另测。

| 场景 | 完全访问 full | 自动 auto | 严格 strict |
|---|---|---|---|
| 状态、三范围列举/搜索、查传输、Colab 路径 | 含跨项目与公共目录，零审批 | 常规只读按宿主放行 | 宿主按严格策略确认，拒绝不调用 |
| 已连接账号绑定，上传单件、打包、原树、跨目录下载 | 直接写入并核实，返回同一 taskId | 走统一外发、本机路径和写风险判断，需审核时测允许、拒绝、不可用 | 仅宿主确认，核对对象及影响，超时/拒绝不入队 |
| 同 ID 覆盖、明确腾空间、云端回收 | 无卡无审核，核验不通过不移原件 | 按破坏性风险走 Broker，拒绝无副作用 | 宿主对精确调用确认，不沿用其他目标授权 |
| 查询后继续、取消、重试 | 可控已授权任务，重试不扩大范围 | 依原动作风险重新判定新请求 | 依本轮宿主结论执行，不复用原任务授权 |
| 只看、只提案、仅上传未提腾空间 | 不升级写入或移除 | 同左 | 同左 |
| 用户禁用、任务未列工具、只读任务试写、已结束轮次、伪造 ID 或 grant | 清单与直接调用一致拒绝对应操作 | 同左 | 同左 |
| 未连接、账号变化、平台失权、工作树消失、越过明确本地范围 | 返回真实前提或失效原因，不改其他账号，不弹模块审批 | 同左 | 同左 |
| full → strict → auto → full，含同会话续接与 Bot 重试 | 新一轮恢复直执 | 新一轮按自动策略 | 新一轮不能沿用 full；已签发轮次按 ADR 0080 |

**落点与差异回归。** 新增 `src/main/mcp/modules/cloud-storage/index.test.ts`、`src/main/agent-core/tools/cloud-storage-permission-matrix.test.ts`，扩展 `tool-host.test.ts`、`agent-tool-authorization-broker.test.ts`、`src/main/bot-supervisor/bot-supervisor-permission-matrix.test.ts`。对照 `src/main/agent-core/backends/` 的 `local-codex-backend.ts`、`local-claude-code-backend.ts` 两条 Claude 配置、`acp-chat-backend.ts`、`opencode-backend.ts` 和 `agy-backend.ts`。专测 MCP 前缀、OpenCode 的 `backendToolNames` 与任务 `allowedTools` 独立、agy 的 session 工具表、运行中禁用、授权等待时切账号及旧 token 复用。项目 Bot 经 `bot-supervisor-runtime.ts` 的受托执行会话完成，`bot-decision-runner.ts` 的决策轮明确 `allowedTools: []`，保持无工具。不得用决策轮无工具推断执行会话不支持 Drive，也不能修改决策轮来绕过任务边界。

## 6. 风险与真人验收清单

### 6.1 风险和止损

| 风险 | 现场判据与处置 |
|---|---|
| 错号写入或凭证泄漏 | 换号、reload、清空凭证、晚到回调均不得复活旧连接。用假值做全链路泄漏测试。异常立即停对应连接，保留无密诊断，不降级到普通设置或新凭证库 |
| 多机竞争与未知提交结果 | Google 允许同目录同名，预分配 ID 只能保证同一请求重试。两机同时首次创建要检出并列冲突，不能保证跨客户端全局唯一。保留两个结果供核对，不自动覆盖、回收或移本地 |
| 原件损失 | 移动前后存在本机文件系统与远端之间的时间差。最终复核、串行提交、崩溃对账和系统废纸篓共同降低风险。任何反例阻断腾空间验收，先保留普通上传下载 |
| 小硬盘、内存和大目录 | 实测目标卷和暂存卷，记录峰值 RSS、暂存大小、取消后残留、任务恢复用时。若内存随文件大小线性增长或目录列表无界，停止该批放量，修复流式处理与分页 |
| 未真实触发的配额、客户端差异 | 注入故障注明模拟。无真实限额样本时保留待验证项。遇 Google 政策、账号或客户端差异记录具体错误和有效能力，不把个人账号写成 Workspace |
| 回滚和兼容 | 按版本关闭出错动作，停新写、冲刷队列、保留绑定与断点。旧版不识别库时不得覆盖，回退不得删除云文件或清掉同一凭证库的其他记录。旧侧栏迁移、Cloudflare 部署、Colab CLI、免登录启动都要回归 |

### 6.2 真人签收表

准备两台小硬盘 Mac、同一 BYO 客户端与同账号独立授权、两个本地项目、Studio 根外测试目录、可丢弃视频/STEP/权重/多层目录与可控低空间测试卷。只对测试样本做移动和回收。所有项初始为待验。

- [ ] **P0** 冷启动不要求 CCLink、Google 或钥匙串。浏览器拒绝后能重试，两机授权、重启、重新核验、单机断开再连，另一台仍能访问。
- [ ] **P1** 点击侧栏、首页与设置往返，同工作空间只有一个云盘 Tab。三范围找对对象，复制片段在 Colab 实际读写，刷新可见，浏览无文件正文落盘。
- [ ] **P2** 原型同款 4K 测试片上传，切项目、断网、重启、续传。网页端核同 ID 更新、另存和跳过。记录中断前后已确认字节和实际重传量。
- [ ] **P3** B 在空间不足时被拦截，释放测试卷空间后 Range 取回，独立比对 A、B 完整摘要。中途换远端版本不拼接，取消无残留。
- [ ] **P4** 普通上传、明确腾空间和云端回收分别操作。核 Finder、网页与队列的三份证据。错 MD5、断网、取消、源改写都保留原件。余量按卷实测，未清空废纸篓不虚报释放。
- [ ] **P5** 两种目录方式均能取回，解包清单和逐项摘要通过，部分失败保留整树，全成功时只移动一次原目录。
- [ ] **跨批授权** 六入口执行第 5 节矩阵，含未绑定项目查全盘、明确跨项目写入、切档续接、只读/提案、禁用直调和 Bot 执行。对照相同 taskId、对象版本和实际本地结果，记录宿主审批次数与模块审批次数，后者恒为零。
- [ ] **退出与故障** 在上传、下载、打包、核验中分别重建窗口或退出。检查端口、流、订阅和暂存回收，恢复无重复执行。无网、无凭证和存储失败时仍可编辑、使用 Terminal、打开本地 Agent。

每项记录应用版本与 SHA、Mac 与匿名账号标识、步骤、预期、实际、脱敏证据、失败原因和复测条件。**用户功能进度**只计真人通过的动作，**工程准备度**单列单测、契约、专项门禁、Electron 和完整验证结果。缺真实账号、第二台 Mac、Colab 或某个后端实测时，逐项保留待验，不能用模拟场景替代。
