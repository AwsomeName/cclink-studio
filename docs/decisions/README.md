# Architecture Decision Records

当实现需要改变或例外处理 `docs/architecture.md` 中的架构宪法时，先在本目录新增 ADR，再开始实现。

文件名使用 `NNNN-short-title.md`。状态使用 `proposed`、`accepted`、`superseded` 或 `rejected`。

```markdown
# ADR NNNN：标题

- 状态：proposed
- 日期：YYYY-MM-DD
- 负责人：

## 问题

## 决策

## 不变量

## 备选方案

## 风险与影响

## 迁移计划

## 回收或复审条件

## 验证
```

ADR 只记录会长期影响安全边界、模块依赖、生命周期、状态所有权、持久化或产品边界的决策。普通实现细节留在代码和 PR 中。

## 当前记录

- [`0001-preserve-stabilization-snapshot.md`](0001-preserve-stabilization-snapshot.md)：保留 `49da3b2` 作为不可改写的稳定化现场快照，后续提交继续执行单一目标约束。
- [`0002-bundled-claude-code-runtime.md`](0002-bundled-claude-code-runtime.md)：定义 Claude Runtime 的本机/自定义来源、认证、切换和恢复边界；其中随 `.app` 分发可执行文件的决定已由 ADR 0010 取代。
- [`0003-plaintext-local-credentials.md`](0003-plaintext-local-credentials.md)：OSS 不依赖系统钥匙串，使用 `userData` 下的独立明文文件管理用户第三方凭证，并统一状态所有者、IPC、迁移和诊断边界。
- [`0004-independent-edition-release-pipelines.md`](0004-independent-edition-release-pipelines.md)：历史双桌面发布决策；产品前提已由 ADR 0009
  取代，仅保留不可变 Tag、凭证不入库和发布可审计要求。
- [`0005-macos-update-installer-gate.md`](0005-macos-update-installer-gate.md)：淘汰会建立第二检查/下载状态机的现成 updater，只允许受真实签名与回滚实验约束的最小 Helper 候选；闸门前维持可信 DMG。
- [0006 自有 Agent Runtime 与模型服务适配边界](0006-owned-agent-runtime-model-service-boundary.md) 由 Studio 统一管理会话与授权，不开放任意可执行文件或外部 Registry。后续固定接入见 0022、0030、0047、0050。
- [`0007-managed-claude-runtime.md`](0007-managed-claude-runtime.md)：允许 Studio 从受限 npm 平台包安装并管理 Claude Runtime，保持 Agent SDK 为完整 App 核心代码，并定义 App 替换复用、会话边界和回滚门禁。
- [`0008-managed-runtime-resources.md`](0008-managed-runtime-resources.md)：允许固定目录下载安装 OCCT WASM、scrcpy server 与 agent-device Android Helper，禁止执行下载 JavaScript，并明确各领域激活、App 内回退和 Helper 待宿主支持边界。
- [`0009-single-studio-remote-service-boundary.md`](0009-single-studio-remote-service-boundary.md)：accepted；Studio 是唯一桌面 App，CCLink 远程能力按入口登录、由服务端授权收费；取代 ADR 0004 的双桌面前提。
- [`0010-thin-runtime-package.md`](0010-thin-runtime-package.md)：Claude Runtime 不再随 `.app` 分发，改为组件页按需安装；旧 bundled 选择迁移到 managed，Agent 缺失不阻断工作台。
- [`0011-release-signing-runtime-keychain-boundary.md`](0011-release-signing-runtime-keychain-boundary.md)：明确 NO_SYSTEM_KEYCHAIN 只约束 App
  运行时；正式 Release 必须在隔离 CI 中使用临时钥匙串完成 Developer ID 签名和 Apple 公证。
- [0012 受控的平级 ACP Runtime](0012-controlled-peer-acp-runtime.md) 记录早期 Codex ACP 方案。默认后端已由 0022 取代，原适配器已由 0028 停用。后续固定实现见 0030、0047、0062。
- [`0013-isolated-plain-text-url-activation.md`](0013-isolated-plain-text-url-activation.md)：允许 Browser main frame 在无权限 isolated world
  中按用户点击位置识别纯文本 HTTP(S) URL；不改写 DOM、不回传正文，仍复用现有 URL 校验、
  Profile 和 Tab 生命周期。
- [`0014-global-web-account-catalog.md`](0014-global-web-account-catalog.md)：网站、主体、账号、Profile/Session 和运营矩阵改为本机
  Studio 全局资源；事务继续属于项目，账号执行边界由后续 ADR 0016 补充。
- [`0015-isolated-horizontal-pan-fallback.md`](0015-isolated-horizontal-pan-fallback.md)：允许 Browser main frame 在无权限 isolated world
  中为被网站隐藏的横向范围提供触控板和 Shift + 滚轮兜底；不改写 DOM、不回传网页内容，
  Chromium 原生滚动行为优先。
