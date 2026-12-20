# ADR 0048：Bot 实例绑定项目空间、类型与实例分离、单入口收敛与看板上下文操作

- 状态：accepted，已实施（2026-12-08 用户确认；2026-12-09 1a～2b、写权限、应用内编辑、身份与记忆、主聊天修订交办、macOS 单层命令沙箱合入本地 main，经 agy 隔离 Electron 验收。真实 Claude/Codex 云端后端与 Windows/Linux 实机尚待真人验收；非阻断 P2/P3 见设计稿后续清单）
- 日期：2026-12-08（2026-12-12 修订 §4：顶栏右侧恢复「Bot 列表」「新建 Bot」快捷入口；2026-12-13 修订 §4：决策按钮移到右栏 Bot 面板，见 ADR 0056 §1）
- 负责人：用户
- 设计稿：[`docs/design/bot-project-boundary-2026-12-08/README.md`](../design/bot-project-boundary-2026-12-08/README.md)、[`mockup.html`](../design/bot-project-boundary-2026-12-08/mockup.html)
- 缺口清单：[`docs/features/bot-panel-gaps-2026-12-08.md`](../features/bot-panel-gaps-2026-12-08.md)
- 修订：
  - [ADR 0038](./0038-owner-as-long-lived-responsible.md) §1、§4、§5：补齐“类型（角色模板）≠ Bot 实例”的领域区分；Bot 实例永久绑定唯一项目空间；修订换绑/停用规则与动态状态单一派生。
  - [ADR 0039](./0039-owner-runtime-in-main-process.md) §1（上下文组织）：维持底层事务协调与执行会话的上下文隔离，但产品交互收口为每个 Bot 唯一主聊天入口；交办详情与只读过程留在中间 Tab，不再作为右栏第二对话入口暴露。
  - [ADR 0041](./0041-owner-permissions-orca-aligned.md) §1、§3：明确主聊天与交办执行会话的双轨权限边界；解除事务写死零工具限制以按约定开放有界写入；明确 Bash 工作区外路径强制确认门禁并披露首版非 OS 沙箱边界。
  - [ADR 0042](./0042-bot-name-and-affair-home.md) §2、§3：**推翻“Bot 超越项目、入口放顶栏、全局 Bot 列表、交办独立选归属与跨项目改归属”**；Bot 归项目左栏，交办归属强制等于所绑定 Bot 的项目空间；`WorkspaceHome` 扩展支持远程项目（本版契约先行、显式降级）。

## 问题

2026-12-08 真机使用暴露出一组彼此叠加的结构性缺陷：

1. **目录归属与权限串台（P0）**：ADR 0042 规定“Bot 超越项目”，但 `owner-desk-<ownerId>` 主聊天以 `workspaceRef: { kind: 'global' }` 运行。`buildAgentResourceContext` 返回 `rootPath: null`，`AgentBridge` 传入 `workspacePath: undefined`，导致 Claude Code 后端（`local-claude-code-backend.ts:316,533,624-625`）与 Codex 后端（`local-codex-backend.ts:175,188-191`）均将 `cwd` 回退至 `settings.lastWorkspacePath`（用户此刻打开的项目）；Codex 后端甚至直接将 `trustedWorkspace` 升级为 `{ kind: 'local', rootPath: lastWorkspacePath }`。结果生信调研 Bot「小研」在机器人项目窗口里直接翻读并评估机器人项目目录，且随项目切换悄悄换工作目录。
2. **类型与实例混为一谈**：先前试图让同一个 Bot 实例跨项目到处干活，造成“项目里看到别的项目 Bot”“权限按每件事单独定但主聊天又越权”的心智撕裂。
3. **入口爆炸与头部叠加**：同一窗口同时存在顶栏左端「Bot」列表（`App.tsx:340`）与右栏「Bot」频道列表（`App.tsx:54`）；一个 Bot 拥有主聊天、交办专属对话、原始会话、执行会话 4 个入口且左栏仍展开 `AffairSessions`（`owner-tree.tsx:140`）；主聊天右栏把 Bot 顶条与标准 `AgentPanelView` 可改名头部两层叠放（`owner-desk-surface.tsx:26-41`），出现上层「小研」下层「主管 ✎ ∨」的身份分裂。
4. **状态口径分裂与权限/输入框缺口**：已停用 Bot 在 `owner-contacts.tsx:181` 隐藏红点却被 `owner-signals.ts:20-34` 计入总数；主聊天运行态未计入忙碌；`OwnerProfile.level` 未接入 `AgentToolAuthorizationBroker` 且 `owner-runtime.ts:238-239` 写死零工具导致全权限落空；`ResearchView` 事务输入框仅收纯文本（`kind: 'simple'`）；看板与交办未接入 `context-action-system` 多选右键。

