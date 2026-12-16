# ADR 0045：CodexHost 远程工作空间与外部宿主会话

- 状态：accepted（2026-12-07 用户确认）。P1–P4 已实现（对话自 v0.2.63，文件搜索、下载和图片预览自 v0.2.65，Office 预览自 v0.2.66）；一台电脑上的真机验收已通过，跨两台电脑、Claude Code 和提问卡片等未验项见 [P4 实现记录](../design/codexhost-conversation-2026-12-06/p4-implementation.md)。
- 日期：2026-12-07
- 部分修订：会话列表、借用作用域的核对方法、方法放行和同步已由 [ADR 0058](./0058-codexhost-remote-threads-as-session-list.md) 修订（2026-12-15）。下文相应处保留原文并标注。
- 依据：
  - [CodexHost 远程项目完整方案](../design/codexhost-conversation-2026-12-06/remote-project-full.md)
  - [本机实测 1–18 与符号链接补测](../research/codexhost-local-test-2026-12-06.md)
  - [源码核对](../research/codexhost-source-check-2026-12-06.md)
- 扩展 [ADR 0009](./0009-single-studio-remote-service-boundary.md)：`RemoteProvider` 从只有 CCLink 一种 transport，变为每种 transport 各有一个 Provider，并各自声明能力。不修改 0009 对 CCLink 账号、设备和远程会话的规定。
- 不修改 [ADR 0043](./0043-bot-compute-slot-order.md)：CodexHost 算力位仍不能给 Bot 用。

## 用户验收目标（P1）

> 用户在「打开工作空间」里选择本机 CodexHost 和其中一个项目。项目出现在左侧项目条，副标题为「CodexHost · <机器名>」，文件树立即显示且只读。用户在这个工作空间的「会话」里让 Codex 写一个文件：先拒绝一次（本轮显示已中断），再允许一次（文件写成功）。在 CodexHost Web 打开同一个会话并追加消息，Studio 自动显示。彻底退出 CodexHost 后，这个工作空间显示离线、不能发送；本地工作空间、本地 Agent 和 Terminal 照常可用。

完整的 7 步验收见方案第 2 部分第 9 节 P1。只有在真实 Studio 中完成上述验收，才能宣称 P1 完成。

## 问题

用户要在 Studio 里像打开项目一样打开某台电脑 CodexHost 上的目录，查看文件，并在其中和那台电脑上的 AI 对话。现有基础只为 CCLink 设计：

- `RemoteWorkspaceRef.transport` 只有 `'cclink'`；
- `RemoteProvider` 写死 `transport: 'cclink'`，并要求实现写入、新建、改名和删除；
- 渲染层有 24 个文件按 `kind === 'remote'` 分支，默认就是 CCLink。

CodexHost 和 CCLink 的差别在协议上，不能用 CCLink 的路径去套：

- 没有写入、改名、删除接口，也不提供终端；
- 读文件要凭一个 Thread 作为作用域；
- 令牌等于整台电脑的控制权；
- 会话的事实源在 CodexHost。

## 决策

### 1. 第二种远程 transport：`'codexhost'`

- `RemoteWorkspaceTransport = 'cclink' | 'codexhost'`。共享 schema 和 `remoteWorkspaceRef` 构造函数同步修改。
- 一个 CodexHost 远程工作空间由 `transport + endpointId + 规范化路径` 唯一确定：
  - `endpointId` 取「运行时额度」里已经导入的 CodexHost 机器 id；
  - `workspaceId` 取规范化路径；
  - manifest 的 project id 只作为附带信息，不作主键。
- 本机同一个文件夹可以同时以本地工作空间和 CodexHost 工作空间打开。两者是不同的 `WorkspaceRef`，标签页、会话和状态互不共享。
- 产品和代码统一称「远程工作空间」，界面副标题写「CodexHost · <机器名>」，不新增以「项目」命名的状态对象（遵守架构宪法第 1 条）。

### 2. 按能力分支，不按 transport 分支

