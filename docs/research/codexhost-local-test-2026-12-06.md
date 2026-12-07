# CodexHost 客户端通道本机实测（2026-12-06）

> 目的：不装 Claude，用本机 Codex 与 agy 实测 `/api/ch/v1` 和 `/api/peer/v1`，验证
> [源码核对](codexhost-source-check-2026-12-06.md)与[兼容评估](codexhost-compat-assessment-2026-12-06.md)的结论。
> 这里只记录协议事实，不代表 Studio 已具备对应用户能力：Studio 侧尚无任何 CodexHost 对话代码。

## 环境

- CodexHost 0.37.1，安装在隔离前缀，数据放在独立 `--data` 目录，监听 `127.0.0.1:4410`。
- 鉴权：Bearer token 取自数据目录下的 `web/auth.json`，全程未打印。
- Harness：Codex（ready）、Antigravity（ready）。Claude Code 显示 unavailable（`loadTimeout`），原因是本机未装 CLI，本次没有测。
- 测试结束后已经停掉全部进程，删除安装前缀、数据目录、测试新建的 `~/.codexhost`，以及无项目会话建出的 `~/Documents/Codex/2026-12-06/studio-probe`。原生 Codex 线程记录留在本机 Codex 状态中，没有动。

## 结果

| #   | 场景                                                  | 结果                                                                                                                                                                                       | 对 Studio 的要求                                                                               |
| --- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| 1   | `events` 流                                           | `application/x-ndjson`；首条 `hello{version:1, cursor, reset:true}`。续接参数是查询串 `?epoch=&after=`，不是 cursor JSON                                                                   | 按 epoch 和 sequence 续接；收到 `reset:true` 时丢弃本地投影并重拉快照                          |
| 2   | 原生 Codex 对话（`thread/start{cwd}` → `turn/start`） | 约 12 秒完成；items 依次为 userMessage、agentMessage、commandExecution、agentMessage；默认权限 `:read-only`，模型 `gpt-6.2-astra`                                                          | 有 cwd 的远程会话可用                                                                          |
| 3   | 审批（拒绝）                                          | `respond` 必须带 `{epoch, threadId, requestId, result}`。原生 `decision:"cancel"` 会**中断整个 turn**（状态 interrupted），不是只拒这一条命令                                              | 原生审批的「拒绝」要提示「将停止本轮」；拒绝后 turn 显示为已中断，不能算失败或成功             |
| 4   | 审批幂等                                              | 同一 requestId 重复 respond 仍返回 `{resolved:true}`                                                                                                                                       | 重复点击、断线重发都安全                                                                       |
| 5   | 过期 epoch                                            | 返回 400 `-32602`，提示 Host generation changed, refresh the pending interaction                                                                                                           | 拿到这个错误就重拉快照，不要重试原请求                                                         |
| 6   | 审批（允许）                                          | `decision:"accept"` 之后命令执行，文件写成功，turn completed                                                                                                                               | 允许一次可用                                                                                   |
| 7   | 中断                                                  | `turn/interrupt{threadId, turnId}` 返回 `{}`，turn 变为 interrupted；再次中断返回 400 `-32600` no active turn                                                                              | 第二次中断报错要当作「已经停了」                                                               |
| 8   | 无项目会话                                            | `thread/start{projectlessWorkspace:{prompt}}` 成功，Host 新建 `~/Documents/Codex/<日期>/<名称>/` 作为 cwd；与 `cwd` 同传时返回 `-32602 Invalid projectless workspace choice`               | 「借算力、不选远程目录」可行，但会在远端留下目录                                               |
| 9   | agy（外部 Harness）                                   | `model: route({harnessId:'antigravity', permissionModeId:'default'})` 成功，模型 gemini-4-neon，回复 pong                                                                                  | 同一通道可切换 Harness，用 route 编码选择                                                      |
| 10  | 增量快照                                              | 必须先发 `knownTurns: []` 才会返回 fingerprint；回传 fingerprint 后，已完成的 turn 带 `unchanged:true` 且 items 为空；快照从 7.3 KB 降到 2.1 KB                                            | 先请求 fingerprint 再增量拉取；`truncateToolOutput` 可用                                       |
| 11  | Host 重启（运行中途杀掉 host 进程）                   | web-service 自动拉起新 host；重启期间快照返回 400 CH is disconnected；之后 epoch 变化，运行中的 turn 变为 **interrupted**（本次未出现 unknown）；用旧 cursor 订阅 events 得到 `reset:true` | 断线时显示「主机重连中」；重启后运行中的 turn 按已中断展示，并允许用户重发                     |
| 12  | peer（无 Origin）                                     | `manifest` 返回 200，包含 version、hostname、homeDir、epoch、projects；`dirs` 返回 200，可列 `$HOME`；`Origin: null` 返回 403                                                              | 远程项目选择和目录浏览技术上可行，但 `dirs` 能列出整台机器的目录，必须保持只读并由用户显式触发 |

## 修正的认知

- 源码核对中写的「completed 加 outcome unknown 表示结果未知」本次没有触发：杀进程后直接标 interrupted。unknown 分支仍要保留，但不能作为重启的唯一判断依据。
- 原生 Codex 审批的「拒绝」等于停止整轮，产品文案要据此修改。
- `/api/peer/v1/dirs` 实际可浏览 `$HOME`，令牌等于整机读权限，再次印证「token 只留主进程」的约束。

## 仍未验证

- Claude Code Harness（需要在本机或远端装 CLI）。
- 跨机：Studio 通过网络连接另一台机器的 CodexHost（本次只测了 127.0.0.1）。
- 外部 Harness 的审批与提问交互（agy 本次只做了纯文本）。
- Studio 内的任何用户可见能力：以上都是协议层实测，Studio 尚未实现。
