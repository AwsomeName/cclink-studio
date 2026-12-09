# Bot 实例绑定项目空间：收敛方案与缺口治理（v2，2026-12-08）

> 状态：v2 设计收敛稿（基于 2026-12-08 用户拍板“Bot 实例绑定项目空间、类型 ≠ 实例”；未写业务代码，未改既有文档）。  
> 上一轮（已作废的跨项目独立目录方案 + Claude 核对意见）保留于 [`v1-README.md`](./v1-README.md) 与 [`v1-mockup.html`](./v1-mockup.html)。  
> 配套 ADR 草案：[`docs/decisions/0048-bot-instance-bound-to-project.md`](../../decisions/0048-bot-instance-bound-to-project.md)（`proposed`）。
> 交互效果图：直接用浏览器打开 [`mockup.html`](./mockup.html)（含 5 个可切换场景、真实拖拽框选、右键发送到当前会话、可拖拽高度的记忆/描述面板）。

---

## 1. 一句话结论

**用“类型 ≠ 实例、1 个 Bot 实例永久绑定 1 个项目空间”直接纠正所有边界混乱**：
- **类型（角色模板，`AgentRole` / `roleRef`）**跨项目复用；**实例（`OwnerProfile`，具体 Bot）**严格归属一个项目空间（我的空间 / 我的公司 / 普通本机项目 / 远程项目）。别的项目要同类能力，用同一类型新建实例；不做复制 Bot、搬家、借调或跨项目分层列表。
- **物理入口全面收口**：取消顶栏左端「Bot」按钮与右栏重复 Bot 列表；Bot 唯一列表放进**项目左栏「工作」分组**（与「文件」「交办」并列），切项目只看本项目 Bot。**交办归属强制等于其 Bot 所在项目**，不再单独选归属或跨项目改派。
- **每个 Bot 唯一对话入口（采纳 Claude 选项 C 精准版）**：右栏永远只显示该 Bot 的**唯一主聊天**（单层只读头、完整原生输入框、直接绑定本项目根目录 `kind: 'local'`）；点「找你的事」或看板卡片只在**中间打开交办 Tab**，不切右栏。既彻底消灭两层头和 4 个对话入口，又顺带消解「事务受限输入框（缺口 2）」的大部分工程量，同时保留底层交办会话的上下文隔离（守住 ADR 0039）。
- **直击 P0 目录串台**：`owner-desk-*` 不再走 `global`，主聊天直接绑定 Bot 所在项目（`cwd` / 系统提示 / `trustedWorkspace` 三处天然一致）；显式 `global` 会话在 Codex/Claude/CCLink Agent 后端一律禁止回退 `lastWorkspacePath`。

---

## 2. 实体关系图与核心不变式

```mermaid
flowchart LR
  Role["类型 / 角色模板<br/>(AgentRoleRegistry · 全局复用)<br/>SOUL.md / 方法原则"]
  WS["项目空间 WorkspaceHome<br/>personal | company | local | remote"]
  Bot["Bot 实例 (OwnerProfile)<br/>名字 / 职责 / 描述.md / 独立记忆 / level"]
  Affair["交办 (Affair)<br/>约定 / 进度 / 产物 / 授权范围"]
  Desk["唯一主聊天<br/>owner-desk-&lt;ownerId&gt;<br/>(右栏唯一入口 · 完整输入框)"]
  Exec["底层事务隔离会话<br/>coord + worker A/B<br/>(后台运行 · 仅中间只读过程)"]

  Role -. "roleRef (可选版本引用)" .-> Bot
  Bot -- "永久绑定 1 个空间<br/>workspaceHome" --> WS
  Affair -- "强不变式: 同空间<br/>ownerId + sameHome" --> Bot
  Affair -- "继承归属<br/>workspaceHome === Bot" --> WS
  Bot -- "1:1 唯一对话入口" --> Desk
  Desk -- "本地空间直绑 kind:'local'<br/>(cwd = 项目根)" --> WS
  Affair -- "按事务隔离上下文" --> Exec
```

### 六条硬不变式

1. **类型 ≠ 实例，类型不扩张**：
   - 类型（`AgentRoleRegistry`）只承载人格、分析视角、通用工作原则与表达规范（`SOUL.md`），可被多个项目的 Bot 实例按版本引用（`roleRef`）。
   - 类型层**不保存**任何记忆、项目目录、权限级别、凭证或运行状态；实例的 `描述.md` 和 `memory.json` 只属于该实例。
2. **实例唯一归属项目空间**：
   - 每个 `OwnerProfile` 有且仅有 1 个 `workspaceHome: WorkspaceHome`（支持 `personal` / `company` / `local` / `remote`）。
   - 切到项目 X 时，左栏「Bot」与「交办」只展示 `workspaceHome === X` 的对象；绝不会在机器人项目里看到生信 Bot。