## 决策

### 1. 类型 ≠ 实例；每个 Bot 实例永久绑定一个项目空间

- **类型（模板）**继续由 `AgentRoleRegistry` 唯一拥有（全局复用），仅承载人格、工作方法与通用原则（`SOUL.md`），不保存记忆、目录归属、权限级别或运行状态。
- **实例（Bot / `OwnerProfile`）**新增字段 `workspaceHome: WorkspaceHome`，1 个 Bot 实例永久绑定 1 个项目空间。
  - 实例独立拥有：名字、头像、职责、`roleRef`（引用类型版本，支持创建后切换）、`描述.md`、独立记忆（`userData/owners/<ownerId>/memory.json` 及镜像 `记忆.md`）、权限级别 `level` 与启停状态 `status`。
  - 其他项目需要同类能力时，在目标项目下按同一类型新建 Bot 实例。**不引入**“复制 Bot、搬家、借调、跨项目分层列表”。
  - `描述.md` 与 `记忆.md` 继续保存在 `我的空间/Owner/<folder>/`，不写入用户项目 Git 仓库，避免污染代码库或在项目移动/删除时丢失档案。

### 2. `WorkspaceHome` 扩展支持远程项目（本版契约先行、显式降级）

- 共享契约 `WorkspaceHome`（原 `src/shared/owner/affair.ts:16`，由 `OwnerProfile` 与 `Affair` 共用）扩展为四类：
  - `personal`：我的空间；
  - `company`：我的公司（按 `projectId` 记录）；
  - `local`：普通本机项目（规范化绝对路径 + 可选 `projectId`）；
  - `remote`：远程项目（`transport: 'cclink' | 'codexhost'`、`endpointId`、不透明 `workspaceId`、`path`、`label?`、`endpointName?`），`sameHome` 严格按 `transport + endpointId + workspaceId` 判等，不按路径重算。
- 主进程 `HomeLocation.status` 扩展为 `'here' | 'moved' | 'missing' | 'remote_unsupported'`，由主进程唯一判定，renderer 不推断。
- 本版远程项目下暂不启动本地 Bot 执行与创建（IPC 返回结构化错误 `REMOTE_BOT_NOT_YET_SUPPORTED`），但项目左栏「Bot」入口**保持可见并明确展示“远程项目暂不支持运行本地 Bot”的状态与原因**，禁止通过隐藏入口绕开。

### 3. 交办归属强制等于 Bot 所在项目

- 强不变式：`sameHome(affair.workspaceHome, owner.workspaceHome) === true`。
- 派活表单不再提供归属项目选择，自动继承所选 Bot 的 `workspaceHome`。
- `owner-directory:assign`（改派）由主进程强校验目标 Bot 与交办处于同一 `workspaceHome`，拒绝跨项目改派（`CROSS_WORKSPACE_REASSIGN_FORBIDDEN`）。
- ADR 0042 新增的 `owner-directory:set-home` 不再对普通运行态交办开放任意跨项目挪动，仅保留给主进程核实为 `missing`（原项目找不到）的修复路径及老数据迁移认领。

### 4. 入口收口与每个 Bot 唯一对话入口（采纳选项 C1）

- **唯一 Bot 列表入口**：取消顶栏左端「Bot」按钮与右栏重复 Bot 频道列表；在项目左栏导航「工作」分组中与「交办」并列放入「Bot」，严格只列当前项目的 Bot 实例。
- **2026-12-12 修订（用户决定）：顶栏右侧恢复两个 Bot 快捷入口。** 原文“唯一入口”被执行成“顶栏不得有任何 Bot 按钮”，导致用户找不到 Bot。现明确：
  - “唯一”约束的是**列表与状态只有一份**，不是入口按钮只能有一个。2026-12-20 用户确认顶栏新布局，Bot 组移至会话组左侧，依次放「Bot 列表」「Bot 面板」「新建 Bot」。微信、设置和账号排在会话组右侧。
  - 「Bot 列表」只是项目左栏「工作 → Bot」的快捷开关：打开、再点收起同一个左栏视图；不得另建第二份列表、频道或全局 Bot 列表。红点与左栏 Bot 红点同源（`useProjectBlockers`）。
  - 「新建 Bot」与左栏列表的「＋ 新建 Bot」走同一条创建路径，只建在当前本地项目；远程项目、未打开项目或项目目录不可用时拒绝创建，提示原因并打开 Bot 列表，不回退到其他项目或「我的空间」。
  - 右栏仍不恢复「会话 | Bot」频道切换；会话按钮组保持只管项目临时会话。
