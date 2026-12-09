# CodexHost 项目内对话面板

## 用户验收

1. 打开 CodexHost 远程项目，在右侧新会话中刷新 AI 状态。清单应匹配这台机器，未就绪项显示原因且不能选择。首次选择未验证 AI 时取消提示，应保留原选择；再次选择并确认才切换。
2. 输入首句。在尚未开启对话的机器上核对整机风险提示，先取消，再重新发送并确认。创建会话后，顶栏与输入区应显示锁定的 AI。用会话下拉或侧栏切换和新建会话。
3. 在同一面板查看消息和工具详情。原生 Codex 审批选择“拒绝并停止本轮”，核对中断结果；对外部 AI 选择“拒绝”，以远端快照核对后续状态。多选和自定义回答按问题 ID 提交。
4. 从另一端追加消息或处理审批，检查“同步追加”和审批关闭提示。断线时不能发送或应答；重新连接后观察快照。遇到结果未知时点击刷新文件树；远端删除会话后清理本地索引。退出 Studio 不会主动停止远端任务。

## 实现边界

右侧会话使用 AgentPanelView 的顶栏、时间线、工具、审批、问题和输入区。CodexHost controller 投影主进程快照，通过原有 IPC 执行交互。renderer session store 仍拥有会话选择、快照与同步提示。本地 Agent store、Bot 算力位和远程文件访问接口均沿用既有边界。

主进程读取插件清单并 inspect 原生 Codex 和对话插件；创建 Thread 前重新核验该机的所选 ID 与权限。旧索引可按原 ID 恢复。权限来源和交互模式选择见 [0.37.1 源码核对](../../research/codexhost-local-test-2026-12-06.md)。

## 验证范围

单元测试覆盖视图投影、控制器回调、动态运行时、IPC 参数和持久化兼容。真实桌面布局、实际 CLI 审批、跨端同步及断线恢复需在真实机器按上述步骤验收。两个真机脚本保留原检查含义；P2/P4 脚本使用的“选择 AI”标签沿用。

本 worktree 的 57 项定向测试通过。全量默认运行中有 29 项失败，15 项在单独复跑后通过，其中 10 项使用 60 秒测试超时。另 13 项下载目录用例需要在用户主目录建立临时目录，1 项 Claude 子进程隔离用例需要嵌套 macOS sandbox-exec；本次环境拒绝了这两类操作。

## 改动文件

- `docs/decisions/0045-codexhost-remote-workspace.md`
- `docs/design/codexhost-conversation-2026-12-06/unified-panel.md`
- `docs/research/codexhost-local-test-2026-12-06.md`
- `scripts/codexhost-remote-conversation-smoke.mjs`
- `src/main/codexhost/codexhost-session-ipc.test.ts`
- `src/main/codexhost/codexhost-session-ipc.ts`
- `src/main/codexhost/codexhost-session-service.test.ts`
- `src/main/codexhost/codexhost-session-service.ts`
- `src/main/codexhost/codexhost-session-store.ts`
- `src/renderer/src/assets/main.css`
- `src/renderer/src/components/agent-panel/agent-panel-view.tsx`
- `src/renderer/src/components/common/ConversationMessageRenderer.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostAgentPanel.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostInteractionCard.test.tsx`
- `src/renderer/src/features/codexhost-workspace/codexhost-controller.test.tsx`
- `src/renderer/src/features/voice-input/use-composer-voice-input.ts`
- `src/shared/codexhost-session.ts`
- `src/shared/ipc/codexhost-workspace.ts`

## 新会话 AI 选择与同步追加标识

打开新会话即显示原生 Codex。连接在线且完成机器对话授权后即可发送。下拉框用禁用项显示外部 AI 正在读取或读取失败的原因。外部插件并发检测，每项限时 8 秒，超时项显示“远端检测超时”。

Renderer 的会话 store 按会话在内存中暂存 Studio 的首句和后续发送文本。新用户项按相同文本逐条核销，同一 Host epoch 中其余新增用户项显示“同步追加 ·”。匹配、发送失败、60 秒超时或移除会话时清理对应记录，队列不进入日志或诊断。同时从两端发送完全相同的文本时，先出现的匹配项会被归为本端。

真机验收时，打开新会话，检查 2 秒内可以选择 Codex；从 Studio 连发两轮，再从 Web 向同一会话追加一句，检查仅 Web 消息带同步标识。