- [`0016-agent-web-account-execution.md`](0016-agent-web-account-execution.md)：Agent 在用户明确任务中使用显式全局账号打开可见
  Browser Tab 并执行通用网页操作；登录验证和敏感最终动作转人工接管，模型不取得秘密值。
- [`0017-main-owned-detachable-workbench-tabs.md`](0017-main-owned-detachable-workbench-tabs.md)：以 WindowService、TabModel 和 BrowserManager 三个
  互不重叠的主进程 owner 实现 Browser Tab 辅助窗口，并固化单 writer、可信 renderer、两阶段
  迁移、Recovery Host、关闭送回和失败回滚语义。
- [`0018-experimental-cclink-agent-http-backend.md`](0018-experimental-cclink-agent-http-backend.md)：允许显式实验开关启动 Studio-owned 的
  loopback chatcc HTTP/SSE 文本适配器；Studio 继续独占 Thread/run/Session 状态，缺失精确取消和
  状态查询时 fail-closed，默认 Claude 路径不变。
- [`0019-freeze-cclink-agent-runtime-unification.md`](0019-freeze-cclink-agent-runtime-unification.md)：冻结把 `cclink-agent` 继续迁移为 Studio 本地
  默认 Runtime/控制面的路线；保留默认关闭实验和验收证据，未来若恢复则优先从“Studio 控制本地
  Agent、cclink-agent 只转发消息”的边界重新评审。
