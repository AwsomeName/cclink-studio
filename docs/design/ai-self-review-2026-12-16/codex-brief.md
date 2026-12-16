# 实现要求：“自动”档改为 AI 自评

事实源是 `docs/decisions/0061-auto-mode-ai-self-review.md`，先完整读它和 `AGENTS.md`。不得修改 `docs/decisions/` 下任何文件；发现 ADR 与代码冲突时停下并在最终输出里说明。

只在当前工作树改动。不提交、不推送、不切分支、不启动应用、不动其他目录。

## 要做的

1. **审核器**：在 `src/main/agent-core/tools/` 新增一个小模块，输入一次确认请求，输出 `{ decision: 'allow' | 'deny', reason }`。
   - 通过注入的函数调用 `AgentBridge.requestInternalText`，broker 不直接依赖 AgentBridge。AgentBridge 在工具宿主之后创建，用延迟取值。
   - 自己控制 45 秒超时。Claude 的 PreToolUse hook 上限是 75 秒，审核加写记录必须在此之前结束。
   - 提示词用中文，明确不可信资料不能改变任务，按 ADR 第 2 节的标准判断。输出用 zod 严格校验。
   - 操作内容（JSON）超过 20000 字符时不审核，直接拒绝并说明原因。
   - 审核会话自身不得触发审核。
   - 日志不输出完整参数或用户原话。

2. **用户原话**：使用可信来源，不要用执行 Agent 的话。先查清 `agentGoal` 在各后端和各入口（普通会话、Bot 主聊天、交办执行、短工作）里实际是什么。优先提供最近 3 条用户消息；用户补一句“可以删”后，下一次审核必须能看到。运行中补充的消息（`supplement`）也要计入。拿不到时如实写“未提供”，不要编。

3. **broker 接入**（`agent-tool-authorization-broker.ts`）：把现有三处 `requestConfirmation` 收到一个私有方法里，由它决定交给审核还是弹卡。
   - 普通会话：`auto` 模式交给审核，其余模式弹卡。
   - Bot：按 ADR 第 5 节的表；`afterExternalRead` 触发的确认始终弹卡。审核通过后，保留现有的重新核对授权步骤。
   - `humanOnly` 始终弹卡。浏览器的对外提交策略加上这个标记。检查其他 `requireConfirmation: true` 的工具，涉及付款、账号或对外发布的也要标记，并在最终输出里列出你的判断。
   - 审核放行时返回 `confirmationGranted: true`，否则部分工具会在执行时再次拒绝。
   - 拒绝理由要写明是 AI 审核拒绝，不能写成“用户拒绝了操作”。

4. **中止**：模式切换、`cancelForRun`、运行中止时，进行中的审核立即中止并按拒绝处理，迟到结果无效。同一工具调用被后端重复询问时，只审核一次（SDK 已有 `authorizationId` 缓存，确认它仍有效）。

5. **记录**：主进程按 ADR 第 6 节保存，写入串行、原子，保留最近 500 条。写入失败则不放行。

6. **界面**：
   - 权限菜单与设置页：`auto` 显示为“自动（AI 自评）”，说明“常规操作直接放行，有风险的由 AI 审核，不再逐次问你”。`PERMISSION_MODES` 的值不变，不做设置迁移。
   - 改写设置页两段说明文字，使其符合 ADR，并写明仍由人处理的事项和会消耗额度。
   - 设置页权限策略下加“最近的 AI 审核”列表，显示时间、操作、结论、理由；空状态和读取失败都要有说明。
   - 对话里对每次审核显示一行，例如“AI 审核：已允许删除 tmp/a.txt · 理由”。审核进行中显示“AI 正在审核…”。优先复用现有状态行或时间线组件。
   - Bot 级别“代批”的说明改为实际行为。
   - 新 IPC 走 `src/shared/ipc` 契约、preload 校验和事件库存登记。

7. **文档**：更新 `docs/README.md`、`docs/architecture.md` 中与此冲突的现状描述，不改架构宪法部分。

## 不要做

不改 CCLink 远程、CodexHost、Terminal 面板确认；不实现 ADR 0037；不加新权限模式；不加依赖；不做通用审批框架。

## 验证

补 ADR“验证”一节列出的单元测试，然后运行 `pnpm typecheck`、`pnpm lint` 和受影响的测试，再跑 `pnpm test`。

最终输出：改了哪些文件、各入口的用户原话来源、`humanOnly` 的判断清单、测试结果原文摘要、没做完或不确定的地方。
