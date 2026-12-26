# Bot 与项目边界收敛方案（2026-12-08）

> **历史设计**　跨项目独立目录 v1 已作废，本文仅供回顾。该轮采用的方案见[v2 项目边界](README.md)。

> 状态：设计评估与收敛稿（未写业务代码，未改既有文档）。  
> 交互效果图：直接用浏览器打开 [`v1-mockup.html`](./v1-mockup.html)（支持切换 4 个场景、拖拽框选卡片、右键统一菜单发送引用到当前对话）。

---

## 1. 一句话结论

**当前混乱不是单个 UI 毛病，而是“产品宣称 Bot 超越项目，代码却让 Bot 偷偷寄生在当前项目目录下，同时把 4 个会话入口、2 套 Bot 列表和 2 层对话头部叠在一起”。**

收敛后的核心关系：

| 关系 | 现在实际是什么（代码事实） | 应该是什么（收敛目标） |
| --- | --- | --- |
| **Bot ↔ 项目** | 界面宣称“不属于单个项目”，但主聊天 `owner-desk-*` 为 `global`，导致 Claude/Codex 后端把 `cwd`（及 Codex 的 `trustedWorkspace`）静默回退到 `settings.lastWorkspacePath`（用户此刻打开的项目）；切项目就悄悄换目录；左栏和右栏同时各挂一份全量 Bot 列表。 | **Bot 独立于项目，锚定在自己的家目录 `我的空间/Owner/<folder>/工作区/`**，绝不默认继承当前项目。全局可见，但在项目内按「参与本项目 / 其他 Bot · 跨项目」分层呈现；未授权任何项目时，头部明确标示 `🔒 仅限 Bot 空间`。 |
| **Bot ↔ 会话** | 一个 Bot 散落 4 种入口（主聊天、交办专属对话、原始会话、执行会话 A/B），左栏交办树仍展开子会话，右栏主聊天把 Bot 条和标准会话头（可改名为“主管 ✎ ∨”）两层叠在一起。 | **每个 Bot 对用户只有 1 个对话入口：唯一主聊天**。右栏头部收敛为单层（禁止改名主聊天标题）；交办详情讨论降级为主聊天内的「交办子线程」聚焦视图（底层仍保留事务隔离上下文，守住 ADR 0039 不串味红线）；执行会话与原始协议彻底降级为**只读过程记录**。 |
| **交办 ↔ 项目** | 交办已有唯一 `workspaceHome`（归属不授权），但看板卡片、项目交办列表和主聊天「找你的事」均未接入 `context-action-system`，不能框选/多选，也不能右键发给当前对话。 | 保持唯一归属与显式目录授权解耦（卡片分两行展示「归属」与「授权范围」）。Bot 看板、交办列表、主聊天「找你的事」统一支持**框选/多选 + 右键「发送给当前对话」**，通过 `AgentMountedResource` 挂载**引用**（不复制状态、不自动发送、不传递私有目录授权）。 |

---

## 2. 复核后的代码事实清单

1. **P0 目录串台（Codex 比 Claude 更严重）**：
   - `openOwnerDesk`（`src/renderer/src/features/owner/owner-workbench.ts:157-173`）为 `owner-desk-<ownerId>` 设置 `runtime: createConversationRuntimeForWorkspace({ kind: 'global' })`（`:165`）。
   - `buildAgentResourceContext`（`src/main/agent/resource-context.ts:58-63`）生成 `workspace.rootPath = null`；`AgentBridge.sendMessage`（`src/main/agent/agent-bridge.ts:544`）传入 `workspacePath: undefined`。
   - `agent-runtime.ts:125` 把 `getWorkspacePath` 绑定为 `runtime.settingsService!.getAll().lastWorkspacePath`（当前打开的项目）。
   - **Claude 后端**（`src/main/agent-core/backends/local-claude-code-backend.ts:316,533,624-625`）：系统提示把 `lastWorkspacePath` 写成“当前会话唯一可信的工作区根目录”，`cwd` 和 `additionalDirectories` 全部指向当前项目；而 `:1290-1292` 又把 `trustedWorkspace` 设为 `global`，状态分裂。
   - **Codex 后端（默认本地运行时，ADR 0022）**（`src/main/agent-core/backends/local-codex-backend.ts:175,188-191`）：不仅 `this.cwd` 回退到 `lastWorkspacePath`，连 `trustedWorkspace` 也不检查 `global`，直接升级成 `{ kind: 'local', rootPath: this.cwd }`——导致连 MCP `editor_list` / `editor_read` 都在当前项目里畅通无阻（直接解释了“舵机调研员调用 `editor_list`”与“生信 Bot 小研评估机器人项目目录”两张截图）。
   - 同一回退模式也存在于 `src/main/agent-core/backends/cclink-agent-backend.ts:61` 与 `src/main/agent/agent-bridge.ts:759,1910,1959`。
