> 已退役 · 本稿中的旧任务流程仅作历史参考，现行文件能力见 ADR 0110。

# 统一无状态督导 Bot 内核与项目级 Bot（V1）分阶段开发计划

> 状态：用户已确认项目级 Bot V1 原型与 ADR 0096（`accepted`），进入 V1 分阶段实施（2026-12-27）
> 架构依据：[ADR 0096](../../decisions/0096-global-bot-fixed-workspace.md) · [ADR 0097](../../decisions/0097-project-affairs.md) · [ADR 0057](../../decisions/0057-conversations-stored-one-file-each.md) · [架构宪法](../../architecture.md#架构宪法)
> 核心原则：单一 `BotSupervisorRuntime` 内核同时承载 `scope: 'project' | 'host'`；V1 先交付项目级督导 Bot 完整闭环，顶栏收敛为单一全局主机 Bot 独立入口位（V2 点亮）；Bot 自身不改业务代码、不维护长聊天上下文，靠 `.bot.md` 事务账本 + 0 Token 事件监控 + 拐点单次无状态唤醒调度托管会话与项目交办。

---

## 一、用户可执行的端到端验收动作（V1 完成判定红线）

每一阶段必须在真实运行的 Studio 应用中由真人完成对应操作并核验通过；单元测试或离线替身 smoke 通过仅计入工程准备度，不替代以下产品闭环验收。

1. **单项目按需启用、默认静默与安全防呆**：
   - 打开任意未启用项目 Bot 的本地项目 A，核对项目根目录下不存在 `Bot/` 文件夹，进程无额外 watcher 或后台模型调用，项目内的普通右栏会话与「交办」（ADR 0097）正常独立运行。
   - 点击项目左栏「项目 Bot」入口并点击「开启本项目 Bot」（单项目仅此唯一实例，无新建多个虚拟员工或改派入口）：核对 `<项目 A>/Bot/` 下生成 `SOUL.md`、`记忆/工作规则.md`、`记忆/经验卡/`、`记忆/复盘日志/` 与 `督导事务/`；点击界面「排除出 Git 提交」提示，核对 `Bot/` 已写入 `<项目 A>/.git/info/exclude`（不污染团队共享 `.gitignore`）。
   - 用外部编辑器在 `<项目 A>/Bot/SOUL.md` 或 `.bot.md` 中故意粘贴伪造密钥（如 `sk-ant-api03-xxx`）或非法 YAML 字段：核对主进程拒绝加载该增量、不反向覆盖磁盘文件，并在督导台顶部诊断条精确提示文件名、行号与拦截原因。
2. **复合开发事务无状态拆步派发、0 Token 事件监控、失败自愈与 2 次硬熔断**：
   - 在项目 Bot 三栏督导台新建一件复合事务（例如：_“1. 先派只读会话排查模块 X 的旧调用点并列出清单；2. 在隔离 worktree 修改代码并通过 `pnpm typecheck` 与专项单测；3. 汇总变更说明”_），配置 `verify_commands` 并点击「开始督导」。
   - 核对项目 Bot 自身不调用任何文件写入工具改业务源码，而是经过 1 次无状态规划轮次将步骤写入 `<项目 A>/Bot/督导事务/<标题>.bot.md`，并自动通过 `AgentBridge` 启动 `managedBy: 'bot'` 的托管工作会话 S1。
   - 在 S1 与 S2 运行期间打开「模型用量 / 运行诊断」，核对 **Bot 督导决策会话在子会话运行期间调用次数为 0（0 Token 轮询）**；仅当子会话结束时唤醒 1 次干净无状态决策轮次。
   - 构造 S2 首次单测失败（退出码非 0）：核对主进程采集真实退出码与错误尾部摘要，唤醒 1 次决策轮次通过 `steer_retry` 向该托管会话发送纠偏指令修通测试；另构造连续 2 轮测试仍失败或无任何文件哈希变化，核对主进程不调用第 3 次续派，直接强制 `circuit_broken` 熔断停在 `blocked`（「待你处理」）并点亮项目 Bot 状态角标。
3. **绝对不碰用户手动会话与“人进则退”一键接管**：
   - 在项目 Bot 后台推进托管会话的同时，用户在项目右栏普通对话面板手动新建并连续发送多条普通会话消息（`managedBy: 'user'`）：核对两个会话互不抢焦点、互不串上下文，项目 Bot 的控制菜单与调度器无法对用户手动会话执行续发或中止。
   - 回到项目 Bot 督导台，在右栏选中正在运行或待重试的托管会话，点击「跳入接管」并在输入框亲自发送一条人工指导消息：核对督导事务状态立即原子切换为 `paused_by_user`（「你已接管，自动续派已暂停」），Bot 绝不插嘴抢发下一条指令；待人工会话跑完后点击「交回 Bot 督导」，核对 Bot 读取接管后的最新现场继续推进剩余步骤。
4. **联动 ADR 0097「项目交办」与 `git worktree` Diff 审阅合入**：
   - 在同一件督导事务中包含一个 `kind=affair` 步骤（如基于固定证据目录做兼容核对报告）和一个 `mode=worktree` 的原生托管会话改代码步骤：
     - `kind=affair` 步骤自动在 `<项目 A>/交办/` 下创建并驱动标准 ADR 0097 项目交办，左栏「交办」清单与督导台状态实时同源；
     - `mode=worktree` 步骤在临时 worktree 分支中完成多文件修改（含新建测试文件）并跑绿 `verify_commands` 后，核对项目 A 原工作树与 Git 暂存区保持原样未动；督导台中栏进入 `waiting_review` 展示完整文件级 Diff 与门禁退出码，用户审阅后点击「确认合入」，改动经 `git apply --check` 安全应用回项目 A 工作区（若主工作区目标文件已被外部改出冲突则拒绝覆盖并提示）。
5. **重启对账零重复派工与顶栏单一全局入口收敛**：
   - 在某步骤已完成、下一步正在运行（或处于 `waiting_review`）时直接退出并重启 Studio：核对已完成步骤保持 `[x]` 不重跑，重启前在途的步骤对账标为「上次运行中断，待你确认继续」且**绝不自动静默重派**。
   - 核对顶栏右侧原有的「Bot 列表 / Bot 面板 / 新建 Bot」三按钮组已移除，收敛为 **1 个简洁的全局 `Bot` 按钮**（V1 点击展示清爽的「主机级全局 Bot（即将推出 · 当前可在本地项目左栏使用项目 Bot）」引导态或切回工作台，不触发未实现空操作，且与顶栏「微信」「设置」互不干扰）。

---

## 二、架构边界与八项前置约束核对

| 维度           | 架构约束与精确设计落点                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| :------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **能力边界**   | `BotSupervisorRuntime` 是唯一的无状态督导调度内核，以 `scope: 'project' \| 'host'` 承载两级 Bot；V1 开放 `scope: 'project'`（每本地项目最多 1 个），V2 在同一内核上开放 `scope: 'host'`（第 6 固定空间 `~/CCLink Studio/Bot` + 跨主机 `studio-bot/1`）。**不碰顶栏「微信」**（`src/main/wechat/`），**不碰 SSH「主机」**（`src/main/hosts/`），**不重写 ADR 0097「项目交办」门禁引擎**。                                                                                                                                                                                                                                                                         |
| **失败降级**   | 1) 未开启项目 Bot 时零目录创建、零监听；2) `.bot.md` 被外部改坏语法或身份冲突时，仅该件督导事务降级为只读并报错行号，不覆盖用户文件、不影响其他事务与本地工作台；3) `git worktree` 创建失败（如非 Git 仓库或缺少提交）时，拒绝伪造隔离，明确提示需先初始化提交或由用户显式切换为单并发原地写锁模式；4) 主工作区缺少 `node_modules` 导致 worktree 门禁脚本无法运行时，如实返回退出码并转 `blocked`，绝不静默联网执行 `pnpm install`。                                                                                                                                                                                                                             |
| **状态所有者** | • **督导事务定义与步骤账本**：`<botRoot>/督导事务/*.bot.md`，由主进程 `BotSupervisorStore` 经 `FileService` 唯一原子写入；<br>• **本机启用态、托管会话安全归属（`managedBy: 'bot'`）、接管代次（`generation`）与 worktree 登记**：`{userData}/bot/projects/<projectKey>/state.json`（由 `BotProjectStateStore` 唯一拥有，渲染层投影字段不作为安全真值）；<br>• **原生会话与 Run 状态**：继续由 `WorkspaceStateService`（ADR 0057）与 `AgentBridge` / `AgentRuntimeStateStore` 唯一拥有；<br>• **关联项目交办事实**：继续由 `WorkTaskService` + 单例 `ProjectAffairHarness`（ADR 0097）唯一拥有。                                                                 |
| **生命周期**   | 在 `src/main/runtime/core-services.ts` 中随 `WorkTaskService` 与 `AgentBridge` 对称启动与销毁：启动时仅挂载轻量事件回调，项目首次打开且检测到 `{userData}/bot/projects/<projectKey>/state.json` 中 `enabled === true` 时才对该项目的在途 `.bot.md` 执行一次崩溃中断对账；应用退出时取消在途无状态决策轮次、刷盘租约快照并清理已终态的临时 worktree。                                                                                                                                                                                                                                                                                                             |
| **权限面**     | 1) `{userData}/bot/` 留在 `FileService` `machineBrowse.protectedRoots` 内，严守 `NO_SYSTEM_KEYCHAIN`；2) 手改 `<项目>/Bot/` 下 Markdown 受 `cclink-studio-path-policy.ts` 密钥特征扫描（`SECRET_DETECTED_IN_DECLARATIVE_FILE`）与扩权守卫（`PRIVILEGE_ESCALATION_BLOCKED`）约束；3) **托管工作会话（`bot-worker-*`）100% 走宿主 `PermissionManager` 与 `AgentToolAuthorizationBroker` 同一套权限逻辑**（完全访问 / 自动 / 严格 / 切档下一轮），禁止按 Codex / 两种 Claude / OpenCode / agy 后端身份私设白名单；4) **无状态决策轮次（`bot-decide-*`）** 固定为 `allowedTools: [], disableBuiltinTools: true` 纯文本结构化决策，物理剥夺直接改文件或跑命令的可能。 |
| **人工确认点** | 1) 首次在某本地项目开启项目 Bot；2) 托管工作会话在「自动 / 严格」档触发宿主高敏工具审批时，原样向用户弹出审批卡（Bot 不代批）；3) 同一步连续 2 次无进展熔断后人工拍板（重试 / 改账本 / 放弃）；4) `mode: 'worktree'` 代码修改通过全部门禁后，必须由用户审阅 Diff 并点击「确认合入」才写入原工作区；5) 外部修改了 `.bot.md` 中的 `verify_commands` 或写范围时，须本机本人点击确认后才继续派工。                                                                                                                                                                                                                                                                   |
| **诊断方式**   | 主进程提供脱敏的 `BotSupervisorDiagnosticsSnapshot`（记录 `scope`、已启用项目键、活跃事务 ID、最近 20 次拐点唤醒的触发事件源、耗时、结构化决策类型、门禁退出码、熔断原因与 worktree 路径状态，不含秘密正文），接入统一诊断面板与督导台右栏检查器。                                                                                                                                                                                                                                                                                                                                                                                                               |
| **验证方式**   | Vitest 单元测试（账本解析往返、0 Token 休眠断言、5 种决策 Zod 校验、2 次熔断、`managedBy` 隔离与人进则退竞态、worktree 准备与安全合入、密钥/扩权拦截、5 后端统一权限矩阵）+ 真实 Electron 隔离 smoke（`scripts/bot-supervisor-project-smoke.mjs`）+ 真人端到端 5 项红线验收。                                                                                                                                                                                                                                                                                                                                                                                    |

