# 本地会话委派 P0 + P1：分单元实施方案

- 状态：第三稿。已按独立 Codex 验收报告（B01–B12）及复核的 6 项定点意见修订，待放行后按第 1 节顺序执行。
- 依据：[ADR 0099](../../decisions/0099-local-session-delegation.md)、[架构评审与路线](./architecture-review-and-roadmap.md)、[现有验收步骤](./README.md)、根目录 `AGENTS.md`。
- 代码基线：`main` 的 `a9634aef`（2026-12-28）。行号以此为准，执行时按符号名重新定位。
- 基线测试：Codex 运行 15 个相关测试文件，362 项通过，3 项跳过（原生分支用例默认关闭），0 项失败。

**用户现在能做什么、还不能做什么**：现在能在同一项目里委派、追问、读取、等待和中断，完成后自动叫醒。还不能列出已有会话、盯防已在跑的会话、把多个任务合并成一次叫醒、让子会话在独立 worktree 里改文件、让子会话反过来找父会话，重启后也没有续接提示。本文只是方案，以上能力尚未开发。

---

## 1. 执行顺序

保留 M1–M6 编号，内部拆成 11 个独立提交单元。每个单元按固定顺序交接：

1. 全新的开发 Codex 完成开发和针对性测试，**先用 `pnpm deliver` 提交到本地 `main`**，交出提交 SHA 和测试结果。
2. 另一个全新的验收 Codex 按该 SHA 审查，用 `git show <SHA>` 核对改动，不把工作区里的未提交内容当作交付物。
3. 发现问题时只做一轮修复，用 `pnpm deliver` **单独提交**，不改写开发提交。没有问题则不产生提交。
4. 验收闭环后才开始下一个单元。一轮后仍有问题则停下汇报。

| 顺序 | 单元 | 范围                                           | 依赖                   | 完成后用户能看到什么                           |
| ---- | ---- | ---------------------------------------------- | ---------------------- | ---------------------------------------------- |
| 1    | M4   | 公共 Git worktree 服务，Bot 改用它             | 无                     | 无变化（工程准备）                             |
| 2    | M1   | 会话发现、可信来源、文字代答、授权测试基线     | 无                     | AI 能找到本项目会话，父会话能代答技术问题      |
| 3    | M2a  | 记录 v2、批量登记、条件更新、审批状态查询      | M1                     | 无变化（工程准备）                             |
| 4    | M2b  | `watch` 工具、聚合叫醒、提前提醒、基础熔断     | M2a                    | 多个任务只汇总一次；能盯防已在跑的会话         |
| 5    | M3a  | 创建树与追问拆开、在途等待图、审核依据按轮继承 | M2b                    | 互等会被明确拒绝；**仍不能**追问上级           |
| 6    | M3b  | 共享预算、扇出限制、远程与新窗口接入、开放互派 | M3a                    | A、B 可互相追问，到上限自动停下                |
| 7    | M5a  | worktree 登记、创建事务、失败恢复              | M4                     | 无变化，**不出现** `worktree` 参数（工程准备） |
| 8    | M5b  | 五种 AI 在 worktree 执行、恢复、分支、授权     | M3b、M5a               | 委派可指定独立 worktree                        |
| 9    | M5c  | 永久删除后的回收、共享绑定、界面投影持久化     | M5b                    | 删除会话后安全回收；关联条显示 worktree        |
| 10   | M6a  | 退出冻结、重启记录核对、续接的主进程保护       | M2b                    | 无变化（工程准备）                             |
| 11   | M6b  | 续接提示条、行内徽章、整体真人验收             | M5c、M6a、**原型确认** | 重启后可一键续接；列表显示 worktree 徽章       |

- M4 依赖最少，可最先执行，也可与 M1 并行。M6a 可在 M2b 之后任意时点执行。其余按表中顺序。
- **不得提前开放的入口**：
  - M3a 仍拒绝向上级和反向追问，直到 M3b 的预算与扇出限制生效。
  - M5a 不在工具参数、提示词和说明中出现 `worktree`，直到 M5b 的执行边界闭环。
  - M6a 不新增任何界面。
- **原型门槛**：用户已放行 M1–M5c 和 M6a 先行推进。M6b 的界面必须先由 agy 查看真实应用后出原型，用户明确确认后才能动手，见 14.1。
- 汇报时，M4、M2a、M5a、M6a 计入“工程准备度”，不算用户功能进度。

### 已定案的取值

| 问题                       | 定案                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `all` 提前提醒后是否继续盯 | 继续。每组最多 1 次提前提醒，不消费终态。全部终态后再汇总 1 次                                                       |
| 自动推进上限               | 每次用户发言后，同一协作链路共享 12 次。另设新建扇出上限和短窗口保护（120 秒内第 5 次触发）                          |
| 子会话能否中断父会话       | 不能。保留独立的 `assertInterruptTarget`                                                                             |
| 会话 worktree 是否复制依赖 | 不复制。Bot 保持原有只读依赖策略                                                                                     |
| 分支名                     | `delegate/<短名>`。不复用、不重置已有分支                                                                            |
| 扇出上限（本文新定，可调） | 自动轮次在每次用户发言后最多新建 8 个会话；同一链路同时运行的委派轮次最多 8 个。用户亲自发起的轮次只受“同时运行”限制 |

---

## 2. 已核实的代码事实

| #   | 事实                                                                                                                | 位置                                                                              | 影响                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| F1  | 两种 Claude 的 `AskUserQuestion` 已在**所有**轮次禁用，SDK Worker 实际传递该列表                                    | `local-claude-code-backend.ts:91,605–612,914`、`claude-sdk-worker.ts:247`         | 不改禁用范围，只补提示和回归                                 |
| F2  | Codex 的提问请求直接返回空答案                                                                                      | `local-codex-backend.ts:1130`                                                     | 委派轮次要提示用文字提问                                     |
| F3  | 工具上下文没有来源字段，来源只在 `StudioRun.origin`                                                                 | `agent-core/tools/types.ts:61–125`、`agent-bridge.ts:172–190`                     | M1 新增主进程专用的来源记录                                  |
| F4  | 会话标题和归档状态归 renderer；主进程运行记录最多 500 条                                                            | `use-agent-stream-events.ts:491–540`、`agent-runtime-state-store.ts:268–276`      | `list` 查 renderer，再由主进程核实归属                       |
| F5  | 叫醒记录按 `(child, turn)` 去重                                                                                     | `records.ts:92–108`、`wake.ts:39,69`                                              | 两个会话不能同时盯同一轮，M2a 改键                           |
| F6  | 每次 `send` 都会改写目标的父会话                                                                                    | `local.ts:178–185`、`records.ts:133–140`                                          | 创建树不可信，M3a 拆开                                       |
| F7  | `send` 不消耗叫醒次数                                                                                               | `local.ts`、`wake.ts`                                                             | 双方都关掉盯防即可无限互发，M3b 必须计数                     |
| F8  | 额度耗尽自动交接会把最后一条“用户”消息经普通发送 IPC 重发，主进程将其当作真人原话                                   | `handoff.ts:184–253`、`agent-ipc.ts:393–415`、`agent-bridge.ts:932–934`           | AI 委派可被误记为用户授权，M1 必须先修                       |
| F9  | `studio_new_session(send=true)` 与委派走同一个 `startLocalRun`                                                      | `session-open-coordinator.ts:104–174`                                             | “不是叫醒就是委派”的判断是错的                               |
| F10 | `PermissionManager.onWaiting` 只在建卡时通知，无请求 ID，无结束事件；`core-services.ts` 还丢弃了参数                | `permission.ts:62–70,176–218`、`core-services.ts:2036–2051`                       | 不能可靠判断“持续等待 30 秒”，M2a 补状态查询                 |
| F11 | `track()` 会吞掉登记失败；`mark()` 对非 `claimed` 目标不检查旧状态                                                  | `wake.ts:77–95`、`records.ts:105–114`                                             | M2a 改为批量事务和条件更新                                   |
| F12 | 500 条上限不是硬上限：全部未处理时仍继续增加                                                                        | `records.ts:92–104`                                                               | M2a 改为拒绝新增                                             |
| F13 | 真实严格档对**所有**工具要求确认，含只读工具；现有委派测试用的是自制控制器，只确认写工具                            | `permission.ts:92–114`、`session/index.test.ts:59–74`                             | 现有测试不能证明真实严格档，M1 换成真实实现                  |
| F14 | `localCaller` 要求 `rootPath === workspaceKey`                                                                      | `local.ts:20–38`                                                                  | worktree 子会话会看不到委派工具，M5b 处理                    |
| F15 | Bot 已有“项目归属与执行目录分离”的先例                                                                              | `agent-bridge.ts:803,872–875,1067`                                                | M5 沿用同一机制                                              |
| F16 | 原生分支直接取 `cwd = source.workspaceKey`，Codex 还检查 `source.cwd !== cwd`                                       | `conversation-branch.ts:55–61,107`                                                | worktree 会话的分支必然失败，M5b 必修                        |
| F17 | 精确分支只支持 Codex 和两种 Claude；OpenCode 的 ACP 进程固定使用独立空目录                                          | `conversation-branch.ts:110–126`、`opencode-acp.ts:72–78`                         | 按能力矩阵验收，不写“五种都支持”                             |
| F18 | Codex 历史恢复只接受 cwd 与项目目录完全相等的会话                                                                   | `codex-recovery-service.ts:132–151`                                               | worktree 会话需要明确边界                                    |
| F19 | 委派会话 ID 固定为 `'agent-' + requestId`，`requestId` 由主进程生成；renderer 在主进程 `prepare()` 之前已建可见草稿 | `session-open-coordinator.ts:111`、`agent-session-open.ts:115–150`                | 主进程可以在会话可见之前预留 ID 和绑定                       |
| F20 | `announce()` 在真正启动之前发出                                                                                     | `agent-bridge.ts:586–614`                                                         | 不能把它当作启动成功的信号                                   |
| F21 | `getLocalProjectId()` 会为未识别的目录写入新项目身份文件                                                            | `workspace-state-service.ts:1872–1875,4361–4375`                                  | worktree 目录必须在写入前被拒绝                              |
| F22 | 会话保存有普通和分块两条 IPC，都进入 `WorkspaceStateService.setSection`；另有回退存储路径                           | `workspace-state-ipc.ts:755–804`、`workspace-state-service.ts:2948,3014,3057`     | 清理挂在服务的提交出口，不挂 IPC                             |
| F23 | 远程委派授权只在内存 `tracked` 中，退出即清空                                                                       | `codexhost-delegation-service.ts:270–283,451–454,1031–1036`                       | 重启后 `codexhost_delegate_read` 必被拒，M6 不得承诺自动汇总 |
| F24 | `runController.send()` 忙碌时会排队                                                                                 | `conversation-run-controller.ts:264–277`                                          | 续接需要“禁止排队”的发送条件                                 |
| F25 | 停止时 AgentBridge 先于委派协调器停止                                                                               | `agent-runtime.ts:319`、`bootstrap-runtime.ts:64–72`、`service-registry.ts:87–90` | 退出时的取消事件会抹掉中断记录，M6a 先冻结                   |
| F26 | `local-session-sidebar.tsx` 对没有父子关系的会话直接返回空投影                                                      | `local-session-sidebar.tsx:254–258`                                               | 独立的 worktree 分支会话需要调整这里                         |
| F27 | `agent-panel-view.tsx`、`use-conversation-scroll.ts`、`fs-store.ts`、`fs-store.test.ts` 有其他会话未提交的改动      | `git status`                                                                      | 本方案不改这四个文件                                         |

---

## 3. 全局设计

### 3.1 状态归属

| 状态                             | 唯一所有者                                          | 说明                                   |
| -------------------------------- | --------------------------------------------------- | -------------------------------------- |
| 会话标题、内容、归档             | renderer 会话存储                                   | 主进程按需查询，不缓存                 |
| 轮次终态                         | `AgentRuntimeStateStore`                            | 不变                                   |
| 本轮来源（真人、委派、叫醒等）   | `AgentBridge`，只在内存                             | 自动交接只发生在同一进程内，不必持久化 |
| 待处理审批                       | `PermissionManager`                                 | 其他模块只查询和订阅，不复制           |
| 创建关系、被盯防的轮次、送达结果 | `DelegationRecords`（`session-delegation.json` v2） | 不存任务、回复和凭证                   |
| 协作链路、预算、熔断、在途等待   | `CollaborationGuard`、`WaitGraph`，只在内存         | 重启绝不自动启动 AI，不必持久化        |
| 会话与 worktree 的绑定           | `SessionWorktreeRegistry`，每会话一个文件           | 与委派记录分开，单个损坏只影响对应会话 |
| “此会话有绑定”的标记             | `AgentRuntimeStateStore` 的独立字段                 | 用来识别登记文件丢失，防止退回主目录   |
| worktree 的 Git 事实             | Git 自身                                            | 每次使用前核对                         |
| 远程任务授权                     | `CodexHostDelegationService`                        | 重启即失效，不从委派记录恢复           |

### 3.2 工具最终形态

| 工具                          | 参数                                                             | 风险  | 上线     |
| ----------------------------- | ---------------------------------------------------------------- | ----- | -------- |
| `studio_delegate_list`        | 无                                                               | read  | M1       |
| `studio_delegate_start`       | 现有参数，加 `watch?`；加 `worktree?`、`base?`                   | write | M2b；M5b |
| `studio_delegate_send`        | 现有参数，加 `watch?`                                            | write | M2b      |
| `studio_delegate_watch`       | `sessionIds`、`mode?: 'all' \| 'each'`（默认 `all`）、`unwatch?` | write | M2b      |
| `read` / `wait` / `interrupt` | 不变                                                             | 不变  | 已有     |

- 所有参数继续用 `z.strictObject`，项目、路径、身份字段一律拒绝。
- `read` 的参数不变。续接运行中的预期轮次由主进程内部绑定，见 13.6，不由模型传入。
- `codexhost_delegate_*` 的名称、参数和返回保持不变，共用同一套叫醒、预算和熔断。
- **拒绝原因结构化**：失败返回保留 `code: 'STUDIO_DELEGATE_FAILED'`，新增 `reason`，取自 `DelegationRefusal.reason`：`source`、`workspace`、`unavailable`、`stale`、`busy`、`depth`、`cycle`、`special-session`、`overlap`、`capacity`、`budget`、`burst`、`fanout`、`circuit`、`worktree`。非 `DelegationRefusal` 错误返回 `execution-failed`。

### 3.3 常量

