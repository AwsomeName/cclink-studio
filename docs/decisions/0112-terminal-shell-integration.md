# ADR 0112 本地终端目录恢复与结构化命令历史

- 状态：proposed
- 日期：2027-01-01

## 目标

用户在普通本地终端切换目录后，能在列表看到最近目录和命令。结束后能查看命令记录，继续时从原目录开始，目录消失时能看到回退结果。续接不执行历史命令。

## 边界与所有权

沿用 [Terminal Tab 模型](../features/terminal-tab-model.md) 和 L1 续接。主进程 `startPty` 根据真实运行环境、主机和代码块归属决定 `shellIntegration` 和 `startCwd`。渲染进程不能提交这两个字段。`runtime.cwd` 始终保留原工作空间绑定，目录变化不扩大文件授权、挂载或 Agent 权限。

只为 macOS、Linux 的普通本地 zsh、Bash 开启。SSH、ADB、Colab、CCLink、CodexHost、指定程序、消息代码块、Windows 和其他 Shell 维持原样。消息命令由 `submitCommand` 单独记录。

## 协议和降级

每次启动在 `userData/shell-integration/<内容哈希>/` 核对内置脚本，缺失时重建。目录权限 `0700`，文件权限 `0600`。登录包装层读取配置后才设置目标 Shell 的 nonce 和注入目录，保留浏览器变量和进程归属标记。zsh 仅通过临时 `ZDOTDIR` 加载 `.zshenv`，恢复用户配置后继续登录和交互初始化。Bash 使用 `--rcfile … -i`，先加载用户 `.bashrc`，再保留字符串或数组形式的 `PROMPT_COMMAND`。两者均不设置 `HISTFILE`。

主进程为每个 PTY 签发随机 128 位 nonce。脚本读取后立即 unset `CCLINK_STUDIO_SHELL_NONCE`。OSC 6973 的 P 和 E 分别携带转义后的目录和命令。解析器逐块检查 nonce，丢弃伪造或超过 64 KiB 的帧，20 ms 后放行未完成的普通前缀。识别到 OSC 6973 头后，分块 nonce 和超限帧的尾部不再按普通输出放行。进程结束时清理。nonce 用于阻止输出静态文件伪造事件，同一 Shell 内能读取变量的代码仍需信任。

脚本不可用时沿用原启动参数。启动 Studio 前设置 `CCLINK_STUDIO_SHELL_INTEGRATION=0` 可关闭。用户配置覆盖钩子或禁用 Bash 历史可能使记录缺失，终端仍能交互。可用 `readSession` 对照 `readHistory` 的目录存在性及实际启动回执诊断，避免打印协议原文。

## 存储与隐私

`TerminalSessionStore` 持有 `lastCwd`、`lastCommand` 和每会话最多 300 条命令。目录只接受绝对路径。提示符和命令事件复用 250 ms 合并写盘和退出刷新。主进程逐段核对来源和运行环境，启动时仅采用仍为目录的路径。新输出与历史回放保持隔离。

结构化事件不增加画面或审计行。命令从 Shell 钩子获得，跳过前导空格，不采集 `read -s` 的输入。写入和发送给界面前复用独立终端读取器的遮罩逻辑，覆盖常见 token、密码、API Key 和私钥。遮罩只识别已知模式，原生历史和 PTY 回显仍可能含敏感信息。

## 验证

真实 PTY 测试覆盖目录、启动文件、退出状态、环境和原生历史。解析、IPC 和存储测试覆盖分块、防伪、拒绝越界、脚本重建与脱敏。`pnpm smoke:restore` 在隔离 Electron 中验证重启续接、只读命令列表和删除目录后的回退。