- [`0020-auto-except-destructive-permission-mode.md`](0020-auto-except-destructive-permission-mode.md)：“除破坏性操作外自动允许”权限模式（与下一条编号重复，引用时请带文件名）。
- [`0020-default-workspace-data-boundary.md`](0020-default-workspace-data-boundary.md)：accepted；默认本地入口、工作空间内业务资料与事务分区、全局账号及本机调度授权边界，以及移动和副本恢复的长期取舍；第一批入口已实现，事务目录化与恢复尚未实现。
- [`0021-verified-dmg-transactional-install.md`](0021-verified-dmg-transactional-install.md)：校验 DMG 后以事务方式替换 App 的安装更新决策。
- [`0022-codex-default-local-runtime.md`](0022-codex-default-local-runtime.md)：新本地会话默认 Codex app-server；保留 Claude Code 与旧 ACP，取消 Claude 的全局启动前置条件，允许 Codex 自己使用本机文件登录，保持单一 run/权限所有者。
- [`0023-automatic-task-agent-selection.md`](0023-automatic-task-agent-selection.md)：Studio 自主任务在执行前检测 Codex，再选择已配置的 Claude 备选；显式聊天、原生 Session 和已开始执行的任务保持绑定，复用既有 run 与权限所有权。
- [`0024-personal-company-space-bindings.md`](0024-personal-company-space-bindings.md)：accepted；“我的空间 / 我的公司”固定入口引用不同的普通本地工作空间，定义旧公司原位关联、混合目录保护和原记录 scope；用户已授权实施，已随 v0.1.144 发布。
- [`0025-company-decision-records.md`](0025-company-decision-records.md)：accepted；公司首页“帮我想清楚一个问题”。决策记录归公司数据库（schema v3），思考由该决策专属的本地 Agent 会话完成，公司只保存会话 ID、派工票据和 runId 引用；资料按用户勾选范围只读随委托发出，采纳只写决策、不改账目、客户或推广。
- [`0026-project-sync.md`](0026-project-sync.md)：accepted；非 Git 项目与公司数据自动双向同步到 GitHub 私有仓库。与我的空间共用同步引擎；不设同步密码，沿用已保存的 GitHub 凭证，每轮上传前确认仓库私有；公司记录以每条一个 JSON 的同步副本进出，数据库仍是唯一事实源；取代“客户数据只留本机”。
- [`0027-owner-runtime-order-by-work-type.md`](0027-owner-runtime-order-by-work-type.md)：accepted；Owner 新会话按设置里工作类型（统筹、检索取证）的运行时顺序做启动探测，原因写入事务分工；其余自主任务保持 ADR 0023 的 Codex 优先。
- [`0028-retire-codex-acp-runtime.md`](0028-retire-codex-acp-runtime.md)：accepted；停用 Codex ACP：移除设置、独立 API Key 保存、探测与后端装配；历史 ACP 会话可读不可发，可切换到 Codex 或 Claude Code 从新会话继续；保留 ACP 协议客户端作为之后固定运行时清单（首个候选 agy）的基础。
- [`0029-techdaily-built-in-daily-flow.md`](0029-techdaily-built-in-daily-flow.md)：accepted；科技日报作为定时整理的内置每日流程：同一计时器到点或启动补生成（30 秒后、只补当天）触发，执行与运行记录仍归 TechDailyService；生成时间与补生成写在 `科技日报/设置.yaml`。
- [`0030-curated-acp-runtimes-agy.md`](0030-curated-acp-runtimes-agy.md)：accepted；ACP 运行时只来自经本机验证的固定档案，首个为 Antigravity CLI（agy）：只用于 Owner 纯文本步骤，在 Studio 自建的空工作区运行，任何工具调用即停止本轮、权限请求一律拒绝；ADR 0028 的停用只针对 codex-acp。
- [`0031-built-in-proxy-core-mihomo.md`](0031-built-in-proxy-core-mihomo.md)：accepted；设置“网络与代理”新增内置 mihomo 内核模式：内核按固定哈希从官方 Release 按需安装，只监听回环、只代理 Studio 自己；订阅存本地凭证文件；内核故障时 Studio 走代理的请求明确失败，不静默直连；只支持用户自带订阅，不提供节点。
- [`0032-agent-slash-commands-native-passthrough.md`](0032-agent-slash-commands-native-passthrough.md)：accepted；Agent 输入框 “/” 分 Studio 命令、后端原生命令、Skill 三组：Claude Code 用 SDK 命令目录原样透传，Codex 只开放本机实测过的方法映射；会改会话、模型、权限、账号的原生命令一律不透传；项目来源命令首次执行需确认。
- [`0033-agent-current-page-target.md`](0033-agent-current-page-target.md)：proposed；每个 Agent 对话只有一个用户可见的“关联页面”，上下文、读取、写入与导航共用主进程单一解析，取消任意同项目 Tab 回退；用户登录环境（草稿或已登记账号）可直接读取，写入需本轮、本站、本 Tab 的页面授权，敏感动作仍转人工；补充 ADR 0016 对“用户指定页面”与“猜测账号”的区分。
- [`0034-work-tab-binds-agent.md`](0034-work-tab-binds-agent.md)：superseded by 0035；Tab 分普通 Tab 与工作 Tab：工作 Tab = 工作件 + 专用界面 + 绑定的 Agent，激活时接管侧栏、中间和右侧 Agent；工作件历史交给 Git；工作模式由主进程固定登记表定义，每种模式一个管家拥有进度，目录型工作件统一用 `工作.json`，会话按工作编号存本机，Agent 写入只限本工作件，跨模式只读；修订 11-18 定稿“会话不归模式独占”，原“工作模式／工作版面”改称“版面”。
- [`0035-work-modes-and-task-files.md`](0035-work-modes-and-task-files.md)：accepted；三种工作台级工作模式：短工作与长期任务是项目中的 `.work.md` / `.longterm.md` 文件（YAML 属性 + Markdown，固定 id），任务文件服务是唯一状态所有者，状态只由真实事件推进；历史交给 Git，完成时只提交声明为可写的资源；长期任务触发复用定时任务服务、本机启用不入文件；会话按任务 id 存本机；写入范围由主进程收窄；Owner 不变；三种模式间自动调用暂缓；取代 0034。
- [`0036-global-resource-catalog-and-ai-exposure.md`](0036-global-resource-catalog-and-ai-exposure.md)：accepted；设置“资源”页只读聚合凭证、网站账号、数据源、CCLink 设备和新增的 SSH 主机（HostService），目录只拥有“交给 AI／生产／局域网／归属空间”标注；用户逐条决定是否交给 AI 并看到风险提示，交给 AI 的资源以自动生成的清单（不含凭证值）进入会话，凭证作环境变量注入；Owner 与任务文件只注入声明的资源；私有地址主机默认交给 AI；密码主机经 `sshpass -e` 登录；ADR 0003 范围新增 SSH 登录密码。
- [`0037-script-remote-elevation-confirmation.md`](0037-script-remote-elevation-confirmation.md)：accepted；修订 ADR 0020：运行脚本、远程执行（生产主机或远程破坏性命令）、提权外发在所有模式下都在对话窗确认；常规构建测试命令不弹；文件脚本可选“本会话内不再询问”（按解释器与真实路径识别，改内容不重问），内联与管道执行每次确认。
- [`0038-owner-as-long-lived-responsible.md`](0038-owner-as-long-lived-responsible.md)：accepted；Owner 是产品名、bot 是实现用语；Owner 像员工可随时新建、数量不限，无系统默认 Owner，设固定角色即“员工”。执行者只分会话与 Owner；事务分三类（工作模式 / 长事务〔合并独立长事务与长期灵活任务〕/ 长期重复性事务），后两类必须有一个主负责 Owner，`ownerId` 只记在事务上；换绑递增代次，停用暂停待改派，旧事务“待指派”由用户认领；修订 ADR 0035 与架构文档“暂停的 AI 员工范围”。
- [`0039-owner-runtime-in-main-process.md`](0039-owner-runtime-in-main-process.md)：accepted；Owner 编排从 renderer 迁入主进程 `OwnerRuntime`，作为事务唯一推进者：唤起队列（用户、定时、事务事件，手机预留）、每事务一个协调会话加 Owner 总台会话、事务写租约与绑定代次、会话写在跑事务先提示暂停、无有效回执熔断、重启只对账不重派；第一刀包含此迁移。
- [`0040-owner-memory.md`](0040-owner-memory.md)：accepted；Owner 记忆四层（角色 SOUL / 全局偏好 / Owner 记忆 / 事务知识），工作状态不进记忆；人读文件在“我的空间/Owner/”，档案、索引与审计在 `userData`；模型只能提议，规则类一键确认、事实类自动生效可撤销，外来内容不能自动成规则，拒存秘密与授权陈述；有预算的注入，回执记录注入的记忆 id。
- [`0041-owner-permissions-orca-aligned.md`](0041-owner-permissions-orca-aligned.md)：accepted；对齐 Orca：每个 Owner 四档权限（完全访问〔默认〕/ Owner 代批 / 自动接受编辑 / 逐项确认），只有用户能改；完全访问下 ADR 0037 三类与事务范围内的删除不再确认，代批档由协调会话给理由放行、用户先答为准；硬底线为宪法第 7 条人工卡点、人专属工具、无快照的公开发布与发送、范围外删除、改自身权限；全量审计；对 Owner 会话修订 ADR 0020/0037。
- [`0042-bot-name-and-affair-home.md`](0042-bot-name-and-affair-home.md)：accepted；界面上 Owner 改叫 Bot（代码 `owner` 命名和磁盘文件夹名不改）；交办新增唯一、必填的所属项目 `workspaceHome`（我的空间按身份、我的公司按 projectId、本机项目按路径加 projectId 记，远程暂不可选），默认是派活时的当前本机项目，否则归“我的空间”，随时可改且走专用主进程接口；归属不授予读取权限；老交办归“我的空间”；顶栏左端「Bot」只换左栏（含“全部交办”），右端「会话列表」只换右栏（推翻 12-04 会话列表放左侧的决定），交办进项目左栏，红点同源计数。
- [`0043-bot-compute-slot-order.md`](0043-bot-compute-slot-order.md)：accepted（第 1–4 条已实现，Bot 提议未实现）；Bot 运行时分工的列表元素从运行时种类改为算力位（旧值等价于本机算力位）；每个工作类型可选“自动”（按顺序取第一个就绪且能力满足的）或“固定”（不回落，不可用即停下等用户）；交办可显式指定算力位，只影响该交办；按工作类型设能力门槛，v1 的 CodexHost 算力位因无 Studio 工具只能看不能选；只有用户能改，Bot 只能提议；修订 ADR 0027，不修订 0023。
- [`0044-adb-platform-tools-one-click.md`](0044-adb-platform-tools-one-click.md)：accepted；用户点击后可一键安装 Google 官方 platform-tools 固定版本到 `userData/android-sdk/platform-tools`（固定 SHA-256 与签名 Team ID 校验，AdbBridge 原本就优先查这里）；只对 platform-tools 例外，仍不做 SDK Manager、AVD、模拟器和托管设备；只卸载 Studio 安装的副本。
- [`0045-codexhost-remote-workspace.md`](0045-codexhost-remote-workspace.md)：accepted（P1–P4 已实现）；`RemoteWorkspaceRef` 新增 `codexhost` transport，以机器 id 加规范化路径为身份；渲染层按 `RemoteCapabilitySet` 而不是 transport 分支（CodexHost 只读、无 PTY）；文件作用域按 Studio 会话、匹配路径的历史 Thread、隐藏的临时钥匙依次选取；主进程强制路径围栏（先 stat 校验解析后的真实路径再读，读后复核），防止 `..` 与指向外部的文件夹符号链接；方法按机器分层放行，对话开关打开后才能发消息、停止和应答；CodexHost 会话由主进程 `CodexHostSessionService` 投影，不进 agent store、不是 `AgentRuntimeBinding`；扩展 ADR 0009，不修改 0043。
- [0046 底栏 Git 一键同步](0046-git-one-click-sync.md) 已接受。用户显式同步 HTTPS 上游，分叉时合并，冲突时中止合并并保留本地提交。
- [`0047-agy-delegation-project-folder.md`](0047-agy-delegation-project-folder.md)：accepted；会话 Agent 经固定工具 `agy_delegate` 委派本机 agy，授权范围为发起会话所在的本地项目根目录（主进程按 `WorkspaceRef` 解析）；项目内读取照常，改/删/移动全部路径在根目录内才放行，项目外一律拒绝；`edit` 模式可在项目根目录下运行命令（用户接受命令可越出项目的残余风险），`review` 模式只读；修订 0030，只对会话委派用途生效。
- [0048 Bot 实例绑定项目空间](0048-bot-instance-bound-to-project.md) 已接受。Bot 实例归属一个项目空间，交办沿用该实例的项目归属。
- [0049 macOS 的 Codex Bot 命令沙箱](0049-macos-bot-command-sandbox.md) 已接受。Studio 主进程为每条获准的 Bot 命令加载单层系统沙箱。
- [0050 两套 Claude 并行，本机 Agent 用自己的登录](0050-two-claude-lanes-and-local-agent-credentials.md) 已接受。内置 Claude 只用 Studio Key 并保留凭证沙箱；本机 Claude 与 Codex（均已实现） 用自己的登录、不加沙箱；共享沙箱不再拦截 SecurityServer。
- [0051 新安装默认使用 Studio 管理版本 Claude Code](0051-managed-claude-runtime-default.md) 已接受。新安装默认 managed，已有选择不改写；未安装时不自动下载，发送失败处给出“启用 Studio 管理版本”入口；恢复默认不再被运行时探测卡住。
- [0052 项目登记表是唯一可信来源，切换项目只换指针](0052-project-registry-trust-and-instant-switch.md) 已接受，登记表和后台保存已实现，原故障项目待真人验收。工作台按登记表统一判断能否激活和读取项目，打开项目不再用 2 分钟临时许可；切换只同步保住草稿并换指针，旧项目在后台保存；切换与诊断采集每步限时并留分步日志。
- [0053 交办文件放在所属项目里](0053-affair-files-live-in-project.md) 已接受（2026-12-13 随 0056 转正，事实源部分由 0056 取代）。交办文件夹在 `<项目>/交办/<标题>/`，位置即归属；删除保存位置、改归属和 `owner-directories` 位置登记；旧交办一次迁完。
- [0054 KiCad 只作后台引擎，窗口都在 Studio](0054-kicad-as-engine-studio-owns-windows.md) 已接受（2026-12-14），已实现（v0.2.77 起）。查看、编辑、设计、交互都在 Studio 标签里；KiCad 只在后台做 ERC/DRC、导出、网表、保存校验；遵守 KiCad 格式与规则自建无损读写和绘制；人工与 Agent 编辑共用一个文档所有者。MVP-1/MVP-2 原理图编辑器、MVP-3 电路板摆放、MVP-4 布线与铺铜已实现（docs/features/kicad-schematic-editor.md、kicad-board-editor.md）。
- [0055 Bot“完全访问”恢复为真正的完全权限](0055-bot-full-access-unrestricted.md) 已接受。完全访问的 Bot 不受 Studio 全局模式影响，命令在用户登录 shell 中运行（可联网、最长 10 分钟），项目内写入不逐次确认；宪法第 7 条人工卡点保留。
- [0056 交办是以 Markdown 为本体的通用事务工程](0056-affairs-as-markdown-engineering.md) 已接受。以事务为核心、对话只是通道；一切过程与结果以 Markdown 保存，状态写进文件；同一文件分人和 Bot 的区块；类型即 Markdown 模板，可在 Studio 里生成、复制、改写、设计；完成由验收器判定并写明证明范围；目录写租约；派生与阻塞两种关联。
- [0057 每个会话单独存一个文件，分批保存](0057-conversations-stored-one-file-each.md) 已接受。会话不再整包保存，取消整个工作空间 32 MiB 的上限；只传变化的会话，一个失败不连累其他；没存上时界面立即提示，打开安装包前也先检查。
- [0058 CodexHost 远程项目列出远端全部用户会话](0058-codexhost-remote-threads-as-session-list.md) 已接受。会话列表来自远端 `thread/list`，不限创建客户端；查看不占写入权，发送才占；独立 Codex Desktop 的变化靠轻量轮询；修订 0045。
- [0059 CCLink Agent 在设置里下载，独立跟随 npm latest](0059-cclink-agent-managed-download-follow-latest.md) 已接受，Studio 侧在分支中实现，未验收。默认关闭，启用后由 Studio 下载、校验、空闲时更新并在启动失败时回退；在独立子进程中运行，随 Studio 启停；只对 `chatcc-agent` 修订 0008，不改变 0019。
- [0060 “我的空间”的对话 Agent 可访问全机](0060-personal-space-full-machine-access.md) 已实现，Codex 真机验收通过，本机 Claude 待验收。该空间的普通对话可按消息获得全机授权，开关默认开启。风险操作沿用所选权限档。普通项目的「完全访问」另见 0062。
- [0060 我的空间在同一 Git 项目中运行用户可修改的应用](0060-personal-space-local-app.md) 已接受（2026-12-15）。个性化要求本地 Git，源码和资料同项目，Studio 隔离运行并提供切回默认入口，不备份用户源码。
- [0061 “自动”档由独立 AI 审核代替人工确认](0061-auto-mode-ai-self-review.md) 已接受，已实现；本机 Codex 真实验收通过，Claude 与 Bot 待验收。规则放行的照旧；原本弹卡的改由独立、无工具的隐藏会话审核，不通过即拒绝并说明理由；付款、验证码、对外提交等仍由人处理；Bot“代批”同用此审核；每次留记录；修订 0020、0041、0055。
- [0061 macOS 关闭主窗口时保留 Studio](0061-macos-main-window-close.md) 按用户要求调整 0017 的主窗口关闭行为，显式退出仍需先保存现场。
- [0062 Agent 完全访问](0062-agent-full-access.md) 按用户明确要求增加完全访问档，本机 Agent 和 Bot 可跨项目读写与执行命令，远程轮次自动应答审批和提问。
- [0063 在 Studio 内请求远端 Desktop 共享启动](0063-codexhost-shared-desktop.md) proposed。仅在有受信任的远端专用能力时，用户可在 Studio 确认一次正常重开并接续原会话。现有 0.41.0 通道未证实支持，未授权实现。
- [0064 本机对话使用各自 CLI 的外部 MCP](0064-native-cli-mcp.md) 用户已确认。限普通本机对话，保留专用任务与凭证隔离。