3. **交办归属强制等于 Bot 所在项目**：
   - `sameHome(affair.workspaceHome, owner.workspaceHome) === true` 恒成立。
   - 派活表单删除“归属项目”下拉项；改派（`assign`）由主进程强校验只能改派给**同项目**下的其他启用 Bot，拒绝跨项目改派（`CROSS_WORKSPACE_REASSIGN_FORBIDDEN`）。
   - ADR 0042 的 `owner-directory:set-home` 接口对普通用户交办下线，仅保留给「原项目找不到（`missing`）」的修复或老数据迁移认领。
4. **远程项目契约先行、显式降级不隐藏**：
   - `WorkspaceHome` 扩展第四分支 `remote`（保存不透明 `transport + endpointId + workspaceId + path`，严禁按路径重算远端身份，遵守 `docs/architecture.md`）。
   - `HomeLocation.status` 支持 `'here' | 'moved' | 'missing' | 'remote_unsupported'`。本版在远程项目左栏照常展示「Bot」入口，明确呈现「远程项目暂不支持运行本地 Bot」的状态与原因，禁用创建/执行按钮，绝不隐藏入口绕开。
5. **每个 Bot 唯一对话入口 + 底层事务上下文隔离（选项 C1）**：
   - 右栏对用户**永远只显示当前所选 Bot 的唯一主聊天**（单层头部，标题只读跟随 `OwnerProfile.name`，不再叠标准 `AgentPanelView` 头部）。
   - 点击「找你的事」、看板卡片或左栏交办行，只在**中间打开/激活该交办的 Tab**（看约定、进度、决策按钮、产出、只读执行过程），绝不劫持右栏切换成第二套聊天界面。
   - 交办底层的协调会话（`owner-<affairId>-main`）与执行会话（`owner-<affairId>-<a..z>`）仍按事务隔离运行（守住 ADR 0039 不串味、改派可剥离历史），执行会话与原始协议彻底降级为中间 Tab 内的**只读过程记录**，移除左栏 `AffairSessions` 子节点。
6. **状态与红点严格同源**：
   - 共享纯函数 `deriveBotRuntimeState(profile, affairs, activeAffairIds, deskRunStatus, pendingMemories)` 计算唯一动态状态，优先级：`disabled > waiting > working (交办运行 OR 主聊天流式运行) > paused > idle`。
   - **已停用 Bot 名下仍有未解卡点时，红点照常显示**（修复 `owner-contacts.tsx:181` 隐藏红点导致总数对不上的 Bug）。
   - 项目左栏「Bot」红点 = 本项目所有 Bot 卡住交办数 = 本项目左栏「交办」红点；底部状态栏保留全局汇总「卡住等处理：N · 有空再看：M」（含其他/已关闭项目），点击弹出全局待处理浮层，点选某条时切到对应项目再打开交办 Tab。

---

## 3. 评估 Claude 选项 C：如何顺带消解「缺口 2（事务受限输入框）」

| 维度 | 方案 C1（推荐：右栏永驻主聊天 + 中间结构化交办 Tab） | 方案 A（v1：右栏主聊天 ↔ 交办子线程切换） | 方案 C2（底层也合并成一条上下文，否决） |
| --- | --- | --- | --- |
| **用户对话入口** | **严格唯一**（只有主聊天一个输入框） | 体感仍是 2 个聊天窗口来回切 | 唯一 |
| **缺口 2（贴图/附件/`@`/停止）** | **顺带消解 80%**：日常沟通、贴图给素材、`@` 挂载文件、随时停止全部走右栏主聊天完整 Composer；中间 Tab 提供「在主聊天中讨论/修订」一键把该交办 `◈ 引用芯片` 挂到主聊天输入框。不再重造第二套多模态 `kind: 'affair'` 输入框！ | 必须把 `ResearchView` 输入框重写为完整多模态版并改 `owner-runtime:converse` 透传图片 | 消解，但代价不可接受 |
| **ADR 0039 隔离与改派** | **完全保留**：主聊天通过主进程受校验工具（`owner_affair_propose_amendment` 等）把修订意图交给目标交办，由交办自己的隔离协调会话核验并输出修订 diff 卡回中间 Tab；改派只剥离交办记录，不拖带主聊天历史。 | 天然隔离 | **破坏隔离**：多件交办串味、改派无法剥离历史（ADR 0039 明确否决） |
| **工程代价与过渡策略** | 需补 1~2 个主聊天查/修订名下交办的受控工具；在工具落地前的过渡期，中间交办 Tab 仅保留一个极简折叠「补充文字修订」输入框（不扩张多模态），工具就绪即退役。 | 长期维护两套 Composer 与两套多模态发送链路 | — |

**结论**：采纳 **选项 C1**。它是“单入口心智 + 低维护成本 + 遵守 ADR 0039”的唯一最优交点。

---

## 4. `bot-panel-gaps-2026-12-08.md` 六大缺口处置对照表

