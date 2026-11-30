# ADR 0032：Agent 输入框 “/” 命令与后端原生命令透传

- 状态：accepted（2026-11-30 用户确认“要透传原生命令”，并审阅后确认本 ADR）
- 扩展现有 “/” Skill 菜单（`BuiltinAgentSkillRegistry`，只有内置 `grill-me`）；
  不改变 ADR 0028（停用 Codex ACP）与 ADR 0030（agy 只用于 Owner 纯文本步骤，不进 Agent 面板）。

## 问题

用户在 Codex、Claude Code 里习惯用 “/” 调命令。Studio 的 “/” 目前只列 1 个内置 Skill，
没有命令；直接发送 `/compact` 之类文字时，Claude Code 后端可能自行解释，Codex 后端只会把它当普通文字，
两个后端行为不一致，用户也看不出哪些 “/” 真的会执行。

“原生命令” 在两个后端里不是一回事：

| 后端                     | 命令从哪来                                                                                                                                                                  | 怎么执行                                                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Claude Code（Agent SDK） | `Query.supportedCommands()` 返回 `{name, description, argumentHint}`，覆盖内置命令、`.claude/commands`、Skill；会话中变化时推送 `system/commands_changed`，客户端须整表替换 | `/name args` 作为 prompt 发送，SDK 自行执行                                                                                  |
| Codex（app-server）      | `/model`、`/review`、`/compact` 等是 Codex TUI 客户端功能，app-server 不解释斜杠文本                                                                                        | 只能逐个映射到 app-server 方法；Studio 现有 Codex 后端只用 `thread/start`、`thread/resume`、`turn/start`，手动压缩明确不支持 |

## 决策

1. **一个 “/” 菜单，分三组**
   - **Studio 命令**：由 Studio 执行，两个后端行为一致。首批只覆盖面板已有动作：
     `/new`、`/compact [说明]`、`/model`、`/runtime`、`/permission`、`/diagnostics`。
   - **后端原生命令**：标注来源后端（Claude Code / Codex）与参数提示。
   - **Skill**：保持现有挂载语义（选中后挂到会话，不立即执行）。
   - 同名时 Studio 命令优先；原生同名命令以 `/claude:name`、`/codex:name` 显式选择。
2. **命令目录由主进程会话 backend 拥有**
   - 每个 backend 新增可选能力 `listCommands()`，返回
     `{ name, description, argumentHint, source, execution }`，`execution` 为
     `prompt`（原样作为 prompt 发送）或 `method`（主进程调用某个协议方法）。
   - Claude Code：初始化后读 `supportedCommands()`，收到 `commands_changed` 整表替换；不在渲染进程缓存第二份。
   - Codex：只列 **本机实测可用** 的映射项；未验证的命令不出现在菜单里，不做“能选但无效”的假命令。
   - 渲染进程通过有界、类型化 IPC 只读该目录；目录条目只含名称、说明、参数提示与来源标签，不含文件内容、路径之外的本机信息。
3. **执行走现有 send 链路**
   - 选中原生命令只把 `/name ` 补进输入框，用户补参数后回车发送。
   - 主进程按目录里的 `execution` 决定发送方式；渲染进程不得自行把任意 `/xxx` 拼成协议调用。
   - 消息流显示“已执行 /name（Claude Code 原生）”，结果沿用现有事件流与长 Run 生命周期。
   - 当前后端不认识的 `/xxx`：照常作为文字发送，并在输入区提示“不是当前后端命令”。
   - 切换后端时目录随之切换；输入框残留的原生命令若新后端不支持，提示而不自动发送。
