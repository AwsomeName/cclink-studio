# ADR 0099 本地会话委派：Studio 自己执行，语义对齐 CodexHost

- 状态：proposed，2026-12-27。用户已认可“兼容”方向并要求由 Codex 开发。下文标注“默认取值”的两项由起草者按建议写入，用户可改。
- 扩展 [0047](0047-agy-delegation-project-folder.md)、[0066](0066-interactive-agent-handoff.md)，不改变 [0045](0045-codexhost-remote-workspace.md) 的远程会话归属，不恢复 0066 已移除的 CodexHost 接手。
- 与 [0006](0006-owned-agent-runtime-model-service-boundary.md) 的关系：只允许用户会话委派同一项目内的会话，不做通用编排、角色、群聊或任务账本。
- 验收步骤：[本地会话委派](../design/local-session-delegation-2026-12-27/README.md)。
- 架构评审与完整补齐路线：[架构评审与路线图](../design/local-session-delegation-2026-12-27/architecture-review-and-roadmap.md)（2026-12-28 采纳，推进 P0 + P1 全部能力补齐）。

## 问题

- 远程有发起、追问、读取、等待、中断五个工具。本地只有 `studio_new_session`，建完就断了联系。
- `studio_new_session(send=true)` 要求主进程当前打开的项目与新会话的项目一致（`bindTrustedConversationWorkspace`）。用户停在远程项目、全局页面或另一个本地项目时，发送失败。这与发起方使用哪个 AI 无关。
- 本地和 Studio 封装的远程工具都没有“完成后叫醒发起会话”。

## 查实：远程 `thread watch`

核对对象为 CodexHost 0.55.0 安装包，只读代码，没有向真实远端发请求。

- `/v1/thread/watch` 只在 Host 的本机接口提供，监听 `127.0.0.1`，供 CLI 和本机 HTTP/MCP 客户端使用。
- Studio 远程连接使用 `/api/ch/v1/rpc`，其方法清单不含 `thread/watch`。
- 名称相近的 `codexhost/thread/tree/watch` 用途是推送会话树快照，不登记通知，也不会叫醒会话。
- 即使能调用，`watch` 也只能通知那台电脑上的会话或客户端，不能叫醒 Studio 的本地会话。

结论：远程完成事件由 Studio 根据 `CodexHostSessionService` 已有的会话订阅触发，不依赖 `watch`，也不要求 CodexHost 改动。

## 决策

1. **本地由 Studio 执行，远程由 CodexHost 执行。** 本地委派不要求安装或运行 CodexHost。用户明确要操作本机 CodexHost 会话时，仍可使用它的 CLI，这不是默认路径。
2. **共用一套委派逻辑。** 从 `CodexHostDelegationService` 提取状态、等待、超时、快照格式、提交后不重复发起和完成叫醒。本地与远程各接一个适配层。现有 `codexhost_delegate_*` 的名称、参数和行为保持兼容。
3. **本地工具** `studio_delegate_start / send / read / wait / interrupt`，参数和返回状态与远程一致，去掉主机和项目参数。项目只取发起会话已核验的 `WorkspaceRef`。`studio_new_session` 保留，用于“帮用户另开一个窗口”，发送走同一条启动路径。
4. **启动路径。** 扩展 `AgentBridge.startStudioRun`，新增来源 `session-delegation`。新会话绑定由主进程从发起会话的可信工作空间签发，不看当前打开哪个项目，也不接受工具参数里的路径。用户在界面里手动发送的现有校验不变。不新增第二条后台启动路径，不放宽 Bot 托管会话的归属校验。
5. **可操作对象**限同一项目的普通用户会话。Bot 托管会话、Bot 主聊天、交办和专用工作会话一律拒绝。目标正在运行时，追问返回忙，不插队。
6. **权限沿用用户当前档位**，走同一套 `PermissionManager` 与授权 broker，不按 AI 降权，不加专属确认。子会话的审批和提问在子会话里由用户处理，发起方只能看到“等待审批／等待回答”。自动档的 AI 审核沿用发起会话里用户说过的原话，不把 AI 写的任务当成用户授权。
7. **完成叫醒（默认取值：自动叫醒）。** 子会话本轮结束、失败或中断时，给发起会话启动一轮，附会话链接和状态，要求先读取结果再下结论。
   - 每个被委派的轮次最多叫醒一次。发起方已通过 `wait`、`read` 或 `interrupt` 拿到终态时不再叫醒。
   - 子会话等待审批或回答时不叫醒发起会话，也不占用叫醒次数。发起方无法代为处理，由系统通知提醒用户。用户处理完、子会话结束后再叫醒。
   - 发起会话正忙时，等本轮结束再送达，多个结果合并成一次。
   - 用户在子会话里亲自发过消息，视为接管，取消该次叫醒。
   - 用户没有发新消息时，同一发起会话最多连续自动叫醒 5 次，之后只发系统通知。
   - 用户手动停止了发起会话的最近一轮时，不自动重新启动，只发系统通知。
   - 发起会话已关闭或归档时不重开，只发系统通知。