集中放在 `src/main/session-delegation/collaboration.ts`。M2b 建前五个，M3b 建后两个。

```ts
/** 用户最近一次发言后，同一链路共享的自动推进次数。不等于自动 Run 的总数。 */
export const MAX_AUTO_ADVANCES = 12
/** 短窗口保护：窗口内允许 4 次，第 5 次触发熔断。 */
export const BURST_WINDOW_MS = 120_000
export const MAX_ADVANCES_PER_WINDOW = 4
/** 连续两批最终结果全部失败时熔断。 */
export const MAX_CONSECUTIVE_FAILED_BATCHES = 2
/** 同一个审批请求持续未处理超过此时长，才触发 all 组的提前提醒。 */
export const WAITING_GRACE_MS = 30_000
/** 自动轮次在每次用户发言后最多新建的会话数。 */
export const MAX_AUTO_CREATED = 8
/** 同一链路同时运行的委派轮次数。 */
export const MAX_IN_FLIGHT = 8
```

**12 次与短窗口保护不冲突，但不能同时承诺“快速连续 12 轮”**：每轮间隔足够长的返工可以做满 12 轮，120 秒内连续推进会在第 5 次停下。测试分开写，见 9.5。

### 3.4 `session-delegation.json` v2

M2a 一次定义完全部字段，后续单元不再升版本。

```ts
const watchV2 = z.strictObject({
  id: z.string().uuid(),
  parent: chat,
  origin: z.enum(['local', 'codexhost']),
  child: z.string().min(1).max(512),
  turn: z.string().min(1).max(512),
  /** delegated：发起方提交的轮次。observed：盯防已在跑的轮次。 */
  kind: z.enum(['delegated', 'observed']),
  group: z.string().uuid().optional(),
  /** 每次重新激活加 1。旧定时器和旧回调按此作废。 */
  generation: z.number().int().positive(),
  at: z.number().int().nonnegative().optional(),
  /** 仅 resuming、resume-unknown、resumed 使用：续接消息的轮次 ID。 */
  resumeRun: z.string().max(512).optional(),
  outcome: z.enum([
    'pending',
    'claimed',
    'restart',
    'resuming',
    'resume-unknown', // 以上未处理，受保护
    'read',
    'takeover',
    'unwatched',
    'disabled',
    'notified',
    'delivered',
    'failed',
    'lost',
    'resumed',
    'dismissed', // 已处理
  ]),
})
const relationV2 = z.strictObject({
  parent: chat,
  child: chat,
  turn: z.string().min(1).max(512),
  /** legacy：v1 遗留，或由追问写入，不能证明是创建关系。 */
  source: z.enum(['created', 'legacy']),
})
```

**唯一键**：`(parent, origin, child, turn)`。所有查询、消费和结算都用记录 `id` 或完整键。

**条件更新**：用 `transition(ids, from: Outcome[], to: Outcome, generation?)` 取代 `mark`。旧状态不在 `from` 内时跳过该条，返回实际更新的记录。迁移表见 7.3。

**启动时处理**：

| 文件中的状态                       | 加载后                                                                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| v2 `pending`                       | `restart`                                                                                                     |
| v2 `claimed`                       | `lost`。可能已送达，不重放、不提示，可淘汰                                                                    |
| v2 `resuming`                      | `resume-unknown`。对应运行记录明确为 `succeeded` 时才改为 `resumed`；记录存在、失败、已淘汰都不能作为结算依据 |
| v2 `resume-unknown`                | 保持不变                                                                                                      |
| v1 `pending`、`claimed`、`restart` | `lost`。旧记录没有时间，不在升级后突然弹出历史提示                                                            |

**容量**：总数硬上限 500。新增时先淘汰最旧的已处理记录。`pending`、`claimed`、`restart`、`resuming`、`resume-unknown` 不淘汰。仍放不下则返回 `capacity` 拒绝，提示先处理未完成的续接，不静默丢弃。父会话读到某条 `restart` 或 `resume-unknown` 对应轮次的终态时，该条记为 `read`，因此 M6b 上线前也能释放。父会话被永久删除时，其 `restart` 记录一并清理（M5c 接入）。

**v1 升级**：

- 先按 `version` 分派。v1 用现有 schema 严格解析，在内存中转换。启动只读不写，首次实际改动才写 v2。
- v1 的全部关系标为 `legacy`。它们继续参与 3 层检查和 `reuseSession` 候选（都是更保守或原有的行为），但**不享受“向后代追问不计费”**。

**备份**：首次写 v2 之前执行，全部成功后才允许写 v2。

1. 把原始字节写入同目录临时文件，独占创建，权限 `0600`，`fsync`。
2. 读回并比对 SHA-256。
3. 用 `link` 发布为 `session-delegation.v1.bak`。目标已存在时：内容相同则沿用；不同或不完整则保留它，另存为 `session-delegation.v1.<哈希前 8 位>.bak`。
4. 删除临时文件。

任一步失败（含磁盘满）：本次写入失败，内存与原文件不变，返回明确错误。并发首次写入由现有写队列串行。未知版本、损坏文件一律不覆盖。旧版读到 v2 会报“委派记录不可读，已暂停委派”，其他本地能力不受影响。

### 3.5 统一授权回归

现有测试用自制控制器，会得到假阳性（F13）。M1 建立公用夹具，后续单元只扩展集合。

**夹具** `src/main/mcp/modules/session/authorization-fixture.ts`（仅测试使用）：真实 `PermissionManager`、真实 broker、真实 `McpToolHost`。只替换窗口：假窗口收集 `requestConfirmation` 事件，测试用 `resolveConfirmation` 批准或拒绝。

**工具集合**：全部 `studio_delegate_*` 加 `studio_new_session`。用数组遍历，新增工具没有进入集合时测试失败。

| 场景       | 每个工具都要证明                                                                                            |
| ---------- | ----------------------------------------------------------------------------------------------------------- |
| 完全访问   | 真正执行到业务服务，零确认，零隐藏                                                                          |
| 自动       | 与现有工具同档通过，不增加专属确认                                                                          |
| 严格       | **所有工具都确认，包括 `list`、`read`、`wait`**。拒绝后零副作用；批准后只执行一次；“始终允许”按现有规则生效 |
| 切档下一轮 | 完全访问 → 严格 → 完全访问，每轮按新档位                                                                    |
| 旧令牌     | 轮次结束或切档前签发的令牌不获得新权限                                                                      |
| 禁用模块   | 列表中消失，直接调用也失败                                                                                  |
| 越界       | 其他项目、远程项目、全局、Bot、交办、专用会话、伪造路径与 ID 全部拒绝，且不返回其标题或内容                 |
| 五种 AI    | `codex`、`claude-code`、`claude-local`、`agy`、`opencode` 清单与执行一致                                    |

**副作用断言**分别检查：业务服务调用、会话是否新建、委派记录文件、Git 分支与 worktree 目录。

**禁用再启用**：`studio-session` 接入现有 `onDisabled` 生命周期（先例 `codexhost-delegate/index.ts:242`）。禁用时，该来源所有未处理盯防**永久终止**，释放等待，不发起运行。再次启用不恢复旧盯防，需要重新 `watch`。分两步落地：

- **M1**：接入 `onDisabled`，只清理内存中的盯防、计时器和等待。落盘沿用 v1 已有的 `notified`，不写新枚举，不改文件格式。
- **M2a**：v2 引入 `disabled` 后，改为持久化 `disabled`，并补重新激活规则。

**严格档确认摘要**：`watch` 显示目标数量与 ID、模式、是否取消；`start` 显示 `worktree` 分支名和 `base`。

### 3.6 可观测性

沿用 `[SessionDelegation]` 日志，增加：组 ID、记录 ID、轮次、触发原因（`final`、`early-failed`、`early-waiting`、`each`）、预算前后值、熔断原因、来源类型、worktree 回收结果。不记录任务、回复、标题、审批详情、命令正文和凭证。

### 3.7 执行者必读的工作区纪律

1. **工作区有其他会话未提交的改动。** 只改、只提交本单元清单内的文件。清单外确需改动时先停下说明原因。
2. 开工前运行 `git status --short`。清单内文件已有别人的改动则停止，不覆盖、不 `stash`、不 `checkout`。
3. 先 `pnpm deliver -- --plan -- 文件…` 核对范围，再 `pnpm deliver -- -m "说明" -- 文件…` 提交到本地 `main`。禁止 `git add -A`。
4. 禁止 fetch、pull、push、查询 CI、运行 `verify:mac`。
5. 格式只对本次文件运行 `pnpm exec prettier --check 文件…`。
6. 类型检查若因他人未提交文件失败，记录并说明，不去修别人的文件。
7. 开发和验收各自提交，按第 1 节的 SHA 交接。验收只做一轮。单项阻塞超过 60 分钟或连续失败两次，停下汇报。
8. 使用真实 Git 的测试一律在临时仓库进行，`finally` 中清理，不碰当前仓库的 worktree 列表。
9. 各单元下的测试命令互不依赖，可以并行运行。

---

## 4. M4：公共 `WorkspaceWorktreeService`

### 4.1 目标与边界

纯重构，用户无感。Bot 的目录位置、分离头指针、只读依赖、强制清理、差异、合并、离线门禁和存储格式都不变。

### 4.2 文件清单

| 文件                                                    | 改动                            |
| ------------------------------------------------------- | ------------------------------- |
| `src/main/git/workspace-worktree-service.ts`（新）      | 公共能力                        |
| `src/main/git/workspace-worktree-service.test.ts`（新） | 真实临时仓库测试                |
| `src/main/bot-supervisor/bot-worktree-manager.ts`       | 变为 Bot 策略薄层，保留全部导出 |

**必须零改动**：`bot-worktree-manager.test.ts`、`bot-supervisor-runtime.ts` 及其测试、`bot-decision-runner.ts`、`bot-project-store.ts`、`bot-supervisor-ipc.test.ts`、`core-services.ts:1734` 的构造、`scripts/fixtures/bot-supervisor.cjs`。因此要原样保留构造器签名、`BotTree`、`BotGate`、`hashText` 和 `bot-worktree-` 前缀。

### 4.3 接口

```ts
export interface WorktreeRef {
  path: string
  base: string
  branch?: string
}
export interface WorktreePolicy {
  prefix: 'bot-worktree-' | 'session-worktree-'
  parent: (root: string) => Promise<string>
  dependencies: 'readonly-copy' | 'none'
}
export interface WorktreeState {
  head: string
  branch: string | null
  /** 已跟踪文件的改动与未跟踪文件。 */
  dirty: string[]
  /** 被 Git 忽略但实际存在的文件或目录。 */
  ignored: string[]
  /** HEAD 是否已并入项目根的 HEAD。 */
  merged: boolean
  truncated: boolean
}

export class WorkspaceWorktreeService {
  constructor(policy: WorktreePolicy, userData: string)
  create(
    root: string,
    options?: { base?: string; branch?: string; signal?: AbortSignal },
  ): Promise<WorktreeRef>
  /** 路径、前缀、realpath、common dir、Git 登记；带分支的还要核对当前分支。 */
  assertTree(root: string, tree: WorktreeRef): Promise<void>
  /** 隔离 index 与对象库的差异，含秘密检测；revision 算法与现状逐字节一致。 */
  changes(root: string, tree: WorktreeRef): Promise<{ files; patch; revision }>
  /** 相对 base 的文件指纹，不返回正文。供“本轮差异”比较。 */
  snapshot(root: string, tree: WorktreeRef): Promise<Map<string, string>>
  /** 只针对主目录本身，不要求它是登记过的 worktree。 */
  fingerprintRoot(root: string): Promise<string | undefined>
  /** 只应用由 changes() 产生且 revision 一致的补丁。 */
  applyReviewed(
    root: string,
    tree: WorktreeRef,
    revision: string,
    checkCurrent: () => void,
  ): Promise<void>
  /** 在受保护的临时目录中执行回调，结束后必定清理。 */
  withScratch<T>(
    root: string,
    kind: 'index' | 'merge' | 'gate',
    run: (dir: string) => Promise<T>,
  ): Promise<T>
  inspect(root: string, tree: WorktreeRef): Promise<WorktreeState>
  /** 在仓库锁内先 inspect，再由 decide 决定，最后执行。检查与删除不分离。 */
  removeIf(
    root: string,
    tree: WorktreeRef,
    decide: (state: WorktreeState) => { directory: boolean; branch: boolean },
  ): Promise<{ state: WorktreeState; directory: boolean; branch: boolean }>
  /** 仅供 Bot 沿用原有强制清理。 */
  removeDisposable(root: string, tree: WorktreeRef): Promise<void>
}
```

- **不暴露任意 `git(args)`。** Bot 的差异、合并和指纹改用上面的受控能力；`verify`（离线门禁）和业务决策留在 Bot，只借用 `withScratch` 与 `assertTree`。
- `removeDisposable` 只接受 `bot-worktree-` 策略，会话策略调用即抛错。
- **共享锁**：模块级，键为规范化的 Git common directory（`rev-parse --path-format=absolute --git-common-dir` 后取 `realpath`）。同一仓库的主目录、Bot worktree 和会话 worktree 拿到同一把锁。覆盖创建、删除、删分支和应用补丁。锁内不得再次取锁。
- `git()` 环境保持不变：禁用 hooks、fsmonitor、子模块递归和网络协议，不读全局配置。
- `base` 用 `rev-parse --verify --end-of-options '<base>^{commit}'` 解析为完整提交号。拒绝以 `-` 开头、含控制字符或超过 200 字符的值。
- 带分支创建用 `git worktree add -b`，分支已存在即失败，不使用 `-B`。
- 创建失败按已完成步骤回退：先移除 worktree，再删除本次新建、仍指向 `base` 且**已并入项目 HEAD** 的分支。未合并则保留分支并在错误中说明分支名。

### 4.4 测试与命令

- Bot 原测试零改动通过。
- **旧登记兼容**：用现有格式的 `{ path, base }` 直接核验、取差异、合并、清理。
- **指纹一致**：同一仓库状态下，`fingerprintRoot` 与重构前固定样例的 `revision` 相同。
- **对象库独立**：`changes()` 前后主仓库对象数量不变。
- **共享锁**：Bot 与会话两个策略实例并发创建和删除，操作严格串行；从主目录和从 worktree 发起时锁键相同。
- `applyReviewed` 在 revision 变化、`checkCurrent` 抛错、主目录冲突时均不写入。
- 带分支创建、已有分支拒绝、非法 `base`、无提交仓库、目录位于项目或应用数据内时拒绝。
- `inspect` 能列出 `.env` 等被忽略文件；`assertTree` 在分支被切换后拒绝。