---

## 三、目录契约、会话归属模型与核心模块清单

### 3.1 `<项目>/Bot/` 与 `{userData}/bot/` 物理分离布局

```text
<项目根>/Bot/                              # 仅在该项目开启项目 Bot 时按需创建（与 host 级 ~/CCLink Studio/Bot 同构）
├── SOUL.md                                # 本项目督导原则、代码品味与禁区（<= 800 tokens 常驻注入决策轮次）
├── 记忆/
│   ├── 工作规则.md                        # 本人确认过的项目硬规矩（<= 1K tokens 常驻注入）
│   ├── 经验卡/                            # <模块名>.md，顶部 YAML tags，单次最多按需挂载 2 张
│   └── 复盘日志/                          # YYYY-MM.md，事务完结/熔断时只追加 3 行摘要
└── 督导事务/
    └── <标题>.bot.md                      # 督导事务唯一事实账本（YAML 头 + 目标 + bot:steps + bot:log）

{userData}/bot/                            # 0700/0600 机密与本机控制账本（留在 protectedRoots，Agent 不可访问）
├── projects/
│   └── <sha256(projectId)>/
│       ├── state.json                     # { enabled, projectId, rootPath, directoryIdentity, confirmedTaskDigests }
│       └── sessions.json                  # conversationId -> { managedBy: 'bot', taskId, stepId, mode, worktreePath, generation }
└── host/                                  # [V2 预留] 全局主机 Bot 开关、跨项目授权白名单、Ed25519 私钥与 peers.json
```