4. **状态与权限拦截名单（默认拒绝透传）**
   以下命令会改变后端会话、模型、权限或配置，透传后 Studio 的对话记录、模型选择、会话 ID 或工具确认
   会和后端分叉。它们 **一律不透传**：有 Studio 等价实现的改走 Studio 命令，其余从菜单隐藏，手打时拒绝并说明原因。
   - 会话与上下文：`clear`、`reset`、`new`、`resume`、`compact`、`rewind`、`exit`、`quit`
     → `/new`、`/compact` 走 Studio；其余拒绝。
   - 模型与运行环境：`model`、`fast`、`output-style`、`config`、`status-line`、`terminal-setup`、`vim`
     → `/model` 走 Studio；其余拒绝。
   - 权限与扩展面：`permissions`、`approvals`、`mcp`、`hooks`、`agents`、`add-dir`、`sandbox`、`ide`、`install-github-app`、`plugin`
     → 一律拒绝，避免绕过 Studio 的工具确认与权限模式。
   - 账号：`login`、`logout`、`upgrade`、`privacy-settings` → 一律拒绝。
     名单在主进程维护，按命令名匹配（忽略大小写与 `后端:` 前缀）；新版本后端出现未知 **内置** 命令时默认不透传，
     经验证后再加入允许清单。用户自定义命令与 Skill（`.claude/commands`、用户/项目 Skill）不受“内置默认拒绝”影响，但受下一条约束。
5. **项目内命令与 Skill 文件**
   - 来自项目目录（如 `.claude/commands`、`.claude/skills`）的条目可能由他人提交，内容会注入给 Agent；
     菜单标明“项目”来源，同一文件内容哈希首次执行前确认一次，内容变化后重新确认。
   - 用户目录来源标“个人”，无需确认。
6. **Codex 映射需本机实测后逐项开放**
   - 首批候选：`/compact`（若当前 app-server 版本提供压缩方法）、`/review`（若提供 review 方法）、
     Codex 个人 prompts / skills 的展开。每项在固定 Codex 版本上实测通过才加入映射表，并在本 ADR 附实测表。
   - 实测前，Codex 对话里的 “/” 只显示 Studio 命令与 Studio Skill。

## 不变量

- Studio 仍是对话、会话 ID、模型选择、权限模式的唯一状态所有者；任何透传都不得在后端单方面改变这些事实。
- 原生命令目录缺失、后端未启动、命令列表获取失败时，“/” 菜单降级为 Studio 命令 + Skill，发送链路不受影响。
- 透传不放宽工具确认：原生命令触发的工具调用仍经过现有权限确认。
- preload 只暴露只读目录查询与现有 send；不暴露“按名称调用任意协议方法”。

## 失败与诊断

- 目录获取失败、被拦截、首次确认被拒绝，都以可见提示说明原因，不静默吞掉输入。
- 诊断日志记录：当前后端、目录条目数、目录版本（`commands_changed` 次数）、最近一次被拦截的命令名；不记录参数原文。

## 验收

- 用户功能（真实应用）：
  1. Claude Code 对话里输入 `/`，看到 Studio 命令、Claude Code 原生命令（含个人 `.claude/commands`）与 Skill 三组；执行 `/review` 得到结果。
  2. 输入 `/clear` 被拒绝并提示用 `/new`；执行 `/new` 后 Studio 对话列表与后端会话一致。
  3. 项目 `.claude/commands` 里的命令首次执行要求确认，确认后执行。
  4. Codex 对话里 `/compact`（实测开放后）能执行；未开放的 Codex 命令不出现在菜单。
  5. 切换 Claude Code ↔ Codex，菜单随之变化，残留命令只提示不发送。
- 工程门禁：目录解析、拦截名单匹配、IPC schema、菜单分组与键盘行为的单测；受影响 smoke 通过。

## 备选方案

- **不透传，只做 Studio 命令**：最安全，但用户在 Claude Code 里的自定义命令全部不可用。用户已否决。
- **把 `/xxx` 原样发给所有后端**：实现最省，但 Codex 不解释斜杠文本，`/clear` 等会让后端与 Studio 状态分叉，工具确认也可能被绕过。拒绝。
- **渲染进程直接读 `.claude/commands` 等目录**：违反渲染进程不直连文件系统的约束，也会与后端目录形成第二份事实。拒绝。
