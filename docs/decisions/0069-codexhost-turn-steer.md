# ADR 0069 在已授权的 CodexHost 会话中改变方向

- 2026-12-18，用户确认[会话级交互](../design/session-steer-2026-12-18/README.md)中除 CCLink 远程外的范围。本条只补充 [0045](0045-codexhost-remote-workspace.md) 和 [0058](0058-codexhost-remote-threads-as-session-list.md) 的对话方法白名单。
- 验收时，在执行中的远端会话用 Enter 排一条消息，再用 ⌘ Enter 改变当前方向。检查原轮次的接收回执、后续输出、已有队列和新草稿。切换项目或任务后，旧指令不能送到新任务。

## 决定

沿用会话命令 `agent.supplementCurrentRun`。在已开启对话的机器上放行 `turn/steer`。主进程只接收经过校验的项目引用、会话、连接代次、轮次、消息 UUID 和有界纯文字，复核项目归属、写入权、会话权限及远端快照。只允许已有的活动轮次。不开放通用 RPC，不自动授权、创建新会话或重试。

CodexHost 拥有执行事实。Studio 通过 `expectedTurnId` 锁定目标。其他远端 AI 还须声明支持严格指定目标，并传 `codexhostSteerStrictTarget`，防止过期指令被转成排队消息。回执匹配原轮次才显示原轮已接收。若远端明确返回 `delivery: newTurn` 和另一轮次，则显示停止后继续，暂停原队列。超时或回执不符时标明未确认并暂停原队列，交由用户核对。消息去重随原轮次和会话释放，诊断不含正文。

实际范围见[验收记录](../testing/agent-follow-up-actions.md)。CCLink 远程维持原行为。
