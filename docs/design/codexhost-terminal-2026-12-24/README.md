# CodexHost 远程项目的终端 Tab

[打开 agy 交互原型](index.html) · [查看预览](preview.png) · 2026-12-24，原型已确认

Studio 开发版已按 [ADR 0091](../../decisions/0091-codexhost-terminal.md) 接入直连终端。原型由 agy 绘制。当前验收覆盖原版 Host 与 Studio 同机运行，尚未进行真实双机验收。Relay v2 不支持此次接入的终端双向流。

## Studio 实测范围

- 在 macOS 运行 `node scripts/codexhost-terminal-smoke.mjs --live-view`，用隔离的 Electron Studio 和 CodexHost CLI 0.55.0 验证两个新建入口、xterm 键盘输入、工作目录、两个独立 shell 和项目切换。切到另一项目时，原终端拒绝写入、改尺寸和终止请求。
- 通过测试窗口触发线路变化所用的连接失效处理。断流期间停止输入，接回后 shell 进程号一致，未补发按键。第二个真实 WebSocket 客户端接管后，Studio 显示只读。关闭只读视图后由 Host 核对原进程仍在运行。执行 `exit 7` 后保留输出和退出码，关闭与退出后核对专属空草稿回收。
- 新建终端不发送 AI 消息。运行期间 Host Web 可能列出临时草稿。先关闭对应终端，再核对草稿仍为空、未运行、目录及标识一致、无其他终端，才请求回收。断网、用户复用草稿或信息不足时可能留下草稿。应用重启后不凭历史记录接管进程。只读流断开后不会主动抢回输入权。
- 启动中关闭和切换标签的回归使用真实 Host 草稿。测试在请求终端环境时暂停，确认「终止并关闭」能回收空草稿。另一次在切走标签后模拟环境请求失败，返回原标签时显示「异常结束」。第二客户端接管后关闭只读视图，核对历史记录只标记视图关闭，不填进程退出时间。创建回执丢失、主机身份变化或无法重新连接时，可能仍会保留草稿。
- 项目切换、断流和第二客户端均在隔离环境中验证。真实跨机连接、长时间离线、Host 重启以及已有 CCLink 设备仍待人工验收。

## 用户怎么验收

1. 在 Studio 打开 CodexHost 上的 Demo A，点左侧「终端」。中间打开 Terminal Tab，能看到主机、远端路径和输入状态。输入 `pwd`、`hostname`，与远端机器上的结果核对。Studio 普通会话列表不应增加对话，也无需先给 AI 发消息。
2. 从中间标签栏「＋」新开第二个终端，分别运行 `echo one` 和 `echo two`。切到 Demo B，再返回 Demo A，原有 Tab 和各自输出仍在。切换项目期间到达的创建回执不能把终端带到新项目。
3. 在第一处执行 `echo $$`，短暂断网。画面保留，停止接受输入。接回后再执行一次，若进程仍在，进程号一致。未确认的按键、粘贴和命令均不补发。若原进程丢失或退出，保留记录，由用户另开。
4. 第二窗口连接同一个终端。失去输入权的窗口仍能看输出，按键和调整窗口大小都不能操控对端。关闭只读 Tab 时仅移除本窗口的视图，另一窗口的进程继续运行。只在 Host 明确返回可写后恢复输入。
5. 关闭一个可写的 Tab，用 Host 列表核对相应进程已结束，其他 Tab 仍能使用。断线或关闭失败时保留待核对状态，重连后可重试，不能用界面消失代表远端已结束。
6. 换到不支持终端的线路，侧栏、标签菜单、首页和快捷键给出一致的原因。终端不落到本机，文件和会话仍按各自能力工作。再核对本地、CCLink 项目原有操作。

原型只模拟输入与状态切换。已在 Chromium 验证两个新建入口、终端与对话草稿的项目隔离、短时断线与恢复、只读、进程退出、线路不支持及环境未就绪。检查了 1300、1000 和 800 像素宽的窗口。应用实测范围见上文。

## 对用户重要的边界

