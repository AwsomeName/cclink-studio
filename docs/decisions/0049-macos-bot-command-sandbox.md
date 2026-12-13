# ADR 0049 — macOS 的 Codex Bot 命令由 Studio 在单层系统沙箱执行

已接受。补充 ADR 0048 的命令边界。

> 2026-12-13（[ADR 0055](./0055-bot-full-access-unrestricted.md)）：“完全访问”级别的 Bot 不再进入本沙箱，命令在用户登录 shell 中运行；其他级别仍按本 ADR。

> 2026-12-10（ADR 0050）：主进程启动的 Codex app-server 不再套凭证沙箱，下段“嵌套沙箱”的前提不再成立；本 ADR 的单层命令沙箱实现保持不变，并自行拒绝 `com.apple.SecurityServer`（该沙箱同时禁网）。

macOS 不允许已由凭证保护沙箱启动的 Codex app-server 再为 command/exec 装载 Seatbelt。Studio 主进程为每次 owner_command 启动独立的 sandbox-exec。Bot 的原生命令工具继续关闭，唯一授权入口沿用 ToolHost 和 AgentToolAuthorizationBroker。

策略默认拒绝，按主进程核定的交办、项目与只读目录授予访问权，显式保护元数据、凭证目录和系统凭证服务，禁止网络。命令行、模型与 renderer 均不能选择 profile、环境或工作目录。每轮从真实命令入口检查受保护路径的读取、Git 元数据和工作目录父级等路径的写入，以及到主机回环监听端口的连接。策略已加载但任一项缺少隔离证据时，命令须逐次确认。macOS 无法加载保护策略时，本轮撤下命令工具，过期调用在确认前返回中文错误；下一轮重新探测。运行结束、取消和超时回收命令进程组，并限制返回的输出。

本机 Codex 0.174 在受限的主聊天 profile 下，创建会话时读取项目指令同样会触发嵌套沙箱。主聊天保留命名的只读 profile 与工作目录校验，由 Studio 在同一层系统沙箱中读取项目根目录的指令，按用户消息优先级传入。尊重覆盖文件、备用文件名和配置字节上限，最多读取 32 KiB。

可通过 `pnpm smoke:owner-write-permission-real` 检查执行会话、主聊天及确认卡。设置 `CCLINK_TEST_OWNER_SANDBOX=1` 运行 `macos-owner-command.test.ts` 可检查真实 Codex 和系统执行器，测试使用临时凭证样本。

Windows 和 Linux 继续使用 app-server 的命令入口。普通 Codex 会话与 Claude 的运行方式沿用既有契约。