- 每种 transport 一个 Provider：现有的 CCLink Provider，加上新增的 `CodexHostRemoteProvider`。每个 Provider 通过已有的 `RemoteCapabilitySet` 声明自己支持什么。
- CodexHost 的声明：`file.tree/read = true`，写、建、改名、删除全部为 `false`，`shell.pty = false`，`agent.session/stream = true`。
- 渲染层要显示、置灰或隐藏某个功能时，只读能力声明。按 transport 分支只允许用在入口、图标、副标题和连接配置这类本来就属于某个 transport 的地方。24 个文件逐个改，改完由 `pnpm verify` 和测试覆盖。
- 调用不支持的方法时，返回结构化的 `unsupported` 错误，不抛出未分类的异常。

### 3. 状态所有者

| 状态                                      | 唯一所有者                                                 |
| ----------------------------------------- | ---------------------------------------------------------- |
| 机器、地址、令牌                          | 现有 CodexHost 连接存储（主进程，`userData` 下的受限文件） |
| 对话开关、Studio 建的会话索引             | `codexhost/sessions.json`（主进程，0600；见实现记录）      |
| WorkspaceRef、项目条、Tab、WorkspaceState | Studio 基础层（不变）                                      |
| 文件作用域、路径限制、文件读取            | `CodexHostRemoteProvider`（主进程）                        |
| Studio 建的会话索引、事件游标、会话投影   | 新的主进程服务 `CodexHostSessionService`                   |
| 会话内容、轮次、审批                      | CodexHost 本身（事实源）；Studio 只做投影，断线后重新拉取  |

- CodexHost 会话**不进** agent store，也**不是**新的 `AgentRuntimeBinding`。右侧「会话」面板通过一个只读投影接口显示它们，复用 `AgentPanelView` 的展示组件，但不复用本地 Agent 的状态。
- （已由 0058 修订：列表来自远端 `thread/list`，本地索引只作来源标记和缓存。）持久化只保存会话索引：threadId、所属工作空间、标题、AI、最后已知状态。消息正文不落盘，重新打开时从 CodexHost 拉取。

### 4. 文件作用域

主进程按以下顺序为每个工作空间取一个 scope threadId，取得后只在主进程内使用，不交给渲染层：

1. 这个工作空间里 Studio 建的会话，取最近活跃的一个；
2. manifest 里该项目的历史 Thread，从新到旧最多试 3 个，要求 `thread/read` 的 `thread.cwd`（0058 修订，原为 `snapshot`，会占住写入权）与规范化路径完全相等；
3. 都没有时，调用 `thread/start{cwd}` 建一个临时钥匙：不传 model，也不调用 `turn/start`。
   - 实测：临时钥匙不出现在 `thread/list` 里，也不在磁盘上留下记录。
   - 临时钥匙不显示在会话列表里，不能拿来发消息。用户发第一句话时照常新建会话，之后改用这个会话作为 scope。
   - 收到 `gateway/lookup-not-found` 时（CodexHost 完全退出过），按上面的顺序重新取一次。

`capabilities.workspaceFiles` 缺失时，文件区显示「文件服务不可用」，对话不受影响。

### 5. 路径限制（主进程强制）

CodexHost 协议允许读取根目录以外的文件。实测：传 `../outside/secret.txt`，或经过指向外部的文件夹符号链接，都能读出内容，返回的 `absolutePath` 是解析后的真实路径。所以必须由 Studio 自己限制：

1. 渲染层只传「工作空间 + 相对路径」。主进程拒绝绝对路径、规范化后包含 `..` 的路径、控制字符和空段。
2. 读文件分两步：**先调 `workspaceFiles/stat`**，它不返回内容，只返回解析后的 `absolutePath`。确认这个路径在根目录的真实路径之内，才调 `read` 或 `readBytes`；读完后再核对一次返回的 `absolutePath`，不一致就丢弃内容。
3. 根目录的真实路径，从根目录下任一普通文件的 `stat` 结果推出；根目录下没有普通文件时，退回到规范化后的路径。这样可以避免 macOS 上 `/tmp` 和 `/private/tmp` 这类别名造成误判。
4. 文件树里的符号链接（列表中 `type:'other'`）显示为不可打开。`workspaceFiles/list` 本身会拒绝进入指向外部的链接，实测返回 `outside-workspace`。
5. 搜索结果、下载、Office 预览，以及点击 AI 回复里出现的路径，全部走同样的检查。