```bash
pnpm exec vitest run src/main/git/workspace-worktree-service.test.ts
pnpm exec vitest run src/main/bot-supervisor
pnpm exec vitest run src/main/agent/agent-bridge-bot-managed.test.ts
pnpm typecheck
```

### 4.5 验收清单

- [ ] 4.2 “零改动”文件确实没有差异，且测试全部通过
- [ ] 公共服务不引用 `bot-supervisor` 下任何文件，不暴露任意 Git 参数
- [ ] 没有第二份 `git()` 封装或目录校验
- [ ] 同一仓库只有一把锁，键为 common directory
- [ ] Bot 已登记的旧 worktree 可继续核验、合并和清理

---

## 5. M1：会话发现、可信来源与文字代答

### 5.1 目标与边界

- 新增 `studio_delegate_list`。
- 主进程准确区分每一轮由谁触发，修复自动交接把 AI 消息当成用户授权的问题（F8）。
- 委派轮次提示用文字提问，由父会话用 `send` 代答。
- 建立 3.5 的真实授权夹具。
- 不改界面。提示词不得提到尚未上线的工具。

### 5.2 文件清单

| 文件                                                                                                                       | 改动                                                                  |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `src/shared/ipc/agent-session-view.ts`、`agent-schema.ts`、`agent.ts`、`agent-contract.ts`、`src/shared/agent-protocol.ts` | 会话列表请求与响应；发送参数增加 `resendOf`                           |
| `src/preload/agent-api.ts`                                                                                                 | 对应调用                                                              |
| `src/main/ipc/agent-ipc.ts`、`agent-ipc.test.ts`、`ipc-event-flow-inventory.ts`、`src/main/runtime/core-services.ts`       | 接线；`resendOf` 只透传，不判定身份                                   |
| `src/renderer/src/bootstrap/use-agent-stream-events.ts`                                                                    | 抽出 `ordinaryLocalSession`，`localSessionView` 与列表共用            |
| `src/renderer/src/features/agent-conversations/handoff.ts`、`conversation-run-controller.ts` 及两者测试                    | 自动交接重发时带上原轮次 ID                                           |
| `src/main/agent/turn-source.ts`、`turn-source.test.ts`（新）                                                               | 来源记录与继承                                                        |
| `src/main/agent/agent-bridge.ts`、`message-context.ts`、`agent-bridge-run-lifecycle.test.ts`                               | 登记来源；按来源决定提示、记忆原话、重置                              |
| `src/main/agent-core/tools/ai-review.ts`、`ai-review.test.ts`                                                              | 不被来源方原话挤掉目标方原话                                          |
| `src/main/agent/session-open-coordinator.ts` 及测试                                                                        | `list(path)`；`startLocalRun` 要求显式传入来源                        |
| `src/main/session-delegation/local.ts`、`local.test.ts`、`records.ts`、`local-test-fixture.ts`                             | `list`；共用归属校验；只读 `parentOf`                                 |
| `src/main/workspace/workspace-state-service.ts` 及测试                                                                     | 只读方法：某些会话 ID 是否在本项目索引中                              |
| `src/main/mcp/modules/session/delegate.ts`、`index.ts`、`index.test.ts`、`authorization-fixture.ts`（新）                  | 注册工具、`reason` 字段、`onDisabled`、授权夹具                       |
| `src/main/session-delegation/wake.ts`、`wake.test.ts`                                                                      | `flush` 调用 `startLocalRun` 时显式传 `wake` 来源；禁用时清理内存盯防 |
| `src/main/agent-core/runtime/local-delegation-guidance.ts`                                                                 | 更新提示                                                              |
| `src/main/agent-core/backends/local-claude-code-backend.test.ts`、`agent-session-open.test.ts`                             | 回归                                                                  |

### 5.3 可信来源

```ts
type TurnSource =
  | { kind: 'user' }
  | { kind: 'delegation'; from: string }
  | { kind: 'wake' }
  | { kind: 'new-session'; from: string }
  | { kind: 'automation' }
```

- `AgentBridge` 在 `beginRun` 成功后按 `(conversationId, runId)` 登记来源、发送文本的 SHA-256 和本轮审核依据。只在内存保存，随运行记录淘汰，不进入工具参数或返回。
- `startLocalRun` 的调用方必须显式传来源：`delegate_start` 和 `delegate_send` 为 `delegation`，`flush` 为 `wake`，`studio_new_session(send=true)` 为 `new-session`。不再用“不是叫醒”推断。
- 普通发送 IPC 默认为 `user`，**自动交接重发除外**。

**自动交接重发**：

1. renderer 在 `resumeHandoff` 时带 `resendOf: 原失败轮次 ID`。这只是线索，不是身份声明。
2. 主进程在 `handoff()` 带 `quotaRunId` 成功后，自己记下一条“待重发”：会话、项目、原轮次、原文本哈希、原来源。哈希取主进程收到的原始发送文本，去掉首尾空白后计算，重发时用同一算法。
3. 只有**会话、项目、原轮次和文本哈希全部一致**，才继承原来源和审核依据：
   - 带 `resendOf`：四项逐一核对，且原轮次仍是该会话最近的轮次。**ID 正确但文本不同，一律拒绝发送。**
   - 没带 `resendOf`，但其余各项和文本哈希都与待重发记录一致：同样按重发处理，防止 renderer 漏报。
   - 没带 `resendOf`，且文本不同：是用户新发的消息，来源为 `user`。
4. 重发不记忆新的用户原话，不触发 `reset` 和 `takeover`。原来源为委派时，继续带委派提示。
5. 任一项不符即拒绝，不降级为 `user` 来源，提示“现场已变化，请核对后手动继续”。
6. 任一次发送后，待重发记录即作废。

**谁能触发重置和接管**：只有来源为 `user` 的新发送，以及后端已接收的真人补充。`onUserMessage` 改为按来源判断，不再依据 `reviewUserMessages` 是否非空。

**审核依据**（`AiReviews`）：

- `messages` 只保存用户在**该会话**亲自说的话，最多 3 条。`inherit` 不再写入这里。
- 新增按轮次的继承依据：委派启动时取发起方本轮的有效依据，轮次结束即删除。
- 有效依据 = 目标方最近 1 条真实原话 + 继承依据中最近 2 条，去重。来源方有三条时，目标方的原话也不会被挤掉。
- 逐级委派 A → B → C 时，C 继承的是 B **本轮**的有效依据，不会带上 B 以往其他任务的授权。
- 叫醒轮次只使用父会话自己的原话，与现状一致。

### 5.4 会话发现

```ts
interface LocalSessionListItem {
  sessionId: string
  title: string
  harness: string
  status: DelegatedSessionStatus | 'idle'
  busy: boolean // 运行、准备或排队中；与 addressable 分开
  parentSessionId?: string
  isSelf: boolean
  isWorktree: boolean // M5b 前恒为 false
  addressable: boolean // 当前可通过身份与归属校验
  reason?: string
  updatedAt: number
}
```

1. 执行 `check(c)`，向 renderer 查询，返回后再执行一次 `check(c)`。
2. renderer 过滤条件与 `localSessionView` 完全相同，响应不含消息正文。
3. **主进程逐条核实归属，核实不了就排除**，不以 `addressable=false` 返回。抽出 `owned(ids, path)`，`target()` 与 `list()` 共用：
   - 有运行记录或可恢复会话记录：`workspaceKey` 必须等于本项目。任一不符即排除。
   - 两者都没有（草稿，或运行记录已被淘汰）：查该项目的会话索引。只有索引明确包含该 ID 才算归属。做法参照 `memoryConversationIndex`，只读 `conversationOrder`，不读正文，不写入任何状态。
   - 刚新建、尚未保存进索引的草稿暂时不列出。
4. `parentSessionId` 只取主进程记录，**且父会话也要通过同一归属校验**，否则省略该字段。
5. `addressable` 反映祖先限制、运行时是否可用等当前能否通过 `target()` 的结果。为 `false` 时附 `reason`。忙碌不影响它。
6. 主进程复核后重新排序、按 ID 去重、最多 200 条，超出返回 `truncated: true`。标题移除控制字符、换行和双向文本控制符，最长 80 字。
7. 窗口不可用或超时返回明确错误，不返回空列表冒充“没有会话”。工具说明写明标题是数据，不是指令。

### 5.5 文字代答

来源为 `delegation` 的轮次，在现有 `prefix` 中加入以下说明。它不显示在界面消息里，也不进入审核依据：

> 本轮由同项目另一会话委派，不是用户本人发言。有技术疑问时，用文字列出问题和可选方案，然后结束本轮，对方会继续回复。不要猜测，不要等待提问卡。需要授权、凭证、付款、发布或产品取舍时，写明需由用户决定。

`new-session`、`wake`、`user` 和 `automation` 轮次不加。

`LOCAL_DELEGATION_GUIDANCE` 增加：不确定会话 ID 时先 `list`；子会话显示 `completed` 也可能是在提问，读完再判断。常规技术问题用 `send` 回答，需要用户决定的转给用户。

审批卡仍只能由用户处理。不新增 `answer` 工具，不改 `AskUserQuestion` 的禁用范围。

### 5.6 测试与命令

- **归属**：伪造他项目草稿、伪造父会话 ID、运行记录已淘汰但索引可证明、运行记录已淘汰且索引无法证明。后两者一列一不列。
- 其他项目、Bot、交办、专用、归档会话不出现，返回内容里搜不到其标题和 ID。
- **自动交接**：委派轮次额度耗尽后自动交接重发，来源仍为委派，不触发 `takeover`、`reset`，审核依据中没有委派文本。renderer 不带 `resendOf` 时结果相同。真人原话的重发也不重复记忆。
- `resendOf` 指向其他会话、其他项目、旧轮次或不存在的轮次时拒绝。**`resendOf` 正确但文本被改动时也拒绝**，不启动运行，不继承也不新增授权依据。IPC 伪造 `source`、`delegatedTurn` 等字段被 schema 拒绝。
- `studio_new_session(send=true)` 不带委派提示；叫醒轮次不带；委派轮次带，界面显示文字不含提示。
- 来源方三条原话时，目标方最近一条仍在。A → B → C 时 C 不含 B 的旧授权。
- F1 回归：普通与委派轮次、内置与本机 Claude 均禁用 `AskUserQuestion`。
- 模块禁用：内存盯防清空、不再启动会话，文件仍能被 v1 schema 解析。
- 3.5 全部场景。真实严格档下 `list`、`read` 也会出确认。

```bash
pnpm exec vitest run src/main/session-delegation src/main/mcp/modules/session src/main/mcp/permission.test.ts
pnpm exec vitest run src/main/agent/turn-source.test.ts src/main/agent/session-open-coordinator.test.ts src/main/agent/agent-bridge-run-lifecycle.test.ts src/main/agent/message-context.test.ts
pnpm exec vitest run src/main/agent-core/tools/ai-review.test.ts src/main/agent-core/tools/agent-tool-authorization-broker.test.ts src/main/agent-core/backends/local-claude-code-backend.test.ts
pnpm exec vitest run src/main/ipc/agent-ipc.test.ts src/main/ipc/ipc-contract.test.ts src/shared/ipc src/main/workspace/workspace-state-service.test.ts
pnpm exec vitest run src/renderer/src/features/agent-conversations/handoff.test.ts src/renderer/src/features/agent-conversations/conversation-run-controller.test.ts src/renderer/src/features/agent-conversations/agent-session-open.test.ts
pnpm typecheck
```

### 5.7 验收清单

- [ ] 核实不了归属的会话不出现在列表里，父会话字段也不泄露
- [ ] AI 写的任何文本都不会进入“用户原话”，包括自动交接重发
- [ ] 重置与接管只由真人发送或已接收的真人补充触发
- [ ] 委派提示只出现在 `delegate_start` / `delegate_send` 的轮次及其重发
- [ ] 授权测试使用真实 `PermissionManager`，集合含 `studio_new_session`
- [ ] 未改动 `CLAUDE_INTERACTIVE_TOOLS` 的适用范围

---

## 6. M2a：记录 v2、批量登记与审批状态

### 6.1 目标与边界

只做底座，现有叫醒行为不变（默认盯防、固定 5 次上限保留到 M2b）。不新增工具和参数。

### 6.2 文件清单

| 文件                                                                                         | 改动                                                        |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `src/main/session-delegation/records.ts`、`records.test.ts`（新）                            | 3.4 的全部内容，`trackBatch`、`transition`                  |
| `src/main/session-delegation/wake.ts`、`wake.test.ts`                                        | 适配新键与条件更新；不再吞登记失败；禁用持久化为 `disabled` |
| `src/main/session-delegation/local.ts`、`local.test.ts`                                      | 适配；“已提交但盯防失败”的返回                              |
| `src/main/session-delegation/delegation.ts`                                                  | 新增拒绝原因；快照增加可选 `watchError`                     |
| `src/main/mcp/permission.ts`、`permission.test.ts`                                           | 待处理请求的查询与订阅                                      |
| `src/main/runtime/core-services.ts`、`src/main/agent/session-open-coordinator.ts`            | 接线                                                        |
| `src/main/codexhost/codexhost-delegation-service.ts`、`codexhost-delegation-service.test.ts` | 适配 `track`、`cancel` 签名                                 |

### 6.3 审批状态

```ts
interface PendingPermission {
  id: string
  conversationId: string
  runId: string
  question: boolean
  since: number
}
type PermissionEvent =
  | { type: 'opened'; request: PendingPermission }
  | { type: 'closed'; request: PendingPermission
      outcome: 'approved' | 'denied' | 'timeout' | 'cancelled' | 'window-closed' }

pendingFor(conversationId: string, runId: string): PendingPermission[]
subscribePending(listener: (event: PermissionEvent) => void): () => void
```

- 所有结束路径都发 `closed`：批准、拒绝、超时、撤销（`cancelForRun`、信号中止）、发送失败、销毁。每个请求恰好一次。
- 监听器抛错不得影响审批结果。现有 `onWaiting` 参数保留，不改其他调用方。
- 不携带命令、参数或摘要。

### 6.4 批量登记

```ts
trackBatch(input: {
  parent: string
  members: { origin; child; turn; kind: 'delegated' | 'observed' }[]
  group?: string
}): Promise<{ added: WatchRecord[]; existing: WatchRecord[]; reactivated: WatchRecord[] }>
```

