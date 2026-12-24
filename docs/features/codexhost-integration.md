# CodexHost 远程项目与对话

> 当前状态（2026-12-14）：**已实现并发布。** 对话自 v0.2.63，跨机、提问卡片和文件搜索／
> 下载／图片预览自 v0.2.65，Office 等扩展预览自 v0.2.66，统一会话面板自 v0.2.67，新配对流程与发送图片自 v0.2.73。
>
> **已实现的操作：** 配对连接本机或另一台电脑的 CodexHost，打开那里的项目，浏览、搜索、预览和下载文件，
> 新建会话、发消息和图片、停止、审批、回答提问，断线后恢复，并在底栏查看额度。会话列表显示远端当前项目的
> 全部用户会话（Codex Desktop、CodexHost Web、手机等创建的都在内），可以查看历史并在同一个 Thread 里继续
> （ADR 0058，2026-12-15 实现，尚未发布）。
>
> **主机管理（开发版）：** 在「设置 → CodexHost → 我连接的主机」添加、重命名、检查、更新和移除 CodexHost 主机。
> 对照当前电脑的系统名、各主机的本机标记、连接地址和主机名区分同名电脑。连接地址按保存的 IP 或域名显示。
> 重命名只修改当前 Studio 的显示名称。「运行时额度」用于查看和刷新额度。
>
> **底栏主机（开发版）**　打开工作台，查看每台已配对电脑的简称。绿点表示在线，空心圈表示上次检查可达，虚线圈表示待检查。悬停查看全名、来源与状态。窄窗口优先保留异常主机，点击「+N」查看全部。打开远程项目后断开测试主机，核对底栏状态和重试提示。恢复连接后刷新该机，确认旧读数只标为上次记录，直至新读数返回。未打开项目时只显示单次检查结果，底栏不额外建立长连接。CCLink 和局域网目录共享提供连接状态与设置入口。
>
> **订阅额度（开发版）**　点击右侧额度或刷新键，只检查本机和本机回环。点击远程电脑简称，查看或刷新该机的额度，切到另一台核对读数互不混用。「全部」中的「刷新远程」只请求持续在线且空闲的 CodexHost，不检查本机或唤醒离线主机。手动刷新会向 CodexHost 请求最新的账号额度，旧版本明确拒绝刷新参数时兼容原调用。已检查过的机器在会话完成后按三分钟间隔更新。账号查询失败时，上次读数不参与当前额度告警。
>
> **选择远端 AI（开发版）**　在远程项目新建会话，打开「选择 AI → 刷新 AI 状态」。Studio 请求当前主机重新检测各插件，旧版明确拒绝刷新参数时再按原方式读取一次。仅在主机报告就绪且通过权限检查后，才能选择对应的外部 AI。账号登录、额度与命令可见性分开判断。
>
> **Claude Code 和 agy 的命令审批（开发版）**　在空白测试项目分别新建两个会话，选择对应 AI，让它用 shell 创建一个测试文件并回复结果。默认「自动」下，遇到需要本人审批的插件命令，核对卡片后点「仅本次允许」，再检查文件和最终回复。「完全访问」只自动应答本端发起且仍有权限的轮次。重新打开旧会话时，若主机仍在等待审批，可直接核对卡片，无需重发消息。
>
> 如果 Claude Code 已登录却仍不可选，在被控端运行 `codexhost harness inspect claude-code --refresh true --format json`。若返回 `notInstalled` 且阶段是 `resolve-executable`，请确认该用户运行的 CodexHost 能找到 `claude` 命令。让命令可用后刷新，确认可以选择 Claude Code。指向桌面版具体版本的链接可能随升级失效。
>
> 远端数据由对应机器的 CodexHost 提供。仅安装 Claude 桌面版的 Mac 上，Studio 启动新 Host 时会检测已验证的 Claude CLI 路径。已经运行的 Host 保留原启动环境，需要在被控端保存工作并重新启动 Host 才能应用这项修复。系统登录自启和跨机效果待实测。
>
> **Relay v2（开发版，尚未发布）**　在目标电脑的 CodexHost「设置 → 连接设备」复制当前 HTTPS 登录链接，到 Studio 的「设置 → CodexHost → 我连接的主机 → 添加主机」粘贴、测试并确认。支持长链接和紧凑链接，保留 v1 入口和记录。已有 v2 配置由 CodexHost 管理，无需在 Studio 启用本机中转。Studio 不添加、删除或同步 CodexHost 的 Peer。已通过本地协议互通测试，真实双机仍待[按步骤验收](../design/codexhost-relay-v2-2026-12-22/README.md)。
>
> **本机远程访问（macOS 开发版，尚未发布）**　被控端装好兼容的 CodexHost，在「设置 → CodexHost → 允许访问本机」可分别开启可信局域网和官方 v1 加密中转。两者可以同时使用，两端均无需登录 CCLink。
>
> - **复制地址**　待核实时点对应行的「核实并复制地址」，仅在该入口有唯一可用地址时复制。有多个地址时点选所需地址。点「检查访问状态」只查看。点击已显示的地址或复制图标只复制地址，不带登录凭证，也不会开启访问。
> - **添加主机**　点地址旁的「复制登录链接」。链接包含整机授权，只交给可信设备。在另一台 Mac 的「我连接的主机」添加主机、粘贴并测试，确认后打开远程项目。详见[双机验收与当前限制](../design/remote-settings-split-2026-12-21/README.md)。
>
> **连接状态（开发版，尚未发布）**　Studio 在事件流握手和只读请求通过后恢复连接。对话、设置、项目选择器共用主机状态。单次超时先检查请求通道，主机可达时只提示相应请求失败。本机断网暂停跨机重试，恢复联网后自动检查。主机反复断开时逐步放慢，普通等待期间可点「立即检查」。主机限流时遵守等待期限。身份不符、凭据失效或入口不兼容时暂停并提示处理。
>
> **原会话恢复**　重连后先核对当前会话，再允许发送。短时间反复断线时延后文件和目录的后台刷新。最近消息可用时，无需等旧消息全部加载。使用「加载更早的历史」补读。断线后的队列需人工核对再继续。
>
> **已发送的图片（开发版）**　点击会话里的缩略图可看大图和原尺寸。右键点击缩略图或大图，选择「复制图片」即可粘贴到其他应用。重新打开会话时，Studio 从远端记录恢复图片。如果主机只返回文件路径，Studio 只能在本次运行的缓存中按会话和轮次找回已发送的图片。缓存失效且远端没有返回图片内容时，消息会提示图片不可用。
>
> **送达状态**　发送前核验失败保留草稿。提交后缺回执，点「核对原会话」。只有原线程里匹配唯一消息标识的回执才能自动解除待核对。旧主机不回显标识时，核对记录后选「已在远端看到」，或确认重复执行风险后取回原稿再手动发送。已接收但回读失败时只刷新会话。待核对信息和临时附件留在本次运行的内存中，重启后请先查看远端记录。详见[方案和验证](../design/codexhost-delivery-2026-12-22/README.md)。