| 缺口（来源文档） | 绑定项目模型下的变化 | 处置方案与归属刀次 |
| --- | --- | --- |
| **1. P0 “全权限”名不副实、写不了文档（`owner-runtime.ts:238-239`、`LEVELS_VISIBLE = false`、左侧目录只读但提示词误导）** | **大幅简化（写目录语义天然归于本项目），但仍需落地权限接线** | **明确双轨分工**：<br>① **主聊天（总台）承担本项目日常交互写入**：主聊天直接绑定本项目根目录（`kind: 'local'`），天然拿到完整文件/编辑器工具，按 `Studio 权限模式 ∩ Bot level ∩ ADR 0041 硬底线` 直接建文件夹、写文档（第一刀后立即可用！）。<br>② **交办（长事务）承担受控有界写入**：协调会话继续保持零工具（防幻觉改文件）；执行会话按约定声明的可写子路径（默认事务目录 + 约定勾选的本项目子目录）放开有界写工具，去掉 `owner-runtime.ts:238-239` 写死的无条件 `allowedTools: []`；把 `OwnerProfile.level` 接入 `AgentToolAuthorizationBroker` 并恢复 `LEVELS_VISIBLE`；同步修正 `research-work-core.ts` 误导提示词（不再让用户“去左侧授权保存目录”）。（第三刀） |
| **2. P1 事务输入框不能贴图/附件/`@`/停止（`research-view.tsx:682-688`）** | **被选项 C1 顺带大幅消解** | 不再把 `ResearchView` 改造成第二套完整多模态聊天框。多模态交流统一回右栏主聊天完整 Composer（点中间交办 Tab「在主聊天中讨论/修订」自动挂载该交办引用芯片）；中间 Tab 专注结构化按钮/证据/只读过程。（第二刀起落地单入口，第四刀补主聊天修订工具） |
| **3. P1 `描述.md` 不能应用内编辑；`roleRef` 创建后不能改（`owner-people.tsx:466-482`）** | **独立处理（“类型 ≠ 实例”让 `roleRef` 切换语义更清晰）** | 新增 `owner-profile:save-description(id, content, expectedHash)`（原子写、64KB 上限、外部变更冲突检测），看板「描述」Tab 支持原地编辑保存；看板「编辑资料」新增 **类型（`roleRef`）下拉切换**（只换模板引用，不清空实例记忆与历史交办）。（第三刀） |
| **4. P1 记忆/描述面板高度写死 `220px` 不能拖（`owner.css:2257-2259`）** | **独立处理（纯前端增强）** | 参照 `agent-panel-view.tsx` 拖拽手柄，增加 `role="separator"` 分隔条，clamp 最小高度，双击复原 `220px`，支持键盘方向键。（第三刀） |
| **5. P2 两条对话注入不一致（缺 `描述.md`/`roleRef`）；总台 `cwd` 漂移；记忆 MCP 未实现** | **总台 `cwd` 漂移在第一刀直接根治；身份注入统一与记忆 MCP 独立补齐** | ① **总台 `cwd` 漂移彻底消失**：`owner-desk-*` 直绑 Bot 所在项目 `kind: 'local'`，且切项目时右栏随项目切换（不再跨项目携带旧 Bot）。<br>② 抽主进程只读 `OwnerIdentityContext` 统一向主聊天和交办协调会话注入 `roleRef`（类型灵魂）+ `描述.md`（实例说明）+ `OwnerMemory`（实例记忆）。<br>③ 实现 `owner_memory_propose` / `owner_memory_search` MCP 工具（限定只写当前会话对应的 `ownerId` 实例记忆）。（第四刀） |
| **6. 说明：独立记忆在 `userData/owners/<id>/memory.json`，不设每 Bot 的 `AGENTS.md`/`CLAUDE.md`** | **绑定项目后反而变成合理特性** | 实例记忆仍在 `userData/owners/<ownerId>/memory.json`（镜像 `我的空间/Owner/<folder>/记忆.md`）。因 Bot 实例绑定本项目，Codex 读取**本项目根目录的 `AGENTS.md`** 是符合预期的项目工程约定，不再发生“生信 Bot 读机器人项目 `AGENTS.md`”的串台，无需为每个 Bot 单独维护 `AGENTS.md`。 |

---

## 5. 架构宪法合规设计

### 5.1 状态所有者