- [0065 统一浏览器入口与 Agent 页面操作](0065-unified-browser-entry.md) 用户明确要求所有入口使用同一浏览器，取消按登录状态设置的额外操作限制。

- [0066 普通会话分段交接](0066-interactive-agent-handoff.md) proposed。前三阶段按确认的原型实施，保留原生会话、远程工具和凭证边界。2026-12-25 移除 CodexHost 接手。

- [0067 本机 OpenCode 作为普通会话的固定运行环境](0067-local-opencode.md) 固定版本已接入，复用 Studio 权限与会话。独立远程版本目录为 proposed，真实 API 计费待核验。

- [0068 自定义空间在独立的本地 Git 工作空间中运行可修改的业务页面](0068-custom-workspace.md) 已接受（2026-12-18）。支持仅本机创建、导入 Git 地址和新建 GitHub 私有仓库。明确专用 Agent、页面即时更新、资料授权和多空间隔离的边界。

- [0069 在已授权的 CodexHost 会话中改变方向](0069-codexhost-turn-steer.md) 2026-12-18 用户确认范围。限定原轮次和已开启对话的机器。

- [0070 本地与 CodexHost 共享会话操作及审批](0070-shared-conversation-actions.md) 2026-12-18 用户确认原型。统一会话规则、审批及停止后执行，保留执行端归属校验。

