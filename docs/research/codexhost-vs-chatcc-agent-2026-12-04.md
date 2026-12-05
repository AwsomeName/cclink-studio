# 跨机执行通道：chatcc-agent 还是 CodexHost

> 2026-12-04。CodexHost 已在本机**单机实测**，结果见第五节。多机 Peer、中转和 Claude Code 都**没有实测**：没有第二台电脑，本机也没装 `claude`。chatcc-agent 没有接真实远端。
> 依据：
> - CodexHost `main@962840717`（v0.34.0）；
> - chatcc-agent npm 包 0.8.50。`/Users/apple/Desktop/chat-cc/Agent` 在本机不存在，所以读的是 npm 包源码；
> - Studio 当前 `feat/ai-free-modeling` 分支。
>
> 开发量都是估算，单位为一个人的工作日。

## 最终路线（2026-12-04 用户确认）

**先在 Studio 接入 CodexHost，尽快交付“多机 × 多 AI × 账号额度”。chatcc-agent 不冻结，后续逐步升级，服务桌面、安卓、iPhone、iPad 全部四端。两套长期并存。**

### 第一阶段：Studio 接入 CodexHost

只改 Studio，约 12–16 天，明细见下文路线 B。

1. **最小闭环：只读看板。** 在 Studio 里添加多台 CodexHost 主机，看到每台机器上每个 AI 的账号、套餐和额度。这一步不碰会话所有权，不需要 ADR，估算 4–5 天。单机部分已实测可行。
2. **对话闭环。** 选“机器 · AI”发起对话，支持审批、停止和续接。动手前先提交 ADR。

### 第二阶段：逐步升级 chatcc-agent

每次补一块，四端共用：

- 账号和额度上报；
- 客户端选择运行时；
- 真机回归。

移动端不接 CodexHost，等 Agent 的上报做好后直接读。

### 为了第二阶段不返工，第一阶段现在就要守的约束

- **算力看板用中立模型，三种跨机来源地位平等**（用户同日补充）：CCLink、CodexHost、原始 SSH（包括经 frp 穿透）。节点为 `{source: local | cclink | codexhost | ssh}`，下面挂运行时、账号和额度，各来源各写一个适配器。CodexHost 只是其中一个来源，不能让它的字段渗进看板模型。
- **ADR 写成通用的“外部宿主拥有的会话”。** 一份 ADR 同时覆盖 CCLink 远程会话和 CodexHost 会话，不要为 CodexHost 单开一个例外。
- **会话绑定带宿主类型。** 绑定为 `{kind, hostId, runtimeId, threadId}`，以后切换到 Agent 时只换适配器。
- **同一台电脑两边都装时，v1 并排显示两个节点并标注来源**，不做自动合并。
- **终态以 `codexhostTurnOutcome` 为准**，不能只看 `status`（见第五节实测）。

---

## 修订结论（已被上面的最终路线取代）

用户补充：CCLink 是一套多端产品：

- Studio 桌面端；
- Android、iPhone、iPad 客户端，之后也要更新；
- cclink-agent：装在每台电脑上的配合小端。

据此推荐改为：**以 chatcc-agent 为主线升级；CodexHost 降为可选兼容，暂缓接入 Studio。**

理由：

1. **chatcc-agent 升级一次，四个端都受益；接 CodexHost 只有 Studio 受益。** 账号、额度、AI 列表一旦由 Agent 上报，桌面、安卓、iPhone、iPad 读的是同一份。CodexHost 只能接进 Studio，手机端还得再接一遍它的协议，或者让用户另装 CodexHost 自己的 App。
2. **单一事实源。** 设备、账号、穿透、会话都留在 CCLink 一个功能域里，不再给“外部宿主拥有会话”另开架构例外，四个端的心智一致。
3. **商业定位。** 跨机和手机远程正是 CCLink 的付费价值。把跨机交给免费的第三方通道，等于自己拆掉卖点。
4. **差距可控。** 实测和源码都显示，chatcc-agent 已能跑 Claude Code、Codex、Kimi 和 11 种 ACP CLI。真正缺的只有三块：
   - 账号和额度上报；
   - 客户端选择运行时；
   - 真机回归。

   CodexHost 只作为参照：它的 accounts 设计和“未知不补零”等口径都可以借鉴。但它是 LGPL，不能把代码抄进 MIT 的 Agent，只能参考思路自己实现。

