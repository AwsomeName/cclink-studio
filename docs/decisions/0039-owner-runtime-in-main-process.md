# ADR 0039：Owner 编排迁入主进程——OwnerRuntime、事务写租约与“先暂停”

- 状态：accepted（2026-12-03 用户审阅并按稿接受，含正文中按推荐写入的各项）
- 同组：[ADR 0038](./0038-owner-as-long-lived-responsible.md)、[ADR 0040](./0040-owner-memory.md)、[ADR 0041](./0041-owner-permissions-orca-aligned.md)
- 保留：[ADR 0027](./0027-owner-runtime-order-by-work-type.md)，按工作类型选择运行时的顺序不变。

## 问题

现有 Owner 的编排循环跑在 renderer 里。`src/renderer/src/features/owner/research-work.ts`（约 1700 行）负责派工、轮询 Run、核对、30 秒撤回窗口和恢复。主进程的 `AffairDirectoryService` 只负责事务目录落盘，`owner-store.ts` 还在用 `localStorage`。

这带来四个后果：

- 窗口不开就没人推进，定时唤起、事件唤起、手机唤起和无人值守都做不到；
- 一个 Owner 同时负责多件事务时，推进顺序和互斥没有唯一的裁决者；
- “会话改事务前先暂停 Owner”需要一把主进程能执行的写锁，renderer 给不了；
- 重启对账在 renderer 里做，和主进程的 Run 事实是两套状态机。

Codex 和 agy 的独立方案都把“先迁主进程”列为前置条件。Claude 起初建议放到第二刀，后来改为同意。

## 决策

### 1. 新增主进程模块 `OwnerRuntime`

模块位于 `src/main/owner/`，注册在运行时服务注册表中，启动、失败、停止都对称。它是**事务唯一的推进者**：

- **唤起队列** `WakeEvent` 有四种来源：
  1. 用户消息；
  2. `ScheduledTaskService` 的到点或补跑回调；
  3. 事务事件，例如运行回执、Git 提交、`WebAffairService` 状态变化；
  4. 手机 IM，暂只预留接口。agy 指出现在还没有手机反向唤起本地 Studio 的通道，所以这一项另立 ADR，不在本 ADR 范围内。
- **上下文组织**：每件事务一个协调会话，沿用现有 `owner-<事务>-main` 的命名并加上 ownerId；每个 Owner 另有一个总台会话，用来闲聊、新建和分派事务。多件事务从不共用一段上下文。执行会话按需派出。
- **会话与 Run** 一律通过 `AgentBridge` 创建、续用和取消，运行时选择沿用 ADR 0027。`OwnerRuntime` 自己不保存会话或 Run 的状态。
- **并发**：
  - 同一件事务的执行一次只跑一个；
  - 同一个 Owner 的协调回合串行；
  - 不同 Owner 之间可以并行；
  - 另设全局上限，首版为 2。
- **renderer** 只显示投影、发送受校验的 `owner:*` 命令。`research-work.ts` 的推进逻辑和 `owner-store.ts` 的 `localStorage` 持久化分批迁出、删除。

### 2. 事务写租约与绑定代次

- 每件事务有一把主进程内的写租约，记录持有方（Owner、会话或无人）和代次。只有持有方能写事务状态。
- **会话写入一件由 Owner 持有的事务**，包括事务命令入口和会话的文件写工具（由 broker 对照事务写入范围识别）时，主进程返回结构化冲突 `owner_running`，界面提示“Owner X 正在处理这件事，先暂停它？”
- **暂停的过程**：停止派新工作，等在途工具收束或精确取消，然后释放租约，事务标为“你暂停了”。恢复必须由用户明确操作。只读查看不需要租约。
- **换绑和暂停都会让代次加一。** 回执必须带上事务 id、运行 id 和代次，代次不符的旧回执只记录，不推进状态。这一点借鉴自 Orca 的 `taskId + dispatchId`。
- **无有效回执熔断**：同一步连续两次运行结束都没有可核对的回执时，停止续派，转为“需要你处理”。

### 3. 退出与重启