- 一次事务完成整组登记、合组或拒绝。任何一条失败则整组不变。
- 允许重新激活的旧状态只有 `unwatched`、`takeover`、`disabled`，激活后 `generation + 1`。其他已处理状态放入 `existing`，不改动。
- **登记顺序**：核实全部目标并固定 `turn` → 先在内存装好监听 → 事务落盘 → 再核对一次状态。落盘期间结束的轮次按终态处理，不会漏。目标已进入下一轮时返回 `stale`，**不得悄悄改盯下一轮**。
- **两类失败必须分开返回**：

| 情况                   | 返回                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| 任务尚未提交           | `ok: false`，附 `reason`，可以重试                                                                    |
| 任务已提交，但盯防失败 | `ok: true`，附 `sessionId`、当前状态和 `watchError`，提示“已在运行，不要重新发起；用 `read` 查看进度” |

### 6.5 测试与命令

- v1 升级、关系标为 `legacy`、三种旧状态转为 `lost`、备份字节一致且权限 `0600`。
- 备份中断、磁盘满（注入 `ENOSPC`）、已有不完整备份、已有不同备份、未知版本、损坏文件、并发首次写入。
- 500 条全部未处理时拒绝第 501 条，原记录一条不少；`restart` 不被淘汰。
- `transition` 旧状态不符时不改动；`read` 与 `claimed` 并发只有一个生效。
- `claimed` 重启后为 `lost`，不启动任何会话。
- 模块禁用后未处理盯防落盘为 `disabled`，重启和再次启用都不恢复，重新登记后 `generation + 1`。
- 同一子会话的两个轮次分别登记、分别消费。
- 登记落盘失败：任务已提交时仍返回 `sessionId` 和 `watchError`，没有第二次启动。
- 审批：先等待后查询；同轮两个请求依次出现；并行请求只结束一个；六种结束路径各发一次 `closed`。

```bash
pnpm exec vitest run src/main/session-delegation src/main/mcp/permission.test.ts
pnpm exec vitest run src/main/mcp/modules/session src/main/agent/session-open-coordinator.test.ts
pnpm exec vitest run src/main/codexhost/codexhost-delegation-service.test.ts src/main/mcp/modules/codexhost-delegate
pnpm typecheck
```

### 6.6 验收清单

- [ ] 用户可见行为与 M1 相同
- [ ] 500 是硬上限，超限明确拒绝
- [ ] 没有无条件覆盖状态的写法
- [ ] v1 文件在任何失败下都不丢失、不被覆盖
- [ ] 每个审批请求都有且只有一次结束事件

---

## 7. M2b：盯防、聚合叫醒与基础熔断

### 7.1 目标与边界

- `start` / `send` 增加 `watch?: boolean`（默认 `true`），新增 `studio_delegate_watch`。
- 用预算和熔断替换固定 5 次上限。本单元按**父会话**计数，M3b 再扩展到整条链路。
- 远程委派共用新规则。`studio_delegate_watch` 只接受本地会话。不改 IPC 和界面，系统通知文案会变。

### 7.2 文件清单

| 文件                                                                              | 改动                                                 |
| --------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `src/main/session-delegation/collaboration.ts`、`collaboration.test.ts`（新）     | 常量；预占、确认、释放；熔断                         |
| `src/main/session-delegation/wake.ts`、`wake.test.ts`                             | 状态机、分组、每父会话串行送达                       |
| `src/main/session-delegation/local.ts`、`local.test.ts`                           | `watch` 方法与参数                                   |
| `src/main/mcp/modules/session/delegate.ts`、`index.ts`、`index.test.ts`           | 新工具、参数、确认摘要                               |
| `src/main/agent/session-open-coordinator.ts`、`src/main/runtime/core-services.ts` | `notify` 增加原因；接入 `subscribePending`；通知文案 |
| `src/main/agent-core/runtime/local-delegation-guidance.ts`                        | 并行任务用 `watch=false` 加一次 `watch(all)`         |
| `codexhost-delegation-service.test.ts`                                            | 远程回归                                             |

### 7.3 成员状态机

| 当前                        | 事件                           | 之后        | 条件                                        |
| --------------------------- | ------------------------------ | ----------- | ------------------------------------------- |
| `pending`                   | 父会话读到该轮终态             | `read`      |                                             |
| `pending`                   | 用户在子会话发言               | `takeover`  | 仅 `delegated`；`observed` 不受影响         |
| `pending`                   | `unwatch`                      | `unwatched` |                                             |
| `pending`                   | 模块禁用                       | `disabled`  |                                             |
| `pending`                   | 预算、熔断、父会话被停止或关闭 | `notified`  | 发一次系统通知                              |
| `pending`                   | 达到送达条件，准备启动         | `claimed`   | 落盘成功后才启动                            |
| `claimed`                   | 已确认启动                     | `delivered` |                                             |
| `claimed`                   | 明确没有启动，且成员仍有效     | `pending`   | 例如父会话恰好变忙。`generation` 未变才退回 |
| `claimed`                   | 启动结果不明                   | 保持        | 不重发。重启后转 `lost`                     |
| `pending`                   | 退出后重新加载                 | `restart`   |                                             |
| `restart`、`resume-unknown` | 父会话读到该轮终态             | `read`      |                                             |

其他迁移一律拒绝。`claimed` 之后才发生的 `read`、`unwatch` 不回滚，允许父会话多看到一次。

`startLocalRun` 要能区分“明确没有启动”和“不明”：`onRunPrepared` 之前抛出的错误属于前者，之后的属于后者。

### 7.4 组与屏障

```ts
interface Group {
  id: string
  parent: string
  members: Set<string> // 记录 id
  early: 'available' | 'sending' | 'used'
  waiting: Map<string, { since: number; timer: Timeout }> // 键为审批请求 id
}
```

**登记规则**

- 只盯目标**当前正在运行的这一轮**，不预约未来轮次。不能盯自己。
- 先核实全部目标，再一次登记。任一越界或不存在，整次失败。
- 目标已是终态或空闲：不登记，在返回值中直接给快照。全部如此时返回 `registered: 0`，不再叫醒。
- 与已有登记的关系：

| 情况                                         | 处理                                                             |
| -------------------------------------------- | ---------------------------------------------------------------- |
| 与某个 `all` 组的成员完全相同，模式也相同    | 幂等，返回原组                                                   |
| 成员只有默认盯防或 `each`，不在任何 `all` 组 | 在同一事务中并入新组，不建第二条记录                             |
| 与某个 `all` 组部分重叠                      | 拒绝，原因 `overlap`，列出原组成员，提示先 `unwatch`。不猜测合并 |
| 对 `all` 组成员改用 `each`                   | 同样拒绝                                                         |

- **`unwatch`**：只按本会话自己的登记查找，不读取目标内容。因此目标已归档、已关闭或无法核实时也能解除。不影响其他会话的盯防，也不停止目标。

**何时送达**

| 情况                       | 默认盯防与 `each`          | `all` 组                                    |
| -------------------------- | -------------------------- | ------------------------------------------- |
| 单个完成或中断             | 叫醒，忙时合并             | 等其余成员                                  |
| 剩余成员全部终态           | 不适用                     | 汇总 1 次，列出所有未读成员，包括早先失败的 |
| 有成员失败，且仍有成员在跑 | 叫醒                       | 提前提醒，若本组还没用过                    |
| 同一审批请求持续满 30 秒   | **不叫醒**，仍只有系统通知 | 提前提醒，若本组还没用过                    |

- **提前提醒不改变任何成员的状态。** 失败成员仍在组内，最后会出现在汇总里；父会话若已读过它，则标为 `read` 并不再重复。
- 每组最多 1 次提前提醒，之后的失败和等待都不再单独提醒。因此每组最多 2 次正常送达。
- 提前提醒明确没有启动时退回 `available`，结果不明时视为 `used`。
- 三个成员同时终态，或失败的恰好是最后一个：直接汇总，不先发提前提醒。
- 等待审批的提醒只写“请用户前往子会话处理”，不附审批内容，不能代批。

**屏障重算**：成员因 `read`、`takeover`、`unwatched`、`disabled` 离开后，立即重算。剩余成员全部终态则汇总；没有剩余成员则整组静默结束。

**等待计时**：登记时先用 `pendingFor()` 读取当前请求。每个请求 ID 各自计时，起点为请求的 `since`。到时再次确认**原请求**仍在等待。`closed` 事件只清除对应请求。

### 7.5 每个父会话串行送达

1. 每个父会话只有一条送达通道。达到条件时排队，同一时间只生成一批。
2. 一批合并该父会话当前全部可送达内容：多个 `each` 结果、多个组的汇总和提前提醒。一批只计 1 次预算。
3. 顺序固定：核对父会话空闲与身份 → **复核成员与 `generation`** → 预占预算 → 终态成员落盘 `claimed` → **再次复核** → 启动 → 确认预算并标 `delivered`。
4. 任一步发现成员已变化：未启动则退回 `pending`、释放预算、重新生成批次。
5. 只含提前提醒的批次没有终态成员，也具备送达资格（现有 `ready()` 只挑有终态的成员，需要改）。

**叫醒文字**每条固定带轮次，方便核对：

```text
studio_delegate_read <sessionId> · 轮次 <turn> · <状态>
```

最多列 20 条，超出写“另有 N 个，请用 list 查看”。不写标题和回复内容。

### 7.6 基础预算与熔断

```ts
interface Reservation {
  confirm(): void
  release(): void
}
class CollaborationGuard {
  /** 同步检查并预占，中间没有 await。 */
  reserve(scope: string, kind: 'wake'): Reservation | { refused: 'budget' | 'burst' | 'circuit' }
  finished(scope: string, batch: 'failed' | 'ok' | 'neutral'): void
  reset(scope: string): void
}
```

- 预占在启动前，确认在启动后。明确没有启动则释放，不扣次数，也不占时间窗。启动结果不明按已消耗计算。
- **连续失败**按最终送达的批次计算：整批都是 `failed` 计 1，含任何 `completed` 则清零，其他及提前提醒不变。第一批失败仍会叫醒，让父会话有机会修；第二批连续失败不叫醒，直接熔断。
- **熔断后**：本批记为 `notified`，发一次系统通知并说明原因。后续结果只通知，直到用户发言。
- 通知示例：“会话委派已暂停：连续两次失败，请查看后发一条消息继续。”不含任务、回复或命令内容。
- 用户在父会话发言时重置，判断依据是 M1 的 `user` 来源。

### 7.7 测试与命令

- 三个成员同一时刻终态：只启动 1 次，预算计 1。
- 一个失败、两个在跑：提前提醒 1 次，全部结束后汇总 1 次并包含失败者。第二个再失败不再单独提醒。
- 只有等待审批、没有任何终态：29 秒不提醒，满 30 秒提醒 1 次，成员仍为 `pending`。
- 第一个审批在 25 秒时结束、第二个随即出现：不会因旧计时器提前触发。先等待后登记也能触发。
- `read` 与 `claimed` 并发、`unwatch` 与完成并发：最多送达一次。
- `takeover`、`unwatch` 移除最后一个运行成员后，剩余终态立即汇总。
- 先盯 B、C，再盯 C、D：拒绝且原组不变。重复盯 B、C：返回同一组。取消后重新登记：生效，旧计时器无效。
- 父会话忙碌期间成员变化：最终批次反映最新成员。
- A、C 同时盯 B 的同一轮，各自收到，互不消费。
- 已归档目标可以 `unwatch`。模块禁用再启用后旧盯防不恢复。
- 启动前失败会释放预算；第 12 次可送达，第 13 次只通知；120 秒内第 5 次熔断；两批失败熔断；失败后成功清零。
- `watch=false` 不写记录、不叫醒。远程委派原有用例全部通过。

```bash
pnpm exec vitest run src/main/session-delegation src/main/mcp/modules/session
pnpm exec vitest run src/main/codexhost/codexhost-delegation-service.test.ts src/main/mcp/modules/codexhost-delegate
pnpm exec vitest run src/main/mcp/permission.test.ts src/main/agent/session-open-coordinator.test.ts
pnpm typecheck
```

### 7.8 验收清单

- [ ] `all` 全部成功时只叫醒一次；有异常时最多两次
- [ ] 提前提醒不消费任何终态，失败结果出现在最终汇总里
- [ ] 默认盯防在等待审批时仍不叫醒父会话
- [ ] 每个父会话同时最多一批在送达
- [ ] 硬编码的 `>= 5` 已删除
- [ ] 先落盘 `claimed` 再启动，崩溃后宁可漏一次也不重复
- [ ] `watch` 在严格档的确认摘要包含目标、模式和取消动作

---

## 8. M3a：创建树拆分、等待图与审核依据

### 8.1 目标与边界

- `send` 不再改写创建树，等待改用在途等待图防死锁。
- **本单元不开放互派。** 向上级和反向追问仍按现有规则拒绝，提示词不提互派。
- 不改 IPC 和界面。

### 8.2 文件清单

| 文件                                                                                        | 改动                                     |
| ------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `src/main/session-delegation/wait-graph.ts`、`wait-graph.test.ts`（新）                     | 在途等待图                               |
| `src/main/session-delegation/records.ts`、`records.test.ts`                                 | 创建关系只由新建写入；校验拆分           |
| `src/main/session-delegation/local.ts`、`local.test.ts`                                     | 预占与释放；临时的方向限制               |
| `src/main/session-delegation/delegation.ts`                                                 | `waitForSessions` 增加单个目标完成的回调 |
| `src/main/agent/session-open-coordinator.ts` 及测试                                         | `prepare` 中预占                         |
| `src/main/agent-core/tools/ai-review.test.ts`、`src/main/mcp/modules/session/index.test.ts` | 回归                                     |

### 8.3 三种校验分开

| 校验                    | 用于                    | 规则                                                   |
| ----------------------- | ----------------------- | ------------------------------------------------------ |
| `assertNewChild`        | 新建子会话              | 最多 3 层、无环                                        |
| `assertPeer`            | `read`、`watch`、`send` | 两端都是普通会话，且不是自己。同项目由 `target()` 核实 |
| `assertInterruptTarget` | `interrupt`             | 不能中断自己或任一上级                                 |

- `interrupt()` 现在依赖 `target()` 里的祖先限制。拆分后必须显式调用 `assertInterruptTarget`，否则会放开中断父会话。
- 新建写 `source: 'created'`。`send` 不写关系。
- **临时方向限制**：原来的防循环依赖 `send` 改写创建树，拆开后必须补上。M3a 用内存中的“追问方向”记录 `caller → target`，沿用原有的祖先与成环判断。拒绝范围与现状相同，只是不再污染创建树。M3b 的预算生效时一并删除。

