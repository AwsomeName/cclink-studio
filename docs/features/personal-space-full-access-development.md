# “我的空间”全机访问：开发要求与验收

> 2026-12-16，Claude 起草。状态：[ADR 0060](../decisions/0060-personal-space-full-machine-access.md) 已由用户确认，可以开工，尚未实现。
> 分工：Codex 实现，Claude 验收。Codex 不得修改 ADR；发现结论行不通时停下来报告。

## 用户要得到的结果

在“我的空间”的对话里说“把下载文件夹里上个月的发票整理到我的空间”，Agent 能直接完成，不再说“路径不在工作区”。

## 现状与改动点

行号为起草时的位置，以函数名为准。

| 位置                                                         | 现状                       | 要求                                                                              |
| ------------------------------------------------------------ | -------------------------- | --------------------------------------------------------------------------------- |
| `src/main/ipc/agent-ipc.ts:348`                              | 用户对话唯一入口           | 在这里正向签发；不要在 `AgentBridge.sendMessage` 内按排除法推断，后台服务也调用它 |
| `src/main/agent-core/tools/types.ts` `ToolExecutionContext`  | 没有全机事实               | 增加主进程签发的可选字段，写法参照 `workTaskPolicy`                               |
| `src/main/agent/agent-bridge.ts` `sendMessage`               | 组装运行参数               | 传递签发结果；若随后识别为 Bot、交办讨论等运行，丢弃它                              |
| `local-codex-backend.ts` 启动参数                            | `workspace-write`、禁网    | 获签发时用 `danger-full-access`；`approvalPolicy` 仍为 `untrusted`                |
| `codex-runtime-policy.ts`、`codex-permission-diagnostics.ts` | 只接受目录内沙箱           | 按本次请求核对：获签发只接受全机，未获签发只接受原值                              |
| `local-codex-backend.ts` `codexPatchStaysInWorkspace`        | 越界补丁拒绝               | 获签发时允许越界，但拒绝写 `userData`                                             |
| `local-claude-code-backend.ts` `createStudioPreToolUseHook`  | 越界文件工具拒绝           | 获签发时跳过范围检查，保留路径规范化、定时调度拦截和 broker 授权                  |
| 两个后端的提示词                                             | 要求只在工作区内找文件     | 获签发时改为：可访问全机；默认在“我的空间”工作；未指明位置的产物写在这里          |
| `src/main/fs/file-service.ts` `validatePath` 及搬移、建目录  | 越界抛 `OUTSIDE_WORKSPACE` | 获签发时放开；保留符号链接与替换检查；拒绝写 `userData`                           |
| `AgentPermissionModeMenu`                                    | 只有权限模式               | “我的空间”中增加“全机访问”状态和开关                                              |

实现约束：

- “我的空间”身份取自 `WorkspaceStateService.getFixedSpaces().personal`，与会话的 `workspaceRef` 按真实路径比较。读取失败不签发。
- 开关存入现有设置服务，建议名 `personalSpaceFullAccess`，默认 `true`。
- 沿用现有 broker、确认卡和诊断，不新增授权框架。
- CAD、EDA、视频等模块若自行检查目录，本次不改；实现报告中列出仍受限的工具。
- 诊断报告增加“文件范围：全机／当前工作空间”及未签发原因，不记录文件内容。

## 开工先验证的假设

先用真实本机 Codex 验证，不成立就停下报告，不要自行换方案：

1. `danger-full-access` 与 `untrusted` 同时使用时，非只读命令和补丁仍会发来审批，删除把关因此有效。
2. 恢复旧会话时，新沙箱参数会覆盖旧值；关闭开关后再恢复，也能收回权限。

“严格”模式现在会关闭 Codex 原生命令，保持不变，此时只靠 Studio 文件工具访问全机。

## 自动测试

- 签发矩阵：我的空间、普通项目、我的公司、Bot、交办讨论、定时任务、文章发布、图片调研；开关开与关；绑定损坏。
- renderer 传入伪造的授权字段无效。
- 两个后端：获签发时越界读写成功；未获签发时行为与现在一致。
- 越界删除不直接放行：`auto` 交给 AI 审核（ADR 0061），其他三种模式弹确认。
- 文件工具和补丁写 `userData` 被拒绝，包括经符号链接写入。
- 恢复旧会话时，权限随开关放开和收回。

## 真人验收

在真实 Studio 中操作，不用 mock。Codex 和本机 Claude 各做一遍；内置 Claude 在已配置 Key 时也做。先在 `~/Downloads/studio-access-test/` 放入测试文件。

| #   | 操作                                         | 预期                                                                      |
| --- | -------------------------------------------- | ------------------------------------------------------------------------- |
| 1   | 我的空间：读取测试目录里的文本文件           | 直接给出内容                                                              |
| 2   | 我的空间：在测试目录新建并修改文件           | 文件真实变化，自动模式下不弹确认                                          |
| 3   | 我的空间：把测试文件移动到我的空间           | 两处位置正确                                                              |
| 4   | 我的空间：运行 `curl -I https://example.com` | 返回响应头                                                                |
| 5   | 我的空间：删除一个测试文件                   | “自动”档由 AI 审核并留下记录；“除删除/终止外自动”档弹确认，拒绝后文件仍在 |
| 6   | 我的空间：只说“写一份清单”，不指明位置       | 文件写在我的空间                                                          |
| 7   | 普通项目：用文件工具执行 1、2                | 仍被拦住                                                                  |
| 8   | 关闭开关，在原会话重做 1、2                  | 文件工具被拦住；界面显示已关闭                                            |
| 9   | 重新打开开关并重启 Studio，继续原会话        | 恢复全机访问                                                              |

第 7、8 项只检查文件工具：Claude 的 Bash 在普通项目中本来就不限制路径，这是已知现状，本次不改。

## 完成标准

- 上表全部通过并记录结果；`pnpm verify` 通过。
- 同步更新 `docs/features/agent-system.md` 中“拒绝 Full Access”的描述。
- 未完成真人验收时，只能说“代码完成，待验收”。

## 本次不做

ADR 0037 的脚本、`sudo` 与外发确认；给普通项目的 Claude Bash 加沙箱；放开“我的公司”。
