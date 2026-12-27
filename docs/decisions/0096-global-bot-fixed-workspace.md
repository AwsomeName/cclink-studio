# ADR 0096：统一无状态督导 Bot 内核（项目级 Bot 先行与主机级全局 Bot 独立入口）

- 状态：accepted（2026-12-27 用户明确确认项目级 Bot V1 交互原型与本 ADR 方案；按 [V1 开发计划](../design/bot-supervisor-v1-2026-12-27/plan.md) 进入分阶段实施）
- 日期：2026-12-27
- 负责人：用户；CCLink Studio Maintainers
- 关联与拟修订范围：
  - 衔接并复用 [ADR 0097](0097-project-affairs.md)（项目交办与手动讨论，P1～P5 已落地）：项目「交办」作为单件确定性工单与门禁底座独立存在；Bot 不重写单件交办引擎，而是作为上层无状态督导者按需派发与监控托管会话及项目交办；
  - 严格遵守 `AGENTS.md`「同类产品逻辑必须共用一套实现」：项目级 Bot（`scope: 'project'`）与主机级全局 Bot（`scope: 'host'`）共用同一套主进程 `BotSupervisorRuntime`、同一套事务账本协议与同一套三栏督导 UI，主机级全局 Bot 扩展 [ADR 0024](0024-personal-company-space-bindings.md)、[ADR 0052](0052-project-registry-trust-and-instant-switch.md)、[ADR 0094](0094-settings-fixed-workspace.md) 的第 6 个固定能力空间 `'bot'`（`~/CCLink Studio/Bot`）；
  - 待本 ADR 接受并完成切换后，拟取代 [ADR 0038](0038-owner-as-long-lived-responsible.md)、[ADR 0042](0042-bot-name-and-affair-home.md)、[ADR 0048](0048-bot-instance-bound-to-project.md) 中“项目内多虚拟员工花名册（新建多个小研/小助与改派）、右栏永驻 `owner-desk` 盖楼聊天框、Bot 亲自下场充当单一定制调研执行器”的决定；
  - 外部边界声明：**顶栏「微信」**（`src/main/wechat/`）完全独立，不混入任何层级 Bot；**左栏「主机」**（`src/main/hosts/`）继续专管无 Studio 的裸机/云服务器 SSH 运维；
  - 严守 [ADR 0003](0003-plaintext-local-credentials.md)（`NO_SYSTEM_KEYCHAIN`）、[ADR 0082](0082-local-disk-browsing.md)（`userData` 列入 `protectedRoots`）、[ADR 0040](0040-owner-memory.md) 与 [ADR 0088](0088-personal-memory.md)（记忆治理与个人记忆边界），以及 [ADR 0062](0062-agent-full-access.md)、[ADR 0078](0078-automatic-local-machine-access.md)、[ADR 0080](0080-permission-next-turn.md) 的统一 Agent 权限规则。

## 用户验收目标

> **V1（项目级督导 Bot 先行闭环）**：
>
> 1. **单项目唯一、默认静默**：打开任意本地项目，未开启项目 Bot 时项目根目录不生成 `Bot/` 文件夹，后台零督导开销，项目内的普通对话与「交办」（ADR 0097）照常独立使用。在项目内入口开启本项目的「项目 Bot」（单项目最多 1 个，无多员工创建与改派），按需初始化透明可读的 `<项目>/Bot/` 目录（提供一键写入 `.git/info/exclude` 本地排除提示）。
> 2. **不自己干活、无状态拆单与 0 Token 事件监控**：在项目 Bot 三栏督导台新建一项复合开发事务（例如：_“先全仓排查模块 X 的旧调用点列清单 → 在隔离 worktree 改完代码并跑通测试 → 补齐回归单测并输出审阅摘要”_）并启动督导。项目 Bot 自身不直接修改业务源码、也不维护盖楼式长对话，而是通过一次性干净上下文写入 `<项目>/Bot/督导事务/<标题>.bot.md` 步骤账本，主动通过 `AgentBridge` 拉起带 `managedBy: 'bot'` 标记的托管工作会话（或创建 ADR 0097 项目交办）。托管会话运行期间，Bot 模型零调用（0 Token），完全由主进程事件层监听终态；子会话交卷后唤醒一次无状态 Bot 轮次结合客观门禁退出码验卷：通过则自动拉起下一步，失败则给出精准纠偏指令重派（同一步连续 2 次无进展立即熔断停在「待你处理」）。重启 Studio 后从磁盘账本精确对账恢复，绝不重复派工。
> 3. **不碰用户手动会话与“人进则退”一键接管**：用户在右栏自己新建和正在聊的普通项目会话（`managedBy: 'user'`）完全不受项目 Bot 干预（Bot 无权插嘴或中止）。当用户在督导台点击某个托管会话的「跳入接管」并亲自发送一条消息时，主进程立即将该步骤切换为「人工接管（暂停自动续派）」，防止人与 Bot 同时发指令打架；用户处理完毕点击「交回 Bot 督导」后，Bot 基于最新现场继续推进后续步骤。
>
> **V2（顶栏独立入口的主机级全局 Bot 扩展闭环）**：点击顶栏右上角保留的单一独立全局 `Bot` 按钮，直接切入 `~/CCLink Studio/Bot` 第 6 固定空间（再点原路切回原项目），底层完全复用同一套 `BotSupervisorRuntime（scope: 'host'）` 与三栏督导界面：对内向用户显式授权的多个本地项目派发督导事务或交办（产出永久留在各自原项目）、维护 `本机地图.md`；对外通过独立 `studio-bot/1` 局域网免登录协议互加好友主机，供本机任意会话调用 `bot_list_peers` / `bot_ask_peer` 在纯只读脱敏沙箱内完成跨主机取证。