| 状态域 | 唯一状态所有者 | 说明 |
| --- | --- | --- |
| 类型定义（角色模板） | `AgentRoleRegistry` | 全局复用；Bot 实例只持 `{ roleId, version }` 引用，不复制正文 |
| Bot 实例档案（含 `workspaceHome`、`level`、`status`、`roleRef`） | 主进程 `OwnerProfileService`（`userData/owners/profiles.json`） | 唯一写者；主聊天头部只读投影 `profile.name`，不再在 `agent-store` 独立改名 |
| 实例描述文件与独立记忆 | 用户 + `OwnerProfileService.saveDescription` / `OwnerMemoryService` | `描述.md` 与 `记忆.md` 继续保存在 `我的空间/Owner/<folder>/`（不写进用户项目 Git 仓，防止污染代码库），主进程写守卫禁止模型直接改写 |
| 交办记录、归属、授权与执行调度 | `AffairDirectoryService` + `OwnerRuntime` | 归属强制等于 `owner.workspaceHome`；看板/列表/引用芯片仅持有只读投影或 ID |
| 主聊天与底层事务会话 Run | `AgentBridge` + `AgentRuntimeStateStore` | 唯一运行事实源 |
| Bot 实时状态与红/灰点 | 共享纯派生 `deriveBotRuntimeState` + `owner-signals.ts` | 不落盘；项目左栏按本项目过滤，状态栏做全局汇总 |
| 看板多选态 & 右键菜单态 | 看板局部瞬时 UI 状态 / 唯一 `ContextMenuStore` + `ContextMenuHost` | 均不持久化；切项目/目标变更即清空或返回 `stale-target` |

### 5.2 权限面（含 P0 修法与 Bash 首版边界）

1. **主聊天精准绑定项目（彻底修掉 P0 串台）**：
   - `openOwnerDesk(ownerId)` 创建或打开 `owner-desk-<ownerId>` 时，由主进程/前端按 `profile.workspaceHome` 解析对应的 `WorkspaceRef`（`personal` / `company` / `local` 均解析为精确本地路径 `{ kind: 'local', path }`），使 `resourceContext.workspace.rootPath`、`cwd`、系统提示词和 `trustedWorkspace` 四处天然等于 **Bot 所在项目根目录**。
   - **所有后端对显式 `workspaceRef.kind === 'global'` 禁止回退 `lastWorkspacePath`**：
     - `local-codex-backend.ts:175,188-191`：`resourceContext.workspace.ref.kind === 'global'` 时，`trustedWorkspace` 必须保持 `{ kind: 'global', workspaceKey: null }`，严禁升级为 `local`，`cwd` 不回退 `getWorkspacePath()`。
     - `local-claude-code-backend.ts:316,533,624-625` & `cclink-agent-backend.ts:61`：显式 `global` 时不注入“唯一可信工作区根目录”，`additionalDirectories: []`，`cwd` 不回退 `lastWorkspacePath`。
   - **老调用方逐个核对（不误伤普通项目会话）**：
     - `agent-bridge.ts:544`（`sendMessage`）与 `:759`（`compactConversation`）：只对 `workspaceRef === undefined` 的老兼容路径保留回退，显式 `global` 禁止回退；
     - `agent-bridge.ts:1910`（`selectAgentForNewSession`）与 `:1959`（`prepareTaskRuntime`）：优先传目标 Bot/交办绑定的项目路径，仅用于运行时可用性探测，不得将 `lastWorkspacePath` 固化为会话工作目录。
2. **主聊天与交办目录权限边界**：
   - **主聊天可访问范围**：① 所在项目的根目录（按 `Studio 权限模式 ∩ Bot level ∩ ADR 0041 硬底线`）；② 该 Bot 自己名下交办的产出目录（`我的空间/Owner 事务/<affairId>/`，**只读**，使主聊天能正常汇总汇报自己名下的交办成果，采纳 Claude 核对意见第 1 条！）；③ 严禁直接修改 `我的空间/Owner/<folder>/描述.md`、`记忆.md` 与 `userData/owners/`（遵守 ADR 0040）。
   - **Bash 绝对路径首版边界（诚实披露，不伪称 OS 沙箱）**：
     - 结构化文件/编辑器工具（`editor_*`、`Read/Write/Edit/Glob/Grep`）在主进程 `PreToolUse` 与 `FileService.validatePath` 硬拦截工作区外路径（除本 Bot 名下交办只读目录）；
     - 原生 `Bash` / `Codex 命令执行`：在 `AgentToolAuthorizationBroker` 增加**外路径检测规则**——命令包含工作区外绝对路径或向上越界 `..` 时，即使 `level: 'full'` 也强制弹出人工确认（对齐 ADR 0041 硬底线第 4 条）；同时在文档与 UI 中**如实披露**：字符串级命令检测可被脚本/变量间接绕过，首版不是 OS 级容器/Seatbelt 沙箱（如需强 OS 沙箱另立 ADR）。
3. **看板右键「发送到当前会话」权限边界（复用 `context-action-system`）**：
   - 覆盖区域：Bot 看板（`owner-people.tsx` / `owner-affair-card.tsx`）、项目左栏「交办」（`owner-tree.tsx`）、主聊天「找你的事」（`owner-desk-surface.tsx`）。
   - 接入规范：扩展 `ContextTarget`（`kind: 'owner-affair'` 携带 `affairIds: string[]`），新增 `src/renderer/src/features/owner/context-actions.ts`，登记 `docs/ops/context-action-inventory.md` 与 `scripts/verify-context-action-boundary.mjs`；复用与文件树右键一致的命令语义 **「发送到当前会话」**。
   - 数据契约：扩展 `AgentSendResourceKind` 新增 `'owner-affair'`，挂载结构化引用 `{ type: 'owner-affair', affairId, title, status, ownerId, ownerName, homeLabel, reportPath? }`。**只挂载到当前会话 Composer 并聚焦，不自动发送、不复制状态、不扩大目录权限**；若当前会话尝试写入进行中的交办目录，仍触发 ADR 0039 `ownerAffairGate`“先暂停”。