> **Worktree 隔离根路径说明**：`{userData}` 位于 `FileService` 的 `protectedRoots` 内，托管工作会话不能把 `cwd` 设在 `protectedRoots` 内部。因此托管工作会话的隔离 `git worktree` 统一创建在用户缓存下的专用非机密目录 **`~/Library/Caches/cclink-studio/bot-worktrees/<projectKey>/<stepKey>/`**（跨平台按独立 `bot-worktrees` 缓存根解析，**既不在 `{userData}` 内，也不在 `<项目>` 目录内**），既不触发 `protectedRoots` 拦截，也不污染原项目文件树与 watcher；元数据映射登记在 `{userData}/bot/projects/<projectKey>/sessions.json`。

### 3.2 会话归属与 ADR 0057 无损兼容方案

1. **主进程安全真值（防伪造）**：
   - `BotProjectStateStore`（`sessions.json`）唯一决定某个 `conversationId` 是否属于 `managedBy: 'bot'`。托管工作会话 ID 统一采用前缀 `bot-worker-<uuid>`，无状态内部决策轮次采用临时 ID `bot-decide-<uuid>`（决策轮次不写入渲染层会话列表）。
2. **渲染层展示投影（100% 兼容 ADR 0057）**：
   - `src/renderer/src/features/agent-conversations/conversation-state.ts` 的 `AgentConversationState` 与 `src/shared/ipc/agent.ts` 的 `AgentExternalRunEvent` 新增可选字段：
     ```ts
     managedBy?: 'user' | 'bot'
     supervisorRef?: { scope: 'project' | 'host'; taskId: string; stepId: string }
     ```
   - 历史已保存的分片文件（`<项目>/.cclink-studio/state/<owner>.conversations/<hash>.json`）无此字段时默认按 `'user'` 解析，零迁移成本、不改变 ADR 0057 分批保存契约；普通项目会话列表默认将 `managedBy === 'bot'` 折叠归组或提供筛选，避免后台子会话刷屏淹没用户自己的手动对话。