## 问题

1. **旧版 Bot 角色错位（“既当陪聊窗口、又当单兵工人、还搞多虚拟员工管理”）**：
   - ADR 0038/0048 允许在单个项目内新建多个拟人 Bot 实例，并将右栏常驻聊天框（`owner-desk`）作为核心入口，导致长对话上下文不断腐烂，同时底层却只能跑硬编码的只读调研循环（`research-work-core.ts`），无法作为真正的调度监控者管理复杂的原生 Agent 工作会话。
2. **ADR 0097「项目交办」落地后，缺少上层复合编排与原生工具会话督导者**：
   - ADR 0097（P1～P5）已解决**单件确定性工单**（无工具内部会话本地调研、1～12 个已有文件的临时 worktree 替换测试、周期只读值守），但真实研发中大量跨多步联动任务（需先派完整 CLI 工具会话全仓探索/新建文件/交互排障、再分步验证或串接多张交办）仍需人工盯屏逐轮续催。
3. **项目内督导与跨项目/跨主机总管被割裂对待**：
   - 若只做全局级 Bot，单项目内的复合会话编排路径太绕；若只做项目级 Bot，跨多项目统筹与跨主机沟通（如甲机开发时读取乙机关联仓库结构）又无处承载。两者在“基于文档账本、0 Token 事件监控、拐点无状态唤醒调度”上完全同构，必须用同一套内核分两层作用域依次落地。

## 决策

### 1. 单一 `BotSupervisorRuntime` 内核与双作用域（`scope: 'project' | 'host'`）

严格执行“同类产品逻辑必须共用一套实现”，主进程在 `src/main/bot/` 下构建唯一的 **`BotSupervisorRuntime`**，渲染层共用同一套三栏督导工作台组件，仅通过 `scope` 参数区分作用域、入口与权限围栏：

| 维度                             | 项目级 Bot（`scope: 'project'`，V1 先行）                                                         | 主机级全局 Bot（`scope: 'host'`，V2 独立入口）                                                          |
| :------------------------------- | :------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------ |
| **实例上限**                     | 每个本地项目**最多 1 个**（按需启用，无多员工花名册）                                             | 每台 Studio 主机**唯一 1 个**（按需启用，默认关闭零开销）                                               |
| **入口位置**                     | **项目工作台内独立入口**（随当前激活项目切换，不占全局顶栏）                                      | **顶栏右上角单一全局 `Bot` 按钮**（直切第 6 固定空间 `~/CCLink Studio/Bot`，对称 `returnTarget` 返回）  |
| **透明文档根目录 `botRoot`**     | **`<项目>/Bot/`**（与 `<项目>/交办/` 并列，不干扰 `ProjectAffairFiles` 扫描；未启用时不创建目录） | **`~/CCLink Studio/Bot/`**（由 `WorkspaceStateService.resolveFixedSpace('bot')` 初始化）                |
| **机密与运行账本（`userData`）** | `userData/bot/projects/<projectKey>/`（启用态、项目 `projectId + dev/ino`、托管会话映射与写锁）   | `userData/bot/host/`（全局开关、已授权项目白名单、Ed25519 通信私钥与 `peers.json` 好友契约）            |
| **可调度目标边界**               | **严格锁死在当前项目内**：本项目托管会话（`managedBy: 'bot'`）与本项目 ADR 0097 交办              | `userData/bot/host/config.json` 中显式授权的本地项目（派发项目事务/交办）+ 好友主机 `studio-bot/1` 协同 |