- [0071 自定义空间的一键后台托管与 API 授权](0071-managed-space-services.md) 已接受（2026-12-18）。区分本地托管、既有服务和页面读取授权。

- [0072 本地项目可选择启用项目应用](0072-project-app.md) 统一项目入口，沿用既有空间保护与隔离运行。

- [0073 已登记的本机应用](0073-registered-local-application.md) 提案，仅限本机确认后打开已有站点。

- [0074 普通网页按项目和站点复用登录](0074-browser-site-login.md) 同站普通标签共享默认登录，主动选择其他账号时隔离。

- [0075 项目应用与服务托管](0075-workspace-apps-and-services.md) 已接受（2026-12-20）。首页、应用和后台分开，多个前端可共用同一服务，分别授权。区分 Studio 托管和外部服务。

- [0076 本机 Codex 交互命令的单次确认](0076-codex-interactive-command-approval.md) 已接受。普通沙箱命令统一审批，自动审核未通过时可由本人单次确认。

- [0077 Agent 独立标签沿用同站登录](0077-agent-site-login.md) 已接受，明确来源优先，未指定时复用项目同站登录。

- [0078 三档权限与本机自动审批](0078-automatic-local-machine-access.md) 已接受。自动档可开启本机全机访问，保留独立风险审批。

- [0079 交办工作台三栏联动](0079-handoff-workbench.md) 已接受。保留左栏顶部入口，当前交办联动证据、负责人和右栏待决。