后续可选：等 Agent 主线稳定后，再评估“Agent 发现本机装了 CodexHost，就把它的 Harness 当作一种运行时”。这样不需要客户端认识 CodexHost。现在不做。

### 主线开发量（估算）

| 端 | 内容 | 天数 |
| --- | --- | --- |
| Agent | 每个运行时的账号和额度探测 + 新上报消息 | 4–6 |
| Agent | 能力探测返回可用运行时清单 | 1–2 |
| Agent | 发版 | 1–2 |
| Studio | 算力看板显示“设备 · AI · 账号 · 额度”，远程会话可选运行时 | 3–4 |
| 云函数 | 新字段透传；若只走 IM，可能不需要改 | 0–2 |
| 真机 | 回归审批、停止、续接等 | 3–5 |
| **小计** | **不含移动端** | **约 12–21 天** |
| 移动端 | 三端读同一份上报，各自补 UI | 另估 |

### 第一个可验收闭环

**在 Studio 里看到每台已配对电脑上有哪些 AI、什么账号、剩多少额度。**

1. 两台电脑各升级 chatcc-agent，登录同一 CCLink 账号。
2. Studio 打开算力看板，按设备列出 Claude Code、Codex、agy 等，显示：
   - 就绪状态；
   - 账号（可打码）和套餐；
   - 各额度窗口的剩余比例和重置时间；
   - 观测时间。
3. 点刷新，观测时间更新。拿各电脑本地的 `/usage` 读数对照，结果一致。
4. 关掉一台的 Agent：该设备显示离线和最后观测时间，其余不受影响。
5. 不登录 CCLink 时，本机部分照常显示。

手机端的对应验收，留到移动端更新时做。

### 需要拍板

1. 是否授权本轮修改 chatcc-agent？AGENTS.md 目前写的是“本次不得修改”。另外，它的源码仓库 `/Users/apple/Desktop/chat-cc/Agent` 不在这台电脑上，请告诉我仓库位置。
2. 移动端这次是只定协议、后面再做，还是和 Studio 同步出 UI？
3. CodexHost Studio 直连是否正式搁置？推荐搁置，只保留本文作为参考。

---

## 原结论（已被上面的修订取代，保留作对比）

**推荐两套并存，但分工不对称：CodexHost 做“多机 × 多 AI × 账号额度”的新执行通道；chatcc-agent 冻结在现有能力上，只做维护，不再大规模升级。**

理由：

1. **用户要的三项能力，CodexHost 现成都有。chatcc-agent 只有一半。**
   - 多台机器：CodexHost 有 Peer Hub、SSH 隧道和中转。
   - 每台机器每个 AI 的账号和剩余额度：`codexhost/harness/accounts/list`，已覆盖 Claude Code、Antigravity、Cursor、Kimi、Copilot、Grok 等。
   - 断线续接：快照 + 游标 + `hello.reset`。

   chatcc-agent 已经能跑 Claude Code、Codex、Kimi 和 11 种 ACP CLI（包括 Gemini）。但它**完全不报告账号和额度**，Studio 侧也**不能选运行时**。
2. **开发量：两条路差不多，但只有 CodexHost 路线不跨仓库。** 只升级 chatcc-agent 要改 `chat-cc/Agent`，可能还要改 `deploy`、iOS App 兼容和真机验收，大约 15–22 天。只接 CodexHost 全部在 Studio 内，大约 12–16 天。
3. **chatcc-agent 不能直接扔。** 它是 CCLink 账号、手机 App 和腾讯 IM 穿透的承载者，而且是 CCLink 收费远程服务的事实基础。CodexHost 替代不了“CCLink 产品本身”。