- **执行位置**始终是所选主机。项目目录是启动目录，不能限制用户 shell 的访问范围。终端按远端登录用户的权限运行，能修改其有权操作的文件。文件树和预览的只读规则不变。
- **可用条件**取决于当前主机、线路、可用的会话环境和双向终端流。查询能力时不创建草稿或进程。用户新建时再核对目标。若 Host 返回 `host/no-harness`，提示「远端没有可用的会话环境，请在 CodexHost 检查模型配置后重试」。不可用时不自动改用其他机器或代发消息。
- **连接变化**只允许核对原主机、原工作空间、原草稿和原终端。切换线路时丢弃旧连接迟到的事件。设备身份变化、目标不匹配或无法核实时停止输入。不同窗口的控制权以 Host 回执为准，后台恢复不主动抢占输入权。

## 原版 Host 实测

2026-12-24，macOS，CodexHost CLI 0.55.0。采用[仓库测试启动器](../../../scripts/codexhost-smoke-processes.mjs)启动回环 HTTP 服务，临时 HOME、CODEX_HOME 和数据目录。空配置下两次创建草稿返回 `host/no-harness`。参照[现有隔离配置](../../../scripts/codexhost-web-tab-smoke.mjs)指定本机测试模型提供方后通过，无需发送首轮消息、真实登录或调用模型。测试进程和临时 Host 数据已清理。

| 动作                         | 直接观察                                                                                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 创建草稿、查询环境、新建终端 | `session/create` 返回草稿 ID，`terminal/environment`、`terminal/create`、首帧及 `pwd` 均指向测试项目。         |
| 附加、输入、调整尺寸         | 经 `/api/remote.mux` 打开 `terminal/attach`，首帧可写。发出 resize 并收到 ack，`stty size` 回显 32 行 104 列。 |
| 强制断开并重新附加           | 新连接的首帧带有断开前的输出，两次读取 shell 进程号相同。只验证短时断流。                                      |
| 两条流同时附加               | 后接入的流可写，原流变为只读。原流写入收到 `ack.refusal = read-only`。                                         |
| 退出、关闭                   | `exit 7` 返回退出码 7。分别关闭已退出和运行中的终端，`terminal/list` 最终为空。                                |

以上是最初的独立协议实验。当前 [Relay 适配器](../../../src/main/codexhost/relay-v2-transport.ts)承载 HTTP 请求，尚未接入终端所需的双向流。

## 确认后的接入范围

1. 由 [ADR 0091](../../decisions/0091-codexhost-terminal.md) 修订 [ADR 0045](../../decisions/0045-codexhost-remote-workspace.md) 中固定关闭 PTY、排除远端 Terminal 和禁用 Web 内部草稿接口的条款。草稿仅用作终端的宿主上下文，不发消息、不借用用户对话。验证 Host 能力探测、草稿归属及清理，避免污染用户会话。不能仅靠版本号打开入口。
2. [CodexHostRemoteProvider](../../../src/main/codexhost/codexhost-remote-provider.ts) 按连接声明能力。各入口共用 [terminalReason 和执行前复核](../../../src/renderer/src/features/workspace-open/project-tools.ts)、[terminal.newTab](../../../src/renderer/src/bootstrap/commands/terminal-navigation.ts) 和[现有 Tab 创建与恢复](../../../src/renderer/src/utils/terminal-tab.ts)。共同扩展 [runtime](../../../src/shared/terminal.ts) 和 [IPC 校验](../../../src/shared/ipc/terminal.ts)，防止串接同路径项目。
3. 由 [TerminalSessionRegistry](../../../src/main/terminal/terminal-session-registry.ts) 和 TerminalSessionStore 继续管理 Studio 终端状态。[组合适配器](../../../src/main/terminal/terminal-composite-execution-adapter.ts)按已核实的 transport 分派，CodexHost 适配层翻译协议，Host 拥有进程、屏幕快照和输入权。切换时核对保留机制，终止、失败回滚、窗口销毁均释放订阅。密钥留在主进程，诊断仅记录阶段和错误码。
4. 本轮设计面向用户手动打开和操作终端。审查会话代码块、挂载、命令执行等共享入口，沿用主进程统一授权与目标核验，不能因 PTY 可用自动执行任何命令。用同一组操作回归本地、CCLink 和 CodexHost，再做两台机器的直连与中转验收。
