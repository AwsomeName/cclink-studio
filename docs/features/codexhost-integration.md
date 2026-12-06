# CodexHost 并行接入（设计稿，待确认）

> 状态：对话部分（本文 §2 的 v1 闭环）是设计稿，未实现，未经真实 CodexHost 验证。
> 用户功能进度（2026-12-06）：只读部分已上线——在“设置 → 运行时额度”查看 CodexHost 上各 AI
> 的账号和额度、一键导入本机 CodexHost、粘贴登录链接添加另一台电脑（真实另一台电脑未验收）。
> 还不能在 Studio 里和 CodexHost 的 Agent 对话，Bot 也不能使用 CodexHost 算力位（ADR 0043 §4）。
> 设计图：`docs/design/codexhost-runtime-2026-12-03/mockup.html`
> 对话产品逻辑（2026-12-06，agy 设计、Claude 核对，待拍板）：`docs/design/codexhost-conversation-2026-12-06/README.md`，与本文冲突处以它为准。

## 1. 目标与定位

Studio 桌面端同时支持两类外部 Agent 宿主，两者互不依赖：

| 宿主            | 连接方式                                      | 需要 CCLink 登录 | 现状                     |
| --------------- | --------------------------------------------- | ---------------- | ------------------------ |
| chatcc-agent    | CCLink 手机号登录 + 腾讯 IM（现有远程功能域） | 是               | 已有代码，待真实在线验收 |
| CodexHost       | HTTP 客户端通道 v1 + 访问令牌（本文）         | 否               | 本文设计                 |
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
3. 回复和工具条目随执行持续刷新。遇到命令审批或提问时，Studio 里出现卡片，可以允许、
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

| 接口                                  | 粒度                                   | 结论                                   |
| ------------------------------------- | -------------------------------------- | -------------------------------------- |
| 外部客户端 API（`:4398` `/v1/*`）     | 委派任务；事件只有完成通知，不含内容   | 太粗，桌面对话面板无法逐条显示执行过程 |
| 客户端通道 v1（Web 网关 `/api/ch/v1`） | 快照 + 游标 + 事件 + 审批/提问交互     | **采用**，它自家 Android 和多机互联在用 |

客户端通道的工作方式：

- 网关只有 4 个路由：`POST /api/ch/v1/rpc`（转发白名单内的方法）、`POST /api/ch/v1/snapshot`
  （读取 Thread 快照）、`POST /api/ch/v1/respond`（用 `threadId + epoch + requestId` 应答审批
  或提问）、`GET /api/ch/v1/events`（SSE）。头部统一带 `Authorization: Bearer <访问令牌>`；
- 事件走 `GET /api/ch/v1/events`（SSE）。首条 `hello` 携带 `version: 1` 和游标；之后的
  `changed { threadId, method }` 只通知“某 Thread 有变化”，客户端需要重新读取快照；
- `hello.reset = true` 或游标失效时，丢弃本地投影，重新读取全量快照。

v1 只允许调用以下方法（白名单，在主进程强制执行）：

| 用途             | 方法                                                              |
| ---------------- | ----------------------------------------------------------------- |
| 握手、可用 Agent | `codexhost/harness/plugins/list`、`codexhost/harness/inspect`     |
| 新建会话         | `thread/start`（`cwd` = 当前本地工作空间路径，指定 Harness）      |
| 发送、续聊       | `turn/start`                                                      |
| 停止             | `turn/interrupt`                                                  |
| 读取快照         | `snapshot` 路由；更早的 Turn 用 `thread/turns/list` 翻页          |
| 审批与提问       | `respond` 路由，`epoch` 取自快照，防止 Host 重启后答错请求        |

除此之外的 100 多个方法一律拒绝，例如删除 Thread、改 Host 设置、更新、账号导入和遥测。

## 4. 状态所有者

| 事实                                       | 唯一 owner                                  | 持久化                                                  |
| ------------------------------------------ | ------------------------------------------- | ------------------------------------------------------- |
| Thread、Turn、历史、待处理审批、Agent 进程 | CodexHost Host                              | CodexHost 自己的数据目录                                |
| 连接配置（地址、令牌）                     | 主进程 `CodexHostConnectionStore`           | `userData/codexhost/connections.json`，权限 0600        |
| 会话绑定 `{hostId, harnessId, threadId}`   | Studio conversation 的 runtime binding      | 现有会话格式，新增 `kind: 'codexhost'`                  |
| 对话内容的显示                             | 由快照投影；只缓存最后一份快照用于离线展示  | 缓存标记为过期快照，不作为权威历史                      |
| SSE 连接、重连、游标                       | 主进程 `CodexHostClient`                    | 不持久化                                                |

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
- CodexHost 内的工具审批由 CodexHost 的权限模式决定，Studio 只转达用户的选择，不自动批准。
  Studio 的 PermissionManager 不介入。
- v1 中 CodexHost 的 Agent **用不到 Studio 的浏览器、编辑器等 MCP 工具**：它们运行在
  CodexHost 自己的进程里。

## 7. 失败降级

| 情况                                      | 表现                                                     |
| ----------------------------------------- | -------------------------------------------------------- |
| 未配置                                    | Runtime 菜单的 CodexHost 分组显示“去设置连接”            |
| CodexHost 未运行 / 连接被拒绝             | `unavailable`，分组置灰，已绑定会话显示“未连接”          |
| 令牌无效（401）                           | `failed: auth`，提示重新粘贴令牌                         |
| 通道版本不是 1，或白名单方法不存在        | `failed: incompatible`，提示 CodexHost 版本，禁止发送    |
| 某个 Harness 不可用                       | 该条目置灰，显示 CodexHost 返回的原因                    |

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