更正：agy 方案称“CodexHost 无订阅剩余额度接口”，**这一说法有误**。该接口存在，在客户端通道白名单内，并已实测拿到本机 agy 的真实额度（第五节）。

## 一、两边现状

### chatcc-agent 0.8.50（MIT，约 4.4 万行 JS）

| 能力 | 现状 | 依据 |
| --- | --- | --- |
| 远程项目、文件树、读写、改名、删除、搜索 | 有 | `cclink-studio-remote.js` 的 `files.*` |
| Agent 会话 | 有。Claude Code 走 Agent SDK；另有 Codex、Kimi | `runtimes/` |
| 其他 AI | 11 种 ACP：Gemini、Qwen、CodeBuddy、OpenCode、Cursor、Copilot、Goose、Vibe、Qoder、DeepAgents 等 | `runtimes/acp-catalog.js` |
| 每个会话选运行时 | Agent 接受 `runtime` 参数，Studio **不发送**；Studio 只显示 Agent 报告的单个 `runtime` | `user-text-route.js`、`cclink-remote-service.ts` |
| 账号和额度 | **无**。只在 Claude SDK 的 `rate_limit_event` 里记下最近一次限流 | `claude-sdk-bridge.js` |
| 多台机器 | 有。CCLink 账号下的设备列表（`CclinkServer[]`） | `src/shared/cclink.ts` |
| 跨网络穿透 | 腾讯 IM 全球接入。不需要 IP、端口或 Tailscale，另有 E2EE | `im-client.js`、`e2ee-transport.js` |
| PTY 断线续接 | 有，`terminal_pty_attach` 加 256 KiB 回放 | `workspace-pty-manager.js` |
| 手机 | CCLink iOS App | — |
| 前提 | CCLink 手机号登录 + 配对。PTY 要另装 `node-pty` | README |
| 真实验收 | 第一阶段打开远程项目已通过；审批、停止等新链路**还没在真实在线 Agent 上回归**；美国 Mac 的 A1/A2 未执行 | `docs/ops/cclink-remote-stage-1-acceptance.md` |

另外，包里有一个没接入 Studio 的直连模式：`cclink-studio-remote-cli.js` 提供 HTTP/WS，协议为 `cclink.studio.remote v1`，默认端口 17374，用 dev token。它说明 Agent 侧曾准备脱离 IM 直连，但目前没有产品化。

### CodexHost v0.34.0（LGPL-3.0）

| 能力 | 现状 |
| --- | --- |
| 执行 | 常驻 Host，用 19 种以上 Harness 执行 Thread，复用各机器已登录的 CLI，包括 Claude 订阅 |
| 客户端通道 `/api/ch/v1` | 4 个路由：rpc、snapshot、respond、events（SSE）。只针对单台主机；粒度到快照、审批和提问 |
| 外部客户端 API `127.0.0.1:4398/v1` + `/mcp` | 委派式接口：start、send、read、wait、cancel、answer、watch。命名令牌 `chc_`，有 `read`/`dispatch` 两种权限，可吊销；有持久事件日志；**能用 `--host remote-peer:<id>` 跨机**；`host_info`、`project_list` 用于选机器。粒度粗，没有逐条工具流 |
| 多机（Peer Hub） | Hub 用每台机器的 origin + 令牌，直连对方的 `/api/ch/v1`。一跳、防环；可双向或全网互配；有 `nodeId` |
| 选机器跑 Thread | Web 新建会话时选“工作位置 → 项目”；CLI 或 MCP 用 `--host remote-peer:<id>` |
| 账号和额度 | `codexhost/harness/accounts/{sources,list,inspect}`，返回邮箱、套餐、额度窗口（含重置时间）和余额。Codex 额度来自官方 `account/rateLimits/read` |
| 穿透 NAT | 有四种：官方中转 `relay.chost.dev`（只转发 TLS 字节，内测期可能要邀请码）、自建中转（需域名和 443）、Tailscale、局域网；另有 SSH 隧道（`ssh -N -L`）供 Peer 使用 |
| 令牌 | Web 访问令牌等于“这台电脑的控制权”：不分权限，只能手动重新生成。外部客户端令牌可分权限、可吊销。Host 私有令牌不下发给客户端 |
| 手机 | 自家 Web/PWA 和 Android APK |
| 节奏 | 2026-07-26 起，共 5117 个提交、94 个 Tag。仅 11 月就有 2617 个提交、31 个 Tag，约每周 5 个版本 |
| 通道稳定性 | `CLIENT_CHANNEL_VERSION` 从一开始就是 1，没有升过。契约文件改了 75 次，基本是加方法、加字段；旧 Peer 用 `-32601` 回退兼容。**没有发现正式的弃用或兼容策略文档** |