- **同构透明目录布局**（`<botRoot>/` 下结构一致，离开 Studio 用任意编辑器均可读懂）：
  - `SOUL.md`：本级督导规则、验收偏好与红线（常驻限量注入 `<= 800 tokens`）；
  - `记忆/`：`工作规则.md`（经主人确认的硬规矩）+ `经验卡/*.md`（按模块/主题标签按需挂载 `<= 2` 张）+ `复盘日志/YYYY-MM.md`（只追加摘要）；`host` 级额外维护 `本机地图.md`；
  - `督导事务/*.bot.md`：每一件复合督导事务的唯一事实账本（纯 Markdown + YAML 头，无隐藏 `.owner.json`）；
  - `host` 级专属扩展目录：`好友主机/`、`跨机记录/`、`旧版归档/`（首次开启时将历史 `我的空间/Owner/` 多 Bot 档案一次性只读备份留底，不自动混入新规则）。
- **物理分离与防静默扩权**：`userData/bot/` 永久留在 `FileService` 的 `protectedRoots` 内并遵守 `NO_SYSTEM_KEYCHAIN`；外部或 Agent 手改 `<botRoot>/` 下的任何 Markdown 文件均经过共享密钥扫描（`SECRET_DETECTED_IN_DECLARATIVE_FILE`）与扩权拦截（`PRIVILEGE_ESCALATION_BLOCKED`），绝不能静默开启开关、更改项目物理绑定或扩大跨项目/跨主机授权。

### 2. 「不自己干活，事务驱动 + 0 Token 事件监控 + 拐点无状态唤醒」执行模型

Bot 本身**不持有任何业务文件写工具或 Bash 执行工具**，也不保留多轮聊天上下文；一切推进围绕 `督导事务/<标题>.bot.md` 运转。

#### 2.1 督导事务账本最小格式（`*.bot.md`）

```markdown
---
cclink: bot-supervision/1
id: 9b2f1c40-xxxx-xxxx-xxxx-xxxxxxxxxxxx
scope: project
status: running # draft | running | paused_by_user | blocked | waiting_review | done | dropped
verify_commands: # 可选：交卷后由主进程在目标沙箱/worktree 执行的客观门禁
  - pnpm typecheck
  - pnpm test src/foo
updated: 2026-12-27T11:30:00+08:00
---

## 目标与约束

重构模块 X 的错误码映射并补齐测试，保持对外 IPC 契约向后兼容。

## 步骤与派工账本

<!-- bot:steps -->

- [x] S1 | kind=session | mode=readonly | target=conv_a1b2 | attempts=1 | 排查全部旧调用点并输出改动清单
- [ ] S2 | kind=session | mode=worktree | target=conv_c3d4 | attempts=1 | 在独立 worktree 完成重构并通过单测
- [ ] S3 | kind=affair | mode=research | target=交办/兼容复核 | attempts=0 | 核对文档与导出符号一致性
<!-- /bot:steps -->

## 督导与验收记录

<!-- bot:log -->

- 2026-12-27 11:25 [S1 · 通过] 托管会话 conv_a1b2 完成，已产出 6 处调用点定位摘要。
- 2026-12-27 11:30 [S2 · 派发] 已创建 worktree 分支 bot/9b2f1c40-s2 并启动托管会话 conv_c3d4。
<!-- /bot:log -->
```

#### 2.2 0 Token 主进程事件监控层 vs 单次无状态决策轮次