- **右栏永驻唯一主聊天（选项 C1）**：
  - 每个 Bot 实例对用户只有一个对话入口——主聊天（`owner-desk-<ownerId>`），复用完整 `AgentPanel` 原生输入框（支持贴图、附件、`@`、停止、语音）。
  - 右栏主聊天头部收敛为**单层**：Bot 头像、只读名称（跟随 `OwnerProfile.name`，禁止会话改名）、统一状态徽章、绑定项目范围指示、「看板」按钮与 `⋯`（收纳运行时、诊断、只读记录与历史备注）。
  - 点击「找你的事」、看板卡片或左栏交办行，只在**中间打开/聚焦交办 Tab**（展示约定、决策按钮、产出、只读执行过程），**不再切换右栏**。（2026-12-13 修订，见 [ADR 0056](./0056-affairs-as-markdown-engineering.md) §1：决策按钮不再放在中间交办 Tab，统一在右栏 Bot 面板的待决卡；中间 Tab 只展示事务事实与用户主动操作。）
  - 底层交办协调会话（`owner-<affairId>-main`）与执行会话（`owner-<affairId>-<a..z>`）继续按事务隔离以守住 ADR 0039；执行会话与原始协议降级为中间 Tab 内的只读过程记录，删除左栏 `owner-tree.tsx` 的 `AffairSessions` 子节点。
  - 复杂多模态交办修订通过中间 Tab「在主聊天中讨论/修订」（挂载 `◈ 交办引用` 到右栏主聊天）触发主进程受校验修订工具完成，顺带消解事务独立多模态输入框的重复建设（`bot-panel-gaps-2026-12-08.md` 缺口 2）。

### 5. 根治 `global` 回退当前项目与双轨权限面

- **主聊天直绑本项目**：`owner-desk-<ownerId>` 的 `runtime.workspaceRef` 改为指向 Bot 绑定的本地项目（`kind: 'local'`），彻底告别 `global`。`cwd`、系统提示、`trustedWorkspace` 三处天然对齐本项目根目录；并额外授予该 Bot 名下交办目录（`我的空间/Owner 事务/<affairId>/`）只读访问以便汇总汇报。
- **显式 `global` 禁回退**：`local-codex-backend.ts`、`local-claude-code-backend.ts`、`cclink-agent-backend.ts` 及 `agent-bridge.ts` 在明确收到 `workspaceRef.kind === 'global'` 时，**一律禁止回退 `settings.lastWorkspacePath`**，且 Codex 严禁将 `global` 升级为 `trustedWorkspace: local`。未传 `workspaceRef` 的老调用方（如自动任务可用性探测）逐个核对后再收窄。
- **主聊天与交办双轨写入**：
  - 主聊天在本项目内按 `Studio 权限模式 ∩ Bot level ∩ ADR 0041 硬底线` 直接交互读写（建文件夹、写文档）；主进程写守卫禁止直接改写 `描述.md`、`记忆.md` 与 `userData/owners/`（ADR 0040）。
  - 交办协调会话保持零工具；交办执行会话解除 `owner-runtime.ts:238-239` 写死的无条件 `allowedTools: []`，按约定声明的可写子路径开放有界写工具，并将 `OwnerProfile.level` 接入 `AgentToolAuthorizationBroker`。
- **Bash 外路径首版门禁**：结构化文件工具在主进程强拦截工作区外路径；原生 Bash/命令工具检测到工作区外绝对路径或 `..` 越界时，即使 `level: 'full'` 也强制弹出人工确认。本 ADR 如实声明该检测非 OS 级容器沙箱。

### 6. 状态同源、看板多选右键与缺口补齐

- 2026-12-09 修订。有效且版本匹配的主聊天修订提议计入阻塞。「找你的事」只提示阻塞与待确认规则，零项隐藏，展开以浮层处理。交付写入交办目录的已核验回执，按交付时间投影到对应 Bot 的主聊天。Owner 存储以独立的 `viewedDeliveryAt` 水位跟踪近期交付的阅读状态，48 小时过期清理。