## 二、三条路线

### A. 只升级 chatcc-agent

| 模块 | 内容 | 估算 |
| --- | --- | --- |
| Agent：账号和额度探测 | 每个运行时读账号和额度：Claude、Codex `account/read` + `rate_limits`、Gemini/agy usage；新增上报消息 | 4–6 天 |
| Agent：运行时清单 | 能力探测里返回已就绪的运行时列表（现有 `runtime_probe` 只有计数） | 1–2 天 |
| 协议和云函数 | 新字段透传；iOS App 向后兼容 | 1–3 天 |
| Studio：远程会话选运行时 + 算力看板接入 | `cclink.ts` 契约、远程服务、渲染 | 3–4 天 |
| 真实在线回归 | 补做审批、停止、断线续接等未回归项；美国 Mac A1/A2 | 3–5 天，不确定性高 |
| Agent 发版 | npm 发版、Tag、兼容旧 Studio | 1–2 天 |
| **合计** | | **约 15–22 天，跨 2–3 个仓库** |

- 覆盖：多机和穿透最好，装上配对就能用，正符合用户“安装后配对就能用”的要求。AI 种类也够。
- 缺口：账号额度要从零做；跨 Harness 交接、委派之类没有。
- 状态所有者：沿用现有 CCLink 远程功能域，不需要新 ADR。
- 依赖：每台机器装 chatcc-agent 并常驻，需要登录 CCLink。
- 风险：
  - 改 `chat-cc/Agent` 违反 AGENTS.md 中“本次不得修改”的约定，需要单独立项；
  - 腾讯 IM 有消息大小预算（已有 `im-payload-budget.js`），大快照不适合；
  - 本机仍不能免登录使用。

### B. 只兼容 CodexHost

| 模块 | 内容 | 估算 |
| --- | --- | --- |
| 实测 | `codexhost-integration.md` 第 11 节 + accounts + 一台 Peer | 0.5–1 天 |
| ADR | 新增一类会话：由外部宿主拥有。Studio 的 run ledger 只记录“已提交”，终态以宿主为准 | 0.5 天 |
| 主进程 `CodexHostClient` | 多 Host 连接库（0600 文件）、SSE 重连、方法白名单、快照投影 | 4–5 天 |
| 多机 | Studio 自己当 Hub，每台机器存一份 origin + 令牌，可走中转、Tailscale 或 LAN 地址。**这会取消现设计中“只连回环地址”的限制**，但令牌只走 HTTPS | 2–3 天 |
| 账号和额度进看板 | 调用 `accounts/list`，按机器和 Harness 投影，带观测时间 | 1–2 天 |
| 会话 UI 和审批卡 | Runtime 菜单改成“机器 · Agent”，加审批和提问卡、停止 | 2–3 天 |
| Owner 派工 | 由 `compute_pool_dispatch` 选到 CodexHost 位置 | 2 天 |
| **合计** | | **约 12–16 天，只改 Studio** |

