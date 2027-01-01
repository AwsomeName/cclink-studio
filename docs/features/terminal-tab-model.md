# Terminal Tab 模型与权限审计

## 会话读取终端输出

用户在原会话挂载终端后才可请求其输出，多个候选先询问，选区只分享所选片段。移除挂载即撤销读取权，清屏使旧游标失效。读取不授予输入或执行权限。远端核对原主机、项目、进程和在线能力，不回退本机。真实在线配对仍待[专项验收](../design/terminal-output-2026-12-21/README.md)。

> 本地和远端入口共用 Terminal 生命周期。交互终端的授权不转移给 Agent。

## 结论

CCLink Studio 默认提供免登录的本地受控 Terminal：本地 PTY、本地 shell、权限确认、审计、
session 状态、输出事件和只读诊断。用户进入已登录、已配对的 CCLink 远程工作空间时，同一套
Terminal 状态机可以选择 CCLink 远程 PTY adapter；远程能力失败不得影响本地 Terminal。

官方单命令执行、通用直连网络 runtime 和客户端 entitlement 安全边界仍不属于本地默认能力。
CCLink 远程 PTY 只能通过 Studio 统一 Terminal adapter 接入，不得复制 Tab、session、审计或
生命周期状态。

## 产品定位

Terminal 是当前工作空间里的高风险 Tab 类型，不是全局黑箱，也不是 Agent 隐式执行命令的后门。

用户心智：

- 本地工作空间打开的是本机 Terminal。
- CCLink 远程工作空间打开对应 Agent 的远程 Terminal。CodexHost 仅在支持该能力的直连主机上提供[交互终端](../decisions/0091-codexhost-terminal.md)，Relay v2 和共享目录不可用。
- Terminal 默认从当前工作空间路径启动。
- Terminal 跟 Markdown、Browser、Android、Conversation 一样，是工作空间内的工作现场。
- 后台进程可接回。已结束会话保留只读画面，点「继续」会创建新 Shell。

它不应该成为：

- 脱离工作空间的全局 shell。
- 没有权限确认的 Agent 执行通道。
- 没有审计的后台任务系统。
- 脱离 CCLink 远程工作空间和统一权限审计的通用网络 root shell。

## 终端列表与 L1 续接

左侧「终端」打开当前工作空间的列表。点「已打开」切换标签，点「后台运行」接回原进程。历史按更新时间倒序展示，每次显示 20 条，已被续接的来源折叠。点历史行只读查看画面和命令记录，点「继续」或只读页的「继续此终端」才启动新会话。「新建空白终端」跳过历史。远端不支持 PTY 时仍能查历史，列表提示原因并禁用新建和继续。

- 新进程使用独立的会话和审计标识。默认从原始工作目录启动，符合 L2 条件时优先恢复上次目录。不会恢复 Shell 变量、运行中的命令或重跑消息代码块。CodexHost 只提供「另开终端」。
- 应用退出前标记仍存活的会话，启动时清理崩溃遗留进程并标记已结束的记录。只有切到应用结束的普通本地项目 Shell 才自动续接，每个来源尝试一次。首次挂载时，若非空闲标签既没有恢复快照，也没有本次运行的输出投影，先按会话 ID 单独核对。记录已淘汰或核对失败时保留错误状态，禁止按旧 ID 启动。失败可手动继续。用户自行退出、SSH、ADB、Colab、CCLink 和消息代码块只手动继续。
- 列表用 `listSessionSummaries`，打开时用 `readSession` 取单条快照。只读页优先用 `readHistory`，记录淘汰或当前段输出已清空时使用只读标签快照。主进程逐段校验工作空间和运行环境，最多读取 50 个会话、取最近 2 MiB 输出。读取超过 2 秒时提示失败并继续启动。
- 画面只回放到 xterm。复位屏幕模式、写完历史分隔线后再启动。有最近目录时根据启动回执在同一行补充实际目录，然后才接入输入和新输出。Agent 挂载只允许读取当前会话的输出。清屏移除当前标签的历史引用，保留主进程中的关联。主进程单会话最多 1200 块，加载和结束时按 32 MiB 总预算清空最旧的终态输出，保留元数据。活跃输出本身超出预算时，等会话结束再清理。会话数量另有 300 条保留上限，优先保留活跃会话。