- 共享纯派生 `deriveBotRuntimeState` 统一驱动左栏 Bot 列表、看板顶栏与主聊天单层头；**已停用 Bot 名下仍有卡住交办时，红点照常显示**，确保 `项目左栏 Bot 红点 === 项目左栏交办红点 === 列表红点之和`。底部状态栏保留跨项目全局汇总（含已关闭项目），点击可按项目跳转定位。
- 看板（`owner-people.tsx` / `owner-affair-card.tsx`）、项目交办列表（`owner-tree.tsx`）、主聊天「找你的事」（`owner-desk-surface.tsx`）接入 `context-action-system`：支持拖拽框选/`⌘`/`Shift` 多选，扩展 `ContextTarget`（`owner-affair`）与 `AgentSendResourceKind`（`owner-affair`），右键「发送到当前会话」只挂载引用到 Composer 并聚焦，不自动发送、不复制状态、不扩权。
- 补齐 `owner-profile:save-description`（带 `expectedHash` 冲突校验）原地编辑 `描述.md`、看板记忆/描述区可拖拽高度、主进程统一 `OwnerIdentityContext` 注入与 `owner_memory_propose`/`owner_memory_search` MCP 工具。

### 7. 老数据迁移（主进程唯一执行）

- 升级首次启动备份 `profiles.json.bak-pre-0047`，对缺 `workspaceHome` 的老 Bot 按确定性投票自动安家：无交办 → `我的空间`；有交办 → `活跃未交付交办数 > 总交办数 > 最新 updated > 我的空间优先 > 稳定键序`。已关闭但磁盘存在的项目照常安家；全部目录缺失标 `missing` 保留修复入口。
- 少数派交办（归属 ≠ Bot 胜出归属）：已交付的原地只读归档保留署名；未交付的留在原项目暂停并标为「待指派（迁移）」，支持一键在原项目按同一 `roleRef` 新建同类 Bot 接手或改派给原项目已有 Bot。
- 已有 `owner-desk-*` 旧原生会话因工作区指纹变化，首次发送强制新建原生会话并保留前端可见历史；已改名标题保留于历史备注，不再覆盖头部身份。

## 不变量

- `AgentRoleRegistry` 唯一拥有类型模板；`OwnerProfileService` 唯一拥有 Bot 实例档案与 `workspaceHome`；`AffairDirectoryService` 唯一拥有交办记录。
- 任意有负责人的活跃交办恒满足 `sameHome(affair.workspaceHome, owner.workspaceHome)`。
- 显式 `workspaceRef.kind === 'global'` 永不回退 `settings.lastWorkspacePath`。
- 项目目录 `missing` 或远程项目 `remote_unsupported` 时，主聊天 fail-closed 降级，永不静默切向其他项目目录。
- 看板右键「发送到当前会话」只走唯一 `ContextMenuHost`，只挂载引用、不自动发送、不扩权。

## 备选方案

- **v1 方案（Bot 超越项目，主聊天锁在 `我的空间/Owner/<folder>/工作区/` + 左栏按项目分层可见）**：用户明确否决——混同了类型复用与实例归属，仍让无关项目的 Bot 出现在当前项目视图里，且用户日常让项目 Bot 读写本项目时多一层挂载摩擦。
- **继续保留右栏「交办专属对话」并升级事务多模态输入框**：维持两套对话入口和两套 Composer 维护成本，不如选项 C1 简洁干净。
- **底层也取消交办会话隔离，全部并入主聊天上下文**：违反 ADR 0039，导致多件交办上下文串味且改派无法剥离历史，否决。

## 风险与残余边界

- **Bash 静态路径检查非 OS 沙箱**：模型若通过脚本或变量间接读取工作区外路径，字符串级门禁无法 100% 拦住；若未来需要硬隔离，须另立 ADR 引入操作系统级沙箱。
- **跨项目汇总诉求**：单 Bot 绑定单项目后，如需汇总多个项目的信息，用户可在「我的空间」建协调 Bot，通过右键「发送到当前会话」挂载引用或显式挂载只读目录完成，不再依赖单 Bot 跨项目隐式漫游。
- **选项 C1 过渡期**：在主聊天交办修订工具（第四刀）就绪前，中间交办 Tab 仍需保留极简文字补充框用于约定微调，须严防它重新膨胀为第二套完整聊天界面。

## 验收

按 [`docs/design/bot-project-boundary-2026-12-08/README.md`](../design/bot-project-boundary-2026-12-08/README.md) 第 8 节在真实 Electron 窗口逐项完成 6 组真人验收，并通过 `pnpm verify`、`pnpm verify:context-actions` 与受影响 Owner smoke 脚本。