3. **`AgentBridge` 接入与“人进则退”原子锁**：
   - 修改 `src/main/agent/agent-bridge.ts`：
     - `startStudioRun` 的 `origin` 扩展为 `'owner' | 'bot-supervisor'`；
     - **统一后端与权限对齐**：更新 `ordinaryAgentChat` / `usesOrdinaryLocalTools` 及运行时守卫——凡主进程核实为 `bot-worker-*` 的本地托管工作会话，与普通本地项目会话适用完全一致的内置/MCP 工具集、算力位支持（本机 Codex、内置 Claude、本机 Claude、OpenCode、agy）及宿主统一权限策略；仅 `bot-decide-*` 决策轮次锁定 `disableBuiltinTools: true, allowedTools: []`；
     - **用户手动发消息自动让权**：当 `sendMessage` 收到来自渲染层用户的交互式发送（`context?.interactiveLocalMessage === true`）且目标 `conversationId` 命中 `BotSupervisorRuntime.isBotManagedSession(conversationId)` 时，在 `beginRun` 之前同步调用 `botSupervisor.pauseOnUserTakeover(conversationId)`，**原子将对应督导事务置为 `paused_by_user` 并递增 `generation`**，任何在途的督导续派决策因 `generation` 失配自动丢弃，随后正常放行用户的消息。