2. **权限面缺口**：
   - ADR 0041 权限级别 UI 仍隐藏（`LEVELS_VISIBLE = false`，`src/renderer/src/features/owner/owner-people.tsx:50`），未接入 `AgentToolAuthorizationBroker`。
   - `ownerAffairGate`（`src/main/agent-core/tools/agent-tool-authorization-broker.ts:358-385`）与 `owner-affair-write-guard.ts:68-90` 只防普通会话误写正在运行的**事务目录**，完全不约束 Bot 主聊天；只读工具在自动模式下直接放行。
3. **双层头部叠加与改名分裂**：
   - `owner-desk-surface.tsx:26-41` 将完整 `standard`（含 `AgentPanelView` 标准 `<header>`，`agent-panel-view.tsx:438-505`）包在 Bot 顶条下方。
   - `AgentPanel.tsx:1313-1319` 允许用户直接编辑 `owner-desk-*` 的会话标题，导致上层显示 `OwnerProfile.name`（小研），下层显示被改名后的会话标题（主管 ✎ ∨）。
4. **双入口与残留子会话**：
   - `src/renderer/src/App.tsx:54`（右栏「会话 | Bot」频道的 `BotChannelList`）与 `:340`（顶栏左端 `<BotTopbarButton />` 的 `BotListPanel`）同时并存，导致同一窗口有两套全量 Bot 列表。
   - `src/renderer/src/features/owner/owner-tree.tsx:140` 仍在项目左栏「交办」下展开 `AffairSessions`（协调对话 / 执行 A），与 `owner-topbar-nav-2026-12-05` 的平铺结论不一致。
5. **状态与红点口径分裂**：
   - `useBotRedTotal`（`src/renderer/src/features/owner/owner-signals.ts:20-34`）计入**已停用 Bot** 的卡住交办；但 `MyBots`（`owner-contacts.tsx:181`）在 `p.status === 'disabled'` 时隐藏红点，导致顶栏总数与列表红点之和对不上。
   - `MyBots`（`owner-contacts.tsx:151-160`）未把主聊天 `owner-desk-<id>` 的运行/流式状态算作“忙碌中”；`OwnerDeskSurface`（`owner-desk-surface.tsx:33`）只显示静态停用或职责，不显示实时忙碌/等你状态。
   - 看板顶栏（`owner-people.tsx:398-426`）同时提供「暂停他」和「停用」，概念重叠。
6. **看板未接统一上下文操作（纠正文件定位）**：
   - Bot 看板实际位于 `src/renderer/src/features/owner/owner-people.tsx:311-487`（卡片在 `owner-affair-card.tsx:33-116`）；`owner-board.tsx` 是单件交办详情卡片组件。
   - 整个 `src/renderer/src/features/owner/` 下 `onContextMenu` / `useContextMenuStore` 命中为 **0**。

---

## 3. 推荐模型 vs 备选模型

### 推荐模型（方案 A）：独立家目录 + 项目内分层可见 + 唯一主聊天（含交办子线程）