### 5.3 失败降级（Fail-Closed）

| 故障/边界场景 | 降级行为 |
| --- | --- |
| **Bot 绑定的项目未打开（从状态栏全局待处理点开）** | 目录在磁盘上存在时，先激活/打开该项目工作空间，再打开该 Bot 主聊天或交办 Tab；绝不在错误的项目窗口里直接把该 Bot 拉过来跑。 |
| **Bot 绑定的项目目录找不到（`status: 'missing'`，主进程核实）** | 左栏或全局修复列表标红「原项目找不到了：<项目名>」；主聊天降级为**只读历史**（禁用工具、不回退 `lastWorkspacePath` 或 `tmpdir()`），提供「重新定位项目目录」或「改归到我的空间」修复按钮。 |
| **远程项目（`kind: 'remote'`）** | `locateHomes` 返回 `remote_unsupported`；左栏「Bot」显式展示「远程项目暂不支持运行本地 Bot」与原因说明，禁用「新建 Bot」，不隐藏入口；不阻断远程文件、远程普通会话与远程 PTY。 |
| **未开通「我的空间」** | 不阻断本地项目工作台与普通会话；在项目左栏「Bot」给出明确空态说明（Bot 档案与交办记录需要「我的空间」保存）与「去设置我的空间」按钮。 |
| **右键执行瞬间目标失效（删除/切项目）** | `CommandContext` 执行前按 `affairIds` 重查事实源，已失效项返回结构化 `stale-target` 并提示，不崩溃、不跨项目误挂载。 |

### 5.4 生命周期与人工确认点