1. **0 Token 确定性监控层（主进程代码常驻，模型零消耗）**：
   - 订阅 `AgentBridge.onRuntimeEvent`（仅过滤本 Bot 名下 `managedBy: 'bot'` 的托管会话 `runId`）与 `WorkTaskService`（本 Bot 关联的 ADR 0097 交办状态变化）；
   - **托管会话或交办正在运行期间，Bot 模型完全休眠（禁止轮询读日志消耗 Token）**；
   - 主进程代码直接处理确定性规则：进程崩溃/重启中断对账、等待人工权限确认超时标记、客观 `verify_commands` 退出码采集、**同一步骤连续 2 次失败或无新增有效改动（文件哈希/回执无变化）强制触发 `circuit_broken` 熔断转为 `blocked`（待你处理）**。
2. **拐点单次无状态决策轮次（干净读盘、结构化输出、即用即毁）**：
   - **仅在 3 类拐点唤醒 1 次**：① 用户新建/修改督导事务并点击启动（需拆解初始步骤）；② 当前活跃托管会话或关联交办到达终态（完成并附带门禁退出码结果，或首次报错退出）；③ 用户在单次指令条下达调整指令或解除阻塞恢复督导；
   - 每次唤醒均启动一个**零历史、零写文件工具**的独立内部决策轮次，输入固定拼装：`[SOUL + 命中规则/经验卡] + [本 .bot.md 全文] + [刚结束子会话的终态输出摘要与门禁退出码/Diff 统计]`；
   - 决策输出经主进程 Zod Schema 强校验，仅允许以下 5 种原子动作之一：
     - `dispatch_session`：在受控目录/独立 `git worktree` 中通过 `AgentBridge` 新建托管工作会话并发送明确派工单；
     - `dispatch_affair`：调用 `WorkTaskService` 在本项目 `交办/` 下创建或推进标准 ADR 0097 项目交办；
     - `steer_retry`：向当前步骤未达标的托管会话发送一次精准纠偏修复指令（受同一步 `attempts <= 2` 硬上限约束，超限由主进程直接熔断拒绝续派）；
     - `advance_or_complete`：标记当前步骤通过并推进下一步；全部步骤与门禁通过后转入 `waiting_review`（含代码改动时保留 worktree Diff 等主人确认合入）或 `done`；
     - `escalate_to_user`：写明阻塞原因与选项，转入 `blocked` 并点亮状态角标找主人裁决。

### 3. 托管会话控制边界（`managedBy: 'user' | 'bot'`）与 ADR 0097 交办协同

1. **会话归属硬隔离**：
   - 会话元数据新增不可由模型篡改的主进程字段 `managedBy: 'user' | 'bot'` 及可选 `supervisorRef: { scope, taskId, stepId }`；
   - **铁律**：Bot 只能续发、中止、归档 `managedBy === 'bot'` 且 `supervisorRef` 匹配本 Bot 的托管会话；用户在右栏手动创建的普通对话恒为 `managedBy: 'user'`，Bot 代码级无权向其注入消息、修改权限或调用 `abort`。
2. **人进则退（一键接管防打架）**：
   - 托管会话在督导台右栏可实时只读观看流式进展，并提供**「跳入接管」**按钮；
   - 一旦用户在任何 `managedBy: 'bot'` 的托管会话输入框中亲自发送消息（或点击接管），主进程在同一事务内原子将该督导事务状态置为 `paused_by_user`（记录接管时刻与代次），**立即作废 Bot 在途的自动续派决定**，确保人与 Bot 绝不同时向同一会话发话；
   - 用户手动聊完后点击「交回 Bot 督导」，主进程递增代次并触发一次无状态对账唤醒，读取用户接管期间的最新结果继续后续步骤。
3. **写文件并发隔离**：
   - 凡 `mode: 'worktree'` 的代码修改类托管会话，主进程自动基于当前 `HEAD` 创建独立 `git worktree` 作为该托管会话的 `cwd`（不污染用户当前正在编辑的主工作树，亦允许多个不冲突子步骤隔离推进）；待全部门禁通过后统一在督导台展示 Diff 供用户确认合入主工作区；
   - 若在非 Git 项目或显式指定原地写入，主进程执行目录写租约互斥，同一时刻最多允许 1 个原地写托管会话运行。
