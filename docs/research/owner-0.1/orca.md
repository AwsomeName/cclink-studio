# Orca：把 Bot 当协调者，把 worker 放进各自的 worktree

2026-12-03 · Owner 独立调研。对象是 [stablyai/orca](https://github.com/stablyai/orca)（MIT，Electron 桌面 + iOS/Android 配套 App，本次读的是 `main@dee11f87`，package 版本 1.4.214）。依据 README、`docs/site` 中的 [Orchestration 文档](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/cli/orchestration.mdx)、[orca.dev/docs/bots](https://orca.dev/docs/bots) 与 [安全说明](https://orca.dev/docs/bots/security)，以及 `src/main/bots/bot-preamble.ts`、`src/main/runtime/orchestration/` 源码。未运行上游产品。

**结论：** Orca 和 Owner 在“协调者派人手、人手交回、只在必要时找人”这一层高度同构，许多状态规则几乎一致；根本差异是**谁判定完成**。Orca 的 Bot 读完 worker 回报后自己关单，`done means` 只是写给模型看的文本；Owner 要按约定逐条核对证据、引用能定位到原文才算交付。借鉴它的派工围栏、等待语义和重试上限，不引入代码，不改 Owner 0.1 “一件事务一个 Owner”的边界。

## 用户怎么用

Orca 本体是面向编程的多 Agent IDE：每个任务一个 git worktree，里面跑 Claude Code、Codex 等 CLI Agent，配套 diff 批注、PR、CI 回灌。和 Owner 相关的是其上两层：

| 层 | 用户看到什么 | 对应 Owner 的什么 |
| --- | --- | --- |
| **Orchestration**（实验功能） | 一个协调 Agent 把大任务拆成 Task，`worker-start` 在当前或新 worktree 启动 worker，worker 完成后交回 `worker_done` | Owner 派执行会话 A/B、收回执 |
| **Bots** | 侧栏 Bots 区，每个 Bot 有名字、头像、`SOUL.md`（身份与职责）、`MEMORY.md`（长期记忆）、连接器和定时任务。可以从桌面聊天、Slack、GitHub、Linear、Webhook、定时器、手机上找它干活 | Owner 主对话 + 事务列表；但 Bot 是长期存在的“员工”，跨很多件事 |
| **Items**（Bot Home） | 每件交付或决定一张卡：`Needs you / In progress / Waiting / Planned / Closed`，卡上有 `done means`、worker 链接、PR 链接和评论 | 事务 + 约定 + 待决卡 |

典型路径：在 Slack 里 @某个 Bot 修 bug → Bot 建 Item、在新 worktree 启动一个 Codex worker → worker 开 PR 并负责到 CI 通过 → Bot 在原 Slack 线程回一句结果；需要人拍板时 Item 进入 Needs you，用户在桌面或手机上点建议回复或自己写。

## 与 Owner 逐项对照

| 维度 | Orca | Owner（当前事实源：`docs/features/ai-employees.md`） | 判断 |
| --- | --- | --- | --- |
| 负责单位 | 一个 Bot 长期存在，同时管理许多 Item | 一件事务一个 Owner，事务结束责任结束 | **不跟**。Bot 等于我们明确不做的“员工档案”；`SOUL.md/MEMORY.md` 属于角色领域，不属于 Owner |
| 拆分与人手 | Task DAG + 多个 worker 并行，每个在各自 worktree；“已有 worker 在做就发消息给它，不另开” | 按依赖续用或新开会话；0.1 同时只跑一个 | 续用规则一致。并行需要隔离的执行环境，Orca 用 worktree 解决；我们的调研类事务主要是只读，不必照搬 |
| 完成判定 | worker 发 `worker_done`（finished 就算 `succeeded`，结果差也写在正文）；Bot 认为 `done means` 满足就自己 `item done` | 回执逐条按派工单验收；引用全部核对通过、成品落盘才算已交付 | **我们更严，保持**。Orca 把“运行完成”和“业务达成”分开（`succeeded` ≠ 结果好）这一点值得写进我们的回执模型 |
| 防过期回执 | `worker_done` 必须带 `taskId + dispatchId`，只有当前 dispatch 有完成权；旧重试不能完成错的那次 | “旧或重复的回执不能覆盖较新的判断” | 思路相同，Orca 用 dispatch ID 做硬围栏，可对照检查我们是否也按“运行 ID”而不是“会话 ID”去重 |
| 不回报就退出 | worker 未报 `worker_done` 就退出 → 该次 dispatch 失败，Task 退回 `ready`；连续失败触发熔断（`circuit_broken`）交还协调者 | 中断且不能核对的保持“待核对”，不自动重试有副作用的动作 | 熔断上限值得借：同一步连续 N 次无有效回执就停下转人，而不是无限补查 |
| 等人 vs 等外部 | `Needs you` 只给主人；`Waiting` 只给“等 CI、等配额、等别人”，并且**必须写明什么会唤醒它**；自己的 worker 在跑就是 In progress | 事务状态 / Owner 动作 / 执行终态三者分开；“发现缺证不等于等用户” | 一致。可借“进入等待必须登记唤醒条件”，杜绝挂着“进行中”实际上没人在跑 |
| 待决问题 | `ask` 立即返回 pending；decision gate 首个答案生效，重复同答成功，不同答案报 `answer_conflict` | 只有明确选择才算决定；阅读、提问、返回不消耗待决卡 | 一致。`answer_conflict` 这种幂等语义可直接作为待决卡的验收项 |
| 重试上限 | `watch-pr` 修复最多 2 轮，之后停下找主人 | 一次执行最多五轮取证 | 方向一致 |
| 权限 | 会话权限四档（默认 Full access）；可选“允许协调者代批 worker 的权限请求”，用户仍看到 Allow/Deny，先到先得。安全文档承认很多规则只是“告诉了 Bot，无法强制” | 权限按事务收窄，偏好不带权限，本地目录两步确认，可撤销 | **我们更严，保持**。Orca 的“谁可以找它”在云端强制，其余靠提示词 |
| 落盘与恢复 | 编排状态在主进程 SQLite（已迁移到 v52）；Bot 文件是 Markdown；macOS/Linux 重启后聊天可续 | 事务目录四份 Markdown + `资料/` `交付物/`，重启不重复派工 | 我们的“离开 Studio 也能读懂”更贴近用户；Orca 的 SQLite 更适合高频并行，不需要跟 |
| 入口 | 桌面、手机、Slack、GitHub、Linear、Webhook、定时 | 桌面顶栏 / 侧栏事务树；CCLink 远程客户端另有手机入口 | 外部渠道交办是后续题目，0.1 不做 |
| 后台主动工作 | Bot 内置“Look around”（只读巡查，工作日每 4 小时）和夜间记忆整理 | 不做；长期任务模式另行设计（`docs/project-memo.md`） | 与长期任务模式对照，不归 Owner |

## 可借鉴（按价值排序）

1. **运行级围栏。** 每份回执必须带“哪件事务、哪一步、哪次运行”，只有该步当前那次运行能推进状态。复核我们现在是否存在“同一会话的旧运行回执覆盖新判断”的路径。
2. **无有效回执的熔断。** 同一步连续两次运行结束却没有可核对的回执，停止续派，转为待处理并写明原因，而不是继续补查到五轮上限。
3. **等待必须登记唤醒条件。** 事务进入“等外部”时写清在等什么、靠什么醒来；写不出来就不能标等待，也不能留在“进行中”。
4. **“运行完成”与“结果合格”分开记。** 执行会话报告“做完了但没找到”是成功的运行、失败的取证，看板上两个字段分别显示。
5. **待决卡幂等。** 首个明确答案生效；同答重复提交无副作用；不同答案提示冲突，不悄悄覆盖。

## 不借鉴

- **长期 Bot 身份与记忆**（`SOUL.md`、`MEMORY.md`、每日巡查）：违背“一件事务一个 Owner、不建员工档案”。若以后要做，应归角色领域并另立 ADR。
- **协调者自判完成**：Orca 依赖模型自觉对照 `done means`，正是我们用证据核对要避免的。
- **默认 Full access、协调者代批权限**：与权限按事务收窄冲突。
- **worktree 并行与 PR 闭环**：Orca 面向写代码，Owner 0.1 首场景是只读调研；等 Owner 承担写代码事务时，再按 Studio 现有 Git/worktree 能力评估，不搬它的 SQLite 编排账本（会成为第二状态所有者）。

## 下一步建议

把可借鉴 1–3 当作 Owner 现有实现的**检查项**而非新功能：先在 `src/main/owner/` 与 Agent Run 回执链路里核对是否已满足，缺的补成小修并加到 [`owner-workbench-sidebar.md`](../../testing/owner-workbench-sidebar.md) 的真人验收（例如：手动中断执行会话两次，看事务是否停下转人且不重复派工）。