- Studio 退出时不留守护进程，也不注册系统定时任务。退出前写入租约和运行投影，未派出的撤回窗口直接作废。
- 重启后只做对账：结合事务日志、`AgentRuntimeStateStore` 和回执判断状态。未终态的运行一律标为“中断，待核对”，**不自动重派**。错过的定时由 `ScheduledTaskService` 按现有补跑策略处理。

### 4. 第一刀包含本迁移

按讨论推荐、经用户接受，第一刀先抽出主进程骨架，再切换长事务的推进链路，然后在这个骨架上叠加 Owner 档案和记忆（ADR 0040）。不在 renderer 循环上叠加新能力。

## 不变量

- 事务状态归事务服务，会话和 Run 归 `AgentBridge`，时钟归 `ScheduledTaskService`；`OwnerRuntime` 只拥有唤起队列、写租约和调度决策。
- 不新增第二套 IPC。命令和事件用共享 contract 与 Zod schema 统一声明。
- 本模块初始化失败只会让 Owner 不可用，不影响本地工作台的其他能力。

## 备选方案

- **继续在 renderer 里推进，第二刀再迁**：可以更早交付记忆，但“先暂停”、重启对账和定时都得做两遍，而且迁移期会存在两套状态机，不采用。
- **每个 Owner 只用一个主会话推进全部事务**：上下文会串味，换绑时也无法剥离历史，不采用。

## 风险

- 迁移 1700 行编排是回归风险最大的部分。现有的 `owner-panel-smoke`、`owner-workbench-smoke`、`owner-blocked-smoke` 必须在切换前后都通过，并且要在真实 Electron 里重跑 Ibex 调研的完整流程。
- 写工具的“属于哪件事务”靠路径判断，这不是安全边界，只用来防止误覆盖。

## 验证

1. 关闭 Owner 事务的 Tab，甚至只保留主窗口，长事务仍由主进程推进到交付。
2. 会话改一件 Owner 正在跑的事务时弹出“先暂停”；暂停完成后会话才能写入，改动带署名。
3. 换绑后，旧 Owner 迟到的回执不改变事务状态，诊断里能看到这条被拒的回执。
4. 推进过程中退出 Studio 再重启，运行标为“中断，待核对”，没有重复派工。
5. 现有三个 Owner smoke 脚本和 `pnpm verify` 都通过。

## 实施状态（2026-12-04，第一刀）

- **已落地：**
  - 推进循环（派工、回执核对、撤回窗口、恢复）抽成与运行环境无关的共享核心 `src/shared/owner/research-work-core.ts`，通过 `OwnerWorkPort` 访问外部；主进程的 `OwnerRuntime`（`src/main/owner/owner-runtime.ts`）是唯一运行它的地方。界面层的 `research-work.ts` 只发 `owner-runtime:*` 命令、订阅 `owner-runtime:state` 快照。
  - 会话由 `AgentBridge.startStudioRun` 发起，回执取自运行完成事件；会话所用的运行时记在 `userData/owners/sessions.json`；重启后优先续用 AgentBridge 已验证过的原生会话。
  - 主进程负责暂停 / 恢复；会话写入守卫在 `AgentToolAuthorizationBroker` 里先提示暂停；改派一律先暂停。
  - 真实验证：`scripts/owner-runtime-research-smoke.mjs` 在关掉事务 Tab 后，由主进程派出执行会话 A、核对 16 条引文并交付。
  - 同一个 Owner 的协调回合按 Owner 串行；同时最多推进 2 件事务（`OWNER_MAX_ACTIVE`），其余在左侧树里显示“排队中”。
  - 写入守卫放行会话修改后，事务记录里写一行“你通过会话（…）修改了 …；Owner 已暂停，恢复后按约定核对这处改动”，Owner 恢复后的决策会读到它。
- **替代做法与限制：**
  - 没有单独实现“绑定代次”。改派前必须先暂停，暂停会停掉在跑的执行，旧回执因此不会推进状态。
  - 回执只能取自本进程启动后发起的运行。重启前就在跑的执行，重启后按“未取得匹配回复”处理，转为需要你决定，不会重复派工。
  - 唤起队列目前只有用户命令；定时、事件、手机唤起在第二、三刀接入。旧的“资料摘录”事务仍由界面层处理。
  - `research-work-local.ts` 把同一核心绑到界面层环境，只供原有行为测试使用。