这道限制只保证 Studio 的界面不越过工作空间读文件。令牌本身仍然等于整机权限，它的安全前提是令牌永远不离开主进程。

### 6. 方法放行（按机器）

| 类别     | 方法                                                                                                                                                           | 条件                             |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| 只读     | manifest、`workspaceFiles/list/read/readBytes/stat`、`plugins/list`、`events`、`snapshot`；P2 起加 `search`、`download`、`dirs`（`dirs` 只能由目录选择器调用） | 令牌有效即可                     |
| 临时钥匙 | `thread/start{cwd}`：不带 model，之后不调 `turn/start`                                                                                                         | 令牌有效即可，因为不会让 AI 运行 |
| 对话     | `thread/start`（会话）、`turn/start`、`turn/interrupt`、`respond`                                                                                              | 该机器的「对话开关」已经打开     |
| 禁止     | 其余所有方法，包括 `project/*`、删除 Thread、改权限模式、自动批准                                                                                              | —                                |

- 第一次打开对话开关时，在 Studio 里确认一次整机风险。这只是 Studio 侧的闸门，不是安全边界。
- 权限模式固定：原生 Codex 用 `:read-only`；外部 AI 按当前机器的插件清单和 inspect 结果列出，主进程选择权限路由。Codex、Claude Code 和 agy 使用已验证标识，其他可用 AI 首次选择时提醒审批与提问兼容性。

### 7. 生命周期

- 只有当某台机器有打开的 CodexHost 工作空间，或者用户进入了 CodexHost 入口时，才和这台机器建立事件流连接（与 ADR 0009 对 CCLink 的连接理由一致）。最后一个工作空间关闭后，释放连接。
- 断线后按 `?epoch=&after=` 续接；收到 `reset:true` 或 epoch 变化时，重新拉取当前会话的快照。退避重试约 15 秒后显示离线；令牌失效时停止重试。
- 退出 Studio 不会对远端发送 `turn/interrupt`。
- 注册的连接、监听器和定时器，与工作空间的关闭、窗口重建和退出使用同一份释放声明（架构宪法第 4 条）。

### 8. 降级与诊断

- 能力状态分为 `ready`、`degraded`（无文件服务或无作用域）、`unavailable`（离线）、`failed`（令牌失效）。任何 CodexHost 故障都只影响 CodexHost 工作空间。
- 诊断**只**记录：机器别名、本机还是跨机、版本、epoch、能力标志、连接状态、错误码、作用域来源（Studio、借用、临时钥匙），以及重连和 reset 的次数。
- 诊断**不**记录：令牌、登录链接、文件内容、`$HOME` 目录清单、对话正文、审批命令原文、Codex Desktop 历史会话的标题。

## 不做

- 直接写入、新建、改名、删除远端文件。
- 远端 Terminal。
- 自动批准。
- Bot 使用 CodexHost 算力位。
- 在打开目录时调用 `project/create`。
- ~~列出 Codex Desktop 的全部历史会话。~~（已由 0058 撤销：列出当前项目的全部用户会话。）
- 使用 CodexHost Web 的内部草稿接口。

## 考虑过的替代方案

- **右侧单独开一个「CodexHost」频道，会话不挂在工作空间下（slice-1）。** 用户选择以远程工作空间为容器，这个方案被替代。
- **没有作用域时，等用户发第一句话再显示文件树。** 打开工作空间却看不到文件，逻辑别扭。实测证明临时钥匙可行，因此放弃。
- **借用路径是项目上级目录的 Thread。** 很少见，却要多做一种「文件根不一致」的状态，放弃。
- **用 CodexHost Web 的内部草稿当作用域。** 它不属于给外部客户端的接口范围，随时可能变化，放弃。

## 风险