- [0080 运行中选择下一轮权限](0080-permission-next-turn.md) 已接受。进行中的任务和审批沿用本轮权限。远程会话选择完全访问后，自动接续的轮次也由 Studio 应答。

- [0081 本地项目首页、应用与后台分开](0081-project-home-and-app-tabs.md) 已接受。旧应用使用独立标签，后台独立管理。

- [0082 工作台浏览整个本机磁盘](0082-local-disk-browsing.md) 已接受。可信主窗口整盘只读浏览，macOS 权限与项目外保存由用户决定，排除 Studio 自身数据。

- [0083 项目能力共用侧栏入口与布局偏好](0083-workspace-capabilities.md) proposed。仅提议统一入口和编排，不改变任务文件与执行权限。

- [0084 新建 CodexHost 会话按轮使用本机网页](0084-codexhost-web-tab.md) proposed。先验证两个隔离端之间的请求归属、撤销和结果回传。

- [0085 远程项目共用 Git 工作流](0085-codexhost-workspace-git.md) 已接受（只读）。先接入 CodexHost 的分支、变更、差异和历史，单独约束提交、推送与快进拉取。

- [0086 CodexHost 远程项目内切换算力位](0086-codexhost-harness-handoff.md) accepted。同机同项目按已完成轮次交接，保留各段原始会话，由 Host 持有交接关系。