> **重启后恢复（开发版）**　在被控 Mac 的「允许访问本机」可选登录系统后启动 CodexHost。确认前核对将恢复的网络入口。停在系统登录界面时服务可能尚未运行。控制端对已打开的项目继续尝试原地址，恢复后回读文件与会话，排队消息需核对后手动继续。地址变化时，在原主机的「管理 → 更新连接」测试新链接。若身份不同，核对原机，切勿以同名设备替换。真实双机重启和登录项尚待验收。
>
> CodexHost 持有网络入口和共享令牌。被控端的主进程只在用户主动检查、开启或复制时向本地 Web 查询授权，复制前重新核实入口并直接写剪贴板，界面只显示地址。链接持有人拥有整机权限，请只交给可信设备。退出 Studio 不保证关闭访问。停用入口或轮换令牌请在本机 CodexHost 的「设置 → 连接设备」操作。两种链接共用令牌，轮换会让两种旧链接一起失效。
>
> **本机启动（开发版）**　macOS「设置 → CodexHost → 允许访问本机」可检查本机启动器并用 CodexHost 打开官方 Codex。若已打开，可确认等待，保存并从 Codex 菜单退出后让 Studio 自动重开。不能从普通配对直接重启远端。见[实施与验收范围](../design/codexhost-launch-2026-12-19/README.md#本机实施与验收记录)。
>
> **接续的限制：** Codex 的每个会话同一时间只允许一端写入。会话正在另一端的独立 Codex Desktop 里打开时，
> Studio 只能查看，发送会提示先到那一端切走；Studio 发送后约 10 分钟内，那一端的独立 Desktop 也只能查看。
>
> **还不能做：** 在 Studio 里直接修改远程文件、打开远程 Terminal、让 Bot 使用 CodexHost 算力位（ADR 0043 §4）。
>
> **验收：** 在单机回环的 Electron 和 CodexHost 0.55.0 上，Claude Code 与 agy 均通过了手动审批和完全访问下的命令执行验证。使用 `node scripts/codexhost-full-access-smoke.mjs --harness=claude-code` 或 `--harness=antigravity` 复测，追加 `--manual` 验证手动审批。跨两台电脑的连接与断网恢复、外部 AI 对话、提问卡片的真实触发
> 尚未验收，见
> [P4 实现记录](../design/codexhost-conversation-2026-12-06/p4-implementation.md)。
>
> 现行决策与实现：[ADR 0045](../decisions/0045-codexhost-remote-workspace.md)、
> [ADR 0058](../decisions/0058-codexhost-remote-threads-as-session-list.md)、
> [远程项目完整方案](../design/codexhost-conversation-2026-12-06/remote-project-full.md)。
>
> **下文是 2026-12 初的接入设计，保留作协议和取舍依据，不代表当前界面。** 其中“v1 只支持本机”“入口在 Agent
> 面板 Runtime 菜单”和“待确认的决策”已被 ADR 0045 的远程项目方案取代；权限和降级原则仍有效。
>
> **凭证以这里为准**（§6 的“不进入 renderer”“只来自手动粘贴”已过时）：手动粘贴时 renderer 输入框会短暂接触
> 令牌；一键导入本机 CodexHost 时，由主进程在用户确认后读取；已保存的令牌不回传 renderer，也不进入日志或诊断。

## 1. 目标与定位

Studio 桌面端同时支持两类外部 Agent 宿主，两者互不依赖：

| 宿主            | 连接方式                                      | 需要 CCLink 登录 | 现状                     |
| --------------- | --------------------------------------------- | ---------------- | ------------------------ |
| chatcc-agent    | CCLink 手机号登录 + 腾讯 IM（现有远程功能域） | 是               | 已有代码，待真实在线验收 |
| CodexHost       | HTTP 客户端通道 v1 + 访问令牌（本文）         | 否               | 已实现，见文首           |
| 本机 Codex / CC | Studio 主进程 AgentRuntime（现有）            | 否               | 默认路径，不受影响       |

CodexHost（`BytePioneer-AI/codex-host`，LGPL-3.0）在用户电脑上常驻一个 Host，用 Codex、
Claude Code、Grok、Pi 等 19+ 个 Agent 统一执行 Thread。CodexHost 已有用户，Studio 作为它的
又一个客户端，可以让这些用户在 Studio 工作台里直接使用他们已经配好的 Agent。

Studio 只通过 HTTP 调用 CodexHost，不引入、不链接它的代码，因此不受 LGPL 约束。

## 2. 用户验收（v1 最小纵向闭环）

前提：用户本机已安装 CodexHost，`codexhost web` 正在运行。

1. 打开 Studio“设置 → Agent 连接 → CodexHost”，填入本机地址和访问令牌，点击“连接”。
   页面显示“已连接”、CodexHost 版本，以及可用 Agent 的数量。
2. 在本地工作空间打开 Agent 面板，Runtime 菜单里出现“CodexHost”分组，列出 Host 报告的
   Agent（如 Codex、Claude Code、Grok）。选择“CodexHost · Grok”后发送一条消息。
3. 回复和工具条目随执行持续刷新。遇到需要本人确认的命令或提问时，Studio 里出现卡片，可以允许、
   拒绝或回答。
4. 点击停止后，CodexHost 中断当前 Turn，Studio 显示“已中断”。
5. 在 CodexHost 自己的 Web 界面里能看到同一个 Thread。在那边追加一条消息，回到 Studio
   后同样能看到。这一条证明 CodexHost 才是会话事实源。
6. 停掉 CodexHost 后，Studio 中该会话显示“CodexHost 未连接”，发送按钮不可用。本机
   Codex、Claude Code、浏览器、编辑器、Terminal 等全部照常可用。

只有在真实 CodexHost 上逐条通过以上 6 步，才能声明 v1 完成。

v1 不包括：远程 CodexHost（中转、Tailscale 地址）、浏览和导入 CodexHost 里已有的 Thread、
`#` 委派、跨 Agent 交接、群聊、账号额度页，以及 CodexHost 自身设置的管理。

## 3. 接口选择

CodexHost 对外提供两套接口：

| 接口                                   | 粒度                                 | 结论                                    |
| -------------------------------------- | ------------------------------------ | --------------------------------------- |
| 外部客户端 API（`:4398` `/v1/*`）      | 委派任务；事件只有完成通知，不含内容 | 太粗，桌面对话面板无法逐条显示执行过程  |
| 客户端通道 v1（Web 网关 `/api/ch/v1`） | 快照 + 游标 + 事件 + 审批/提问交互   | **采用**，它自家 Android 和多机互联在用 |

客户端通道的工作方式：

- 网关只有 4 个路由：`POST /api/ch/v1/rpc`（转发白名单内的方法）、`POST /api/ch/v1/snapshot`
  （读取 Thread 快照）、`POST /api/ch/v1/respond`（用 `threadId + epoch + requestId` 应答审批
  或提问）、`GET /api/ch/v1/events`（SSE）。头部统一带 `Authorization: Bearer <访问令牌>`；
- 事件走 `GET /api/ch/v1/events`（SSE）。首条 `hello` 携带 `version: 1` 和游标；之后的
  `changed { threadId, method }` 只通知“某 Thread 有变化”，客户端需要重新读取快照；
- `hello.reset = true` 或游标失效时，丢弃本地投影，重新读取全量快照。

v1 只允许调用以下方法（白名单，在主进程强制执行）：

| 用途             | 方法                                                          |
| ---------------- | ------------------------------------------------------------- |
| 握手、可用 Agent | `codexhost/harness/plugins/list`、`codexhost/harness/inspect` |
| 新建会话         | `thread/start`（`cwd` = 当前本地工作空间路径，指定 Harness）  |
| 发送、续聊       | `turn/start`                                                  |
| 停止             | `turn/interrupt`                                              |
| 读取快照         | `snapshot` 路由；更早的 Turn 用 `thread/turns/list` 翻页      |
| 审批与提问       | `respond` 路由，`epoch` 取自快照，防止 Host 重启后答错请求    |

除此之外的 100 多个方法一律拒绝，例如删除 Thread、改 Host 设置、更新、账号导入和遥测。

## 4. 状态所有者

| 事实                                       | 唯一 owner                                 | 持久化                                           |
| ------------------------------------------ | ------------------------------------------ | ------------------------------------------------ |
| Thread、Turn、历史、待处理审批、Agent 进程 | CodexHost Host                             | CodexHost 自己的数据目录                         |
| 连接配置（地址、令牌）                     | 主进程 `CodexHostConnectionStore`          | `userData/codexhost/connections.json`，权限 0600 |
| 会话绑定 `{hostId, harnessId, threadId}`   | Studio conversation 的 runtime binding     | 现有会话格式，新增 `kind: 'codexhost'`           |
| 对话内容的显示                             | 由快照投影；只缓存最后一份快照用于离线展示 | 缓存标记为过期快照，不作为权威历史               |
| SSE 连接、重连、游标                       | 主进程 `CodexHostClient`                   | 不持久化                                         |

与现有约束的冲突：架构文档规定 Studio AgentRuntime 是本地 Thread/run 的唯一运行事实源。
CodexHost 会话的 Turn 状态由 CodexHost 拥有，Studio 不能为它写 run 终态。因此实现前必须先
提交 ADR，明确“由外部 Host 拥有的会话”这一类例外：Studio run ledger 只记录“已提交给
CodexHost”，终态一律读取 CodexHost Turn 的状态，不得按计时或断流推测。

## 5. 生命周期

- `CodexHostClient` 由运行时注册表创建和释放。只有存在打开的 CodexHost 会话，或设置页
  正在显示连接状态时，才建立 SSE；两者都没有时关闭连接。
- 断线后退避重连；重连后按 `hello` 的游标判断是否需要重读快照。
- App 退出时关闭 SSE，不向 CodexHost 发送中断。任务继续在 CodexHost 里跑，下次打开时
  按快照恢复显示。

## 6. 权限与凭证

- 访问令牌等同于“这台电脑的完全控制权”：不过期，也不分权限。因此：
  - 令牌只存放在主进程的 0600 文件里，不进入 renderer、会话、WorkspaceState、日志或诊断；
    renderer 只能知道“已配置 / 未配置”；
  - 地址范围以 `src/main/codexhost/codexhost-origin.ts` 为准：回环、局域网私有地址和
    Tailscale CGNAT 段可以用 `http://`，其余地址（中转、公网）必须用 `https://`，避免令牌
    明文外发。最初的“只接受 `127.0.0.1` / `localhost`”已随算力位看板“直连每台 Host”的
    决定（2026-12-04）放宽；跨机对话正式交付前，这条边界要并入外部宿主会话 ADR；
  - 不使用系统钥匙串（遵守 NO_SYSTEM_KEYCHAIN）。
- 不读取 CodexHost 数据目录里的任何凭证文件，令牌只来自用户手动粘贴。
- Host 决定哪些操作发出审批。本端发起的对话沿用 Studio 全局策略，默认自动放行可核验的常规操作，删除等风险操作交给独立 AI 审核。需要用户判断时只提供 Host 声明的选项。会话队列、补充和停止替换与本机共用规则，详见 [ADR 0070](../decisions/0070-shared-conversation-actions.md)。
  Studio 的 PermissionManager 不介入。
- v1 中 CodexHost 的 Agent **用不到 Studio 的浏览器、编辑器等 MCP 工具**：它们运行在
  CodexHost 自己的进程里。

## 7. 失败降级

| 情况                               | 表现                                                  |
| ---------------------------------- | ----------------------------------------------------- |
| 未配置                             | Runtime 菜单的 CodexHost 分组显示“去设置连接”         |
| CodexHost 未运行 / 连接被拒绝      | `unavailable`，分组置灰，已绑定会话显示“未连接”       |
| 令牌无效（401）                    | `failed: auth`，提示重新粘贴令牌                      |
| 通道版本不是 1，或白名单方法不存在 | `failed: incompatible`，提示 CodexHost 版本，禁止发送 |
| 某个 Harness 不可用                | 该条目置灰，显示 CodexHost 返回的原因                 |

以上任何一种情况，都只影响 CodexHost 相关入口，不影响其余 Runtime 和本地能力。

## 8. 诊断

记录连接状态、CodexHost 版本、通道版本、最近事件游标、最近错误码，以及每个会话的
`threadId`、`turnId` 和状态。不记录令牌和对话内容。并入现有统一诊断报告。

## 9. 待确认的决策

1. v1 只支持本机 CodexHost，还是同时支持远程地址？建议先只做本机：远程地址涉及远程
   项目选择和令牌外发，复杂度明显更高。
2. 连接方式：手动粘贴令牌，还是由 Studio 调用 `codexhost web pair --json` 自动配对？
   建议先做手动粘贴；自动配对的输出格式需要实测后再接。
3. 入口位置：放在 Agent 面板的 Runtime 菜单分组里（建议），还是单独做一个侧栏页面，
   列出 CodexHost 的全部 Thread？
4. 是否接受 v1 的 CodexHost Agent 用不到 Studio 的浏览器、编辑器等工具？

## 10. 风险

- **协议不稳定**：客户端通道 v1 是 CodexHost 的内部协议，项目才 4 个月，天天在推。
  对策：版本握手 + 方法白名单 + 锁定最低 CodexHost 版本的契约测试；不兼容时降级，不猜测。
- **安全面扩大**：Studio 持有一个能控制整台电脑的令牌，所以 v1 限制为只连回环地址。
- **工作量**：预估 3–5 天（ADR、契约、主进程客户端、runtime binding、渲染投影、审批卡片），
  另需真实验收。目前没有实测依据，只是估算。

## 11. 实现前的实机验证（约半天）

在动代码之前，先在真实 CodexHost 上用 curl 跑通以下内容：

1. 用访问令牌调用 `codexhost/harness/plugins/list`；
2. `thread/start` → `turn/start`，同时观察 `/api/ch/v1/events` 的事件和快照内容；
3. 触发一次命令审批并通过 HTTP 应答；
4. `turn/interrupt`；
5. 重启 CodexHost，观察令牌、游标和 `hello.reset` 的表现。

任何一项走不通，就回到本文重新评估接口选择。