## L2 本地 Shell Integration

在 macOS、Linux 的普通本地 zsh 或 Bash 中，执行 `cd` 回到提示符后，侧栏会显示最后目录和最近命令。打开只读历史页可查看续接链最近 300 条命令。点「继续」或重启后激活可自动续接的标签，新进程优先从最近一次上报的绝对目录启动。目录已删除或变成文件时，回到工作空间根目录，分隔线显示「原目录已不存在，已回到 …」。新建空白终端仍从原始目录启动。

- `runtime.cwd` 保持工作空间根目录。主进程沿已校验的来源链查找 `lastCwd`，读取历史时检查目录，启动时重新核对。只有启动参数 `startCwd` 影响新进程。旧记录缺少这些字段时沿用 L1。
- zsh 在执行前上报命令，Bash 在下次提示符按历史编号上报。Bash 关闭历史、忽略命令或命令没有返回提示符时，记录可能不完整。Studio 不改 `HISTFILE`，↑ 和 Ctrl+R 仍使用用户原生历史。
- 不从键盘输入猜测命令。前导空格命令和 `read -s` 的密码输入不进入结构化记录。常见密钥在写入命令记录前遮罩。终端回显、程序输出、原生历史仍可能包含敏感内容，避免直接在命令行输入密钥。
- SSH、ADB、Colab、CCLink、CodexHost、指定程序和消息代码块不注入，代码块仍由 `submitCommand` 记录。Windows、其他 Shell、脚本准备失败或设置 `CCLINK_STUDIO_SHELL_INTEGRATION=0` 后启动 Studio 时，沿用原启动方式。

实现边界见 [ADR 0112](../decisions/0112-terminal-shell-integration.md)。验证时可创建含空格、分号和中文的子目录，进入该目录运行 `pwd`，退出并点「继续」，核对分隔线和 `pwd`。再次退出，在外部删除该空目录后继续，核对回退提示和实际目录。

## 共享模型

共享类型位于 `src/shared/terminal.ts`。

核心结构：

```ts
interface TerminalTabRef {
  runtime: TerminalRuntimeRef
  permissionPolicy: TerminalPermissionPolicy
  status: TerminalStatus
  closePolicy: TerminalClosePolicy
  sessionId?: string
  resumedFromSessionId?: string
  processId?: string | number
  auditLogId?: string
}
```

本地默认 runtime 边界：

```text
runtime
├─ location: local
├─ transport: local
├─ backend: local-shell
├─ workspaceRef
├─ cwd
└─ shell
```

可选 CCLink 远程 runtime 边界：

```text
runtime
├─ location: remote
├─ transport: cclink
├─ backend: remote-shell
├─ RemoteWorkspaceRef
├─ endpointId
└─ cwd
```

约束：

- `workspaceRef` 必填。
- `cwd` 默认使用当前工作空间路径。
- 没有工作空间时，Terminal 可归属未归档/global workspace，但必须明确 cwd。
- Studio 不创建通用 `network` runtime；远程执行只使用绑定 `RemoteWorkspaceRef` 的
  `cclink` adapter。

## 权限策略