### 8.4 在途等待图

```ts
interface WaitNode {
  id: string
  turn: string
}
class WaitGraph {
  /** 同步检查成环并加边。会成环则抛 DelegationRefusal('cycle')。 */
  reserve(from: WaitNode, targets: WaitNode[]): WaitLease
  /** 会话进入新一轮或结束时，清除其旧轮次的所有出边与入边。 */
  turnEnded(node: WaitNode): void
}
interface WaitLease {
  settle(target: string): void // 单个目标，幂等
  release(): void // 全部，幂等
}
```

- 图中只有正在占住发起方的等待：显式 `wait`，以及 `start` / `send` 的默认等待。`watch` 和 `wait=false` 不进图。
- **加边时机**：

| 操作        | 时机                                                                               |
| ----------- | ---------------------------------------------------------------------------------- |
| 新建并等待  | `prepare` 中，子会话 ID 与轮次已确定、`startLocalRun` 之前。子会话一启动就能查到边 |
| 追问并等待  | 提交前同步检查并预占。会成环则拒绝，**目标不出现空消息**                           |
| 显式 `wait` | 读取快照之前                                                                       |

- 默认等待复用提交时的租约，不重复登记。
- **按目标独立释放**：该目标终态、进入等待审批或回答、不可用或失去授权时，只释放这一条。整次超时、取消、抛错、启动失败、会话关闭、发起方轮次结束时释放全部。
- 多目标等待中，任一目标能沿在途边回到发起方即为死锁，拒绝整次等待。
- 目标正在同步等待发起方时，`send` 仍因繁忙被拒，提示改为：“对方正在等你，请直接结束本轮并给出结论。”

### 8.5 审核依据

5.3 已改为按轮继承。本单元补回归：B 收到 A 的委派后再委派 C、C 的结果叫醒 B、兄弟会话之间追问，三种情况下审核依据都不含 AI 文本，且目标方最近一条用户原话始终保留。

### 8.6 测试与命令

- 追问兄弟会话后，侧栏父子关系和层数不变。第 4 层新建仍拒绝，并发互建父子只有一个成功。
- A 等 B 时 B 等 A 被拒；A → B → C → A 被拒；两个等待并发进入不会同时成环。
- 子会话在 `startLocalRun` 期间立即反向等待：被拒。
- `wait([B, C])` 中 B 先完成：B 随后可以等 A；C 仍受限。
- 八种释放条件逐一验证后，相同等待可再次建立。启动失败后没有残留的边。
- 子会话中断父会话被拒；父会话中断子会话正常。
- **仍不能追问上级**，兄弟间反向追问仍按旧规则拒绝。

```bash
pnpm exec vitest run src/main/session-delegation src/main/agent/session-open-coordinator.test.ts
pnpm exec vitest run src/main/mcp/modules/session src/main/agent-core/tools/ai-review.test.ts
pnpm exec vitest run src/main/codexhost/codexhost-delegation-service.test.ts
pnpm typecheck
```

### 8.7 验收清单

- [ ] `send` 不再写 `relations`
- [ ] 会成环的 `send` 在提交前拒绝，没有副作用
- [ ] 等待边先于子会话启动，按目标释放
- [ ] 子会话不能中断上级
- [ ] 没有任何新开放的互发路径

---

## 9. M3b：共享预算、扇出限制与开放互派

### 9.1 目标与边界

- 同项目普通会话可互相 `send`、`watch`、`read`、`wait`。
- 预算、短窗口和熔断覆盖整条协作链路，包括远程委派和 `studio_new_session(send=true)`。
- 先接入限制，再删除 M3a 的方向限制。两者在同一次提交中完成。

### 9.2 文件清单

| 文件                                                                                                              | 改动                                           |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `src/main/session-delegation/collaboration.ts`、`collaboration.test.ts`                                           | 链路、事件账本、扇出                           |
| `src/main/session-delegation/local.ts`、`wake.ts` 及测试                                                          | 接入；删除方向限制                             |
| `src/main/agent/session-open-coordinator.ts` 及测试                                                               | `studio_new_session(send=true)` 预占；轮次登记 |
| `src/main/codexhost/codexhost-delegation-service.ts` 及测试                                                       | 远程提交前预占                                 |
| `src/main/mcp/modules/codexhost-delegate/index.test.ts`、`src/main/mcp/modules/session/index.ts`、`index.test.ts` | 授权与拒绝原因                                 |
| `src/main/agent-core/runtime/local-delegation-guidance.ts`                                                        | 说明可互相追问；预算用尽时请用户发言           |

### 9.3 链路与事件账本

```ts
interface AdvanceEvent {
  id: string // 每次消耗唯一
  at: number
  kind: 'wake' | 'reverse-send' | 'new-session'
  state: 'reserved' | 'confirmed'
}
```

- **合并按事件 ID 取并集**，不取较大值。两条各消耗 8 次的链合并后是 16 次，已超限。时间窗用同一批事件计算，同样去重。任一链已熔断则合并后也熔断。
- **谁会合并链路**：`start`、`send`、远程 `start` / `send`。**仅登记 `watch` 不合并**，否则无关会话盯一下就能在发言时重置别人的预算。`watch` 引起的叫醒计入盯防方自己的链路。
- 远程会话 ID 加来源前缀后入链。

**计入共享 12 次的动作**：

| 动作                                         | 计入                             |
| -------------------------------------------- | -------------------------------- |
| 每次实际叫醒，不论合并多少结果               | 是                               |
| 自动轮次向**非自己创建的后代**追问           | 是。关系为 `legacy` 的也算非后代 |
| 自动轮次调用 `studio_new_session(send=true)` | 是                               |
| 自动轮次向自己创建的后代追问                 | 否，避免正常督导被扣两次         |
| 来源为 `user` 的轮次发起的任何追问或新建     | 否                               |

自动轮次指来源为 `delegation`、`wake`、`new-session` 及其自动交接重发的轮次。所以 12 次**不等于**全部自动 Run 的总数，对外说明不得这样写。

**为什么能停下**：创建树无环且最多 3 层，跨轮的无限往返必须包含叫醒、反向追问或新开窗口，三者都计数；同层无限新建由扇出上限拦住。单个轮次内反复向后代 `send(wait=true)` 不计入预算，它与单轮内反复调用其他工具相同，随该轮结束或用户停止而终止。

### 9.4 扇出限制

- **新建数量**：自动轮次在每次用户发言后，整条链路最多新建 8 个会话。计入 `delegate_start`、`studio_new_session(send=true)`、远程 `start`。`reuseSession` 命中已有会话时不计新建，但计入同时运行。
- **同时运行**：整条链路同时最多 8 个委派轮次，用户发起的轮次也受此限制。计入本地 `start`、`send`、`reuseSession`、`studio_new_session(send=true)` 和远程提交。
- 名额随轮次结束释放。远程任务离线时继续占用，直到终态或授权失效。
- **拒绝时机**：在打开会话、创建 worktree、发往远程**之前**。返回 `budget`、`burst`、`fanout` 或 `circuit`，说明“请用户发一条消息后继续”或“请等待已有任务结束”。同一链路同一原因只发一次系统通知。
- 所有占用都走 `reserve → confirm / release`。明确没有启动就释放，结果不明按已消耗。

### 9.5 重置

来源为 `user` 的发送被接收后，对该会话所在链路：

1. 清空事件账本、失败计数、熔断和新建数量。
2. 解散旧链，再用**仍在运行的自动轮次**（含其发起方）、在途等待和 `delegated` 盯防重新连边。`observed` 盯防不连边。
3. 仍在运行的自动轮次保留“自动”身份，同时运行的名额也不清零。

这样，昨天的协作不会一直绑在一起，而正在跑的任务也不会因一次发言脱离限制。

### 9.6 测试与命令

三类场景分开写，用假时钟：

| 用例           | 设置                                 | 预期                                    |
| -------------- | ------------------------------------ | --------------------------------------- |
| 快速空转       | 每 10 秒推进一次                     | 第 5 次触发短窗口熔断                   |
| 慢速 12 轮返工 | 每轮间隔 40 秒以上                   | 12 轮全部完成，第 13 次因预算停下       |
| 正常并行扇出   | 用户轮次一次派 6 个，用 `watch(all)` | 全部启动，只计 1 次叫醒，不触发任何限制 |

其他：

- 两条各 8 次的链合并为 16；同一事件经两次合并只计一次。
- 双方 `watch=false, wait=false` 互发会停下。更换新子会话、经远程会话中转、改用 `studio_new_session`、反复 `reuseSession` 都不能绕过。
- 自动轮次第 9 次新建被拒，**没有产生会话、目录或远程请求**。同时运行第 9 个被拒，结束一个后可继续。
- 启动前失败、权限拒绝、目标繁忙：预算和名额都归还。
- 无关会话 C 只盯防 B，用户在 C 发言不重置 B 的链路。
- 用户重置后，仍在跑的自动轮次继续受限。
- 自动交接重发不重置，仍计为自动轮次。
- 旧令牌不能借用新预算；远程授权撤销后名额释放且不再启动。
- 正常督导向 `created` 后代追问不重复扣费；`legacy` 关系会扣费。
- 子会话可追问空闲的父会话；父会话正在同步等待时返回繁忙。
- 3.5 全部场景。

```bash
pnpm exec vitest run src/main/session-delegation src/main/agent/session-open-coordinator.test.ts
pnpm exec vitest run src/main/mcp/modules/session src/main/mcp/modules/codexhost-delegate
pnpm exec vitest run src/main/codexhost/codexhost-delegation-service.test.ts src/main/agent/agent-bridge-run-lifecycle.test.ts
pnpm typecheck
```

时间窗取左开右闭区间，恰好 120 秒前的事件不计。实现与测试使用同一边界。间隔 40 秒时窗口内不超过 4 次，不会熔断。

### 9.7 验收清单

- [ ] 合并按事件去重累计
- [ ] 所有拒绝都发生在产生副作用之前
- [ ] 限制与开放在同一次提交中，历史上没有“已开放但不受限”的提交
- [ ] 仅 `watch` 不能重置其他链路
- [ ] 对外说明没有把 12 次写成自动 Run 总数

---

## 10. M5a：worktree 登记与创建事务

### 10.1 目标与边界

- 完成登记、创建、补偿和崩溃恢复的主进程能力，用单元测试直接调用。
- **不开放工具参数**，`agent-bridge.ts` 尚不使用登记。

### 10.2 文件清单

| 文件                                                                                  | 改动                                   |
| ------------------------------------------------------------------------------------- | -------------------------------------- |
| `src/main/session-delegation/session-worktrees.ts`、`session-worktrees.test.ts`（新） | 登记、创建事务、恢复                   |
| `src/main/agent/agent-runtime-state-store.ts` 及测试                                  | “有绑定”标记，独立于运行记录和会话记录 |
| `src/main/agent/session-open-coordinator.ts` 及测试                                   | 支持主进程预先指定 `requestId`         |
| `src/main/runtime/core-services.ts`、`agent-runtime.ts` 及 `agent-runtime.test.ts`    | 装配与启动前加载                       |

### 10.3 登记

```ts
interface SessionWorktreeBinding {
  version: 1
  conversationId: string
  projectRoot: string // 等于 workspaceKey
  state: 'preparing' | 'ready' | 'releasing' | 'failed'
  tree?: { path: string; branch: string; base: string }
  createdAt: number
}
type Resolution = { kind: 'unbound' } | { kind: 'bound'; cwd: string; tree: WorktreeRef }
// 其他情况一律抛 DelegationRefusal('worktree', 原因)
```

- 存放在 `userData/session-worktrees/`，每会话一个文件，文件名为会话 ID 的 SHA-256。写入用临时文件加原子替换，权限 `0600`。
- **独立的“有绑定”标记**：`AgentRuntimeStateStore` 增加可选的会话 ID 列表，不随运行记录淘汰，也不随切换 AI 时的 `clearSession` 删除。
- `resolve(id, workspaceKey)` 的判断：

| 标记 | 登记文件                                    | 结果                                         |
| ---- | ------------------------------------------- | -------------------------------------------- |
| 无   | 无                                          | `unbound`，按普通会话在项目根运行            |
| 任意 | `ready`，且项目、目录、分支、Git 登记均符合 | `bound`                                      |
| 有   | 不存在                                      | 拒绝：“独立目录的登记已丢失，未在主目录运行” |
| 任意 | 损坏、`preparing`、`releasing`、`failed`    | 拒绝，附目录和分支名（若可读）               |
| 任意 | 项目不符、目录或 Git 登记失效               | 拒绝                                         |

- **任何拒绝都不回退到主目录。** 只影响对应会话。标记与登记目录同时丢失时无法识别，列为残余风险。
- 登记、继承、释放、补偿和恢复按项目串行，全部幂等。

### 10.4 创建事务

利用 F19：会话 ID 由主进程的 `requestId` 决定，因此能在 renderer 建立可见会话**之前**完成准备。

```text
校验参数 → 核验发起方、层数 → 预占预算与名额（M5b 接入）
  → 生成 requestId，得到会话 ID
  → 写标记 → 写登记 preparing → 创建 worktree → 登记 ready
  → 通知 renderer 打开会话 → 写创建关系 → 启动首轮
```

从会话可见的那一刻起，绑定就已经是 `ready`。用户立即手动发送也会在 worktree 中运行。

**失败与补偿**：

| 失败点                            | 处理                                                                              |
| --------------------------------- | --------------------------------------------------------------------------------- |
| 创建 worktree 失败                | M4 自行回退；删除登记和标记                                                       |
| renderer 明确返回失败，没有建会话 | 按 12.4 的条件回收目录和分支（未合并的分支保留）；删除登记和标记                  |
| 打开会话**超时**                  | 会话可能已经可见。登记改为 `failed`，**保留标记**，拒绝在其中运行；目录干净则回收 |
| 会话已建，但首轮明确没有启动      | 保留会话、登记和目录，用户可在其中继续                                            |
| 首轮结果不明                      | 保留全部，不重复启动                                                              |

**崩溃恢复**：启动时只加载，不扫描删除，不启动 AI。`preparing` 视为 `failed`。在下次创建 worktree 时，在仓库锁内重试清理本项目中可证明未被会话使用的 `failed` 登记，每次一轮。

### 10.5 参数与策略