4. **与 ADR 0097「项目交办」的上下级分工与统一权限**：
   - **不重复造轮子**：固定材料的本地调研、1～12 文件轻量替换改码（`project-code.ts`）、固定时刻周期值守（`project-period.ts`）与六种专业视图（`.work.md`），统一走项目「交办」；全仓自由检索、新建/删改多文件、运行原生 CLI 工具链调试与跨多步动态拆单，走项目 Bot 派发的原生托管会话（支持本机 Codex、两种 Claude、OpenCode、agy，按 ADR 0027/0043/0092 选择算力位）。
   - **统一 Agent 权限规则**：托管工作会话严格复用主进程同一套权限签发逻辑（完全访问 / 自动 / 严格，ADR 0062 / 0078 / 0080），不在 Bot 模块内按 Agent 后端身份私设第二套工具白名单；在严格/自动档触发高风险人工审批时，审批卡原样透出给用户，Bot 绝不绕过宿主权限系统静默越权代批。

### 4. 两级入口与三栏督导界面分工

- **项目级 Bot（V1 焦点）**：
  - 在本地项目工作台提供独立的「项目 Bot」入口（随项目切换，远程项目如实提示本地督导暂不支持）；
  - **三栏督导视图（脱离盖楼聊天主入口）**：
    - **左栏**：当前项目的督导事务列表（运行中 / 待你处理 / 已完成）、每件事务下挂载的托管会话与关联交办子节点，以及项目级 `SOUL.md / 记忆/` 入口；
    - **中栏**：当前督导事务账本（`.bot.md`）结构化进度与原文无损直编视图，代码隔离任务完成后直接内嵌 Diff 审阅与确认合入栏；
    - **右栏**：当前选中步骤/托管会话的实时只读执行流投影、门禁退出码回执与「跳入接管」按钮；底部仅设一个**「下达单次督导指令」输入框**（提交即转化为一次无状态督导动作并记入账本，不累积长聊天历史）。
- **主机级全局 Bot（V2 独立入口）**：
  - **顶栏右上角保留单一简洁的全局 `Bot` 按钮**（撤掉旧版顶栏 3 按钮组）；
  - 点击直切 `~/CCLink Studio/Bot` 第 6 固定空间（再点原路切回原项目），直接渲染同一套三栏督导工作台，左侧扩展「已授权本机项目地图」与「好友主机网络（`studio-bot/1` 局域网免登录配对 + `bot_list_peers` / `bot_ask_peer` 纯只读脱敏跨机取证）」。

## 不变量

1. 项目级 Bot 与主机级全局 Bot 必须共用同一套 `BotSupervisorRuntime` 与督导状态机，禁止为两级维护两套调度循环代码；单项目最多 1 个项目 Bot，单主机最多 1 个全局 Bot。
2. Bot 自身不直接修改业务代码，一切执行委托给 `managedBy: 'bot'` 托管会话或 ADR 0097 项目交办；子任务运行期间 Bot 模型保持 0 Token 休眠，同一步连续 2 次无进展强制熔断转人工。
3. Bot 代码级无权续发、修改或中止任何 `managedBy: 'user'` 的用户手动会话；用户在托管会话发消息必须立即触发 `paused_by_user` 暂停自动续派。
4. 各项目交办与托管会话的交付产出永久留在所属项目目录内；未开启对应层级 Bot 时不创建空目录、不占用后台进程或网络端口。
5. `userData/bot/` 永久留在 `FileService` 的 `protectedRoots` 内并严守 `NO_SYSTEM_KEYCHAIN`；手改 Markdown 账本或记忆文件绝不能静默开启督导、扩权或绕过宿主统一 Agent 权限签发系统。
6. 顶栏「微信」（`src/main/wechat/`）、左栏 SSH「主机」（`src/main/hosts/`）与项目独立「交办」（ADR 0097）各自保持清晰职责边界，不与 Bot 状态耦合。

## 备选方案

1. **只保留全局主机级 Bot，砍掉项目级 Bot**：
   - 拒绝：单项目内的多步会话督导是最频繁、边界最干净的日常需求；若每次都要切出当前项目去全局空间授权再派回本项目，路径冗长且项目自身带不走督导事务账本。先从项目级 Bot 起步并共用同一内核，验证最快、风险最低。
2. **恢复单个项目内新建多个不同角色虚拟员工（小研、小助）的模式**：
   - 拒绝：同一项目内维护多个协调者只会重新引入“管人先于管事、改派状态撕裂、多处入口打架”的历史包袱；不同任务需要不同专长时，由唯一项目 Bot 在派发托管会话时按步骤选用不同角色预设/算力位即可。