8. **并行写同一项目（默认取值：允许）。** 启动结果提示同项目还有其他正在运行的会话，不拦截，不自动建 worktree。
9. **防循环。** 主进程记录父子关系。不能委派给自己或上级会话，层级最多 3 层，与会话列表一致。不靠提示词里的标记判断。

## 状态与生命周期

| 状态                                 | 唯一所有者                                             |
| ------------------------------------ | ------------------------------------------------------ |
| 本地会话内容、轮次终态               | 现有会话存储（0057）与 `AgentRuntimeStateStore`        |
| 远程会话内容、轮次、审批             | CodexHost                                              |
| 父子关系、被委派的轮次、叫醒是否送达 | 新的主进程委派记录，只存标识和状态，不存任务与回复正文 |

- 退出 Studio 时，本地在途轮次按现有规则标为中断。重启后只对账并显示状态，不自动续跑、不自动叫醒。
- 送达前先落盘标记。崩溃后宁可漏一次叫醒，也不重复启动一轮。

## 失败处理与诊断

- 目标 AI 未安装、未登录或额度耗尽：启动失败并返回原因，不换用其他 AI。
- 已提交但读不到进度：返回 `sessionId` 和“状态未知”，提示核对，不重新发起。
- 远端离线：远程返回离线状态，本地委派不受影响。
- 诊断记录父子会话标识、来源、状态变化、叫醒结果和拒绝原因，不记录任务、回复、命令正文和凭证。

## 未采用的方案

- **本地直接用 CodexHost**：会话归属分裂，本地能力多一个外部依赖，也接近用户 12-25 移除的接手逻辑；且会割裂 Studio 本地 MCP 工具链（内嵌浏览器、CAD、Android、编辑器、数据源）与主进程统一三档权限（ADR 0062/0066）。
- **本地另写一套**：违反同类逻辑共用一套实现的规则。
- **等 CodexHost 向远程连接开放 `watch`**：它不能叫醒 Studio 的本地会话，仍需 Studio 自己送达。

## 2026-12-28 增补决策（拉齐 CodexHost 核心监督与协作体验）

经 2026-12-28 架构评审（Carbon）与用户确认，坚持“Studio 主进程自研、语义对齐 CodexHost”路线，并在首版 5 工具 + 基础自动叫醒之上，补齐以下 P0 + P1 能力以消除本地与远程的体感差距（详细论证见 [architecture-review-and-roadmap.md](../design/local-session-delegation-2026-12-27/architecture-review-and-roadmap.md)）：

1. **会话发现（`studio_delegate_list`）**：只读列出同一本地项目下未归档的普通用户会话（ID、标题、harness、状态、父子关系），排除 Bot/交办/专用会话。
2. **显式监听与批量聚合叫醒（`studio_delegate_watch`）**：`studio_delegate_start` / `studio_delegate_send` 增加可选 `watch?: boolean`（默认 `true`）；新增 `studio_delegate_watch(sessionIds, mode: 'all' | 'each', unwatch?)`，支持盯防同项目已有会话，并在 `all` 模式下等待多个并行任务全部终态后只聚合叫醒 1 次（失败或待用户处理提前触发）。
3. **叫醒配额与异常熔断（替代固定 5 次上限）**：用户在父会话主动发言重置配额；`watch-all` 聚合送达仅计 1 次；单轮用户指令后上限放宽至 12～15 次；防失控改由异常熔断兜底（连续 2 次子会话 `failed` 或短窗口高频空转立即熔断并转系统通知）。
4. **子会话提问统一走文本 + 父会话 `send` 代答**：不新增专用 `answer` 工具；在 `session-delegation` 委派轮次下对内置 Claude 也禁用 `AskUserQuestion`，与本机 Codex/Claude 一致采用文本输出结束本轮，由父会话被叫醒后通过 `studio_delegate_send` 代答常规技术问题，权限审批卡仍严格交由真人处理。
5. **可选 `worktree` 隔离**：将 `BotWorktreeManager` 下沉为公共 `WorkspaceWorktreeService`，为 `studio_delegate_start` 增加可选 `worktree` 分支短名参数（不自动合并），快照返回 `{ path, branch, base }`；同时做好 worktree 路径与主仓库的同项目归属核验及生命周期/清理约束。
6. **放开同项目对等互派（A ↔ B）**：解耦“新建子会话创建树（仍限 3 层防窗口裂变）”与“已有普通会话间 `send`/`watch` 协作”，运行时改用**在途等待环检测**防死锁，并由参与协作链路的**共享叫醒配额与速率熔断**防止双 AI 无限乒乓。
7. **跨重启边界维持不变**：普通会话退出仍回收子进程、重启绝不自动启动 AI；仅对 `outcome === 'restart'` 的中断委派在父会话展示静态续接提示条，由用户手动点击触发汇总。真正跨重启的持久工程督导归属项目 Bot Supervisor。