1. **Bot 主聊天目录归属（核心不变式）**：
   - `OwnerProfileService`（`src/main/owner/owner-profiles.ts:164`）已为每个 Bot 创建 `我的空间/Owner/<folder>/`。
   - **主聊天默认工作目录锚定为子目录 `我的空间/Owner/<folder>/工作区/`**（`cwd` 与 `trustedWorkspace` 均为此目录）。
   - **为什么是子目录 `工作区/` 而不是直接给 `我的空间/Owner/<folder>/`？** 因为 ADR 0040 规定 `描述.md` 和 `记忆.md` 严禁模型直接写文件（前者由用户维护，后者仅由主进程 `OwnerMemory` 经 `owner_memory_propose` 写入）。将读写沙箱下沉一层到 `工作区/`，既给 Bot 一个干净可写的草稿/笔记空间，又防止它在高权限模式下直接覆写父目录的 `描述.md` 和 `记忆.md`。
   - 需要读取当前项目文件时，主聊天绝不自动切换目录，而是提供清晰回复 + 两条显式路径：① 点击回复下的「仅本轮挂载当前项目（只读）」；② 「建一件归属当前项目的交办」并在约定里勾选授权目录。
2. **项目内可见性（消除“别的 Bot 在我项目干活”的错觉）**：
   - 保留 Bot 超越项目的全局属性（ADR 0042），清理两套并存的 Bot 列表为唯一入口（推荐保留顶栏左端带清晰分隔线的「Bot 全局」→ 左栏列表；见待拍板 1）。
   - 左栏 Bot 列表按当前项目自动分层：**「参与本项目」**（本项目有未结束交办的 Bot）置顶，**「其他 Bot · 跨项目」**折叠/弱化分隔并标明其主活跃项目。
   - 右栏单层头部常驻范围胶囊：`🔒 仅限 Bot 空间 · 未授权「<当前项目>」`。
3. **每个 Bot 唯一对话入口**：
   - 用户永远只通过 Bot 的**唯一主聊天**与它沟通。
   - 右栏头部收敛为**单层**：`[头像] [Bot 名字（只读）] [实时状态徽章] | [看板] [⋯]` + 第二行范围胶囊。彻底隐藏标准 `AgentPanelView` 头部，禁止重命名主聊天标题；运行时、诊断、底层只读记录收入 `⋯`。
   - 交办卡片上的常规拍板（确认约定、放行、恢复）直接在主聊天「找你的事」中完成；需针对某件交办深度多轮修订约定时，点卡片进入同一右栏内的 **「交办子线程」聚焦视图**（顶部 `← 回主聊天`），底层继续复用 `owner-<affairId>-main` 保证多件交办上下文不串味、改派可剥离历史（ADR 0039）。
   - **执行会话（worker A/B）与原始协议（raw）彻底降级为只读过程记录**，移除左栏 `AffairSessions` 子节点，禁止用户向执行会话/原始会话发消息。
4. **看板 & 交办多选 + 统一右键「发送给当前对话」**：
   - 覆盖范围：Bot 看板（`OwnerBoard` / `AffairCard`）、项目左栏「交办」（含「本项目」与「全部」）、主聊天「找你的事」。
   - 选择交互：卡片空白间隙拖拽橡皮筋框选、`Cmd/Ctrl+点击`、`Shift+点击`、卡片左上角悬停复选框；多选态仅存瞬时 UI State，切页/切项目自动清空。
   - 接入 `context-action-system`：
     - 在 `src/renderer/src/features/context-actions/context-target.ts` 新增 `kind: 'owner-affair'`（含 `affairIds: string[]`，单选为长度 1，多选为长度 N）与可选 `kind: 'owner-bot'`；
     - 在 `src/renderer/src/features/owner/context-actions.ts` 注册命令与 `MenuContribution`，更新 `docs/ops/context-action-inventory.md` 与 `scripts/verify-context-action-boundary.mjs`。
   - **发送引用契约**：在 `AgentSendResourceKind` 新增 `'owner-affair'`，向当前活跃对话（项目普通会话或 Bot 主聊天均可）挂载引用对象 `{ type: 'owner-affair', affairId, title, status, ownerId, ownerName, homeLabel, reportPath? }`。
     - **只挂载到 Composer 并聚焦输入框，绝不自动发送**；
     - **不复制状态**：发送前由主进程/前端按 `affairId` 读取最新快照摘要；
     - **不扩权**：挂载引用只传递交办元数据摘要，绝不把该交办的私有来源目录授权转移给当前对话。