- 覆盖：多机、多 AI、账号额度、断线续接都有；还附带交接、委派等能力。
- 缺口：
  - 和 CCLink 账号、手机 App 无关；
  - CodexHost 的 Agent 用不到 Studio 的浏览器、编辑器等 MCP 工具；
  - 远端文件树要另接 `peer/v1/workspace-files`。
- 状态所有者：**必须先写 ADR**。Thread、Turn 和审批归 CodexHost；Studio 只保存 `{hostId, harnessId, threadId}` 和一份可丢弃的快照。
- 许可证：只通过 HTTP 调用，不链接、不分发它的代码，Studio 不受 LGPL 约束。另外，LGPL-3.0 本身与 GPL-3.0 兼容，即使将来需要链接也有路可走。不要把它打进 Studio 安装包。
- 依赖：每台机器装 CodexHost，并让 `codexhost web` 常驻。用户还要开通一种外网入口：中转、Tailscale 或局域网；然后把每台机器的地址和令牌粘贴进 Studio。
- 风险：
  - 协议变化快：约每周 5 个版本，只靠“v1 加白名单”自我约束；
  - Web 令牌权限过大，泄露就等于整台电脑失守；
  - 官方中转由第三方运营，可能要邀请码，国内可达性未知；
  - 对第三方项目有路线依赖；
  - **CCLink 付费远程的定位会被削弱**：用户可以免费经 CodexHost 跨机。

### C. 两套并存（推荐）

分工：

- **CodexHost**：在已装 CodexHost 的机器上，负责多 AI 执行、账号额度和跨机会话；
- **CCLink（chatcc-agent 保持现状）**：负责 CCLink 账号、手机 App、IM 穿透，以及已配对机器上的远程项目、文件和 PTY；
- **Studio 算力看板**：把两类节点统一列为“机器”，来源分别标注。

| 模块 | 估算 |
| --- | --- |
| B 的全部 | 12–16 天 |
| 把 CCLink 在线设备投影进看板，只读：机器、在线状态、单个 runtime，额度显示“未知” | 1–2 天 |
| chatcc-agent | 0 天，只修缺陷，不新增功能 |
| **合计** | **约 13–18 天，只改 Studio** |

- 状态所有者：两个外部宿主各拥有自己的会话。可以写一份 ADR，把现有的 CCLink 远程会话和 CodexHost 会话统一归为“外部宿主会话”，避免出现两种例外写法。
- 风险：
  - 用户要理解“这台机器走哪条通道”。看板必须对每台机器写明来源；
  - 同一台机器两边都装时，可能出现重复节点。v1 不合并，并排显示，标注来源。

## 三、推荐路线的第一个最小闭环（只读，不需要 ADR）

**“在 Studio 里看到两台电脑上每个 AI 的账号和剩余额度”。** 它与已定的“先做只读算力看板”重合，而且不碰会话所有权。

前提：本机和另一台电脑都装了 CodexHost，并运行 `codexhost web`。另一台电脑开启局域网、Tailscale 或中转之一。

1. 打开 Studio“设置 → 算力与账号 → 添加 CodexHost 主机”。添加两台：本机填 `127.0.0.1` 地址和令牌；另一台填其访问地址和令牌。每台显示“已连接、CodexHost 版本、主机名”。
2. 算力看板按机器列出每个 Harness（如 Claude Code、Codex、Antigravity），显示账号邮箱（可打码）、套餐、各额度窗口的剩余百分比和重置时间，以及观测时间。
3. 点“刷新”，观测时间更新。拿另一台机器上 `claude /usage` 或官方页面的读数对照，结果一致。
4. 停掉另一台的 `codexhost web`：该机器显示“未连接”和最后一次的观测时间，本机条目与 Studio 的其他功能都不受影响。
5. 未登录 CCLink 时，以上全部可用。登录后，CCLink 在线设备作为第三类节点出现，额度显示“未知”。