3. **让 Bot 用一个永驻长对话上下文定时轮询子会话输出**：
   - 拒绝：后台轮询极易在短时间内烧穿用户 Token 配额，且长上下文随步骤推移迅速退化失忆；采用主进程 0 Token 事件驱动 + 拐点一次性干净读盘决策，成本可控且重启恢复完全确定。

## 风险与影响

- **原生 CLI 托管会话在独立 `git worktree` 中的依赖可用性风险**：
  - 与 ADR 0097 `project-code.ts` 的无安装只读沙箱不同，原生托管工作会话在 worktree 中运行 `pnpm test / typecheck` 可能需要访问 `node_modules`。V1 worktree 准备阶段须安全复用主工作区已有本地依赖链接（不自动联网执行 `pnpm install` 任意脚本），缺失依赖时明确报错转为 `blocked` 交用户确认。
- **旧 `src/main/owner/` 多员工代码的收口过渡**：
  - 仓库中仍存留服务旧版多 Bot 列表与 `research-work-core` 的代码（ADR 0097 P5 已提供旧调研迁往项目交办的路径）。实施 V1 时须配合清理会话将旧多 Bot 档案只读归档、下线多员工增删改派 UI，防止新旧两套 Bot 概念在同一窗口并存。

## 分期实施路线

1. **V1（项目级督导 Bot 完整闭环 + 统一 `BotSupervisorRuntime` 内核落地）**：
   - 依用户确认的 agy 原型，落地 `BotSupervisorRuntime（scope: 'project'）`、`<项目>/Bot/` 按需初始化与 `.bot.md` 事务账本解析/原子写入、`userData/bot/projects/` 状态与防扩权守卫；
   - 接通 `AgentBridge` 的 `managedBy: 'bot'` 托管会话派发、0 Token 事件监听、独立 `git worktree` 隔离、门禁命令退出码采集、拐点单次无状态决策轮次、2 次无进展熔断、「人进则退」一键接管与交回续跑，以及 `dispatch_affair` 联动 ADR 0097 项目交办；
   - 顶栏右侧收敛为单一全局 `Bot` 独立入口位（移除旧 3 按钮组），为 V2 留好干净锚点。
2. **V2（主机级全局 Bot 固定空间与局域网跨主机协同闭环）**：
   - 启用 `BotSupervisorRuntime（scope: 'host'）` 与第 6 固定空间 `~/CCLink Studio/Bot`（含 `botReturnTarget` 对称返回、历史旧 Bot 档案只读归档、`本机地图.md` 与跨已授权项目派单）；
   - 落地 `src/main/bot-network/`（`studio-bot/1` 局域网免登录 Ed25519 名片与 SRP/TLS 配对）及全会话可用的 `bot_list_peers` / `bot_ask_peer` 纯只读脱敏跨机取证（V2.1 按需扩展 `bot_handoff_peer` 与 CCLink 跨网信封路由）。

## 验证

- **工程自动化门禁**：
  - `bot-supervisor-runtime.test.ts`：覆盖 `scope: 'project' | 'host'` 同构账本读写、子会话运行期 0 模型调用断言、终态拐点无状态唤醒与 5 种 Zod 决策校验、同一步连续 2 次失败强制 `circuit_broken` 熔断、重启对账零重复派工、手改 Markdown 扩权与明文密钥拦截；
  - `bot-managed-session.test.ts`：覆盖 `managedBy: 'bot'` 与 `managedBy: 'user'` 权限隔离（拒绝操控用户手动会话）、用户在托管会话发消息原子触发 `paused_by_user` 并作废在途续派、交回后代次递增恢复、并行写 `git worktree` 隔离与 Diff 合入校验；
  - 统一授权回归与 Electron Smoke：覆盖托管会话在 Codex、两种 Claude、OpenCode、agy 及完全访问 / 自动 / 严格三档下的统一权限行为，并通过隔离真实 Electron smoke 完整验证项目级 Bot 拆单派发子会话、门禁纠偏、人工接管与重启恢复闭环（V2 追加双实例 `studio-bot/1` 跨机取证测试）。
- **真人端到端验收**：在真实运行的 Studio 中按上方「用户验收目标」逐项完成 V1 项目级 Bot 复合事务督导、0 打扰手动会话、中途跳入接管/交回、worktree Diff 合入核验；V2 再完成顶栏全局主机 Bot 跨项目调度与两台电脑跨机只读取证验收。