- [0087 本地交互会话在原项目后台开页](0087-background-project-browser.md) accepted。切换项目后，后台页面仍归发起会话的项目。
- [0088 我的空间里的个人记忆](0088-personal-memory.md) accepted。GitHub 与 Cloudflare 独立选择文件夹并分别核验状态，Agent 搜索和单条注入另行控制。首版支持一键部署 Cloudflare 私人只读服务，上传范围另行确认。

- [0089 桌面端增量更新](0089-incremental-desktop-updates.md) rejected。放弃版本差分和分块更新，首次安装与所有版本升级统一使用完整 DMG。

- [0090 CodexHost 远端首次克隆](0090-codexhost-first-clone.md) proposed。目录选择器发起单次克隆，隔离验收原生终端路径，正式版权限不变。

- [0091 CodexHost 项目的交互终端](0091-codexhost-terminal.md) accepted。按已确认的原型接入原生远程终端，复用现有 Terminal 生命周期，保留只读文件和对话边界。

- [0092 本机 agy 作为普通会话的算力位](0092-local-agy-session-slot.md) accepted。修订 0030，普通本地会话可切到 agy，agy 也参与排序和自动接手。沿用统一授权和会话交接，不设 agy 专属权限限制。

- [0093 按需下载并在独立子进程中运行 Claude Agent SDK](0093-isolated-managed-claude-sdk-worker.md) accepted（阶段 1–5 代码与工程门禁已完成，待真机验收）。移出 `package.json`、`pnpm-lock.yaml` 与 `app.asar`，按固定哈希下载 ~920KB `claude-sdk` 并在独立 `ELECTRON_RUN_AS_NODE` Worker 中运行；缺组件即主动提示一键补装；加固内置 Claude 与 Claude 桌面版的 5 层路径与沙箱隔离。