Studio 只调用 `codexhost/harness/plugins/list` 和 `accounts/{sources,list,inspect}`，在主进程白名单中强制执行。估算 4–5 天，**前提是先完成 0.5–1 天的实测**。下一个闭环再做“选机器 · Agent 发起对话”，那时再提交 ADR。

## 四、需要拍板

1. **路线**：C 两套并存，chatcc-agent 冻结（推荐）；A 只升级 chatcc-agent；B 只用 CodexHost。
2. **商业定位**：CodexHost 跨机免费且不需要 CCLink 登录，会削弱 CCLink 付费远程的卖点。能否接受“Studio 免费兼容 CodexHost，CCLink 远程的卖点转为手机和免配置穿透”？
3. **多机实测**：单机实测已完成（第五节）。剩下的是 Peer 跨机和中转，需要你提供第二台电脑：装 CodexHost，并开启局域网、Tailscale 或官方中转之一。
4. **令牌外发**：连接远端 CodexHost 时，接受 Studio 保存 Web 访问令牌（0600 文件），并通过 HTTPS 中转或 Tailscale 发送吗？还是 v1 只连本机，经本机 CodexHost 的 Peer 和外部客户端 API（可分权限的 `chc_` 令牌）间接跨机？后者更安全，但只能看到委派粒度。
5. **同机双装**：同一台电脑既有 chatcc-agent 又有 CodexHost 时，v1 是并排显示两个节点（推荐，简单），还是要求按主机名合并？

## 五、本机实测记录（2026-12-04）

### 环境

| 项 | 值 |
| --- | --- |
| 版本 | `@codexhost/cli@0.34.0`（npm，装在 scratchpad 前缀，没有全局安装） |
| 启动方式 | `codexhost web --host 127.0.0.1 --port 4410 --data <scratchpad>` |
| 本机已就绪的 Harness | 只有 Antigravity（agy）。`claude` 未安装，返回 `notInstalled` |

### 结果

| 步骤 | 结果 |
| --- | --- |
| 鉴权 | 不带令牌返回 401；带 Web 令牌返回 200 |
| `codexhost/harness/plugins/list` | 通过。返回 21 个 Harness 插件 |
| `harness/inspect antigravity` | 通过。`ready`，带模型目录（含 Gemini 和 Claude 模型）和权限模式 |
| `harness/accounts/sources` / `list` | **通过**。11 个来源可报账号。agy 返回真实额度：Gemini 5 小时窗口已用 8%、周窗口已用 9%，均带重置时间。没用过的窗口 `resetsAt` 为 `1970-01-01`，Studio 要当成“未知” |
| SSE `/events` | 通过。首条为 `hello {version:1, cursor:{epoch, sequence}, reset:true}`；之后是 `changed {threadId, method}` 失效通知 |
| `thread/start` | 通过。用 agy、指定 `cwd`、`permissionModeId: default`；模型参数要编码成 `codexhost/plugin-v1@<十六进制 JSON>` |
| `turn/start` → 审批 | **通过**。快照的 `interactions` 中出现“Command execution: wc -c note.txt”，选项为允许或拒绝 |
| `respond` | 通过。重复应答同一请求也返回 `resolved:true`（幂等）。**注意**：客户端要按原生协议把选项转换成结果，例如 elicitation 的 `{action:"accept"}`，这和 Web 端 `ch-interactions.ts` 的逻辑耦合 |
| 执行结果 | 通过。快照里有 `commandExecution` 和 `agentMessage`（“16 bytes”），Turn 为 `completed` |
| `turn/interrupt` | 通过。约 4 秒内 Turn 变为 `interrupted` |
| 重启 Host | 令牌不变；epoch 换新；`hello.reset=true`；Thread 历史都在 |
| 重启后的 Turn 状态 | **重要**：原来 `interrupted` 的 Turn 重启后显示 `status: completed`，同时带 `codexhostTurnOutcome: {status: "unknown"}`。Studio 必须以 outcome 为准，不能只看 status，否则会误标“成功” |
| 外部客户端 `chc_` 令牌 | 通过。`read` 权限能调 `host/info`、`harness/list`；`delegate/start` 返回 `FORBIDDEN` |