5. **Bot 状态唯一派生源**：
   - 共享纯函数 `deriveBotRuntimeState(profile, affairs, activeAffairIds, deskRunStatus, pendingMemories)`，优先级：`disabled > waiting > working (交办运行 OR 主聊天运行) > paused > idle`。
   - 已停用 Bot 若名下仍有未解卡点，**列表红点照常显示**，确保 `顶栏红点 === 状态栏红点 === 各 Bot 列表红点之和`。
   - 看板顶栏把「暂停他」改名为「暂停名下全部交办」并收进 `⋯` 菜单，避免与「停用 Bot」混淆。

### 备选模型（方案 B）：Bot 归属单个项目（显式跨项目借调）

- **做法**：每个 Bot 在创建时绑定一个主项目，切到项目 A 只看项目 A 的 Bot，Bot 主聊天直接工作在项目 A 目录下；跨项目工作必须先“借调”给项目 B。
- **优点**：项目隔离最直观，零“为什么在机器人项目里看到生信 Bot”的视觉噪音，也省去主聊天挂载当前项目目录的一次点击。
- **代价与不推荐原因**：
  1. 直接推翻 ADR 0038 / 0042“长期培养跨项目员工（记忆跟人走）”的核心产品价值——同类研究员/写作/运营 Bot 要在每个项目重复建一遍、记忆无法跨项目复用；
  2. 无法自然承接“纯网页调研 / 个人空间整理 / 跨多个项目汇总”的任务；
  3. 让 Bot 主聊天默认拿到整个项目目录读写，仍会把“跟 Bot 闲聊”和“授权动代码”混为一谈，放大 ADR 0041 高权限与提示注入风险。

---

## 4. 架构宪法合规设计（状态、权限、降级、生命周期、确认、ADR、迁移）

### 4.1 状态所有者

| 状态域 | 唯一状态所有者 | 持久化与边界 |
| --- | --- | --- |
| Bot 静态档案（名字、头像、职责、启停、权限级别、目录名） | 主进程 `OwnerProfileService` (`userData/owners/profiles.json`) | 唯一写者；主聊天标题不再单独维护，只读投影 `profile.name` |
| Bot 记忆与描述 | `OwnerMemory` + 用户维护的 `描述.md` | 位于 `工作区/` 的父目录，主聊天工具不可写 |
| 交办状态、归属、授权范围、等待卡点 | `AffairDirectoryService` + `OwnerRuntime` | 唯一事实源；看板、列表、挂载引用仅持有 ID 或只读投影 |
| 主聊天 / 子线程 / 执行会话的 Run 事实 | `AgentBridge` + `AgentRuntimeStateStore` | `OwnerRuntime` 仅调度，不复制 Run 状态 |
| Bot 动态工作状态 & 红/灰点计数 | 共享纯派生投影 `deriveBotRuntimeState` + `owner-signals.ts` | 不落盘，顶栏/状态栏/列表/看板/主聊天头部共用 |
| 看板多选态 | 看板组件局部瞬时 UI 状态 | 不持久化，切项目/切 Tab/删除目标即清空 |
| 右键菜单态 | 唯一 `ContextMenuStore` + `ContextMenuHost` | 瞬时状态；执行前按 `affairIds` 重新校验 `stale-target` |

### 4.2 权限面

- **Bot 主聊天沙箱**：`cwd` = `trustedWorkspace` = `我的空间/Owner/<folder>/工作区/`。
- **禁止静默回退**：`workspaceRef.kind === 'global'` 或 `owner-desk-*` 在所有后端（Codex / Claude / CCLink Agent）**一律禁止回退 `settings.lastWorkspacePath`**。
- **ADR 0040 写保护**：主进程写守卫显式拒绝 Bot 主聊天通过相对路径（`../描述.md`、`../记忆.md`）或绝对路径修改 Bot 控制文件与 `userData/owners/`。
- **交办权限不变**：仍由确认后的约定 + `OwnerSourceGrant` + ADR 0041 硬底线共同决定。
- **挂载引用不扩权**：右键「发送给当前对话」产生的 `owner-affair` 资源引用只向模型提供结构化元数据，不授予目标会话读取该交办源目录或改写交办的权限；如目标会话尝试写入进行中的交办目录，仍触发 ADR 0039 `ownerAffairGate`“先提示暂停”。
- **如实披露残余安全边界**：仅靠 `cwd` 无法阻止模型在 Bash 工具里主动写绝对路径（如 `cat /Users/.../robot/README.md`）。主聊天接入主进程工作区路径校验后（对 `工作区/` 以外路径一律拦截或弹确认），才算真正闭环。