- `worktree` 匹配 `^[a-z0-9][a-z0-9._-]{0,47}$`（忽略大小写），再用 `git check-ref-format --branch` 校验。实际分支为 `delegate/<短名>`。已存在则拒绝并提示换名。
- 只传 `base` 不传 `worktree` 时报错。与 `reuseSession` 同用时报错。
- `base` 默认取**发起会话当前执行目录**的 HEAD，返回完整提交号。
- 目录：`~/.cclink-worktrees/<项目根哈希前 12 位>/session-worktree-<随机>`。系统会清理临时目录，应用数据目录禁止 Agent 写入，放在项目内会被当成项目文件，所以都不用。
- 非 Git 仓库、没有提交、项目根不是仓库根：失败并说明原因，**不改为原地执行**。
- 主目录有未提交改动时允许创建，返回提示“未提交的改动不在新目录中”。
- 不复制 `node_modules`，返回值说明需要时在 worktree 内安装。
- 每项目最多 8 个仍绑定的 worktree。检查和占位在同一把锁内完成，并发时第 9 个必然失败。

### 10.6 测试与命令

- 10.3 判断表和 10.4 失败表逐行覆盖。
- 只删登记文件、只删标记、登记内容损坏、换成其他项目的登记。
- 在每个步骤后模拟进程退出再加载，没有一种情况会得到 `unbound`。
- renderer 收到打开请求时，登记已是 `ready`。
- 同名请求并发只有一个成功；第 8、9 个并发创建只成功一个。
- 标记在运行记录超过 500 条、切换 AI 后仍在。
- 工具列表中 `studio_delegate_start` 的参数与 M3b 相同。

```bash
pnpm exec vitest run src/main/session-delegation/session-worktrees.test.ts src/main/git/workspace-worktree-service.test.ts
pnpm exec vitest run src/main/agent/agent-runtime-state-store.test.ts src/main/agent/session-open-coordinator.test.ts src/main/runtime/agent-runtime.test.ts
pnpm exec vitest run src/main/mcp/modules/session
pnpm typecheck
```

### 10.7 验收清单

- [ ] 会话可见之前绑定已就绪
- [ ] “确认没有绑定”与“绑定丢失”能区分
- [ ] 任何失败都不会退回主目录
- [ ] 补偿不删除有改动的目录
- [ ] 没有对模型或用户开放新入口

---

## 11. M5b：在 worktree 中执行、恢复、分支与授权

### 11.1 目标与边界

- 开放 `studio_delegate_start` 的 `worktree` 和 `base`。
- 子会话所有后续轮次都在 worktree 中运行，仍归属原项目，不新增项目条。
- 不自动提交、合并或推送。
- 清理在 M5c 完成。本单元期间，永久删除会话只留下目录和分支，不误删。

### 11.2 三个概念分开

| 概念           | 来源                             | 用于                                                 | worktree 子会话的值 |
| -------------- | -------------------------------- | ---------------------------------------------------- | ------------------- |
| 项目身份       | `trustedWorkspace.workspaceKey`  | 会话归属、同项目核验、浏览器标签、定时任务、网页资源 | 原项目根            |
| 执行根         | `trustedWorkspace.rootPath`      | cwd、文件读写边界、命令沙箱                          | worktree 路径       |
| 显式授权的资源 | 本轮 `machineAccess`、挂载文件等 | 项目外访问                                           | 按用户档位，不变    |

`trustedWorkspace` 增加主进程签发的可选字段 `execution?: 'session-worktree'`。只有 `resolve()` 返回 `bound` 时才设置。Bot worktree 不设置，行为不变。

### 11.3 文件清单

| 文件                                                                                                                         | 改动                                    |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `src/main/agent/agent-bridge.ts`、`agent-bridge-session-worktree.test.ts`（新）                                              | 执行目录解析，见 11.4                   |
| `src/main/agent/conversation-branch.ts`、`conversation-branch.test.ts`                                                       | 显式传入执行目录                        |
| `src/renderer/src/features/agent-conversations/conversation-branch.tsx`                                                      | 继承投影；界面保存失败时撤销            |
| `src/main/agent-core/backends/local-codex-backend.ts` 及测试                                                                 | 恢复后核对实际 cwd 与工作根             |
| `src/main/codex-recovery/codex-recovery-service.ts`、`codex-recovery.test.ts`                                                | 明确 worktree 会话的边界                |
| `src/main/agent-core/tools/types.ts`、`src/main/agent-core/tools/workspace-identity.ts`（新）及测试                          | `projectIdentity`、`executionRoot`      |
| `src/main/mcp/modules/browser/site-login.ts`、`scheduled-task/index.ts`、`web-resources/index.ts` 及各自测试                 | 改用上述取值                            |
| `src/main/workspace/workspace-state-service.ts` 及测试                                                                       | 拒绝把 worktree 目录初始化为项目        |
| `src/main/session-delegation/local.ts`、`delegation.ts`、`local-test-fixture.ts` 及测试                                      | 创建、快照、调用方核验                  |
| `src/main/mcp/modules/session/delegate.ts`、`index.ts`、`index.test.ts`                                                      | 参数、可见性、`studio_new_session` 归属 |
| `src/main/agent-core/tools/agent-tool-authorization-broker.test.ts`、`tool-host.test.ts`、`src/main/fs/file-service.test.ts` | 边界回归                                |
| `src/main/agent-core/runtime/local-delegation-guidance.ts`                                                                   | 使用说明                                |

### 11.4 执行目录接入

执行者应再次搜索 `workspaceRef.path` 和 `workspacePath` 核对有无遗漏。

1. **`startStudioRun`**：在 `announce()` **之前**解析绑定。失败则不发出事件，界面不出现未执行的消息（F20）。
2. **`sendLocalMessage`**：`beginRun` 之后、`beforeRun` 之前，在现有 `try` 内解析一次。用户手动发送、委派、追问、叫醒、自动交接都经过这里。
3. **`compactConversation`**：使用同一结果。它目前不带 `resourceContext`，后端会把 `workspacePath` 同时当成项目键，因此要同时传项目根和执行根。
4. **`branchConversation`**：先解析执行目录，显式传给 `forkNativeConversation(source, runId, profile, cwd)`。函数内不再从 `source.workspaceKey` 推导 cwd。原生分支成功后 `inherit(from, to)`，再保存新会话记录。`TrustedAgentSessionRecord.workspaceKey` 仍为原项目。`inherit` 失败则撤销新会话。renderer 保存失败时释放继承的绑定，目录仍由原会话使用。
5. **`handoff`**：会话 ID 不变，绑定自然沿用。`:1825` 的 `workspace.path` 只检查 AI 是否可用，保持不变。
6. **`localCaller`**：

```ts
const bound = registry.isBound(id) // 有标记或有登记文件
const allowed = bound
  ? ws.execution === 'session-worktree' && registry.matches(id, ws.workspaceKey, ws.rootPath)
  : ws.rootPath === ws.workspaceKey
```

已绑定的会话若拿到主目录会被拒绝，不会因“两个路径相等”而通过。返回的 `path` 为 `workspaceKey`，另加 `cwd`。`isVisible`、直接调用和执行共用这一判断。

`studio_new_session` 改用 `workspaceKey` 推导项目，在主目录打开。worktree 子会话再委派且未指定 `worktree` 时，沿用当前目录。

### 11.5 后端能力矩阵

| 能力                            | Codex | 内置 Claude | 本机 Claude | agy    | OpenCode                           |
| ------------------------------- | ----- | ----------- | ----------- | ------ | ---------------------------------- |
| 首轮、追问、手动发送在 worktree | 是    | 是          | 是          | 是     | 是，指 Studio 文件工具与命令的 cwd |
| 进程自身 cwd                    | 是    | 是          | 是          | 是     | 否，保留独立空目录，不改           |
| 重启后恢复原生会话              | 是    | 是          | 是          | 按现状 | 按现状                             |
| 手动压缩                        | 是    | 是          | 是          | 不支持 | 不支持                             |
| 精确分支                        | 是    | 是          | 是          | 不支持 | 不支持                             |
| 切换到此 AI 后仍在 worktree     | 是    | 是          | 是          | 是     | 是                                 |

- 不支持的能力保持现有提示，不为本项目新增。
- **Codex 恢复**：恢复后核对服务端**实际返回**的 `cwd` 与 `runtimeWorkspaceRoots` 等于执行根，不符则失败，不能只检查请求参数。
- **冷启动**：重启后，首次追问从登记解析目录，再恢复原生会话。
- **Codex 历史恢复**（F18）：worktree 会话不出现在项目的历史恢复列表里。保持现状，不放宽 cwd 判断，以免把其他目录的会话算进来。补测试锁定，并列为已知限制。

### 11.6 项目身份与工具

| 工具或服务                         | 处理                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------- |
| 文件、编辑器、命令、Git 状态       | 用执行根                                                                                |
| `web-resources`                    | 启动请求与绑定核对统一用项目身份，不再一处用 `rootPath`、一处用 `workspaceKey`          |
| `scheduled-task`、`site-login`     | `execution === 'session-worktree'` 时用项目身份；其他路径不一致的情况（含 Bot）照旧拒绝 |
| 个人记忆                           | 当前按两种路径核对，在 worktree 中不可用。明确拒绝，列为已知限制                        |
| 其他按 `rootPath` 查项目的模块     | 执行者搜索后逐个归类。不能支持的在产生副作用前拒绝                                      |
| `getLocalProjectId` / 项目身份写入 | 路径位于会话 worktree 根目录下时，**写入任何文件之前**抛错                              |

### 11.7 权限

沿用宿主统一策略，不为 worktree 单独加限制，也不以隔离为由关闭完全访问。

| 尝试                                               | 结果                                               |
| -------------------------------------------------- | -------------------------------------------------- |
| 严格档，或自动档（项目范围）从 worktree 写主目录   | 超出执行根，走现有越界处理                         |
| 自动档且用户设置允许机器访问（`automaticProject`） | 按该授权执行。启动结果说明此时没有强隔离           |
| 完全访问写主目录                                   | 按完全访问执行                                     |
| 伪造 `rootPath`、会话 X 使用会话 Y 的 worktree     | 登记不匹配，不可见且拒绝                           |
| 通过 worktree 内的符号链接写到外部                 | 按解析后的真实路径判断                             |
| 写入 `userData` 或 Studio 凭证                     | 按现有保护拒绝，三档相同                           |
| 外部 MCP 工具                                      | 按现有规则授权；说明中写明其自身不受 worktree 限制 |
| 主项目会话读取、追问、等待、中断 worktree 子会话   | 允许                                               |
| 其他项目的会话                                     | 拒绝                                               |

### 11.8 快照

```ts
worktree?: { path: string; branch: string; base: string }
/** 本轮开始后变化的文件。 */
changedFiles: string[]
/** 相对初始 base 的累计变化数量，含已提交和未提交。 */
totalChangedFiles?: number
```

- 每轮开始和结束各取一次 `snapshot()`，两者比较得到本轮差异。追问时不会把历史成果全部算进本轮。用户或其他会话在同一目录同时修改时无法区分，说明中写明。
- 最多 200 个路径。计算失败只省略并提示，不影响结果。
- `parallelSessions` 只统计执行目录相同的会话。M1 的 `isWorktree` 改为真实值。

### 11.9 测试与命令

用真实临时仓库，断言真正传给后端的目录和实际写入位置，不能只断言登记值。

- 按 11.5 矩阵逐格覆盖。不支持的格子断言仍为现有提示。
- **`workspaceKey !== cwd`**：在 `conversation-branch.test.ts` 的原生用例中新增。现有用例把两者设为相同路径，测不出 F16。覆盖首次分支和分支后再分支。
- 冷启动后追问；Codex 恢复返回错误 cwd 时失败；登记丢失时不启动，主目录没有任何写入。
- 实际写文件：相对路径、主目录绝对路径、符号链接、`userData`、外部 MCP，各在三档执行。自动档分别测项目范围和机器访问。
- 在 worktree 会话中调用全部项目业务工具，不产生新的项目身份文件，原项目的定时任务和网页账号能正确读到或明确拒绝。
- 分支后 renderer 保存失败，绑定被释放，原会话不受影响。
- 严格档拒绝 `start(worktree)` 后，目录、分支、登记、标记和会话都不存在，预算与名额已归还。
- 本轮差异与累计差异各自正确。
- Bot 全部测试保持通过。

```bash
pnpm exec vitest run src/main/session-delegation src/main/mcp/modules/session
pnpm exec vitest run src/main/agent/agent-bridge-session-worktree.test.ts src/main/agent/agent-bridge-run-lifecycle.test.ts src/main/agent/agent-bridge-session-trust.test.ts src/main/agent/conversation-branch.test.ts
CCLINK_BRANCH_NATIVE=1 pnpm exec vitest run src/main/agent/conversation-branch.test.ts
pnpm exec vitest run src/main/agent-core/backends/workspace-path.test.ts src/main/agent-core/backends/local-codex-backend.test.ts src/main/agent-core/backends/local-codex-lifecycle.test.ts src/main/agent-core/backends/local-claude-code-backend.test.ts src/main/agent-core/backends/agy-backend.test.ts src/main/agent-core/backends/opencode-backend.test.ts
pnpm exec vitest run src/main/agent-core/tools/agent-tool-authorization-broker.test.ts src/main/agent-core/tools/tool-host.test.ts src/main/mcp/permission.test.ts src/main/fs/file-service.test.ts src/main/codex-recovery
pnpm exec vitest run src/main/mcp/modules/browser src/main/mcp/modules/scheduled-task src/main/mcp/modules/web-resources src/main/workspace/workspace-state-service.test.ts
pnpm exec vitest run src/main/bot-supervisor src/main/agent/agent-bridge-bot-managed.test.ts
pnpm typecheck
```

`CCLINK_BRANCH_NATIVE=1` 会调用本机已安装的 CLI，使用临时的空配置目录，不发送对话、不读取用户会话。缺少 CLI 时如实记录“未验证”，不得算通过。

### 11.10 验收清单

- [ ] 所有本机执行入口经过同一个解析
- [ ] 原生分支用例在开启环境变量后实际运行，且包含 `workspaceKey !== cwd`
- [ ] 已绑定的会话拿到主目录时被拒绝
- [ ] 没有新增项目条，也没有新建项目身份文件
- [ ] 三档权限没有为 worktree 单独加限制
- [ ] Bot 行为和存储格式未变

---

## 12. M5c：回收、共享绑定与界面投影

### 12.1 目标与边界