### 3.3 ADR 0097 `ProjectAffairHarness` 单一所有者共享重构

- **现状核查**：当前 `ProjectAffairHarness` 在 `src/main/work-task/work-task-ipc.ts:79` 的闭包内直接 `new ProjectAffairHarness(...)`，其内存 `jobs` Map 持有正在推进的交办状态。
- **防双所有者重构**：在 `src/main/runtime/core-services.ts` 中构造**全局唯一**的 `ProjectAffairHarness` 实例，同时注入 `registerWorkTaskIpc` 与 `BotAffairBridge`。这样无论是用户在「交办」界面点击推进，还是项目 Bot 通过 `dispatch_affair` 创建/启动交办，100% 走同一个 `ProjectAffairHarness` 队列与 `workTaskIpcEvents.changed` 通知，绝不产生两份内存 `jobs` 状态。

### 3.4 新建与修改的精确模块清单

| 层级         | 文件路径                                                                                                       | 操作      | 核心职责                                                                                                                                                                                                        |
| :----------- | :------------------------------------------------------------------------------------------------------------- | :-------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shared**   | `src/shared/bot-supervisor/bot-supervision-file.ts`                                                            | 新增      | `.bot.md` YAML frontmatter + `<!-- bot:steps -->` + `<!-- bot:log -->` 解析、行级无损序列化、状态流转表                                                                                                         |
| **Shared**   | `src/shared/bot-supervisor/bot-supervisor-decision.ts`                                                         | 新增      | 5 种拐点结构化决策（`dispatch_session` / `dispatch_affair` / `steer_retry` / `advance_or_complete` / `escalate_to_user`）Zod Schema                                                                             |
| **Shared**   | `src/shared/bot-supervisor/bot-supervisor-types.ts`                                                            | 新增      | `BotScope`（`'project' \| 'host'`）、事务快照 DTO、托管会话投影、Diff 审阅与诊断快照类型                                                                                                                        |
| **Shared**   | `src/shared/ipc/bot-supervisor.ts` & `bot-supervisor-contract.ts`                                              | 新增      | `botSupervisorIpc` 通道定义、`bindIpcParser` 参数强校验与 `botSupervisorIpcEvents` 事件 schema                                                                                                                  |
| **Shared**   | `src/shared/ipc/agent.ts` & `agent-schema.ts`                                                                  | 修改      | `AgentExternalRunEvent` 扩展 `origin: 'owner' \| 'bot-supervisor'` 与可选 `supervisorRef`                                                                                                                       |
| **Main**     | `src/main/bot-supervisor/bot-project-store.ts`                                                                 | 新增      | `{userData}/bot/projects/<projectKey>/` 原子读写、项目 `directoryIdentity` 校验、`confirmedTaskDigests` 防外部改命令静默扩权、`<项目>/Bot/` 按需物化与密钥特征扫描                                              |
| **Main**     | `src/main/bot-supervisor/bot-worktree-manager.ts`                                                              | 新增      | Detached `git worktree` 创建、主工作区已有 `node_modules` 安全只读符号链接/环境透传、`verify_commands` 退出码采集（复用命令沙箱/超时控制）、Diff 提取与 `git apply --check` 合入、终态清理                      |
| **Main**     | `src/main/bot-supervisor/bot-decision-runner.ts`                                                               | 新增      | 拐点无状态纯文本决策轮次拼装（`SOUL` + 规则/命中经验卡 `<= 2` 张 + `.bot.md` + 终态摘要）、`allowedTools: []` 调用与 Zod 解析重试（最多 1 次格式重试，失败转 `blocked`）                                        |
| **Main**     | `src/main/bot-supervisor/bot-affair-bridge.ts`                                                                 | 新增      | 薄桥接 `WorkTaskService.affairs` 与共享单例 `ProjectAffairHarness`，支持创建交办草稿、触发推进与订阅交办终态                                                                                                    |
| **Main**     | `src/main/bot-supervisor/bot-supervisor-runtime.ts`                                                            | 新增      | 唯一督导内核（支持 `scope: 'project' \| 'host'`）：0 Token 事件路由器、单事务串行调度锁、`attempts <= 2` 硬熔断、`generation` 代次围栏、`pauseOnUserTakeover` / `resumeSupervision`、启动崩溃对账               |
| **Main**     | `src/main/bot-supervisor/bot-supervisor-ipc.ts`                                                                | 新增      | `registerTrustedIpcContract` 绑定及项目 `fileService.withAccess` 根目录围栏校验                                                                                                                                 |
| **Main**     | `src/main/ipc/ipc-event-flow-inventory.ts`                                                                     | 修改      | 登记 `botSupervisorIpcEvents` 事件流以通过 IPC 架构门禁                                                                                                                                                         |
| **Main**     | `src/main/agent/agent-bridge.ts` & `src/main/work-task/work-task-ipc.ts` & `src/main/runtime/core-services.ts` | 修改      | 接入 `bot-supervisor` 外部运行、用户接管钩子、托管会话全后端统一权限支持及单例 `ProjectAffairHarness` 注入                                                                                                      |
| **Preload**  | `src/preload/bot-supervisor-api.ts`、`index.ts`、`index.d.ts`                                                  | 新增/修改 | 暴露类型化 `window.api.botSupervisor`，对主进程推送事件执行 Zod 安全过滤                                                                                                                                        |
| **Renderer** | `src/renderer/src/features/bot-supervisor/`                                                                    | 新增      | 共用三栏督导组件（`BotSupervisorSidebar.tsx`、`BotSupervisionTaskView.tsx`、`BotManagedInspector.tsx`、`BotWorktreeDiffReview.tsx`、`BotSingleCommandBar.tsx`、`use-bot-supervisor.ts`），统一接收 `scope` 参数 |
| **Renderer** | `src/renderer/src/components/activity-bar/ActivityBar.tsx`、`Sidebar.tsx`、`App.tsx`、`stores/ui-store.ts`     | 修改      | 本地项目导航接入「项目 Bot」视图（未启用显示轻量开启引导，已启用带 `blocked/waiting_review` 角标）；顶栏替换旧 3 按钮 `BotTopbarActions` 为单一 `HostBotTopbarEntry`（V2 全局主机 Bot 独立入口位）              |