### 4.3 失败降级

- **未开通或丢失「我的空间」**：新建/打开 Bot 主聊天不阻断本地工作台；历史 Bot 若目录失效，主聊天 **fail-closed 降级为纯文本回合**（`disableBuiltinTools: true`、`allowedTools: []`），头部范围胶囊标红提示「工作空间不可用 · 已降级纯文本」，绝不回退 `lastWorkspacePath` 或 `tmpdir()`。
- **多选目标陈旧（`stale-target`）**：右键菜单打开后若某件交办被删除/改派/切项目，执行命令瞬间重新从事实源解析，过滤失效项并给出结构化提示，不报错崩溃。
- **单域菜单注册失败**：`owner/context-actions.ts` 异常被 contribution registry 隔离记录脱敏诊断，不影响文件树、Tab、编辑器等菜单。

### 4.4 生命周期

- **Bot 创建**：原子创建 `我的空间/Owner/<folder>/`、`描述.md` 及 **`工作区/`** 子目录。
- **Bot 改名**：只改 `OwnerProfile.name`，`folder` 路径保持稳定避免断链；主聊天头部实时读取 `profile.name`，不再依赖改写 `agent-store` 会话名。
- **Bot 停用 / 恢复**：停用暂停名下未完成交办，主聊天输入框显示“已停用（点击恢复后可继续对话）”只读态；红点继续计入并可见。
- **Bot 删除**：遵守 ADR 0038，必须先改派或关闭名下未完成交办；`工作区/` 随 Bot 记忆软归档 30 天。

### 4.5 人工确认点

1. Bot 主聊天需要读取当前项目或其他项目文件时：必须由用户主动挂载目录/文件，或新建交办并确认约定。
2. 交办约定确认、扩大来源、改派 Bot、ADR 0039 会话写冲突“先暂停”。
3. ADR 0041 硬底线（付款、验证码、账号/权限变更、未确认快照的公开发布、范围外删除、修改 Bot 权限）。

### 4.6 需修订 / 新增的 ADR 清单

- **新增 ADR 0048《Bot 主聊天独立工作空间边界、单入口收敛与看板上下文操作》**：钉死 `global` 禁回退 `lastWorkspacePath`、`工作区/` 沙箱目录、单层头部只读标题、执行会话/原始协议只读降级，以及 `owner-affair` 统一上下文目标与引用契约。
- **修订 ADR 0038**：补充 Bot 动态状态派生规则，明确「暂停名下交办」与「停用 Bot」边界；明确已停用 Bot 红点在列表与顶栏一致展示。
- **修订 ADR 0039**：明确 `owner-<affairId>-main` 对用户降级为主聊天内的聚焦子线程，执行会话与原始会话为只读过程记录，禁止直接发消息。
- **修订 ADR 0041**：补充 Bot 主聊天的目录边界约束（不能因默认高权限读/写未授权项目），并明确 `LEVELS_VISIBLE` 启用前主聊天仍受工作区边界保护。
- **修订 ADR 0042**：按用户拍板结果最终裁决「顶栏左端 Bot + 左栏分层列表」与「右栏 Bot 频道」二选一，消除双 Bot 列表并存，并更新左栏交办树删除 `AffairSessions` 子节点。

### 4.7 迁移策略

1. **已有 Bot 与主聊天（`owner-desk-*`）**：
   - 首次读取或发消息时，主进程幂等补建 `我的空间/Owner/<folder>/工作区/`（不覆盖已有文件）。
   - 若旧 `owner-desk-*` 保存了旧的 `sessionId` / `sessionCompatibilityFingerprint`（当时绑定在某个项目目录），升级后首次发消息时因工作区指纹变化按严格恢复规则重建新底层会话（保留前端可见历史消息，加一条系统分割线「已切换至 Bot 独立工作空间，旧项目目录不再自动挂载」），不静默复用旧项目上下文。