- 永久删除会话后安全回收，默认保留一切不能证明可删的内容。
- 现有关联条显示 `worktree · 分支`，重启后仍在。不新增界面元素，行内徽章留给 M6b。

### 12.2 文件清单

| 文件                                                                                                                                     | 改动                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `src/main/workspace/workspace-state-service.ts`、`workspace-state-service.test.ts`、`workspace-state-ipc.test.ts`                        | 永久删除提交成功后的统一通知                       |
| `src/main/session-delegation/session-worktrees.ts`、`records.ts` 及测试                                                                  | 回收策略；清理该会话的续接记录                     |
| `src/main/runtime/core-services.ts`                                                                                                      | 接线                                               |
| `src/shared/ipc/agent-session-open.ts`、`src/shared/ipc/agent.ts`                                                                        | 打开请求与外部运行事件携带投影                     |
| `src/renderer/src/features/agent-conversations/agent-session-open.ts`、`conversation-state.ts`、`conversation-workspace-state.ts` 及测试 | 写入与持久化校验                                   |
| `src/renderer/src/stores/agent-store.ts`、`src/renderer/src/bootstrap/use-agent-stream-events.ts`                                        | 写入投影                                           |
| `src/renderer/src/features/agent-conversations/local-session-sidebar.tsx`、`session-relation-strip.test.tsx`、`session-groups.test.ts`   | 填充 `relation.worktree`；独立 worktree 会话的投影 |

### 12.3 删除出口

在 `WorkspaceStateService` 增加 `onConversationDeleted(listener)`：

- 只在 `delete-conversation` **真正提交成功后**触发，包括正文删除完成。普通保存、分块保存、项目存储、中央存储和回退存储都经过这里（F22），不在 IPC 层挂钩。
- 触发前核对：最终索引已不含该会话。索引复制不完整或正文删除失败时不触发。
- 通知携带项目路径、所有者和会话 ID，在释放工作空间写锁之后异步执行。监听器失败不影响删除结果。

### 12.4 回收

收到通知后，在项目串行队列中：

1. 核对登记存在且项目一致，会话确已不存在，没有活动运行。
2. 清理以它为父会话的续接记录，可重复执行。
3. 仍有其他会话使用同一目录：只删除该会话的登记和标记，到此为止。
4. 最后一个使用者：**先把登记持久化为 `releasing`**，落盘失败则不继续。
5. 调用 `removeIf`，完成回收或得出保留结论，并发出通知。
6. **最后才删除登记，再删除标记。** 第 4–6 步之间崩溃时登记仍在，可按 `releasing` 重试；只剩标记时，确认会话已不存在后清除。

`removeIf` 在仓库锁内重新核对 realpath、common directory、分支、HEAD、占用和文件状态，随后立即执行：

| worktree 状态                                                           | 目录     | 分支     |
| ----------------------------------------------------------------------- | -------- | -------- |
| 有未提交或未跟踪的文件                                                  | 保留     | 保留     |
| 有**任何被忽略的文件**，如 `.env`、本地配置、`node_modules`             | **保留** | 保留     |
| 干净，分支**未并入**项目 HEAD，**包括没有新提交、但 `base` 本身未合并** | 回收     | **保留** |
| 干净，分支**已并入**项目 HEAD                                           | 回收     | 删除     |
| 分支已切换、HEAD 与预期不符、被其他 worktree 占用、仍有运行             | 保留     | 保留     |
| 目录已被外部删除                                                        | 不处理   | 保留     |
| 状态无法判断                                                            | 保留     | 保留     |

- **第一版不猜测哪些忽略文件可以删除**，`node_modules` 也保留。代价是装过依赖的目录需要用户自己清理，通知中给出路径。
- **删除分支的唯一依据是已合并**：分支当前提交等于预期提交，且是项目 HEAD 的祖先。“没有新提交”不能作为理由。
- 不使用 `--force`。删除分支用 `git update-ref -d <ref> <预期提交号>`，并先确认没有被任何 worktree 检出。
- 保留时发一次系统通知，含分支名和目录，不含文件内容。保留的目录不再占用 8 个名额。
- **中断恢复**：`releasing` 和遗留登记（会话已不存在）只在下次创建 worktree 时重试一轮，不设定时清理。
- 只处理有登记、前缀正确且 Git 仍登记的目录。不按通配符扫描，不碰 Bot 或用户自己的 worktree。
- 其他进程在检查和删除之间的极短时间内写入忽略文件，仍有理论风险，列为残余风险。

| 其他时机               | 处理                             |
| ---------------------- | -------------------------------- |
| 完成、失败、中断、归档 | 保留目录、分支和绑定             |
| 清空消息、切换 AI      | 保留绑定                         |
| 原生分支               | 新会话共用同一目录，增加一个绑定 |
| 重启                   | 只加载登记                       |

### 12.5 界面投影

- 打开会话的请求直接携带 `worktree`，renderer 建立会话时写入 `delegationWorktree`。不依赖 `announce()`。
- 持久化时用 schema 校验，格式不对则丢弃显示。**投影只用于显示**，执行只看主进程登记。
- `localRelationSelector` 对没有父子关系的会话返回空（F26）。改为：有 `delegationWorktree` 时也返回投影，让独立的 worktree 分支会话能显示关联条。普通独立会话不变。
- `sameRelationInputs` 增加 `delegationWorktree` 比较，否则绑定变化后界面不刷新。

### 12.6 兼容

- 新字段都是可选的。没有绑定的会话行为不变。
- 旧版不认识绑定，回退后会让 worktree 会话在主目录运行，并可能在保存时丢掉标记。**发版说明必须写明**：回退前先归档这些会话并停止使用。

### 12.7 测试与命令

- 回收表逐行覆盖。`.env`、本地配置、`node_modules`、未知忽略文件各一例，全部保留。
- 普通保存、**分块保存**、项目存储、中央存储、回退存储五条路径，删除后各触发一次。
- 保存失败、索引复制不完整：不触发，目录不变。归档、清空不触发。
- 两个会话共用目录：删除第一个不回收，删除最后一个才回收；两者同时删除只回收一次。
- 检查后、删除前切换分支、出现新提交、被其他 worktree 检出：分支不删。
- 从未合并的自定义 `base` 创建且没有新提交：目录回收，**分支保留**。创建失败的回退同样保留。
- 写入 `releasing` 前后、回收后、删除登记后、删除标记前分别模拟退出，下次创建时能继续完成，不丢登记；遗留登记只重试一轮。
- 并发第 9 个创建与一个回收同时进行，不超过上限，也不死锁。
- 独立 worktree 分支会话显示关联条；普通独立会话不显示；重启后仍显示。

```bash
pnpm exec vitest run src/main/session-delegation src/main/git/workspace-worktree-service.test.ts
pnpm exec vitest run src/main/workspace/workspace-state-service.test.ts src/main/workspace/workspace-state-ipc.test.ts src/main/workspace/workspace-state-storage.test.ts
pnpm exec vitest run src/renderer/src/features/agent-conversations src/main/ipc/ipc-contract.test.ts src/shared/ipc
pnpm exec vitest run src/main/bot-supervisor
pnpm typecheck
```

### 12.8 验收清单

- [ ] 没有任何情况会删除 `.env` 或其他被忽略的文件
- [ ] 不使用 `--force`，检查与删除在同一把锁内
- [ ] 未合并的分支在任何路径下都不删除
- [ ] 最后一个绑定先落盘 `releasing`，处理完才删除登记
- [ ] 五条保存路径共用一个出口
- [ ] 回收失败不影响会话删除
- [ ] 没有新增按钮、页面或弹窗

---

## 13. M6a：退出冻结与续接的主进程保护

### 13.1 目标与边界

只做主进程和 IPC，不改界面，不自动启动任何会话。

### 13.2 文件清单

| 文件                                                                                                                          | 改动                                        |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `src/main/session-delegation/wake.ts`、`records.ts` 及测试                                                                    | `suspend()`；查询、占用和结算               |
| `src/main/session-delegation/restart-resume.ts`、`restart-resume.test.ts`（新）                                               | 续接核对与幂等                              |
| `src/main/session-delegation/local.ts`、`src/main/mcp/modules/session/delegate.ts` 及测试                                     | 续接运行的预期轮次绑定与读取核对            |
| `src/main/runtime/agent-runtime.ts`、`agent-runtime.test.ts`、`core-services.ts`                                              | 停止 Agent 前先冻结；装配                   |
| `src/main/codexhost/codexhost-delegation-service.ts`、`src/main/mcp/modules/codexhost-delegate/index.ts` 及测试               | 重启后的只读重新授权                        |
| `src/main/agent/agent-bridge.ts`、`src/main/ipc/agent-ipc.ts` 及测试                                                          | 续接消息与记录在主进程内绑定                |
| `src/shared/ipc/agent.ts`、`agent-schema.ts`、`agent-contract.ts`、`src/shared/agent-protocol.ts`、`src/preload/agent-api.ts` | 查询、忽略；发送参数增加 `delegationResume` |
| `src/renderer/src/features/agent-conversations/conversation-run-controller.ts` 及测试                                         | 禁止排队的发送条件                          |

### 13.3 退出冻结

`shutdownAgentRuntime` 最开始调用 `wake.suspend()`，在停止任何 Agent 之前：

1. 停止接受新的登记和状态回调，包括退出期间才到达的取消事件和审批事件。
2. 清除全部计时器。
3. **等待正在执行的 `flush` 到达安全点**：尚未 `claimed` 的批次放弃，保持 `pending`；已经 `claimed` 的继续完成或保留 `claimed`，不得退回后重发。最多等 2 秒，超时按 `claimed` 处理。
4. 等待记录写队列完成。

`suspend()` 幂等，不改记录状态。下次加载时 `pending` 按 3.4 变为 `restart`。

### 13.4 查询

```ts
interface InterruptedDelegation {
  id: string // 记录 id，不用子会话 id 代替
  child: string
  origin: 'local' | 'codexhost'
  at: number
  /** ready：可一键汇总。review：只能由用户打开会话核对。 */
  action: 'ready' | 'review'
  reason?: 'advanced' | 'missing' | 'authorization' | 'offline' | 'unknown'
}
agent.getInterruptedDelegations(conversationId): Promise<{ items: InterruptedDelegation[] }>
agent.dismissInterruptedDelegations(conversationId, ids: string[]): Promise<void>
```

- 返回 `restart` 和 `resume-unknown` 记录。后者一律为 `review`，原因 `unknown`，**不能再次一键续接**，只能打开会话核对或忽略。按会话 ID 和当前项目核验。查询不改变记录。
- **本地**：最近轮次等于记录的 `turn` 才是 `ready`。已进入下一轮为 `advanced`，已删除或归档为 `missing`。不得把最新回复当作原任务的结果。
- **远程**：默认 `review`。满足 13.5 时才为 `ready`。

### 13.5 远程重新核验

委派记录只是线索，**不能恢复任何远程操作权限**（F23）。

- 仅当主机仍允许访问、对话权限仍开启、在线、目标项目一致，且远端轮次等于记录的 `turn` 时，才可标为 `ready`。
- 用户点击续接后，该会话的 `codexhost_delegate_read` 可以申请**只读**授权，范围限定为这个会话的这一轮。申请走现有 broker 和确认策略：完全访问直接执行，生产主机或撤销过的主机仍按现有规则逐次确认。
- 授权只能读取，不能用于 `send`、`interrupt` 或其他轮次。用户本轮结束即失效。
- 任一条件不符或用户拒绝：只提示“请打开远程会话核对”，不承诺自动汇总。
- 若执行中发现现有 broker 无法表达“只读且限定轮次”，则远程一律保持 `review`，不放宽授权。这不影响本地续接。

### 13.6 幂等与禁止排队

不能“发送成功后再结算”，否则两步之间崩溃会重复。结算由主进程根据启动结果完成：

1. renderer 发送普通用户消息，附 `delegationResume: { operationId, ids }`，并使用发送条件 `onlyIfIdle: true`。
2. `onlyIfIdle`：会话繁忙、正在压缩、发送中、有队列、正在切换 AI 时返回 `ignored / busy`，**不进入队列**。
3. 主进程在 `beginRun` 前用条件更新把这些记录从 `restart` 改为 `resuming`，记下 `resumeRun`。任何一条已不是 `restart` 则整次拒绝。相同 `operationId` 的重复请求返回第一次的结果。
4. 按下表结算。**`beginRun` 成功或运行记录存在，只说明“已登记”，不能结算**：后端准备完成前就会登记运行，启动失败也保留记录，旧记录还会被淘汰。

| 启动结果     | 判断依据                                                                              | 记录状态                                            |
| ------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 已登记       | `beginRun` 成功，尚未得到后端答复                                                     | 保持 `resuming`                                     |
| 已接收       | 后端发送调用成功返回，或收到该 `runId` 的、能证明本轮已被后端接收的事件，以先到者为准 | `resumed`。之后本轮失败也不退回，由用户在会话中继续 |
| 明确启动失败 | 在调用后端发送之前失败，或后端明确返回未提交                                          | 退回 `restart`，可再次续接                          |
| 结果不明     | 已调用后端发送，但报错、断开或退出时没有接收证据                                      | `resume-unknown`，不重发，由用户核对                |

- 有些后端的发送调用到整轮结束才返回，所以不能只等它返回。仅由 Studio 自己产生的运行状态事件不算接收证据。各后端的接收判断集中在一处，不能确定的归入“结果不明”。
- 只有“明确启动失败”可以重试。状态写入失败时保持 `resuming`，重启后按不明处理，不重发。
- 返回给 renderer 的结果与此一致：已接收为 `accepted`，明确启动失败为 `failed`，不明为 `failed` 并附原因 `unknown`。

**精确轮次读取**：查询时为 `ready`，不代表读取时仍是原轮次，因此在读取时再核对一次。

- 续接运行登记时，主进程按 `(父会话, 续接 runId)` 绑定 `(来源, 子会话) → 预期轮次`，取自记录的 `turn`。绑定只在内存中，不进入工具参数，随该轮结束失效。
- 该运行调用 `studio_delegate_read`、`studio_delegate_wait` 或对应的远程工具时，若目标在绑定中，工具层把预期轮次传给服务内部的 `expected`（`local.ts:92` 已有此参数，工具层目前没有传）。
- 取快照**之前和之后**各核对一次目标最新轮次。任一次不符即返回 `stale`，不返回新回复，不消费记录，提示“子会话已进入下一轮，请打开会话核对”。远程按 13.5 授权的轮次做同样核对。
- 本轮内主动 `send` 追问成功后，把该目标的预期轮次改为新提交的轮次。