---

## 四、三阶段可独立交付切片

### 阶段 1：内核底座、`.bot.md` 账本协议与托管会话归属隔离

- **用户能力增量（工程与基础闭环）**：
  - 本地项目可按需开启唯一「项目 Bot」并物化 `<项目>/Bot/`（含一键写入 `.git/info/exclude`），手改 Markdown 写入疑似密钥或篡改未确认门禁命令即被主进程拦截报错；主进程支持创建 `managedBy: 'bot'` 托管会话，且与用户手动会话完全隔离，用户向托管会话发消息即原子触发 `paused_by_user`。
- **涉及文件**：
  - `src/shared/bot-supervisor/*`、`src/shared/ipc/bot-supervisor*.ts`、`src/shared/ipc/agent*.ts`
  - `src/main/bot-supervisor/bot-project-store.ts`
  - `src/main/agent/agent-bridge.ts`（`origin: 'bot-supervisor'`、全后端统一工具面支持、交互发送接管钩子）
  - `src/renderer/src/features/agent-conversations/conversation-state.ts`（`managedBy` / `supervisorRef` 可选投影）
- **必须通过的专项测试与门禁**：
  - `bot-supervision-file.test.ts`（YAML + `bot:steps` / `bot:log` 解析、局部更新除目标块外逐字节不变、损坏文件只读降级）；
  - `bot-project-store.test.ts`（未启用零目录断言、`SECRET_DETECTED_IN_DECLARATIVE_FILE` 密钥扫描、`verify_commands` 外部篡改需重确认拦截、`.git/info/exclude` 幂等写入）；
  - `agent-bridge-bot-managed.test.ts`（`managedBy: 'bot'` vs `'user'` 隔离、用户发消息原子暂停督导并递增 `generation`）；
  - `pnpm typecheck && pnpm lint`。

