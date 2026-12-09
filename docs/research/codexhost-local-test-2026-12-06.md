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

## 补测：远程项目的文件作用域（2026-12-07）

环境与上文相同（CodexHost 0.37.1，隔离安装，127.0.0.1:4410）。目的：确认[远程项目完整方案](../design/codexhost-conversation-2026-12-06/remote-project-full.md)里的文件树能不能在打开项目时就显示。

| #   | 场景                                        | 结果                                                                                                                                                    | 对 Studio 的要求                                               |
| --- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 13  | manifest 能力                               | 常规安装就带 `capabilities.workspaceFiles:1`，另有 `officePreview:1`                                                                                    | 文件服务默认可用，缺失时按降级处理                             |
| 14  | 借用 manifest 项目下的历史 threadId         | `snapshot` 给出的 `thread.cwd` 等于项目路径；`workspaceFiles/list{path:'.'}` 列出 41 项，`read` 成功。CodexHost 完全退出再启动后仍然可用                | 有历史会话的项目，打开即可显示文件树                           |
| 15  | `workspaceFiles/list` 的路径                | 必须传 `path`：`'.'` 表示根目录，子目录用相对路径；`'/'` 返回 `outside-workspace`；读文件可以读根目录以外的文件（如 `/etc/hosts`）                      | Studio 在主进程限制只读项目路径以内的文件                      |
| 16  | 只建 Thread 不发消息（`thread/start{cwd}`） | 立刻可以作为文件作用域，能列目录、读文件；`thread/list`（包括按 cwd 过滤）里**看不到**它；`~/.codex/sessions` 下也没有留下记录                          | 可以当作看文件的临时钥匙，不会出现在会话列表里                 |
| 17  | 空 Thread 在 Host 重启后                    | 只要 Web 服务进程还在，文件作用域仍然可用（Web 缓存了 cwd）；但 `thread/read` 返回 not loaded，`turn/start` 返回 `no rollout found`，**不能再拿来对话** | 空 Thread 只用来看文件，不拿来承接对话                         |
| 18  | 空 Thread 在 CodexHost 完全退出后           | 文件作用域返回 `gateway/lookup-not-found`；历史 Thread 不受影响                                                                                         | 收到 lookup-not-found 时重新建一个空 Thread 就能恢复，用户无感 |

说明：「列表里看不到」是用 `thread/list` 验证的，CodexHost Web 的会话列表也来自同一个来源；没有打开 Web 界面逐一核对。

## 补测：符号链接（2026-12-07）

在测试项目里放一个指向外部文件夹的链接 `dirlink`、一个指向外部文件的链接 `filelink`，用临时钥匙作为作用域测试：

| #   | 场景                             | 结果                                                                     |
| --- | -------------------------------- | ------------------------------------------------------------------------ |
| 19  | 列出根目录                       | 两个链接都显示为 `type:'other'`                                          |
| 20  | 列出 `dirlink`                   | 拒绝，返回 `outside-workspace`                                           |
| 21  | 读取或 stat `dirlink/secret.txt` | **成功**，读出外部文件内容；返回的 `absolutePath` 是解析后的外部真实路径 |
| 22  | 读取或 stat `filelink`           | 拒绝，返回 `not-regular-file`（is a symlink）                            |
| 23  | 读取 `../outside/secret.txt`     | **成功**，读出外部文件                                                   |

结论：CodexHost 的列目录有边界，读文件没有。Studio 在主进程先调 `stat`、核对解析后的真实路径，再读取，读完再核对一次（见 [ADR 0045](../decisions/0045-codexhost-remote-workspace.md) §5）。测试后已删除安装目录、数据目录、测试文件和 `~/.codexhost`。

## P2 前置核对（2026-12-09，未实测）

本轮访问既有研究端口 127.0.0.1:4410 未建立 HTTP 连接，也未找到默认 ready 目录或 PATH 内的 codexhost。以下已核对 npm 平台安装包 @codexhost/cli-darwin-arm64@0.37.1 的 app/web-modules/server.mjs，并对照本机保留的 CodexHost 源码副本（peer-manifest.ts、peer-workspace-files-http.ts、peer-confined-fs.ts、workspace-file-search.ts），未确认其与用户运行版本一致。

- GET dirs?path=绝对路径 返回 path、parentPath、homeDir、entries[{name,path,kind:"directory"}]，会列出指向目录的符号链接。
- GET workspace-files/search?threadId=…&q=… 返回 items[{path,kind}]，默认至多 20 个路径候选，没有内容或行号。
- GET workspace-files/download?threadId=…&path=相对路径 返回 application/octet-stream、Content-Length 和字节流。源码版本通过已校验的文件描述符传输，并返回 x-codexhost-peer-workspace-files: 1。
- RPC stat 返回 absolutePath、version、bytes；readBytes 成功为 multipart/form-data，metadata 带 result.value（absolutePath、version、bytes、offset、eof），bytes-0 为数据。源码整文件上限 32 MiB，区间 2 MiB，文本分页 5000 行 / 2 MiB。大小边界未用运行中的 Host 验证。

## P3（0.37.1 源码核对，未实测）