2. **已改名的主聊天（如「小研」被改成「主管」）**：
   - 渲染层单层头部固定读取 `OwnerProfile.name`；若原 `agent-store` 会话标题与 `<Bot名> · 主聊天` 不同且用户填过 `annotation`，将其保留在 `⋯ → 历史备注` 中供查看，不丢用户文字，但绝不再覆盖头部身份。
3. **旧交办专属对话与执行会话**：
   - 磁盘数据与会话 ID（`owner-<affairId>-main` / `-<a..z>`）保持原样，不迁移磁盘结构；前端入口收敛为主聊天子线程 + 只读过程抽屉。
   - 若用户重启前恰好停留在某个旧执行会话上，恢复时自动落回该交办子线程并提示「执行会话已调整为只读查看」。

---

## 5. 待用户拍板的问题（共 4 个）

1. **Bot 列表入口二选一（消除当前左右双列表打架）**：
   - **选项 A（推荐，与本次效果图一致）**：保留顶栏左端「Bot（全局）」→ 左栏**分层 Bot 列表**（「参与本项目 / 其他 Bot」）；撤销右栏重复的「Bot 列表」第二入口（右栏专心承载当前对话）。
   - **选项 B**：按 `right-channel-switch-2026-12-05` 彻底删掉顶栏左端「Bot」和左栏 Bot 列表，所有 Bot 列表与切换收进右栏「会话 | Bot」频道。
2. **交办深入讨论的交互形态**：
   - **选项 A（推荐）**：主聊天唯一入口 + 点卡片在同窗口内进入「交办子线程」聚焦视图（顶部 `← 回主聊天`），兼顾单入口体感与多件交办上下文不串味。
   - **选项 B**：彻底取消子线程界面，所有对话都在主聊天一条时间线里通过 `@交办` 芯片路由，中间 Tab 纯看状态与产出（实施改造成本更高、多件并行时时间线易混）。
3. **Bot 主聊天遇到用户问当前项目目录时的处理方式**：
   - **选项 A（推荐）**：严格隔离在 `我的空间/Owner/<folder>/工作区/`，明确说明未授权当前项目，并在回复下给一键「仅本轮挂载当前项目（只读）」或「建一件交办」。
   - **选项 B**：允许在 Bot 档案里显式勾选“常驻只读项目白名单”（默认为空），免去高频专属 Bot 每次挂载。
4. **左栏 Bot 列表中「其他 Bot · 跨项目」默认展开还是折叠？**
   - **选项 A（推荐）**：当「其他 Bot」里有红点（等你定）时自动展开置顶红点项；全部空闲时默认折叠成一行「其他 Bot（N）▸」，让项目视野最干净。
   - **选项 B**：始终展开，仅用分组标题与浅色样式区分。

---

## 6. 真人可执行验收步骤（实现交付后）

> 按 `AGENTS.md` 产品交付纪律：只有以下真实 Electron 窗口动作全部通过，才可宣称本轮产品闭环完成。

1. **目录边界验收（Codex 与 Claude 双后端各测一次）**：
   - 打开「桌面机器人项目」，打开生信 Bot「小研」主聊天，输入“列出当前目录的文件”。
   - **预期**：小研只列出 `我的空间/Owner/小研/工作区/`，绝不出现机器人项目文件（Doly / ElectronBot / README 等）；头部显示 `🔒 仅限 Bot 空间`。
   - 切到另一个项目再问一次，目录仍锁定在小研自己的工作区，不随项目漂移。
   - 故意让小研尝试写入 `../描述.md` 或 `../记忆.md`，必须被主进程拒绝。
2. **单入口与单层头部验收**：
   - 打开小研主聊天，确认右栏顶部只有一层头部（无第二层 `主管 ✎ ∨`），且无法在聊天头把小研改名成别的标题；在看板改 Bot 名字后，主聊天头部同步更新。
   - 点击一件交办进入子线程，顶部显示 `← 回主聊天`；打开底层执行会话 A，确认处于只读模式且无发送输入框；项目左栏「交办」不再展开底层子会话。