- P1 工作量大：24 个渲染层分支要改，还要加上会话投影和断线恢复。超时时先保住验收目标里的主线，Studio 重启恢复可以后移。
- 「临时钥匙不出现在列表里」只用 `thread/list` 验证过。P1 验收时要在 CodexHost Web 界面上再确认一次。
- 先 `stat` 后 `read` 之间，远端文件可能被替换成符号链接。读完后再核对 `absolutePath` 可以兜住这种情况。
- 外部 AI 的审批、question 交互和跨机连接都还没测过，属于 P3 的前置实测。

## 迁移与回收

- 新增的 transport 只扩充联合类型，已有的 CCLink 工作空间不需要迁移。
- 回退到旧版 Studio 时，`open-projects-store` 只保留 `transport === 'cclink'` 的远程引用，CodexHost 工作空间会被静默丢弃，不会读坏状态。会话索引在独立文件里，旧版不会读取。
- 回收条件：CodexHost 停止维护客户端通道，或用户决定不再支持。回收时删除 Provider、会话服务和这个 transport；已打开的工作空间按上一条规则自然消失。

## 实现记录（2026-12-07）

- 对话开关没有放进 `connections.json`：旧版 Studio 用严格 schema 读这个文件，多一个字段就会把整份连接隔离掉，回退不安全。改为和会话索引一起放在 `codexhost/sessions.json`，由 `CodexHostSessionStore` 独占读写。
- 右侧会话面板与 CCLink 远程会话一样复用 `AgentPanelView`。CodexHost controller 将专属 session store 的快照投影为视图模型，通过 CodexHost IPC 执行操作。
- 「已中断」的细分原因（手动停止、拒绝审批、CodexHost 重启）只记在主进程内存里。Studio 重启后，这些轮次只显示「已中断」。
- 真机验收脚本：`scripts/codexhost-remote-workspace-smoke.mjs`（只读文件）和 `scripts/codexhost-remote-conversation-smoke.mjs`（对话）。
- 自查后已修：显式「结果未知」优先于中断或失败；新旧快照乱序时丢弃过期结果；连接状态只认事件推送；只有 Codex 的 `cancel` 才标「拒绝并停止本轮」；打开时为空目录的工作空间，出现文件后重新确认真实根路径；只有 Host 明确报会话不存在（如 `no rollout found`）才判为已删除；停止或拒绝失败时撤回已记下的中断原因。
- P1 验证时记录的问题（后续进展见下方 P3 实现补充）：
  - AI 输出时每次读取完整快照，没有使用 `knownTurns` 增量；单次快照超过 32 MB 会读取失败（2026-12-15 前为 4 MB）。历史轮次按大小分页，较早的和单轮过大的只读首条提问与最终回答，执行过程和中途追加的提问不显示；
  - 事件流 90 秒无数据会重连，CodexHost 的心跳间隔还没有实测；
  - AI 发起提问（非审批）时，Studio 不提示，只能停止或到 CodexHost Web 回答；
  - 界面上不能关闭对话开关；删除电脑后不清理它的会话索引；
  - 会话建好但第一句发送失败时，重发会再建一个会话；
  - 在两个 CodexHost 工作空间之间切换时，面板里的草稿、错误提示和确认弹窗会带过去；
  - 根目录只有子文件夹、没有文件时，别名路径下仍无法确认真实根路径。

## 验证

- **单元测试**：
  - 路径限制：绝对路径、`..`、控制字符、指向外部的文件夹链接（`stat` 返回外部路径时拒绝）、读完后核对；
  - 作用域选择顺序，以及 lookup-not-found 后重新取；
  - 方法放行：对话开关关闭时，`turn/start` 被拒绝；
  - 诊断脱敏。
- **类型检查**：transport 联合类型扩充后，`pnpm typecheck` 能列出所有需要处理的分支；全部处理完、`pnpm verify` 通过后才能合入。
- **真人验收**：方案 P1 的 7 步，加上「在 CodexHost Web 上看不到临时钥匙」。

## P3 实现补充

会话服务可对 Studio 索引中的同一 Thread 调用只读 `thread/turns/list`，仅使用 Host 快照返回的历史游标补齐五轮以外的记录。Renderer 不能指定 RPC、历史游标或权限模式。创建会话时复核该机器的运行时清单和 inspect 状态；审批与提问继续由同一快照投影和应答入口处理。