下列命令策略只描述 Terminal 自己的命令检查。Agent 调用仍按[当轮三档授权](../architecture.md#授权与状态边界)核对目标、工具和操作。

权限判定位于 `src/main/terminal/terminal-permission.ts`。

```text
permissionPolicy
├─ mode: read-only | ask-every-command | ask-risky-command | trusted-session
├─ requireConfirmationFor
├─ allowlist
└─ denylist
```

默认建议：

| 场景                  | 默认模式                   | 说明                               |
| --------------------- | -------------------------- | ---------------------------------- |
| 用户手动本地 Terminal | `ask-risky-command`        | 读命令可直接跑，写/破坏/提权需确认 |
| Agent 发起命令        | `ask-risky-command` 或更严 | 不能继承用户手动 Terminal 的宽权限 |
| 只读诊断              | `read-only`                | 只允许低风险查看命令               |

风险分类：

- `read`：查看状态，不改变文件或系统。
- `write`：写文件、改配置、安装依赖。
- `network`：访问外网、下载、上传。
- `destructive`：删除、覆盖、清库、格式化、kill 大范围进程。
- `privileged`：sudo、系统权限、钥匙串、证书、系统服务。
- `unknown`：无法分类，必须按高风险处理。

判定顺序：

1. 空命令直接拒绝。
2. `denylist` 优先。
3. `allowlist` 次之。
4. 再按风险和模式判定。

`allowlist` 不是万能钥匙，只能放行明确命令前缀，不能替代审计。

## 确认链路

确认服务位于 `src/main/terminal/terminal-confirmation-service.ts`。

职责：

- 生成带 `id / createdAt / expiresAt` 的确认请求。
- 通过 `terminal:requestCommandConfirmation` 发给渲染进程。
- 用户允许后继续执行。
- 用户拒绝、窗口销毁、发送失败、服务销毁或 60 秒超时后拒绝。
- 写入确认相关审计事件。

已接入：

- `src/main/ipc/terminal-ipc.ts`
- `src/preload/index.ts`
- `src/renderer/src/bootstrap/use-terminal-events.ts`
- `src/renderer/src/stores/terminal-store.ts`
- `src/renderer/src/components/agent-panel/terminal-confirmation-view-model.ts`
- `src/renderer/src/components/agent-panel/AgentPanel.tsx`

## 关闭策略

关闭空闲本地终端时结束进程。仍有命令运行或活动状态未确认时，用户可选择「结束并关闭」「留在后台」或「取消」。远端按协议及输入权确认终止或释放只读视图。结束会话不会删除历史。

## Session 状态机

Terminal 的 UI Tab、真实进程和审计事件必须分开。

- Tab 是否打开，是工作台视图状态。
- Session 是否 `idle / starting / running / blocked / exited / error`，是执行现场状态。
- 审计事件是可追溯记录，不等同于当前状态。

当前主进程模块：

- `src/main/terminal/terminal-session-state.ts`
- `src/main/terminal/terminal-session-registry.ts`
- `src/main/terminal/terminal-session-store.ts`
- `src/main/terminal/terminal-command-orchestrator.ts`
- `src/main/terminal/terminal-execution-adapter.ts`
- `src/main/terminal/terminal-pty-execution-adapter.ts`
- `src/main/terminal/terminal-local-shell-adapter.ts`
- `src/main/terminal/terminal-composite-execution-adapter.ts`
- `src/main/terminal/terminal-noop-execution-adapter.ts`

允许的第一版状态迁移：

```text
idle
├─ starting
│  ├─ running
│  │  ├─ blocked
│  │  │  ├─ running
│  │  │  ├─ exited
│  │  │  └─ error
│  │  ├─ exited
│  │  └─ error
│  ├─ blocked
│  ├─ exited
│  └─ error
├─ blocked
│  ├─ idle
│  ├─ running
│  ├─ exited
│  └─ error
└─ error
```

补充规则：

- `exited / error` 是终态，不能恢复为 `running`。
- 一个 Terminal session ID 只对应一次 PTY 生命周期；进入 `exited / error` 后不得再次用该
  session ID 启动 PTY。新进程必须创建新的 session ID，并由此生成新的远程 Terminal ID。
- `exited / error` 状态在 Terminal 工具栏显示「继续」（CodexHost 显示「另开终端」）；终态没有活跃进程，
  单击后直接创建新 session，不再对旧 session 发送终止请求或重复确认。
- `running / blocked` 状态的「重新启动」仍需确认并先终止活跃进程；`idle / starting`
  状态禁止重复重启，避免并发创建多个 PTY。
- 同状态迁移允许，用于刷新 `processId / lastCommand / updatedAt` 等元信息。
- `idle -> blocked -> idle` 只用于 shell 进程尚未启动前先请求命令确认。
- 应用重启后，旧活跃进程降级为不可 attach 的记录。符合自动续接条件的标签激活时另建会话。

## 远程 PTY 断线与 Terminal ID 复用缺陷

2026-08-17 真实远程 Terminal 验收发现：腾讯 IM keepalive 请求超时后，远端 PTY 被结束并
进入 Agent tombstone；Studio 随后的视图重建仍以原 session ID 调用 `startPty`。CCLink
adapter 会把 session ID、endpoint、workspace 和 path 确定性映射为同一个 Terminal ID，
因此 Agent 正确返回 `TERMINAL_CONFLICT: Terminal ID was already used by a recent PTY`。

本缺陷的状态所有者和修复边界如下：

- `TerminalSessionRegistry / TerminalSessionStore` 继续是 session 状态事实源。
- 临时断线只能对仍存活的原 Terminal ID 执行 `attach`，不能创建第二个 PTY。
- `exited / error` session 是只读终态；renderer 挂载、窗口重建和项目切换不得再次启动它。
- 用户明确执行「重新启动」时结束旧生命周期并创建新 session；新 session 才能 `open`。
- Agent tombstone 是防止迟到或重复请求误建 PTY 的安全边界，不通过删除 tombstone、放宽
  冲突或每次请求随机换 ID 来掩盖 Studio 生命周期错误。
- 远程失败只降级当前 Terminal，不阻断本地工作区、编辑器、Agent、浏览器或本地 Terminal。

用户端到端验收动作：

1. 在真实在线 Agent 上打开远程 Terminal，运行能持续输出并可识别进程连续性的命令。
2. 短暂中断并恢复 IM transport，确认 Studio attach 原 PTY，命令和输出从断点继续。
3. 让远端 PTY 确实退出或超过 lease，确认旧 Tab 保持 `exited / error` 且只读，不再发送
   `terminal_pty_open`，也不再出现 Terminal ID 冲突。
4. 明确执行「重新启动」，确认 Studio 创建新 session/Terminal ID 并成功得到新 shell；
   旧输出仍保留为审计记录。
5. 对旧终态 Tab 执行窗口重建、项目切换和反复挂载，确认均不会复用旧 Terminal ID。

修复状态：Studio 代码与自动化门禁已完成；真实在线 Agent 断网验收仍待执行。在第 1-5 步
真人验收通过前，只能声明工程修复完成，不能声明远程 Terminal 用户闭环完成。

## 远程 PTY 依赖与启动诊断

远程文件与 Agent 会话可用，不代表远程主机已具备 PTY。当前 Agent 的持久 Terminal 使用与
Agent 位于同一 npm prefix 的独立 `node-pty`；Agent 的安装或升级不会代为安装该可选依赖。
Studio 继续只接受实时探测确认的 `terminal_workspace_pty`，不能把普通 shell 执行能力
当成持久 PTY，也不能因缺少依赖改为在本机执行远程命令。

Terminal 启动失败和远程诊断应展示同一份 Agent 原因：未安装依赖、版本/ABI 不兼容、启动
检查失败和探测中分别呈现。能力探测超时保留原超时错误；PTY 探测中使用两秒短缓存并允许
用户稍后重试，不被模型 Runtime 已就绪的十五秒缓存延迟。未返回原因的旧 Agent 只能提示
未声明能力，不能推断为缺少依赖。

缺少依赖时，用户在远程主机使用安装 Agent 的同一用户及 Node/npm 环境执行：

```bash
npm install -g --prefix "$(npm config get prefix)" node-pty@1.1.0
chatcc doctor pty
chatcc restart
```

`chatcc doctor pty` 是只读检查，返回真实加载/启动结果、预期安装路径和对应修复命令；安装
失败应按该主机的编译环境处理，Studio 不自动安装依赖或提升权限。

真人验收：先在缺少依赖的远程主机打开 Terminal，确认报错和诊断都说明缺少独立依赖；
安装后确认 doctor 输出 `terminal_workspace_pty: true`，重启 Agent，在 Studio 点「继续」，
运行 `pwd` 确认路径为远程工作空间，再运行交互命令确认输入、输出和 resize。当前变更只能
证明原因传递与能力门禁的工程行为；上述远端安装及真实 Terminal 操作尚待现场验收。

## 执行编排器

`TerminalCommandOrchestrator` 把命令提交压成可测试闭环：

```text
submitCommand
├─ 查 session 是否存在、状态是否允许提交
├─ evaluateTerminalPermission
├─ deny：写 command-denied 审计，返回 denied
├─ confirm：session -> blocked，发确认请求，确认后恢复原状态
├─ allow / approved：写 command-submitted 审计
├─ 派发到本地 executionAdapter
├─ adapter 成功：返回 execution: started，并通过 executionEvent 推送输出
├─ adapter 失败：写 error 审计，返回 execution: not-started
└─ renderer 保存输出并同步 Terminal Tab 状态
```

关键边界：

- `accepted + execution: started` 代表命令已提交到本地执行后端。
- 输出和退出仍以后续 `executionEvent` 为准。
- `accepted + execution: not-started` 代表权限链路通过，但执行后端未接入或启动失败。
- `blocked` 只表示等待用户确认。

## 审计模型

Terminal 审计记录：

```text
created
closed
terminated
command-confirmation-requested
command-confirmation-timeout
command-submitted
command-approved
command-denied
output
exit
error
```

审计回答：

- 谁发起了命令：用户 / Agent。
- 命令在哪个工作空间执行。
- 是否经过确认。
- 输出和退出码是什么。
- 如果失败，是权限拒绝、后端未就绪、进程错误还是用户取消。

本地审计存储位于 `src/main/terminal/terminal-audit-store.ts`，写入 `userData/terminal-audit-log.json`。

设置页 `Agent > Terminal 审计` 已可查看：

- 当前 Terminal session 快照。
- 最近 Terminal 审计事件。
- 手动刷新。
- 清空全部 Terminal 审计。

## 错误模型

Terminal 使用统一 execution error；CCLink adapter 额外保留脱敏、结构化的远程错误码。

错误来源包括：

- session 不存在。
- session 状态不可提交。
- 权限策略拒绝。
- 用户拒绝确认。
- 确认超时。
- PTY 后端未就绪。
- 本地 shell 启动失败。
- 本地进程写入、resize 或 terminate 失败。

不要让远程错误模型接管本地默认路径，也不得把 token、UserSig 或远程身份写入 Terminal
错误、输出或诊断。

## 已落地

- 本地 PTY：`node-pty + @xterm/xterm + @xterm/addon-fit`。
- CCLink 远程 PTY：确定性 Terminal ID、keepalive、断线 attach、输出重放和工作空间绑定校验。
- raw input、resize、基础交互式程序。
- 本地 shell 启动、写入、终止。
- session registry、session store、状态机。
- 命令权限判定、确认服务、审计写入。
- preload API：`window.cclinkStudio.terminal.*`。
- Terminal Tab 受控命令输入和输出面板。
- 终态 Terminal 工具栏、列表、历史页及上下文菜单共用续接流程。
- 活跃 Terminal 关闭确认。
- 设置页 Terminal 审计诊断。
- 单元测试覆盖权限、确认、审计、session、orchestrator、本地 shell、PTY、IPC、renderer store 和 Tab 生命周期。

## 未落地

- 官方单命令执行。
- 通用直连网络运行时。
- 官方 entitlement gate。
- 完整按工作空间/session 深筛的审计页面。
- CCLink 远程 PTY 的真实在线 Agent 全失败矩阵验收仍需持续补齐；自动化测试不能替代真人
  断网、lease 到期和进程连续性验收。

## 拷问

第一问：本地 Terminal 已经能跑，为什么远程执行还必须走 CCLink adapter？因为远程执行需要
绑定账号、设备、`RemoteWorkspaceRef`、transport、Agent runtime、token、审计和错误归因；
通用网络 shell 会绕过这些边界。

第二问：最危险的失败路径是什么？Agent 或用户命令绕过权限确认，或者关闭 Tab 后进程仍在跑但 UI 以为结束了。

第三问：为什么不接网络执行？因为网络执行需要账号、runtime、entitlement、端侧审计和错误归因；这些由官方集成层负责。

第四问：下一步最该验收什么？本地 `pwd/ls/git status/pnpm build/top`、resize、关闭终止、重启后只读记录、审计可追溯。