### 阶段 2：0 Token 监控循环、拐点无状态唤醒、`git worktree` 门禁与 ADR 0097 联动

- **用户能力增量（核心调度引擎闭环）**：
  - 主进程 `BotSupervisorRuntime` 完整运转：支持立项拆步、`dispatch_session`（`readonly` / `worktree` / `inplace-locked`）与 `dispatch_affair`（桥接共享单例 `ProjectAffairHarness`）；子任务运行期间 0 模型调用，终态自动执行 `verify_commands` 采集退出码并唤醒单次无状态决策轮次；支持 `steer_retry` 纠偏、连续 2 次无进展 `circuit_broken` 强制熔断、`git apply --check` 安全合入及崩溃重启对账不重派。
- **涉及文件**：
  - `src/main/bot-supervisor/bot-worktree-manager.ts`、`bot-decision-runner.ts`、`bot-affair-bridge.ts`、`bot-supervisor-runtime.ts`、`bot-supervisor-ipc.ts`
  - `src/main/work-task/work-task-ipc.ts`、`src/main/runtime/core-services.ts`、`src/main/ipc/ipc-event-flow-inventory.ts`
  - `src/preload/bot-supervisor-api.ts`、`src/preload/index.ts`、`src/preload/index.d.ts`
- **必须通过的专项测试与门禁**：
  - `bot-supervisor-runtime.test.ts`（**核心断言**：子会话运行中 `decisionRunner` 调用次数严格为 `0`；门禁失败 → `steer_retry` 自愈通过；连续 2 次失败或无哈希变化 → 第 3 次不唤醒模型直接转 `blocked`；旧 `generation` 迟到回执被丢弃；重启后在途步骤转待确认绝不自动重派）；
  - `bot-worktree-manager.test.ts`（真实临时 Git 仓库创建 detached worktree、原工作树脏文件不受影响、新建文件与修改文件 Diff 提取、目标文件在主工作区被改出冲突时 `git apply --check` 拒绝覆盖、回收清理）；
  - `bot-affair-bridge.test.ts`（派发 ADR 0097 项目交办并共用单一 `ProjectAffairHarness` 状态同步）；
  - `src/main/ipc/ipc-contract.test.ts` 与 `src/preload/event-boundary.test.ts`、`src/preload/index.test.ts`。

### 阶段 3：项目级 Bot 三栏督导工作台、顶栏收敛、统一权限回归与真机验收

- **用户能力增量（完整可见可操作的 V1 产品交付）**：
  - 用户可在任意本地项目左栏进入「项目 Bot」三栏督导台，完成开启、新建督导事务、直编 `.bot.md`、查看托管会话实时流、点击「跳入接管 / 交回 Bot」、在单次指令条下达无盖楼调度指令、审阅 worktree Diff 并一键合入；顶栏旧 3 按钮组收敛为单一全局 `Bot` 独立入口位。
- **涉及文件**：
  - `src/renderer/src/features/bot-supervisor/*`
  - `src/renderer/src/components/activity-bar/ActivityBar.tsx`、`src/renderer/src/components/sidebar/Sidebar.tsx`、`src/renderer/src/stores/ui-store.ts`、`src/renderer/src/App.tsx`
  - `scripts/bot-supervisor-project-smoke.mjs`（新增真实 Electron 隔离端到端 smoke）
- **必须通过的专项测试与门禁**：
  - 下方第六节「统一 Agent 权限回归矩阵」全部单测；
  - 组件与布局测试（`ActivityBar.test.tsx`、`ui-store.test.ts`、`BotSupervisionTaskView.test.tsx`）；
  - 真实 Electron 隔离 smoke：拟新增的项目督导脚本（完成后运行） 与既有 `node scripts/project-affair-smoke.mjs`、`node scripts/project-affair-compat-smoke.mjs`；
  - `pnpm typecheck && pnpm lint && pnpm test`。