续接消息的来源是 `user`，按用户发言重置预算，走用户当前权限档位。消息文字由主进程根据核实后的记录生成，列出会话 ID、轮次和对应的 `read` 工具，要求先读取再汇总，不重新执行任务。renderer 只传记录 ID。

### 13.7 测试与命令

- 退出时子会话先取消、协调器后停止：重启后仍为 `restart`。退出时正在 `flush`：不重复、不丢失。
- `suspend()` 之后到达的终态、审批、远程状态都不改记录。
- 重启后不操作，运行次数为 0。
- 本地已进入下一轮：不可一键汇总。同一子会话两个轮次的记录互不影响。
- 远程授权失效、离线、项目变化、轮次变化：均为 `review`。重新授权后只能读指定轮次，`send` 和 `interrupt` 仍被拒。
- 查询时为 `ready`、点击后子会话进入下一轮：`read` 和 `wait` 返回 `stale`，返回内容里没有新回复。快照期间切换轮次也一样。本地与远程各测一次；续接中追问后能读到新轮次。
- 篡改 `session-delegation.json` 不能获得远程访问。
- 双击、两个界面同时点击、相同 `operationId` 重复：只启动一次。
- 忙碌时返回 `busy`，队列长度不变。
- `beginRun` 成功后、调用后端前失败：退回 `restart`，可再次续接。此时运行记录仍在，不得误判为 `resumed`。
- 调用后端后断开且没有接收证据：`resume-unknown`，不能一键重试。接收后本轮失败：仍为 `resumed`。
- 在占用后、登记后、接收后、结算前分别模拟崩溃：没有成功记录的一律为 `resume-unknown`。运行记录被淘汰时结果相同，不退回 `restart`。
- 五种后端各验证一次接收判断。结算写入失败时不重复发送。

```bash
pnpm exec vitest run src/main/session-delegation src/main/runtime/agent-runtime.test.ts src/main/mcp/modules/session
pnpm exec vitest run src/main/codexhost/codexhost-delegation-service.test.ts src/main/mcp/modules/codexhost-delegate
pnpm exec vitest run src/main/ipc/agent-ipc.test.ts src/main/ipc/ipc-contract.test.ts src/shared/ipc src/main/agent/agent-bridge-run-lifecycle.test.ts
pnpm exec vitest run src/renderer/src/features/agent-conversations/conversation-run-controller.test.ts
pnpm typecheck
```

### 13.8 验收清单

- [ ] 重启后没有任何会话自动运行
- [ ] 远程访问必须重新核验，委派记录不能充当授权
- [ ] 续接运行读取时再次核对轮次，不把新回复当作旧结果
- [ ] 记录按 `id` 结算，不按子会话 ID
- [ ] 续接消息不会排队，也不会重复
- [ ] 没有任何路径仅凭 `beginRun` 或运行记录存在就结算
- [ ] 没有界面改动

---

## 14. M6b：续接提示、徽章与整体验收

### 14.1 开工条件

全部满足前不得改界面：

- [ ] agy 已查看真实应用中的侧栏、会话面板和关联条，并说明沿用的样式
- [ ] 原型覆盖：新增委派操作在对话中的结果、等待审批与拒绝、预算用尽、worktree 标识、1 个与多个中断任务、`ready` 与 `review` 混合、父会话繁忙、有草稿、忽略；以及深浅色、窄侧栏和长分支名
- [ ] 用户已明确确认原型

### 14.2 范围

只复用现有位置，不新增页面、弹窗、设置项或 worktree 管理器：

- 续接提示放在 `AgentPanel.tsx:1185` 的 `relations` 插槽，位于关联条下方。
- 徽章放在 `session-group-view.tsx` 的 `relationSlots`，使用现有 `tag` / `via` 槽位。

### 14.3 文件清单

| 文件                                                                                                                      | 改动                       |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `src/renderer/src/features/agent-conversations/delegation-restart-notice.tsx`、`delegation-restart-notice.test.tsx`（新） | 提示条                     |
| `src/renderer/src/components/agent-panel/AgentPanel.tsx`                                                                  | 放进 `relations` 插槽      |
| `src/renderer/src/features/agent-conversations/session-group-view.tsx`、`session-groups.css`                              | 行内徽章                   |
| `session-groups.test.ts`、`session-relation-strip.test.tsx`、`project-sessions-dock.test.tsx`                             | 回归                       |
| `docs/design/local-session-delegation-2026-12-27/README.md`、`docs/README.md`                                             | 合入验收步骤，更新能力清单 |

不改 `agent-panel-view.tsx`（F27）。

### 14.4 行为

- 列出每个中断任务的标题和状态，按钮紧跟其后。本地写“上次退出时中断”，远程写“上次退出时仍在进行，请核对”，因为远程任务可能已经完成。
- “继续汇总”只包含 `ready` 的条目，调用 13.6 的发送。`review` 条目显示“打开会话核对”，点击跳转到该会话。
- 只有返回 `accepted` 才移除条目。明确失败则保留并可重试；结果不明则改为“请核对”，不可重试。
- **以下任一情况禁用按钮并说明原因**：输入框有文字、有图片、有挂载资源或技能、有排队消息、正在切换 AI、正在压缩、正在发送或运行。草稿和附件不受影响。
- 上次续接结果不明的条目写“上次续接结果不明，请核对”，只提供打开会话和忽略。
- “忽略”记为 `dismissed`，不发送消息。
- 查询失败时不显示提示条，会话照常使用。
- 徽章显示 `worktree`，悬停显示分支名。两个会话列表共用同一组件。只展示事实，不提供合并或删除按钮。远程会话共用同一关系模型，也会显示。

### 14.5 测试与命令

- 七种禁用条件逐一覆盖，草稿和附件内容不变。
- 双击和两个界面同时操作只发一次。发送失败、返回 `busy` 时条目保留。
- 混合 `ready` 与 `review` 时，消息只含 `ready`。
- 徽章在两个列表、嵌套行、独立分支会话和窄宽度下正确，非 worktree 行不变。

```bash
pnpm exec vitest run src/renderer/src/features/agent-conversations src/renderer/src/components/agent-panel
pnpm exec vitest run src/main/session-delegation src/main/ipc/ipc-contract.test.ts src/shared/ipc
pnpm typecheck
```

自动测试通过后，在隔离的 `userData` 中启动应用核对界面，再由真人执行第 15 节。完整 `pnpm verify` 和六组 smoke 由独立发版会话执行。

### 14.6 验收清单

- [ ] 实现与用户确认的原型一致
- [ ] 任务与按钮在同一处可见
- [ ] 点击产生一条普通用户消息，且只有一条
- [ ] 没有新增页面、弹窗和设置项
- [ ] README 已合入第 15 节，并如实标注哪些尚未真人验收

---

## 15. 增补真人验收步骤

> 定稿后合入 `README.md`，接在现有第 16 步之后。必须在真实 Studio 中由人完成，自动测试不能代替。各单元完成后可先做对应部分。

准备：Git 项目 A（至少一次提交）、普通项目 B、一个远程项目，本机 Codex 和另一个本机 AI 已登录。A 中准备一个自己聊过的会话“旧会话”，以及一个 Bot 托管会话。

### 第四步 · 找到会话并代答（M1）

17. 在 A 里说“看看这个项目有哪些会话，问旧会话昨天的结论是什么”。AI 找到旧会话并追问，没有新建会话。列表里没有 B 的会话、Bot 会话和已归档会话。
18. 让子会话做一个缺少技术细节的任务，并要求“不确定先问”。子会话用文字提问后结束，没有弹出提问卡。父会话自动回答并继续。分别用内置 Claude 和 Codex 做一次。
19. 在严格档让子会话改文件。审批卡只在子会话出现，父会话不能代批。

### 第五步 · 盯防与合并（M2b）

20. 说“同时派三个任务，全部完成后一次告诉我”。三个都完成后，父会话只启动一次，三个结果都在。
21. 重复一次，让其中一个必然失败。父会话先收到一次提前提醒，其余完成后再汇总一次，汇总里仍有失败的那个。
22. 自己在旧会话里启动一个耗时任务，再到另一个会话说“盯着旧会话，完成后告诉我”。完成后父会话自动汇报。再试一次并中途说“不用盯了”，完成后不再启动。
23. 让委派任务连续失败。最多自动处理一次，第二次失败后停止并收到系统通知。发一条消息后可以继续。

### 第六步 · 互相协作（M3b）

24. 让 A1 委派 A2，要求“后台做，有问题直接来问我”，**并让 A1 先结束本轮**。A1 空闲后，A2 能发消息给 A1，侧栏父子关系不变。再让 A1 同步等待 A2，此时 A2 来问，会得到“对方正在等你”的繁忙提示，不会卡住。
25. 要求两个会话互相等待对方完成。其中一个被明确拒绝，两边都没有卡住。
26. 要求两个会话一直互相快速回复。约第 5 次自动停下并有系统通知。到任一会话发言后可以继续。
27. 让子会话中断父会话，被拒绝。

### 第七步 · 独立 worktree（M5b、M5c）

28. 说“用独立 worktree `fix-readme` 让 Codex 改 README”。项目 A 主目录的文件不变，改动在新目录和 `delegate/fix-readme` 分支。会话仍在项目 A 下，没有新增项目条。
29. 进入该子会话亲自追问“你现在在哪个目录”，再切换到另一个 AI 问一次。始终是同一个 worktree。用 Codex 或 Claude 时，压缩会话、从某条回复新建分支，各问一次，结果相同。
30. 退出并重开 Studio，继续追问该子会话，仍在同一个 worktree。
31. 让父会话读取、追问并停掉它，均正常。在项目 B 的会话里要求读取它，被拒绝。
32. 在非 Git 项目中重复第 28 步。明确失败，没有改动原目录。
33. 归档该会话再恢复，可以继续。在目录里留下一个 `.env`，永久删除会话。目录、`.env` 和分支都还在，并有通知。另建一个完全没有改动的，删除后目录和分支都被清理。
34. 手动删除某个 worktree 目录后继续该会话。明确提示目录不可用，没有在主目录运行。
35. 让项目 Bot 按原流程执行一次 worktree 步骤并采纳结果，表现与之前一致。

### 第八步 · 重启（M6b）

36. 委派两个耗时的本地任务后退出并重开 Studio。没有会话自动运行。父会话显示提示条，列出这两个任务。
37. 输入框留一段草稿，按钮不可点且草稿还在。清空后双击“继续汇总”，只发送一条消息，父会话先读取再汇总，提示条消失。
38. 重复一次并点击“忽略”，再次重启后不再出现。
39. 委派一个远程任务后退出并重开。提示条要求核对，没有自称已中断。授权仍有效时可以读取该任务的结果；关闭该主机授权后重复一次，只能打开会话核对。

### 权限与原有能力

40. 分别在完全访问、自动和严格档执行第 20、28 步。完全访问不出现审批。严格档拒绝后，没有新会话、目录或分支。切回完全访问，下一轮直接执行。
41. 让一个启用自动交接的子会话额度耗尽并切换 AI。任务继续执行，父会话的自动次数没有被重置，AI 审核没有把委派内容当成用户的话。
42. 重做第 1 至 16 步，包括远程委派，原有表现不变。其中自动叫醒上限按新规则核对。

---

## 16. 阻断项关闭对照

| 编号  | 问题                           | 关闭章节                                     |
| ----- | ------------------------------ | -------------------------------------------- |
| B01   | 未核验草稿泄露跨项目元数据     | 5.4，测试 5.6                                |
| B02   | 自动交接把 AI 消息当成用户授权 | 5.3、8.5，测试 5.6，真人第 41 步             |
| B03   | `watch-all` 缺少完整状态机     | 3.4、7.3–7.5，测试 7.7                       |
| B04   | 审批事件与批量登记丢事件       | 6.3、6.4、7.4，测试 6.5、7.7                 |
| B05   | 持久化缺少容量、恢复和精确消费 | 3.4、6.4、13.4、13.6，测试 6.5               |
| B06   | 等待图接入时序与释放粒度       | 8.3、8.4，测试 8.6                           |
| B07   | 配额合并失真，扇出不受控       | 3.3、7.6、9.3–9.5，测试 9.6                  |
| B08   | 授权回归假阳性                 | 3.5、5.2，各单元测试                         |
| B09   | 公共服务接口不足               | 4.2、4.3，测试 4.4                           |
| B10   | 原生分支与后端能力不符         | 11.4、11.5，测试 11.9                        |
| B11.1 | 绑定缺失回退到主目录           | 10.3、10.4、11.4                             |
| B11.2 | 项目身份工具的错误副作用       | 11.2、11.6、11.7，测试 11.9                  |
| B11.3 | 清理入口不完整，可能删除成果   | 12.3、12.4，测试 12.7，真人第 33 步          |
| B12   | 远程续接失败，发送缺少幂等     | 13.3–13.6、14.4，测试 13.7，真人第 37、39 步 |

| 非阻断优化项             | 落实章节         |
| ------------------------ | ---------------- |
| 聚合结果固定轮次标识     | 7.5              |
| 列表与聚合消息截断、清洗 | 5.4、7.5         |
| 已归档目标可 `unwatch`   | 7.4              |
| 累计差异与本轮差异       | 4.3、11.8        |
| 结构化原因码             | 3.2              |
| 可观测性                 | 3.6              |
| 第 24 步口径             | 第 15 节第 24 步 |

---

## 17. 残余风险与已知限制

| 项目                           | 说明                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------ |
| 回退到旧版                     | 旧版不认识 worktree 绑定，会在主目录运行。发版说明必须写明                     |
| 标记与登记同时丢失             | 无法识别为 worktree 会话，会按普通会话运行。需要两处文件同时损坏               |
| 完全访问或允许机器访问的自动档 | worktree 只是工作目录，不是强隔离                                              |
| 装过依赖的 worktree            | 因含忽略文件而保留，需用户自己清理                                             |
| 外部进程在检查与删除之间写入   | 时间极短，无法从 Studio 完全消除                                               |
| 依赖全局 Git LFS 过滤器的仓库  | worktree 中可能只有指针文件，本次只提示                                        |
| 子会话额度耗尽后自动交接       | 重发是新的一轮，父会话先收到原轮次失败。盯防不自动转移，父会话读取时看到新一轮 |
| Codex 历史恢复、个人记忆       | worktree 会话暂不支持                                                          |
| `wake.ts` 由本地和远程共用     | M2a–M3b 改动集中，两边测试必须同时通过                                         |