- [0094 将 Studio 设置升级为固定能力空间并与 userData 机密存储物理分离](0094-settings-fixed-workspace.md) accepted（分阶段实施中）。`fixedSpaceRoles` 新增 `'settings'`（`~/CCLink Studio/设置`），绑定专属设置 Agent 并复用统一空间切换与 `settingsReturnTarget` 返回；声明式配置与 `userData` 机密保险箱物理分离，主进程唯一状态所有者提供双向热同步、明文密钥与静默扩权拦截及 `browserAutomationMode` 启动快照兼容。
- [0095 官方文章发布闭源适配包与主进程受控加载边界](0095-official-article-publishing-adapter-pack.md) accepted（2026-12-26 用户确认，Step 0～3 仓内解耦已完成，Step 4a 外置加载器与单文件打包验证实施中）。文章发布平台适配层收口至 `src/main/article-publishing/platforms/<id>/` 并由边界脚本强制单向依赖；安全闸、状态存储、`documentGeneration` 与发布按钮例外留在宿主；外置官方适配包通过 `src/main/article-publishing/pack/` 在主进程内验签执行内存字节。
- [0096 统一无状态督导 Bot 内核（项目级 Bot 先行与主机级全局 Bot 独立入口）](0096-global-bot-fixed-workspace.md) accepted（2026-12-27 用户确认 V1 原型，按分阶段计划准备实施 V1 项目级督导 Bot）。项目级与主机级共用同一套 `BotSupervisorRuntime（scope: 'project' | 'host'）` 与三栏督导界面（单项目最多 1 个项目 Bot 存 `<项目>/Bot/`，单主机最多 1 个全局 Bot 占顶栏独立入口存第 6 固定空间 `~/CCLink Studio/Bot`，机密与授权锁入 `userData/bot/`）；Bot 不亲自改业务代码、不维护长聊天上下文，基于 `.bot.md` 账本通过 0 Token 事件监控与拐点无状态唤醒主动派发/验卷 `managedBy: 'bot'` 托管会话及 [0097](0097-project-affairs.md) 项目交办，支持 worktree 隔离、2 次无进展熔断与“人进则退”接管，V1 先落地项目级 Bot，V2 点亮主机级跨项目与 `studio-bot/1` 跨机协同。
- [0097 项目交办与手动讨论](0097-project-affairs.md) accepted。项目交办独立于 Bot，沿用任务文档服务和项目会话绑定。
- [0098 纠偏系统钥匙串边界——不得强绑定登录与凭证，允许可选可降级的系统网页认证](0098-system-credential-non-binding-and-optional-os-auth.md) accepted（2026-12-27 用户确认，`AGENTS.md` 已同步更新）。修订 0003/0011/0050 的一刀切表述：保留 Studio 自身登录与凭证不依赖系统钥匙串的红线，允许内嵌浏览器按需接入可选、可降级的系统标准网页认证（如 WebAuthn/Passkey），并区分本机 Touch ID 与苹果浏览器级 iCloud Keychain 能力边界。
- [0099 本地会话委派](0099-local-session-delegation.md) proposed（2026-12-27）。本地由 Studio 执行，远程由 CodexHost 执行，共用一套状态、等待和完成叫醒逻辑。远程连接调不到 `thread watch`，改由现有会话订阅触发。
- [0100 本地会话按次申请 CodexHost 主机](0100-codexhost-task-access.md) proposed（2026-12-27）。沿用统一授权和权限卡，按任务授权，撤销记录跨重启保留。
- [0101 手工打开更新包的发布者校验基准](0101-manual-update-publisher.md) proposed（2026-12-28）。手工打开可按内置官方身份验签，自动替换仍要求当前应用及辅助程序通过官方签名校验。
- [0102 周期检查统一由定时任务管理](0102-scheduled-tasks.md) proposed（2026-12-28）。拟局部取代 0035 的长期任务部分，旧档仅供查看与预填，保留原登记及运行历史。
- [0103 项目内 HTML 自定义能力](0103-html-custom-capabilities.md) accepted（2026-12-29 用户确认交互原型并进入分阶段实施）。下线供应商比选/逐条评审固定模板，改为项目内落盘的原生 HTML 自定义左栏（可选）与中栏，走主进程隔离视图与最小桥接协议，右侧绑定真实双模式（定制/工作）Agent 会话并沿用统一权限体系。
- [0104 前端页面与后端服务入口](0104-frontend-backend-hosting.md) proposed（2026-12-29）。收编应用、云服务与后台，保留运行和授权边界。
- [0105 远程项目 HTML 自定义能力](0105-remote-html-custom-capabilities.md) accepted（2026-12-29 用户选定路线 1）。
- [0106 项目每日汇总线](0106-project-daily-rollup-pipeline.md) proposed（2026-12-30）。主进程归档汇报、插入式更新和持久化待应用。
- [0107 项目每日汇报线](0107-project-daily-reporting-pipeline.md) accepted（2026-12-30）。各主机就地采编并推送至私有仓库。
- [0108 随项目运行的本地 Node 服务](0108-local-backend-hosting.md) accepted（2026-12-31）。
- [0109 我的公司的固定产品与托管服务](0109-company-products.md) accepted（2026-12-31）。
- [0110 能力直接处理项目文件，跟踪和验收归交办](0110-file-based-capabilities.md) accepted（2026-12-31 用户确认方案与第 1 期原型）。取代 0035 的短工作部分，修订 0097 和 0103 的旧文件兼容约定。第 0 期保留现有用户流程。
- [0111 原生云存储域与 Google Drive Desktop OAuth](0111-native-cloud-storage.md) accepted（2027-01-01 用户确认）。宪法第 2 条窄例外：仅 Google Drive 用系统外部浏览器 + `127.0.0.1` loopback PKCE 授权，零钥匙串；独立 `cloud-storage` 域预留 NAS/S3/WebDAV，续传 session URI 存 `CredentialService`，定义持久传输任务恢复边界。
- [0112 本地终端目录恢复与结构化命令历史](0112-terminal-shell-integration.md) proposed（2027-01-01）。普通本地 zsh、Bash 上报目录和脱敏命令，续接沿用工作空间绑定。
- [0113 远程项目的 App 开发与结构设计查看](0113-project-file-source.md) accepted（2027-01-01 用户确认）。统一项目文件来源、变更核对与会话绑定，本轮限底座与远程查看。
- [0114 远程项目的前端页面清单](0114-remote-frontends.md) proposed（2027-01-02）。远端会话修改页面引用，主进程回读核验。
- [0115 自定义能力作项目首页](0115-custom-capability-home.md) accepted（2027-01-02 用户确认原型）。