---

## 五、明确不做的范围与旧 `src/main/owner/` 共存过渡策略

1. **V1 明确不做（防范围蔓延）**：
   - 不在 V1 启用 `~/CCLink Studio/Bot` 第 6 固定空间与 `studio-bot/1` 跨主机好友网络（留归 V2，在同一 `BotSupervisorRuntime` 上扩展 `scope: 'host'`）；
   - 不做同一项目内创建多个项目 Bot、角色花名册或项目内换绑负责人；
   - 不触碰顶栏「微信」模块（`src/main/wechat/`）与 SSH「主机」模块（`src/main/hosts/`）；
   - 不在 worktree 准备阶段自动联网运行 `pnpm install / npm install`；
   - 不在远程项目（CodexHost / CCLink Remote）上启动本地项目 Bot（远程项目打开「项目 Bot」视图时明确展示“远程项目暂不支持运行本地督导 Bot”的原因，不静默回退到其他本地项目）。
2. **与历史 `src/main/owner/` 代码的安全过渡策略**：
   - ADR 0097 P5（`src/main/work-task/legacy-affair.ts` 与 `scripts/project-affair-compat-smoke.mjs`）依赖 `src/main/owner/affair-directory.ts` 读取未迁移的历史 `.owner.json` 调研交办以执行一键迁移。因此 **V1 严禁破坏 `affair-directory.ts` 的历史只读/迁移读取路径**；
   - 仅从 `App.tsx` 与 `ActivityBar.tsx` 下线旧版多虚拟员工新建/列表顶栏 3 按钮入口（收敛为单一 `HostBotTopbarEntry` 与项目内唯一「项目 Bot」入口）；旧 `我的空间/Owner/` 档案原地保留不删，待 V2 主机级 Bot 首次开启或独立清理任务时一次性只读备份至 `旧版归档/`。

---

## 六、统一 Agent 权限回归矩阵（强制门禁）

依据 `AGENTS.md`「Agent 权限统一规则」，新增专项回归测试 `src/main/bot-supervisor/bot-supervisor-permission-matrix.test.ts`，覆盖 **5 类本地算力位后端 × 5 类授权场景**：

- **覆盖后端**：① 本机 Codex（`codex`）、② Studio 内置 Claude（`claude`）、③ 本机 Claude（`claude-local`）、④ OpenCode（`opencode`）、⑤ 本机 agy（`agy`）。
- **覆盖授权场景**：
  1. **完全访问（`full`）实际执行**：5 种后端作为 `bot-worker-*` 托管工作会话在授权项目/worktree 内列工具、直接执行读写与命令完全一致，无任何后端被私自降为只读、隐藏工具或追加额外审批；
  2. **自动档（`auto-except-destructive`）与严格档（`strict`）**：普通文件编辑按档位放行，高敏命令/越界路径统一经 `AgentToolAuthorizationBroker` 触发宿主标准审批卡，Bot 自身绝不绕过或静默代批；
  3. **运行中切档后的下一轮生效（ADR 0080）**：托管会话第 1 轮在 `full` 下运行期间切换全局档位至 `strict`，当前在途轮次维持 `full` 不中断，Bot 发起的下一轮 `steer_retry` 或下一步新托管会话严格按 `strict` 签发；
  4. **工具模块禁用（`disabledAgentToolModules`）**：用户在设置中禁用的 MCP 工具模块，在全部 5 种后端的托管工作会话中同步隐藏且调用拒绝；
  5. **越界与只读模式拒绝**：`mode: 'readonly'` 的托管排查会话（如 S1）以及工作目录外的未授权路径写入请求，在主进程工具授权层统一拒绝，不因全局 `full` 档位而泄露 `{userData}/bot/` 机密或越出 `readonly` 步骤契约；`bot-decide-*` 无状态决策轮次在任何权限档位下恒为 `allowedTools: []`。