### 实测发现的坑

1. `codexhost web` 启动后会自己转入后台。`codexhost stop` 找不到用 `--data` 启动的实例（设了 `CODEXHOST_WEB_DATA` 也找不到），只能按 PID 结束进程。
2. 它会在 `~/.codexhost/independent-processes` 写进程记录，即使指定了数据目录也一样。`codexhost client add` 要把 `CODEXHOST_DATA_DIR` 设成 Web 数据目录才生效。
3. 一个 Host 进程用的是 `ChatGPT.app` 自带的 node，而不是系统 node。说明它会自己探测运行时，Studio 不要假定它的环境。
4. 没有创建 LaunchAgent，即没有开机自启。

### 仍未验证

- Peer 跨机，以及 Studio 当 Hub 直连远端 `/api/ch/v1`；
- 中转和 Tailscale；
- Claude Code 的账号和额度；
- 大快照的体积；
- SSE 长时间断线后的重连。

### 清理

- 实测进程已全部结束；
- `~/.codexhost`（本次新建）已删除；
- 安装包和测试数据留在本会话的 scratchpad，约 450 MB，会随 scratchpad 清理；
- 没有改 Studio 代码，没有动 `chat-cc`。

## 六、双机实测（2026-12-05）

### 环境

| 角色 | 机器 | 说明 |
| --- | --- | --- |
| 发起方 | MacBook Air，`192.168.31.138` | 运行 Studio 的这台 |
| 被连方 | MacBook Pro M1，`192.168.31.186:4400` | CodexHost 0.35.1，局域网配对 |

连接方式：在“终端”App 里运行脚本，脚本直接调用 Studio 的 `CodexHostSlotAdapter` 和 `ComputeSlotService`。Claude 自己没有拿到本地网络权限。令牌从剪贴板读入，不保存，跑完清空剪贴板。

### 结果

**连通。** 添加主机并完成首次探测用时 5.2 秒，再次刷新用时 0.1 秒。节点状态 `online`，主机名、版本（0.35.1）、平台都读到了。

| 运行时 | 读到的内容 |
| --- | --- |
| agy | 已就绪。4 个额度窗口：Gemini 5 小时已用 14%、每周已用 18%；Claude 与 GPT 的两个窗口为 0%，重置时间为“未知”（未开始计时） |
| 其他 | 19 个 Harness 未安装，默认折叠 |

### 发现

1. **两台电脑上的 agy 很可能是同一个账号，额度共享。** 两台读到的 Gemini 重置时间完全相同（5 小时窗口在 `10:35:04Z`，每周窗口在 `2026-12-10T07:24:44Z`）。所以额度是按账号算的，不是按机器算的，看板不能把两台机器的余量加在一起算。agy 不提供账号名，看板目前没法自动认出这一点。
2. **被连方的 Codex 在看板上完全不显示。** Codex 是 CodexHost 的原生运行时，不在 `plugins/list` 里，账号也不在 `harness/accounts/list` 里。要接 `codexhost/account/list` 和 `account/usage/inspect`。被连方当时 `account/list` 返回空数组，原因还要查。
3. **被连方的 Claude Code 显示为“未安装”。** 那台登录的是桌面 App 自带的 Claude Code，CodexHost 找不到它的命令行可执行文件。
4. **macOS“本地网络”权限是真实门槛。** 没有授权的进程连局域网，会被直接拒绝（连路由器都不通）。Studio 正式使用时同样需要这项授权；看板现在只显示“不可达”，还要补一句提示，告诉用户去哪里开权限。