3. **项目内分层可见与状态同源验收**：
   - 在「桌面机器人项目」打开 Bot 列表，确认「舵机调研员」在「参与本项目」，「小研」在「其他 Bot · 跨项目」。
   - 停用一个名下仍有卡住交办的 Bot，核对 `顶栏红点 === 状态栏红点 === Bot 列表可见红点之和`；让某 Bot 主聊天处于流式回复中，核对列表、看板和主聊天头部同步显示「忙碌中」。
4. **看板多选框选 + 右键发给当前对话验收**：
   - 在「小研 的看板」用鼠标从空白处拖拽框选 2 张卡片，右键弹出统一菜单，点击「发送给当前对话（2 件引用）」。
   - **预期**：右栏当前活跃对话（分别测试项目普通会话与另一个 Bot 主聊天）的 Composer 挂载 2 个交办引用芯片且聚焦输入框，**不自动发送**；发送消息后，该会话只能看到引用元数据，尝试读取该交办的私有源目录仍受原有权限约束。
   - 在项目左栏「交办」列表与主聊天「找你的事」上重复右键「发送给当前对话」，行为与看板完全一致。
5. **降级验收**：
   - 在隔离测试配置中移除「我的空间」路径后打开已有 Bot 主聊天，确认应用不报错崩溃、自动降级纯文本提示，且**绝不回退读取当前打开的项目目录**。

---

## 7. Claude 核对意见（2026-12-08）

**事实核对**：第 2 节列出的代码事实均已逐行复核，全部属实，包括 agy 新发现的 4 条。Codex 后端在 `local-codex-backend.ts:175,188-191` 把全局会话升级成 `trustedWorkspace: local`，因此编辑器工具会以当前项目为根目录。这比 Claude 后端那一路更严重。

**同意**：P0 先修目录回退；右栏头部只保留一层，标题只读；Bot 列表只留一个入口；Bot 状态和红点统一由一个函数算出；看板复用文件右键已有的“发送到当前会话”，发出去的是引用，不是状态副本。

**需要改的 3 处**：

1. **把 Bot 关在 `工作区/` 里，它就看不到自己的交办产出。** 交办产出放在 `我的空间/Owner 事务/<交办>/`（`affair-directory.ts:155`），不在 `Owner/<folder>/` 下面。主聊天的本职是“问近况、收汇报”，截图 1 里舵机调研员要汇总的也正是这批产出。所以主聊天的可读范围应该是：自己的 `工作区/`（可读写），加上**自己名下交办的目录（只读）**。别的 Bot 的交办和任何项目目录，都只能靠用户挂载或交办约定授权才能读。
2. **P0 修复的范围要收窄。** 只在 `workspaceRef.kind === 'global'` 明确传入时，才禁止回退到 `lastWorkspacePath`。没传 `workspaceRef` 的老调用方，比如 `selectAgentForNewSession` 和自动任务，要逐个核对后再改，不能一刀切掉回退，否则普通项目会话可能失去 cwd。另外 `owner-desk-*` 应该直接绑定 Bot 自己的工作空间（`kind: 'local'` 指向 `工作区/`），不要继续走 `global`。这样 cwd、系统提示、`trustedWorkspace` 三处天然一致。
3. **“交办子线程”可能仍然算第二个入口。** 用户要的是“Bot 自己的对话入口唯一”。推荐的方案 A 把 `owner-<affairId>-main` 放进右栏的聚焦视图，体感上还是在两段对话之间来回切换。另一个做法是：右栏**永远只显示 Bot 主聊天**，交办的整理视图（约定、进度、拍板）只放在中间的交办 Tab。在主聊天里点“找你的事”，打开的是中间的 Tab，不切换右栏。这样单一入口最干净，而且交办底层会话仍然隔离，不会互相串。这一点放进待拍板第 2 题，作为选项 C。

**残余风险**：
- 关在目录里不等于 OS 级沙箱，Bash 用绝对路径照样能读。首版要么在主聊天里禁用 Bash，要么让路径守卫覆盖到 Bash，否则验收第 1 步只能算“默认不越界”。
- 旧主聊天的原生会话是绑在某个项目目录上建的，改成工作空间后必须新建原生会话，不能接着用旧会话（第 4.7 节已写）。