- **生命周期**：
  - **新建 Bot**：在当前项目左栏「Bot」点「＋」，表单自动锁定当前项目空间，可选「类型（`roleRef`）」模板；原子创建档案与 `我的空间/Owner/<folder>/描述.md`。
  - **编辑资料**：可改名字/头像/职责/**类型（`roleRef`）**，并在看板「描述」Tab 原地编辑 `描述.md`（带 `expectedHash` 冲突保护）；主聊天头部实时读取 `profile.name`。
  - **停用 / 恢复**：停用后暂停名下未完成交办，主聊天进入只读历史态；名下未解卡点红点照常计入并在列表可见。
  - **删除**：先改派给**同项目**其他 Bot 或关闭名下未完成交办；记忆软归档 30 天（ADR 0038/0040）。
- **人工确认点**：
  1. 交办约定确认（含可写子目录范围）、修订对比确认、改派确认（仅限同项目 Bot）。
  2. ADR 0039 写冲突“先提示暂停”、ADR 0040 规则类记忆确认卡。
  3. ADR 0041 硬底线（付款、验证码、账号/权限变更、未确认快照的公开发布、工作区/范围外删除或 Bash 越界路径、修改 Bot 权限级别）。

### 5.5 老 Bot 自动安家与迁移策略（主进程唯一执行，原子可回滚）

升级启动时，`OwnerProfileService` 备份 `profiles.json.bak-pre-0047`，对所有缺 `workspaceHome` 的老 Bot 执行一次性确定性迁移，并写入 `migrationReport` 供 UI 展示一次性可关闭提示横幅：

1. **老 Bot 自动安家投票规则**（基于主进程 `locateHomes` 核实结果，renderer 不推断）：
   - **无名下交办**（含只有已归档旧摘录）→ 安家到 **`我的空间`**（`{ kind: 'personal' }`）。
   - **有交办** → 统计名下非旧摘录交办按 `workspaceHome` 分组的得分，按以下确定性优先级选唯一胜出者：
     1. 未交付活跃交办数量最多；
     2. 平票 → 全部交办数量最多；
     3. 再平票 → 最近一次 `updated` 时间戳最新；
     4. 仍平票 → 若候选中含 `我的空间` 取 `我的空间`，否则按稳定 `workspaceHome` 序列化键升序。
   - **胜出归属在已关闭项目（目录存在 `here` / `moved`）**：照常安家到该已关闭项目！迁移横幅列出“X 个 Bot 已安家到未打开的项目 Y”，点一下即可打开该项目查看。
   - **名下全部交办归属均找不到（`missing`）**：保留最先匹配到的 `workspaceHome` 并由主进程标为 `missing`，在迁移横幅与全局修复入口提供「重新定位目录」或「改归到我的空间」，绝不静默丢弃。
2. **少数派交办处置（`affair.workspaceHome !== bot.workspaceHome`）**：
   - **已交付的少数派交办**：按 ADR 0038 §7 惯例原地**只读归档**在原项目，保留历史署名，不打扰用户。
   - **未交付的少数派交办**：**不删除、不改归属、不偷偷复制 Bot**；留在原项目的「交办」中，自动暂停并标为 **`待指派（原 Bot 已安家至 <项目A>）`**，行内提供两键：①「在本项目新建同类 Bot 接手」（预选原 Bot 的 `roleRef`）；②「指派给本项目已有 Bot」。
3. **旧 `owner-desk-*` 主聊天与已改名会话（如「主管」）**：
   - 旧原生会话因工作区从 `global`/旧项目变更为 Bot 绑定项目，升级后首次发送强制新建原生会话（保留前端可见聊天记录并插入系统分割线「已绑定到项目 <X>，此前跨项目上下文不再续用」）。
   - 已手动改名的主聊天标题不再覆盖头部 Bot 身份；原 `annotation` 或自定义名保留在 `⋯ → 历史备注` 中供查看。

---

## 6. 分刀实施计划（每刀均有真实用户可验收成果）

| 刀次 | 本刀交付的用户能力 | 核心改动范围 | 真人可验收结果 |
| --- | --- | --- | --- |
| **第一刀（P0 止血 + 绑定落地）** | 1. Bot 实例绑定项目空间 + 老 Bot 自动安家 + 远程项目模型与降级态；<br>2. **彻底修掉“Bot 在当前打开项目里干活”**（主聊天直绑本项目，显式 `global` 禁回退，Codex/Claude 双后端修复）；<br>3. 顶栏去「Bot」、右栏去重复列表，项目左栏「Bot」只列本项目实例；<br>4. 右栏主聊天收敛为单层只读头部，消除「小研 + 主管 ✎ ∨」。 | `shared/owner/affair.ts`、`profile.ts`、`owner-profiles.ts`（迁移）、`local-codex-backend.ts`、`local-claude-code-backend.ts`、`agent-bridge.ts`、`ActivityBar.tsx`、`owner-desk-surface.tsx`、`owner-contacts.tsx`、`App.tsx` | 1. 打开机器人项目，左栏只见本项目 Bot，不见生信 Bot；<br>2. 切到生信项目聊小研，Codex/Claude 下只读写生信目录，切回机器人项目小研不跟过来；<br>3. 切远程项目，左栏「Bot」明确显示「暂不可用」原因；<br>4. 主聊天只有单层头、无改名铅笔，老 Bot 启动后弹出自动安家提示。 |
| **第二刀（单入口 + 看板多选右键 + 状态同源）** | 1. 落地选项 C1：点交办/找你的事只开中间 Tab、不切右栏；执行会话与原始协议降级只读，删左栏 `AffairSessions`；<br>2. 状态单一派生（修已停用 Bot 藏红点、纳入主聊天运行态），状态栏全局红点浮层可跨项目跳转；<br>3. 看板、交办列表、找你的事支持框选/多选 + 统一右键「发送到当前会话」（挂引用不自动发）。 | `owner-workbench.ts`、`owner-agent-surface.tsx`、`owner-tree.tsx`、`owner-signals.ts`、`owner-people.tsx`、`owner-affair-card.tsx`、`context-actions/*`、`docs/ops/context-action-inventory.md` | 1. 无论点看板还是找你的事，右栏始终留在唯一主聊天；<br>2. 停用有红点的 Bot 后，项目红点与状态栏总数严格一致；<br>3. 在看板拖拽框选 2 张卡片右键「发送到当前会话」，右栏 Composer 挂载 2 个引用芯片且不自动发。 |
| **第三刀（缺口 1/3/4：有界写权 + 应用内编辑 + 可拖高度）** | 1. `OwnerProfile.level` 接入 `AgentToolAuthorizationBroker`（恢复权限设置可见），解除事务执行会话写死的 `allowedTools: []`，实现交办有界可写并修正提示词；加 Bash 外路径确认门禁；<br>2. 看板原地编辑 `描述.md`（带冲突检测）+ 切换类型 `roleRef`；<br>3. 记忆/描述面板高度支持拖拽与双击复原。 | `owner-runtime.ts`、`agent-tool-authorization-broker.ts`、`research-work-core.ts`、`owner-profiles.ts`、`owner-people.tsx`、`owner.css` | 1. 授权可写子目录后，Bot 能在项目内建文件夹、写文档，范围外删除仍弹窗暂停；<br>2. 应用内改 `描述.md` 保存并切 `roleRef`，重开生效且防外部覆盖；<br>3. 记忆/描述面板可自由拖拽调高并双击复原。 |
| **第四刀（缺口 2/5 收官：统一身份注入 + 记忆 MCP + 主聊天修订交办）** | 1. 主进程 `OwnerIdentityContext` 统一向主聊天和交办注入 `roleRef` + `描述.md` + `OwnerMemory`；<br>2. 实现 `owner_memory_propose` / `owner_memory_search` MCP 工具；<br>3. 主聊天补齐查询/修订名下交办的受控工具，退役中间 Tab 过渡文字框。 | `owner-desk-context.ts` → `owner-identity-context.ts`、`owner-memory.ts`、MCP owner module、`owner-runtime.ts` | 1. 主聊天说“以后交付先列三条结论”弹规则确认卡并落盘，新交办回复即生效；<br>2. 从中间交办 Tab 点「在主聊天讨论/修订」附图片发给 Bot，交办 Tab 收到结构化修订 diff 卡。 |

---

## 7. 用户拍板结果（共 4 个）

> **2026-12-08 用户确认：“都按推荐”。** 4 题全部采纳选项 A：采纳选项 C1；其他项目卡住只在底部状态栏汇总；主聊天在本项目可写、交办执行会话只写约定子目录；描述.md/记忆.md 留在“我的空间/Owner/<folder>/”。效果图待用户过目后进入第一刀。

1. **选项 C1（右栏永驻主聊天，交办交互全在中间 Tab）是否拍板采纳？**
   - **选项 A（推荐）**：采纳选项 C1——右栏永远是 Bot 主聊天（完整多模态输入框），交办只在中间 Tab 做约定/拍板/只读过程，复杂修订点「在主聊天中讨论（挂载引用）」。顺带省掉重写事务多模态输入框（缺口 2）。
   - **选项 B**：仍保留右栏切进「交办专属对话」，并单独投入工期把事务输入框升级成支持贴图/`@`/停止的 `kind: 'affair'`。
2. **后台其他项目有卡住交办时，除了底部状态栏，顶栏项目条标签要不要挂一颗极小红点？**
   - **选项 A（推荐）**：只保留**底部状态栏「卡住等处理：N」**（点击弹按项目分组浮层，点选自动切项目），顶栏项目标签保持安静（沿用 ADR 0042 不挂项目标签红点的清爽风格）。
   - **选项 B**：同时在顶栏有卡住交办的后台项目标签右上角挂一颗 5px 小红点（不显示数字），不用低头看状态栏就能发现哪个项目卡住了。
3. **写文件能力在“主聊天”与“交办”之间的默认边界？**
   - **选项 A（推荐）**：双轨清晰——**主聊天**可直接在本项目根目录按 `Studio 权限模式 ∩ Bot level` 交互式建目录、写文件；**交办执行会话**仍需在约定里显式声明可写子目录（避免无人值守长事务写花整个仓库）。
   - **选项 B**：主聊天也默认只读，所有项目文件写入必须走交办约定确认（更保守，但用户日常让 Bot 建文件夹/改文档会有摩擦）。
4. **“我的空间/Owner/<folder>/” 下的 `描述.md` 和 `记忆.md` 是否继续留在「我的空间」，不搬进用户项目目录？**
   - **选项 A（推荐）**：继续留在 `我的空间/Owner/<folder>/`（档案在 `userData/owners/`），不污染用户项目 Git 仓库；Bot 绑定项目只是把工作目录（`cwd` / `trustedWorkspace`）绑定到项目根目录。
   - **选项 B**：把实例 `描述.md` 放进项目内 `.cclink/bots/`（可随项目 Git 共享，但会侵入用户代码仓库、且改名/删除项目易连带丢档案）。

---

## 8. 真人可执行验收步骤（实现交付后）

> 按 `AGENTS.md` 产品交付纪律：仅当以下真实 Electron 窗口动作全部通过，才可宣称本轮闭环完成。

1. **项目隔离与 P0 串台消除（Codex + Claude 双后端）**：
   - 打开「桌面机器人项目」，确认顶栏无「Bot」按钮、右栏无第二套 Bot 列表；左栏「Bot」只显示绑定机器人项目的 Bot，不显示生信 Bot「小研」。
   - 打开「舵机调研员」主聊天，确认单层头部无「✎ ∨」改名入口；让其列出当前目录，确认列出的是「桌面机器人项目」根目录；切到「甲状腺生信」项目后，右栏随项目切换，绝不出现舵机调研员在生信项目里干活。
   - 验证在普通项目里输入含项目外绝对路径的 Bash 命令时，触发强制人工确认而非静默放行。
2. **远程项目显式降级**：
   - 切换到任意远程项目（CCLink 或 CodexHost），点左栏「Bot」，确认界面明确展示「远程项目暂不支持运行本地 Bot」原因卡片且禁用新建，不是隐藏入口，也不影响远程普通会话与文件浏览。
3. **老 Bot 自动安家与少数派交办迁移**：
   - 用含老 Bot（分别覆盖：多项目交办、平票交办、已关闭项目交办、无交办、缺失目录交办）的隔离 `userData` 启动 Studio，核对一次性迁移横幅、各 Bot 归位项目准确无误；少数派未交付交办留在原项目并显示「待指派（迁移）」，点「新建同类 Bot 接手」可沿用原 `roleRef` 创建新实例并继续推进。
4. **单入口（选项 C1）与状态同源**：
   - 在 Bot 主聊天点击「找你的事」或在看板点击卡片，确认中间打开交办 Tab，**右栏始终留在主聊天不切换**；在中间 Tab 可查看只读执行过程，且左栏「交办」不再展开子会话。
   - 停用一个名下有卡住交办的 Bot，核对左栏「Bot」红点、左栏「交办」红点、Bot 列表红点与底部状态栏全局红点严格一致；主聊天流式回复时，列表/看板/头部同步显示「忙碌中」。
5. **看板框选多选 + 右键「发送到当前会话」**：
   - 在看板空白间隙拖拽框选 2 张卡片，右键弹统一菜单点「发送到当前会话」，确认右栏当前会话（分别测项目普通会话与 Bot 主聊天）挂载 2 个交办引用芯片、聚焦输入框、**不自动发送**；在左栏交办列表与「找你的事」重复验证一致。
6. **缺口 1/3/4/5 闭环（第三、四刀）**：
   - 看板原地编辑 `描述.md` 保存并切换 `roleRef`，拖拽调整「记忆/描述」面板高度并双击复原；在主聊天说“以后都先给三条结论”弹出规则确认卡并落盘，新建交办回复体现类型、`描述.md` 与该规则；在交办约定授权可写子目录后，Bot 真实在磁盘建文件夹写文档。

---

## 附：Claude 核对意见（v2，2026-12-08）

**结论**：v2 符合用户 12-08 拍板的方向：类型和实例分开、一个 Bot 实例只绑一个项目空间、远程项目先在契约里能表达、老 Bot 按交办归属自动安家、交办归属必须等于 Bot 所在项目。缺口 1～6 的处置表也分清了"绑定后顺带解决"和"仍要单独做"两类。效果图在浏览器里打开没有报错。

**实施时要改的 4 处**：

1. **远程项目不要再造一份契约。** v2 给 `WorkspaceHome` 加的 remote 字段，和 `src/shared/workspace-ref.ts` 里的 `RemoteWorkspaceRef` 一模一样。实施时直接复用它和 `anyRemoteWorkspaceRefSchema`（`src/shared/ipc/workspace-ref-schema.ts`）。AGENTS.md 规定 `RemoteWorkspaceRef` 归 Studio 基础层所有，不能出现第二份契约。
2. **第一刀太大，建议拆成两次提交，验收合在一起做。**
   - 1a 止血：`OwnerProfile` 加上所在项目；老 Bot 自动安家（主进程判定）；`owner-desk-*` 直接绑定 Bot 所在项目；显式标成 global 的会话不再回退到当前项目。Codex 和 Claude 两个后端都要改。
   - 1b 入口：左栏只留一份 Bot 列表，右栏头部只留一层。
3. **和其他会话撞文件。** 另一个会话正在改 `App.tsx`、`local-session-sidebar.tsx`、`agent-workspace.tsx`，在做 project-sessions-dock，和第 1b 刀、第二刀碰的是同一批文件。要等那边提交以后再动，或者先跟那边确认分工。
4. **"Studio 权限模式 ∩ Bot level"不能悄悄放宽权限。** `level` 默认是 `'full'`，界面上又看不到。第一刀接上主聊天以后，主聊天的写权限只能等于普通项目会话，不能因为 Bot 是 full 就比普通会话多。真正把 level 接进权限判定，留到第三刀做。

---

## 后续清单（2026-12-09 合入 main 时仍未处理，非阻断）

agy 在隔离 Electron 环境中验收完 ADR 0048 后，以下问题仍然存在，均为非阻断项：

- **待真人验收**：
  - 真实 Claude 与 Codex 云端后端下，"列出当前目录"只看到 Bot 所在项目的文件；
  - Windows 与 Linux 实机上，沙箱不可用时会退回逐次确认，这一点目前只有模拟测试覆盖；
  - CCLink 远程项目下 Bot 面板显示"暂不支持"，需要登录且在线的 Agent 才能验证。
- **P2**：
  - 待采纳的修订提议（deskRevision）还没有接入待办红点；
  - 同一轮里并行提交两次 `propose_revision`，第二次暂停会覆盖第一条提议，需要去重或报错；
  - 线 E 的沙箱还可以加固纵深，见 agy 第三轮清单 P2-4。
- **P3**：
  - `owner-codex-command` 非零退出且 stderr 为空时，可以退回截取 stdout；
  - `cwd` 的父目录不可写时，沙箱验证会保守地降级为逐次确认；
  - nvm、pyenv 这类多文件运行时在 macOS 单层沙箱下的兼容性尚未验证；
  - 一键新建 Bot 默认级别为"完全访问"，这是 ADR 0041 的原定设计，界面上已注明需要系统沙箱。