- 源码核对，未实测。平台包 app/web-modules/server.mjs 的 presentation 和 ChInteractions 按 snapshot.interactions 的 kind、interaction、request 渲染。question 含 questions，每项有 id、prompt、type；choice 有 options、multiple、allowOther。应答携带快照 epoch、threadId、requestId，result.answers 按问题 id 映射到 { answers: [所选标签或文本] }。不把空 answers 当作成功回答。
- 源码核对，未实测。原生 command/file 审批传 decision；cancel 停轮。外部审批有两种投影：requestedSchema.properties.actionId 存在时传 accept 和 content.actionId；标准单次允许传 accept 和空 content，拒绝只传 decline。Claude 插件返回工具 deny，agy 插件返回权限选择或 cancelled；该应答没有请求 turn/interrupt，后续轮次结果以快照为准。
- 源码核对，未实测。plugins/list 是插件注册清单，harness/inspect 的 status=ready 才表示可用。app/plugins/claude-code/plugin.mjs 的默认权限 id 为 default。thread/start.model 沿用 plugin-v1 十六进制 JSON 路由，只选 claude-code 和 default。
- 源码核对，未实测。server.mjs 将本地凭据限制在可信本机请求，跨机需远程凭据。事件端点使用同一 epoch/after 游标，历史保留窗口以内重放 changed，超窗或代次变化通过 reset 重新读取绝对快照。网络延迟、代理缓冲和恢复耗时无法从源码确认。
- 源码核对，未实测。server.mjs 每 15 秒向事件连接发送空行心跳。clientThreadSnapshotSchema 把 turnsPage.data 限制为最近 5 轮；Web 客户端沿 nextCursor 调用 thread/turns/list，传 sortDirection=desc、itemsView=full。单次重读 snapshot 无法覆盖断线期间的第六轮。

## P4 · Office 转 PDF（源码核对，未实测）

核对本机 npm 缓存的 `@codexhost/cli-darwin-arm64@0.37.1` 平台安装包，入口在 `package/app/web-modules/server.mjs` 的 `handleOfficeRender`。以下均为服务端实现行为，本轮没有真实请求样本。

- `POST /api/peer/v1/workspace-files/rpc`，Typert 请求含 `type: client-request`、`rpcId`、`method: officeToPdf/render`。参数在 `payload.args`，含 `workspaceFileScopeId`、`path` 和可选 `priority`（默认 foreground）。对端能力为 `capabilities.officePreview: 1`。
- 扩展名忽略大小写，限定 doc/docx、xls/xlsx、ppt/pptx。对端打开受限文件，转换读取时复查真实路径和版本，输入上限 50 MiB。成功为 multipart，metadata 中的 result.value 包含源 absolutePath 和 version、PDF 的 bytes、offset=0、eof=true；bytes-0 是 PDF。
- 转换器默认超时 60 秒，Web 跨机代理默认 65 秒。没有 dsh 时返回 gateway/service-unavailable；转换器不可用或引擎下载失败为 document-render/failed，details.reason 为 unavailable；引擎下载中为 downloading。转换超时 reason 为 timeout，跨机代理超时为 remote/timeout。格式不支持为 unsupported-format，输入太大为 input-too-large。错误可能以 HTTP 200 的 JSON result.ok=false 返回。
- Host 的 changed 通知带 threadId、method、游标。serverRequest/resolved 也可能是 Host 清理待处理请求，事件没有应答客户端；clientUserMessageId 用于关联请求，不能据此区分手机和 Web。

## 统一面板的运行时路由与默认权限（0.37.1 源码核对，未实测）

核对 npm 平台包 `@codexhost/cli-darwin-arm64@0.37.1` 中的 `app/web-modules/server.mjs` 和 `app/plugins/<id>/plugin.mjs`。服务端的 installedPluginIdSchema 限制 id 为 1–128 个字符；插件清单上 `kind: "usage"` 表示计量插件。原生 Codex 单独 inspect，创建 Thread 时只传 cwd。外部 AI 将路由对象序列化为 JSON，再按 UTF-8 字节编码为十六进制，加上 `codexhost/plugin-v1@` 前缀作为 model。路由要求 harnessId，permissionModeId 可省略。

| 运行时                                                                       | 安装包内默认 permissionModeId 的来源                                                                                                        |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| claude-code、kimi-code、doubao、hermes、opencode、qoder、qoder-cn、qwen-code | 插件目录的固定默认值为 `default`                                                                                                            |
| copilot、cursor-cli、grok                                                    | 分别为 `manual`、`agent`、`ask`                                                                                                             |
| antigravity、omp、kiro-cli                                                   | 插件默认分别为 `dangerously-skip-permissions`、`yolo`、`autopilot`。Studio 请求交互权限，分别显式使用 `default`、`always-ask`、`supervised` |
| codebuddy、workbuddy、workbuddy-cn                                           | 根据远端 mode.currentValue 生成目录默认项                                                                                                   |
| devin、zcode                                                                 | 根据插件获取的当前模式 current 生成默认项                                                                                                   |
| deepseek-harness、minimax-code                                               | 分别使用插件解析的 defaultModeId 和当前 permissionMode.id                                                                                   |
| pi                                                                           | 插件没有声明可选权限目录，路由省略 permissionModeId                                                                                         |
| codex-usage                                                                  | 计量用途，无会话路由                                                                                                                        |

运行时发现以目标机器的 inspect 为准。Studio 不向 renderer 暴露权限目录或允许它指定权限 ID。除显式选择交互模式的插件外，使用远端 permissionModes.defaultModeId；没有目录的插件由 Host 处理权限。源码核对无法证明每种 CLI 都会上报审批、正确恢复回答或在断线后继续推进。
