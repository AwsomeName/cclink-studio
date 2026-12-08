# 运行时额度查看入口（页面 + 逻辑）· 设计

> **日期**：2026-12-06 · **设计方**：agy（Antigravity CLI）· **交付范围**：仅设计与效果图，不含实现代码（供 Claude 后续出实现方案）。
>
> **效果图**：[mockup.html](./mockup.html)（单文件零外部依赖，顶部按钮或 `?screen=global-popover|normal|tight|claude-unavailable|codexhost-stopped` 切换 5 个核心状态；数据均为虚构）。
>
> **前置基线（已读代码核实）**：仓库已落地第一版只读「算力位」看板（`src/shared/compute-slots.ts`、`src/main/compute-slots/*`、`src/main/codexhost/*`、`src/renderer/src/components/settings/compute-slots/ComputeSlotsSettings.tsx`），位置在 `设置 → AI 与服务 → 算力位`。本设计**不推翻、不重写**已有中立模型与适配器底座，而是解决用户“感觉还没有”的入口可见性、本机 Claude 订阅观测、本机 CodexHost 免手填接入，以及全局轻量状态联动问题。

---

## 一、结论先行（先看结论，再拷问）

1. **为什么用户觉得“还没有”**：不是底层没做，而是**三处真实产品断层**让已做能力在日常使用中近乎隐形——① 入口埋在设置第三层且叫内部架构词「算力位」，日常工作台零可见性；② 本机 Claude Code 写死成 Studio API Key 隔离视图，本机 Claude 订阅额度完全看不到；③ 本机明明运行着 CodexHost，看板里却要用户手工找地址、复制 Web 令牌才会出现。
2. **入口与页面方案**：**不新开独立顶栏/侧栏大页**，改为 **“1 个全局状态栏常驻入口（点击展开 Popover） + 1 个 Agent 运行环境选择器的只读额度提示 + 升级现有设置页（更名为「运行时额度」）”** 三层联动，全部共享 `ComputeSlotService` 单一状态源；与「模型用量」页**保持分开、双向互链**（实时套餐窗口 vs 历史 Token 账本，绝不混为一谈）。
3. **本机 Claude Code 订阅额度（严守 `NO_SYSTEM_KEYCHAIN`）**：
   - **唯一同时满足“完整 5h/7d/模型分项额度 + 零触碰系统钥匙串与 Studio 沙箱隔离”的主路径**是：**经本机 CodexHost 的只读 HTTP 接口（`codexhost/harness/accounts/list`）观测**（已读 CodexHost 0.35.1 源码核实其内部通过 Claude Agent SDK 控制请求 `get_usage` + `accountInfo()` 实现，不发对话、不扣额度）。
   - Studio 直接用内置 `@anthropic-ai/claude-agent-sdk` 调 `get_usage` 虽然在本机**已实测不发对话、0 消耗**，但在 macOS 上必须放行 `claude` 子进程访问系统钥匙串才能读到 OAuth 登录，直接冲击 `NO_SYSTEM_KEYCHAIN` 与 Studio Claude 沙箱隔离（`claude-process-launch.ts`），且接口标注 `EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`，**不推荐默认启用**（若硬要无 CodexHost 直读，需单开 ADR + 显式 opt-in）。
   - 无 CodexHost 时的零风险可选旁路：让用户在外部终端自愿配置 Claude Code `statusLine` 脚本写入约定的只读 JSON 文件，Studio 只读该普通文件（被动更新、无模型分项、不改用户 `~/.claude/settings.json`）。
4. **本机 CodexHost 自动发现**：推荐 **“按需只读发现非敏感元数据（`origin` + `version`）+ 用户显式弹窗确认后一键导入本机令牌”**。严禁静默读取 `~/.codexhost/web-service-ready.json` 中的 Web 令牌（该令牌等于本机控制权），且导入前强制校验非符号链接与严格 loopback 地址（`127.0.0.1` / `localhost` / `[::1]`），落盘直接复用 `CodexHostConnectionStore`（`0600` 文件）。
5. **刷新与轮询底线**：继续严守 **“应用启动时不探测”**；主推 **“按需刷新 + Agent Run 结束后单节点节流刷新（3 分钟上限）”**，默认零后台定时轮询。若未来确需开放可选定时刷新，必须默认关闭、仅限本机 + loopback、间隔硬下限 `>= 5 分钟`（默认 10 分钟）、窗口隐藏暂停、连续失败 2 次自动退避停止。

### 进度事实声明（遵循产品交付纪律）

- **用户功能进度**：用户在真实 Studio 中**尚不能**在状态栏或 Agent 面板看到任何运行时额度，**尚不能**一键接入本机 CodexHost，**尚不能**看到本机 Claude Code 订阅额度；目前仅能在 `设置 → AI 与服务 → 算力位` 手动查看本机 Codex / agy 及手工添加的 CodexHost。
- **工程准备度**：中立契约（`src/shared/compute-slots.ts`）、主进程服务（`ComputeSlotService`）、本机 Codex/agy 探测（`LocalSlotAdapter`）、CodexHost 只读 HTTP 客户端与探测（含原生 Codex 账号与 `account/usage/inspect`）均已入库。本轮只产出设计与效果图，**尚未进入实现与真人验收**。

### `/grilling` 自我拷问（先挑刺，不报喜）

- **拷问 1：状态栏常驻“额度”会不会打破“启动不探测”原则，或反而把状态栏塞满？**
  - 会构成风险，必须约束死：启动后状态栏只显示静默灰态 `额度 · 未检查`，**零进程、零网络**；只有在用户首次点开 Popover、首次打开看板，或（在已主动查过一次后）本机跑完一轮 Agent Run 时才刷新。状态栏只占 1 个紧凑槽位（约 90–130px，如 `额度 · Codex 86%`），窄窗口下自动折叠为圆点+短数字（如 `● 86%`）。
- **拷问 2：如果用户本机根本没装/没开 CodexHost，或者只装了 Claude Desktop 没装全局 `claude` CLI，Claude 订阅还是看不到怎么办？**
  - **已实测确认这是真实高频场景**：本机实测中，当前机器只有 Claude Desktop 私有目录下的 `claude 2.1.330`（`/Users/apple/Library/Application Support/Claude/claude-code/2.1.330/.../claude.app/Contents/MacOS/claude`），不在 `PATH` 中，连本机运行的 CodexHost 0.35.1 都返回 `claude-code: notInstalled`！我们必须诚实告诉用户“当前拿不到”以及具体是哪一层缺口（未接入 CodexHost / CodexHost 未找到独立 CLI / 非 OAuth 订阅模式），**绝不能装作拿得到，也不能为此悄悄绕过 `NO_SYSTEM_KEYCHAIN`**。
- **拷问 3：本机同时出现 `local` 卡片和本机 `codexhost` 卡片，Codex 和 agy 各显示一遍，用户会不会觉得重复甚至把紧张计数翻倍？**
  - 会！因此本设计规定两层规则：① **详情层保持分卡不合并**（严守原设计“同机多来源不合并”，因为 `local` 是 Studio 直用、`codexhost` 是宿主通道，在线态和故障隔离必须清晰）；② **状态栏聚合层按 `(runtimeId, 最紧窗口)` 做视觉去重摘要**（只报最高水位，不报“2 个 Codex 紧张”），并在 `local` 卡片的 Claude Code 行附锚点指向同机 CodexHost 卡片的订阅额度。
- **拷问 4：CodexHost Web 令牌轮换后怎么办？**
  - 一键接入复用 `CodexHostConnectionStore`，若用户之后在 CodexHost 重新生成令牌导致 `401 AUTH_FAILED`，对 `originKind === 'loopback'` 节点提供「重新从本机读取令牌」按钮（同样走确认），无需再手工复制粘贴。

---

## 二、现状核对与用户视角缺口排序（回答问题 1）

### 2.1 仓库现有能力核对（已读代码核实）

| 模块 | 现有文件 | 核实事实 |
|---|---|---|
| 中立模型 | `src/shared/compute-slots.ts` | 节点 → 运行时 → 账号 → 额度窗口（`usedPercent` / `resetsAt` / `observedAt`），含 `maskComputeSlotEmail()` 与 `executionScope: 'studio-direct' \| 'host-mediated'`。 |
| 主进程服务 | `src/main/compute-slots/compute-slot-service.ts` | 单一内存快照所有者；按需刷新、并发上限 4、单飞去重、离线保留上次快照。**缺口**：无主进程向渲染进程推送快照变更的 IPC 通道，多个入口无法共享最新快照。 |
| 本机适配 | `src/main/compute-slots/local-slot-adapter.ts` | `codex`（`account/read(refreshToken:false)` + `account/rateLimits/read`）、`agy`（`agy usage` 换算 `usedPercent`）、`claude-code`（仅反映 Studio API Key，无订阅窗口）。 |
| CodexHost 适配 | `src/main/codexhost/codexhost-{client,probe,slot-adapter,connection-store,origin}.ts` | 8 个只读 RPC 白名单（已含 `codexhost/account/list`、`account/refresh`、`account/usage/inspect`）；连接存 `userData/codexhost/connections.json`（`0700`/`0600`）；完全依赖手动输入名称/地址/令牌。 |
| 设置 UI | `src/renderer/src/components/settings/compute-slots/ComputeSlotsSettings.tsx` | 藏在 `设置 → AI 与服务 → 算力位`；组件自持 `useState`，卸载时直接 `api.cancel({})`；与「模型用量」页无互链。 |
| 模型用量 | `src/renderer/src/components/settings/model-usage/ModelUsageSettings.tsx` | 本地 SQLite 历史 Token 统计（调用明细、导出、回填），页内已明确声明“套餐额度百分比不在此统计”。 |
| 工作台壳 | `StatusBar.tsx`、`AgentComposerToolbar.tsx`、`SettingsPage.tsx` | `StatusBar` 右侧仅有框架日志/更新/版本，无全局额度入口；`AiStatusBarItem` 仅在日记项目显示且只报就绪态；`AgentComposerToolbar` 运行环境菜单仅报安装/启动状态，无额度摘要。 |

### 2.2 用户为什么觉得“还没有”？（按痛点严重度排序）

| 排序 | 缺口 | 用户真实感受 | 影响面 |
|---|---|---|---|
| **P0（最致命）** | **入口深埋设置第三层 + 术语“算力位”偏架构黑话** | 日常在工作台、状态栏、Agent 对话面板完全看不见任何额度信号；即使打开设置，扫过“算力位”也很难联想到“查 Codex / agy / Claude 剩多少额度”。 | 100% 用户每次使用 |
| **P1** | **本机 Claude Code 订阅额度完全空白** | 只看到一句“与本机订阅隔离、按量计费”。用户在 Claude Code 订阅里关心的 5 小时 / 7 天 / Opus / Sonnet 额度完全无处可看。 | 所有本机 Claude 订阅用户 |
| **P2** | **本机 CodexHost 必须手动抄地址和 Web 令牌** | 本机明明跑着 CodexHost（`127.0.0.1:4400`），用户却要先跑命令/开网页复制 32+ 位令牌粘贴，零引导，导致看板默认只有孤零零一张本机卡。 | 所有本机已装 CodexHost 用户 |
| **P3** | **选运行时/干活时缺少情境额度提示** | 在 Agent 面板底部切 Codex / Claude Code 时，看不到 Codex 7 天窗口是不是已经用到 86% 了，非得打断工作切去设置页看。 | 高频切运行时与多任务用户 |
| **P4** | **与「模型用量」页职责易混、缺少互链** | 用户点进名字更直觉的「模型用量」，看到的却是历史 Token 柱状图而不是套餐剩余额度，且页面里没有跳去实时额度的链接。 | 首次寻找额度入口的用户 |
| **P5** | **Claude Desktop 内置 CLI 与环境隔离坑无明确解释** | 实测发现若只装了 Claude Desktop（无独立 `claude` CLI）或 Shell 里带了 `ANTHROPIC_AUTH_TOKEN`，订阅额度会读不到；目前界面没有任何分场景解释。 | macOS Claude Desktop / 代理中转用户 |

---

## 三、入口与页面设计（回答问题 2）

### 3.1 入口布局决策：三层联动，不另开独立大页

| 入口层级 | 位置 | 职责 | 刷新策略 | 为什么选这里 / 为什么不选别的 |
|---|---|---|---|---|
| **L1 全局常驻入口（新增，最关键）** | **底部状态栏右侧**（紧邻「框架日志」左侧）+ 点击展开 **Popover 浮层（368px 宽）** | 一眼看到聚合水位（未检查 / 正常 / 偏高 / 紧张 / 耗尽）；点击展开 1 秒速览本机全部运行时（Codex、agy、Claude Code）及已接入 CodexHost 的关键窗口、一键刷新、一键接入本机 CodexHost、直达完整看板。 | 启动不探测；点击展开时若距上次刷新 `> 60s` 按需刷新（优先刷本机 + loopback）；支持取消。 | 状态栏全工作台常驻且不随项目类型消失；复用 `FloatingSurface` + `useFloatingSurfaceRegistration` 自动避让原生浏览器视图。**不加到 Activity Bar**（那是项目内功能，不该放跨项目全局资源）也**不占顶栏**（顶栏已有导览/Bot/项目条/会话切换/设置，已经很紧）。 |
| **L2 情境只读提示（新增）** | **Agent 面板底部「运行环境」选择器浮层内**（`AgentComposerToolbar.tsx`） | 选 Codex / Claude Code 前顺手看一眼缓存的额度水位（如 `7天已用 86% · 4d 后重置`），附小链「刷新 / 全部额度 ↗」。 | **仅读内存缓存，打开菜单绝不触发探测**；点小链才刷新或跳转。 | 切运行时是用户最需要知道“哪个还有额度”的决策点；不触发探测避免切菜单卡顿。 |
| **L3 完整管理与跨机看板（升级现有）** | **设置 → AI 与服务 → 运行时额度**（原「算力位」改名，副标题保留“本机与多机算力位”） | 多来源（本机 / CodexHost / 后续 CCLink & SSH）多机全景、全部子窗口明细、添加/重命名/更新令牌/移除机器、脱敏诊断详情、Claude 订阅观测状态解释。 | 打开时距上次全量刷新 `> 60s` 按需刷新全部节点；单卡独立刷新/取消。 | 已有 `StudioSettingsPanel` 全主区承载与 `openSettings('compute-slots')` 路由，改造最小、心智最统一；同时支持命令面板 `查看运行时额度` 直达。 |

### 3.2 与「模型用量」页的关系：**保持分开 + 顶部双向互链（推荐）**

- **不合并的理由**：
  - **数据性质完全不同**：「运行时额度」是**实时外部观测快照**（内存态、按需探测、反映账号全端共享的 5h/7d 滚动配额）；「模型用量」是**本地持久化 SQLite 账本**（仅记 Studio 内部发起的调用 Token 明细、支持分类/回填/CSV 导出）。
  - **页面复杂度**：`ModelUsageSettings.tsx` 已有 700+ 行与多组图表/明细表，硬塞在一起会破坏两边的扫描效率，也违背其自身“套餐额度百分比不在此统计”的口径边界。
- **双向互链设计**：
  - 在「运行时额度」页头右侧及本机 Claude Code（按量计费）行尾，放只读跳转按钮 `查看历史 Token 用量 ↗`（调用 `openSettings('model-usage')`）。
  - 在状态栏 Popover 底栏左侧，放次级链接 `历史 Token 用量 ↗`。
  - 在「模型用量」页头说明栏末尾，补一条轻量链接 `查看各运行时实时套餐额度 ↗`（调用 `openSettings('compute-slots')`）。

### 3.3 界面信息架构要点（详见 [mockup.html](./mockup.html)）

1. **状态栏紧凑态（5 种状态，严格控宽）**：
   - 未探测：`○ 额度 · 未检查`（静音灰）
   - 正常（`< 80%`）：`● 额度 · 正常` 或 `● 额度 · Codex 42%`（绿）
   - 偏高（`80%–89%`）：`● 额度 · Codex 86%`（蓝/强调）
   - 紧张（`90%–99%`）：`● 额度紧张 · Codex 94%`（琥珀）
   - 耗尽（`100%`）：`● 额度耗尽 · Claude 5h`（红）
2. **Popover 浮层结构（自上而下，3 秒读完）**：
   - **头栏**：标题「运行时额度」+ 相对观测时间（如 `刚刚` / `3 分钟前`）+ `刷新`（探测中切 `取消`）+ `完整看板 ↗`。
   - **本机 CodexHost 发现条**（仅在检测到运行中且未接入、且用户未点“暂不提示”时出现）：`检测到本机 CodexHost (127.0.0.1:4400 · v0.35.1)` + `[ 一键接入 ]` + `[ × ]`。
   - **本机直用区（Studio Direct）**：紧凑列出 `Codex`（邮箱脱敏 + 套餐 + 主窗口进度条 + 重置倒计时 + 可选免费重置券提示）、`Antigravity (agy)`（最紧 2 个窗口）、`Claude Code`（标注 `Studio API Key · 按量计费`，若下方本机 CodexHost 已观测到订阅，则附一行轻提示 `本机订阅见下方 CodexHost`）。
   - **经本机 CodexHost 观测区**（已接入时显示）：优先突出 **Claude Code 订阅**（5h / 7d / Opus / Sonnet）与 CodexHost 上新增的其他已登录 Harness；对于与 `local` 重复的 Codex / agy，在 Popover 紧凑态默认折叠为「另有 2 个同机重复运行时（已在上文显示）▸」可展开，**而在完整看板里始终完整并排展示**（兼顾 Popover 紧凑性与完整看板的单来源真实性）。
   - **远端主机摘要行**（如有远端 CodexHost）：仅展示 `远端主机：1/2 在线 · 点完整看板查看 ↗`，不把 Popover 撑成超长列表。
   - **底栏**：左侧 `历史 Token 用量 ↗`，右侧诚实声明 `仅观测快照 · 非计费依据`。
3. **完整看板页改进点（在现有 `ComputeSlotsSettings.tsx` 基础上增量增强）**：
   - 页面标题改为 **「运行时额度」**，副标题保留“本机与多机算力位 · 只读按需观测，不派活”。
   - 顶部工具栏补齐 `查看历史 Token 用量 ↗` 互链，以及本机 CodexHost 发现条。
   - 本机 `local` 卡片内，Claude Code 行增加清晰的分场景说明与操作锚点（已观测到本机订阅 vs 未接入 CodexHost vs 未安装独立 CLI vs 非订阅登录）。
   - CodexHost 卡片对 `originKind === 'loopback'` 的 `AUTH_FAILED` 提供「重新读取本机令牌」按钮；对局域网 `UNREACHABLE` 补上 macOS“系统设置 → 隐私与安全性 → 本地网络”权限排查提示（2026-12-05 双机实测发现的真实门槛）。

---

## 四、本机 Claude Code 订阅额度调研结论（回答问题 3）

> **硬红线复核**：
> 1. `NO_SYSTEM_KEYCHAIN`（ADR 0011 + `scripts/verify-credential-boundary.mjs`）：Studio 应用运行时禁止 `safeStorage`、`keytar`、Apple Keychain API、`/usr/bin/security`；禁止读取或迁移用户系统钥匙串凭证。
> 2. Studio Claude 认证隔离（`src/main/agent-core/runtime/claude-process-environment.ts`、`claude-process-launch.ts`）：Studio 启动 Claude 子进程时，通过剥离 `ANTHROPIC_*`/`CLAUDE_*`、独立 `CLAUDE_CONFIG_DIR` 与 macOS `sandbox-exec`（封锁 `/usr/bin/security`、`com.apple.securityd`/`secd`、`~/Library/Keychains`、`~/.claude`、`~/.claude.json`）确保只用 Studio API Key，绝不触碰本机 Claude 订阅登录。

### 4.1 2026-12-06 本机只读实测事实

在本机（macOS arm64，未登录独立 Claude OAuth、Shell 存在 `ANTHROPIC_AUTH_TOKEN` 等 9 个环境变量、已装 Claude Desktop 附带 `claude 2.1.330`、已运行 `codexhost 0.35.1`）执行只读核查，结果如下：

1. **本机 CLI 与本地文件（已实测）**：
   - 默认 `PATH` 中 `which claude` 不存在；本机仅在 Claude Desktop 私有目录存在 `/Users/apple/Library/Application Support/Claude/claude-code/2.1.330/4262a1273231/claude.app/Contents/MacOS/claude`（版本 `2.1.330 (Claude Code)`）。
   - `~/.claude/` 下没有 `.credentials.json`，也没有 `settings.json`；`~/.claude/.claude.json` 仅含 `firstStartTime`、`machineID`、`userID`、`pluginUsage` 等元信息，**无任何 OAuth 凭证或额度缓存**。
2. **`claude auth status --json`（已实测）**：
   - 继承 Shell 环境变量时返回 `{"loggedIn":true,"authMethod":"oauth_token","apiProvider":"firstParty",...}`（因为 Shell 设置了 `ANTHROPIC_AUTH_TOKEN`）；
   - 使用 `env -u ANTHROPIC_AUTH_TOKEN -u ANTHROPIC_BASE_URL ...` 剥离后返回 `{"loggedIn":false,"authMethod":"none",...}`（退出码 1）。
   - **结论**：该命令只报登录布尔态与认证方式，**完全不返回套餐、邮箱或任何额度窗口**。
3. **Claude Agent SDK `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()`（已读代码核实 + 已实测）**：
   - **已读代码核实**：Studio 仓库已安装 `@anthropic-ai/claude-agent-sdk@0.3.211`（`node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts:2401, 3124-3220`），包含控制请求 `{ subtype: 'get_usage' }`，定义返回 `subscription_type`、`rate_limits_available` 与完整 `rate_limits`（`five_hour`、`seven_day`、`seven_day_oauth_apps`、`seven_day_opus`、`seven_day_sonnet`、`model_scoped[]`、`extra_usage`）。
   - **已读代码核实 CodexHost 实现**：CodexHost 0.35.1 的 `plugins/claude-code/plugin.mjs:67744-67766` 与 `66369-66390` **正是调用该方法**（传入永不产出消息的空输入流、`tools: []`、`persistSession: false`，只调 `initializationResult()` → `get_usage` → `accountInfo()` 即关闭），从而在**零对话、零 Token 消耗**下获取 Claude Pro/Max/Team 订阅的完整 5h/7d/模型分项额度！
   - **已在本机实测**：用 Studio 仓库自带的 `@anthropic-ai/claude-agent-sdk/sdk.mjs` 指向本机 `claude 2.1.330` 执行只读 `get_usage` + `accountInfo()`（空 prompt、0 对话），2 秒内正常返回结构化 JSON，`session_cost: 0`；因本机未做独立 Claude.ai OAuth 登录（剥离 `ANTHROPIC_AUTH_TOKEN` 后 `tokenSource: "none"`），诚实返回 `rate_limits_available: false, rate_limits: null`。
4. **本机其他运行时对照实测（已实测）**：
   - **本机 Codex（`codex app-server`）**：`account/read(refreshToken: false)` + `account/rateLimits/read({})` 成功返回 `type: "chatgpt"`、邮箱（已脱敏）、`planType: "prolite"`、7 天窗口 `usedPercent: 86%`、精确重置时间，以及 `rateLimitResetCredits.availableCount: 2`。
   - **本机 agy（`agy usage`）**：非 TTY 管道输出 4 行 tab 分隔数据，正常解析为 Gemini 周已用 25% / 5h 已用 9%、Claude & GPT 0% + 1970 占位符。
   - **本机 CodexHost（`http://127.0.0.1:4400`）**：`manifest`、`harness/inspect(antigravity)`、`harness/accounts/list`、`account/refresh` + `account/usage/inspect`（拿到 Codex 7 天 86%）均实测成功；`harness/inspect(claude-code)` 返回 `notInstalled`（验证了 CodexHost 0.35.1 搜不到 Claude Desktop 私有目录二进制）。

### 4.2 候选路径全景对比

| 路径 | 核实级别 | 消耗额度/发对话？ | 会刷新/轮换 OAuth 登录吗？ | 能拿到的字段 | 触碰 `NO_SYSTEM_KEYCHAIN` / 隔离边界？ | 失败/拿不到时怎么显示 | 结论 |
|---|---|---|---|---|---|---|---|
| **A. 经本机 CodexHost HTTP 观测（`codexhost/harness/accounts/list`）** | **已读代码核实**（CodexHost 插件源码）+ **已部分实测**（本机 HTTP 通道通，但本机无独立 Claude CLI + OAuth） | **否**（0 对话、0 token） | **可能由外部 `claude` CLI 内部自动刷新过期 access token**（CodexHost 启动的 `claude` 进程自行调用 `/api/oauth/usage`；Studio 不接触任何令牌） | 脱敏邮箱、套餐（`pro`/`max`/`team`/`enterprise`）、`five_hour`、`seven_day`、`seven_day_oauth_apps`、`seven_day_opus`、`seven_day_sonnet`、`model_scoped`、`extra_usage` | **否（完全合规）**。Studio 只通过 HTTP 收只读 JSON，不碰钥匙串、不放宽沙箱、不读 `~/.claude`。 | 明确细分 3 种原因：<br>① 未接入本机 CodexHost → 引导一键接入；<br>② CodexHost 报 `notInstalled` → 提示需安装独立 `claude` CLI（Claude Desktop 内置版无法被自动发现）；<br>③ 返回无窗口 → 提示本机 Claude 未登录订阅或为 API Key/中转模式。 | **✅ 首选主路径（推荐）** |
| **B. Studio 内置 SDK 直调 `get_usage`（`usage_EXPERIMENTAL_...`）** | **已实测**（零消耗可调用；未在已登录 OAuth 的机子上测出非空 `rate_limits`，但 SDK schema 与 CodexHost 源码已核实） | **否**（已实测 `session_cost: 0`） | **可能由 `claude` CLI 内部自动刷新过期 access token**（无法像 Codex 传 `refreshToken: false`） | 同路径 A（完整 5h / 7d / 模型分项 / 套餐 / 脱敏邮箱） | **⚠️ 是（存在架构冲突）**。macOS 下 `claude` 的 OAuth 凭证在系统钥匙串；若保留 Studio 现有 `sandbox-exec`，必拿不到订阅；若为探针单独取消沙箱，等于 Studio 子进程间接读系统钥匙串（冲击 `NO_SYSTEM_KEYCHAIN`、可能弹钥匙串权限框、且需先写 ADR），另外该 API 标注 `EXPERIMENTAL` 随时可能破坏。 | 若未来作为 opt-in 启用，失败显示「本机 Claude CLI 未安装 / 未登录 Claude.ai 订阅 / 实验接口已变更」。 | **⚠️ 不推荐默认启用**（仅当用户明确拍板“无 CodexHost 也要直读”并批准独立 ADR 时才考虑） |
| **C. `claude auth status --json`** | **已实测** | 否 | 推测不刷新（只查本地状态） | 仅 `loggedIn`、`authMethod`、`apiProvider`；**无套餐、无邮箱、无任何额度窗口** | 同路径 B（macOS 读真实 OAuth 仍绕不开钥匙串） | — | **❌ 拿不到额度** |
| **D. `claude -p "/usage"`** | **已读 help 核实 + 推断**（因可能消耗额度未实测发送） | **高风险（可能把 `/usage` 发给模型扣额度）** | 可能 | 非结构化文本，极不稳定 | 同路径 B | — | **❌ 禁止采用** |
| **E. Claude Code `statusLine` 被动观测文件** | **已查官方文档核实 schema**（2026 Claude Code 向 statusLine stdin 传入 `rate_limits.five_hour` / `seven_day`）；本机未配置未实测 | **否**（搭便车用户外部会话，不额外发请求） | **否（绝不触发）**（Studio 只读一个约定路径的普通 JSON 文件） | 仅 `five_hour`、`seven_day`（`used_percentage`、`resets_at`）+ 写入时间；**无模型分项、无邮箱、无套餐**；仅在用户外部发起对话后更新，容易陈旧 | **否（完全合规）**。前提：Studio **绝不自动修改** `~/.claude/settings.json`，只提供配置片段让用户自愿复制安装。 | 文件不存在或超时未更新时显示「尚未收到外部 Claude Code 上报（需在外部完成一次回复后更新）」。 | **🟡 零风险可选旁路**（可作为无 CodexHost 用户的后续补充，不替代路径 A） |
| **F. 直接读系统钥匙串或 `~/.claude` 凭证调 Anthropic OAuth usage 接口** | **已实测 `~/.claude`**（无 token、无额度缓存） | 否 | 可能 | — | **❌ 直接违反 `NO_SYSTEM_KEYCHAIN` 与红线** | — | **❌ 绝对禁止** |

### 4.3 结论：如果本机既没开 CodexHost 也没配旁路，怎么诚实展示？

- **不造假、不报错红叉、不绕红线**：在本机 `local` 卡片里，Claude Code 如实显示：
  - 状态徽章：`按量计费（API Key）`（若未配 Key 则 `未配置 API Key`）
  - 作用域标签：`Studio 直用`
  - 隔离说明：`Studio 仅使用设置里的 API Key，出于安全隔离不读取本机 Claude 订阅凭证。`
  - 下方行动提示：
    - 若已接入本机 CodexHost 且已读到订阅：`本机 Claude 订阅额度已由下方本机 CodexHost 观测 ↓`
    - 若检测到本机运行着 CodexHost 但未接入：`检测到本机 CodexHost，一键接入后可观测本机 Claude 订阅额度 →`
    - 若未运行 CodexHost：`如需查看本机 Claude Pro/Max 订阅额度，请启动并接入本机 CodexHost（或前往设置了解被动观测说明）。`

---

## 五、本机 CodexHost 自动发现与安全边界（回答问题 4）

### 5.1 本机 `~/.codexhost` 实测布局（已实测，未打印任何密钥值）

| 文件（位于 `~/.codexhost/`，目录权限 `0700`） | 权限 | 实测字段结构 | 能否用于额度发现 |
|---|---|---|---|
| `web-service-ready.json` | `0600` | `pid`、`web_pid`、`version`、`address`（如 `http://127.0.0.1:4400/`）、`loginUrl`（含 `?token=...`）、`executable`、`runtime` | **核心发现文件**：`address` + `version` + `web_pid` 为非敏感元数据；`loginUrl` 含 Web 访问令牌。 |
| `web-service-node-ready.json` | `0600` | `address`、`loginUrl` | 备用。 |
| `web/access-token.json` | `0600` | Web 访问令牌持久化文件 | 高敏，不得静默读取。 |
| `external-client-endpoint.json` / `cli-credentials.json` | `0600` | `endpoint`（`127.0.0.1:4398`）、`token`（`chc_` 外部客户端令牌） | **不适合额度看板**：前期实测已确认 `:4398/v1` 外部 API 仅提供委派粒度（`host/info`、`harness/list`），无 `accounts/list` 额度明细。 |

### 5.2 安全边界与为什么禁止“静默自动接入”

1. **Web 令牌 = 该机 CodexHost 完整控制权**：`codexhost-origin.ts` 和前期调研均已确认，Web 令牌不分只读/读写权限。尽管 Studio 主进程在 `CodexHostClient` 强加了 8 个只读方法白名单，但**把一个高权限第三方令牌从外部目录复制到 Studio 自己的凭证存储里，本质上是权限授予动作**，必须经过用户显式知情同意。
2. **文件非稳定公开契约 + 符号链接风险**：`~/.codexhost/web-service-ready.json` 是 CodexHost 内部文件，可能随升级变动，也可能被符号链接替换。
3. **禁止盲扫本地端口**：不扫描 `127.0.0.1` 端口段；只读固定路径 `~/.codexhost/web-service-ready.json`（失败则静默退化，不报错）。

### 5.3 推荐方案：两阶段「只读发现 + 显式确认一键导入」

```mermaid
flowchart LR
  A["用户打开额度 Popover / 看板<br/>（启动绝不探测）"] --> B["主进程检查 ~/.codexhost/web-service-ready.json<br/>校验非软链 + 严格 loopback + 非已登记 origin"]
  B -->|不存在 / 非 loopback / 已登记| C["无发现条<br/>（已停机则静默）"]
  B -->|发现未接入的本机实例| D["仅返回非敏感候选元数据<br/>{origin, version, pidAlive}<br/>（不提取、不缓存 token）"]
  D --> E["UI 展示轻提示条<br/>检测到本机 CodexHost · 一键接入 / 暂不提示"]
  E -->|用户点击一键接入| F["弹出权限边界确认框<br/>说明令牌权限、0600 落盘、只读白名单"]
  F -->|用户点确认| G["主进程一次性读取 token<br/>复验非软链 + 严格 loopback<br/>调 manifest 校验并存入 CodexHostConnectionStore"]
  G --> H["立即执行首次只读探测<br/>节点出现在看板与 Popover"]
```

**强制安全校验清单（主进程执行）**：
1. 路径校验：`lstat` 校验 `~/.codexhost` 与 `web-service-ready.json` **均非符号链接**且为普通目录/文件。
2. 地址校验：对 `address` 与 `loginUrl` 调用 `parseCodexHostOrigin()`，**必须满足 `kind === 'loopback'`**（`127.0.0.1`、`localhost`、`[::1]`），且两者 `origin` 完全一致；任何局域网或公网地址一律拒绝自动发现。
3. 零泄漏：阶段 1 严禁把 `loginUrl` 或 `token` 存入候选对象、日志或返回给渲染进程；阶段 2 导入成功后，令牌只留在 `CodexHostConnectionStore`（`userData/codexhost/connections.json`，`0600`）。
4. 尊重用户偏好：用户点「暂不提示」或手动移除该本机节点后，记录 `dismissedLocalOrigins`（纯非敏感 origin 列表），不再反复弹窗骚扰，仍可在「添加机器 → CodexHost」里看到「检测到本机实例，点击填充」快捷入口。
5. 401 自愈：若已接入的 `loopback` 节点后续报 `AUTH_FAILED`（令牌在 CodexHost 侧重生成），卡片显示「重新从本机读取令牌」按钮，用户点确认后更新 `connections.json` 并立即重探。

---

## 六、逻辑与架构约束（回答问题 5）

### 6.1 状态所有者与跨入口数据流（零第二状态所有者）

- **主进程唯一事实源**：`ComputeSlotService`（`src/main/compute-slots/compute-slot-service.ts`）。
  - 新增只读事件通道 `computeSlots:changed`（经 `TrustedRendererGuard` 校验可信主窗口），在任意节点的探测开始、单节点探测完成、取消、新增/重命名/移除后广播最新 `ComputeSlotBoard`（零凭证）。
  - 新增本机候选发现只读查询（或在 `ComputeSlotBoard` 中附带可选非敏感字段 `localDiscovery: { codexHost: { origin: string; version: string | null; detectedAt: number } | null }`），避免再造第二套 discovery service。
- **渲染进程唯一只读投影**：新增极薄 Zustand store `useComputeSlotMirrorStore`，订阅 `computeSlots:changed`，供以下 3 处只读消费：
  1. `StatusBar` 的 `QuotaStatusBarItem`（紧凑态 + Popover）
  2. `AgentComposerToolbar` 的「运行环境」浮层
  3. `ComputeSlotsSettings` 完整看板页
- **取消语义修正**：目前 `ComputeSlotsSettings.tsx` 卸载时会调用 `api.cancel({})` 取消所有在途探测；多入口共享后，**页面卸载不再取消后台在途的单次刷新**（避免刚从 Popover 点完刷新、关掉 Popover 就把探测掐断），只有用户显式点击「取消刷新」或应用退出 `dispose()` 时才取消。

### 6.2 刷新时机与轻量定时刷新边界

| 触发场景 | 是否触发探测 | 探测范围 | 节流 / 上限 |
|---|---|---|---|
| **应用启动** | **绝不探测** | 无 | 启动零子进程、零网络（硬红线） |
| **点击状态栏打开 Popover** | 仅当 `neverRefreshed` 或 `now - lastLocalRefreshAt > 60s` | **仅 `local` + `loopback` CodexHost**（快速返回，不被远端拖慢） | 60 秒冷却 + `inFlight` 单飞去重 |
| **打开设置完整看板** | 仅当 `now - refreshedAt > 60s` | 全部已登记节点（沿用现有） | 60 秒冷却 + 并发上限 4 + 单节点超时 20s |
| **打开 Agent「运行环境」菜单** | **不探测** | 无（仅读内存缓存） | — |
| **本机 Agent Run 结束（推荐新增）** | **条件触发**：仅当本会话用户已经主动查过至少一次额度 | **仅触发对应的本机 `local` 节点**（1 个节点） | **硬节流 `>= 3 分钟` / 次**；若已有探测在途则直接跳过 |
| **后台固定定时轮询** | **默认关闭（推荐）** | 若用户显式开启（见拍板项 4）：**仅 `local` + `loopback` CodexHost**，绝不定时扫远端/SSH | 若开启，必须加 5 道硬上限：① 间隔 `>= 5 分钟`（默认 `10 分钟`）；② 窗口隐藏/休眠/空闲 15 分钟暂停；③ 单飞不叠加；④ 单次超时 15 秒；⑤ 连续失败 2 次自动暂停该节点直至手动刷新 |

> **为什么不默认开后台定时轮询？** 实测本机每次探测都要拉起 `codex app-server` 和 `agy usage` 两个子进程，且 CodexHost 侧刷新 Claude 订阅会请求 Anthropic `/api/oauth/usage`（近期频控较严）。采用“按需 + 跑完任务后 3 分钟节流单点更新”，既能保证用户在状态栏看到最新消耗，又能在空闲时做到绝对 0 进程、0 网络、0 限流风险。

### 6.3 额度紧张 / 耗尽提示规则

| 水位等级 | 判定条件 | 视觉语义 | 状态栏展示 | 提醒克制原则 |
|---|---|---|---|---|
| **正常** | 所有窗口 `< 80%` | 绿（`ok`） | `额度 · Codex 42%`（展示最高水位窗口） | 无弹窗、无角标红点 |
| **偏高** | 最高窗口 `80%–89%` | 蓝（`info`） | `额度 · Codex 86%` | 仅数字强调，不惊动用户 |
| **紧张** | 任意窗口 `90%–99%` | 琥珀（`warn`） | 琥珀点 + `额度紧张 · Codex 94%` | 不弹系统通知、不中断当前对话；状态栏与 Agent 运行环境菜单柔和提示 |
| **耗尽** | 任意窗口 `>= 100%` | 红（`bad`） | 红点 + `额度耗尽 · Claude 5h` | 同上，并在 Popover / 看板首行高亮给出重置倒计时 |
| **已过重置点** | `resetsAt !== null && Date.parse(resetsAt) <= now` | 灰/信息（`muted`） | 数值旁注「待刷新」，**不自动改写为 0%** | 提示用户点刷新验证新周期 |
| **未知 / 未检查** | `usedPercent === null` 或尚未探测 | 灰（`muted`） | `额度 · 未检查` / `未知` | 永不补 `0%` 或 `100%` |

- **状态栏去重聚合**：仅按“最高水位窗口”展示 1 条最紧摘要（如 `Codex 86%`），当本机 `local` 与本机 `loopback` CodexHost 报出同一个 `runtimeId` 时不重复计入“几个紧张”。
- **附加只读信息**：Codex 实测返回的 `rateLimitResetCredits.availableCount`（如 `2` 次免费重置券）可在账号标签旁以中性徽章 `含 2 次重置券` 展示，不改变已用 % 口径。

### 6.4 失败降级、诊断与隐私边界

1. **故障完全隔离**：单运行时探测失败（如 `agy` 解析失败、Codex 未登录）只落在该运行时行（节点置为 `degraded`）；单节点离线/超时只落在该节点卡（保留上次 `runtimes` 置灰 + 原始 `observedAt`，双时间戳并列显示）；**任何探测异常绝不阻断 Studio 工作台、编辑器、浏览器或 Agent 对话**。
2. **可操作排查指引**：
   - `loopback` CodexHost `UNREACHABLE` → `本机 CodexHost 未运行；在终端运行 codexhost web 后点击刷新`；
   - 局域网 CodexHost `UNREACHABLE`（macOS）→ `无法连接局域网主机；请确认系统设置 → 隐私与安全性 → 本地网络已允许 CCLink Studio`；
   - `loopback` CodexHost `AUTH_FAILED` → `本机 CodexHost 访问令牌已变化，点击“重新读取本机令牌”恢复`；
   - `CLI_NOT_LOGGED_IN` → 给出明确只读指引（如 `codex login`），Studio 绝不代用户登录/登出。
3. **诊断能力**：
   - 节点卡片保留「查看诊断」折叠面板（逐步骤展示 `step`、`errorCode`、`detail`、`durationMs`），增加「复制脱敏诊断」按钮；
   - 同步写入现有框架诊断摘要（仅记触发源、节点来源类型、耗时、错误码，**零令牌、零明文邮箱、零原始 URL query**）。
4. **隐私红线**：
   - 所有邮箱在主进程适配器出口即执行 `maskComputeSlotEmail()`（如 `li****@gmail.com`），前端与诊断永不见明文邮箱；
   - `agy` 无账号名时诚实写「已登录（未提供账号名）」；
   - 令牌只存主进程 `0600` 文件，永不出主进程、不入渲染状态、不写日志、不碰系统钥匙串。

---

## 七、切片规划与真人可执行端到端验收（回答问题 6）

> 遵循产品交付纪律：每个切片先写**真人在真实 Studio 中可执行、可见的端到端验收步骤**，再列对应工程任务；未通过真人验收前不得宣称产品闭环完成。

### 切片 1：全局状态栏入口 + 运行环境提示 + 看板改名与互链（优先交付最小纵向闭环）

#### 用户能看到什么（真人端到端验收步骤）
1. **启动零探测验收**：冷启动 Studio 打开任意本地项目，观察底部状态栏右侧出现 `额度 · 未检查`；等待 10 秒内检查活动监视器/框架日志，确认没有自动发起 `codex app-server`、`agy usage` 或外部网络请求。
2. **状态栏一键速览验收**：点击底部状态栏 `额度 · 未检查`，展开 368px 浮层（且若主区正开着内嵌浏览器，原生浏览器视图被正确避让、浮层不被遮挡）；浮层自动执行一次本机刷新，几秒后显示：
   - Codex：脱敏邮箱 + 套餐 + 已用 % + 重置倒计时（与本机 Codex 实际读数核对一致）；
   - Antigravity (agy)：Gemini 5h/周已用 % 与重置倒计时，未启用窗口的 1970 重置时间显示「重置时间未知」；
   - Claude Code：显示 `Studio API Key（按量计费）` 与隔离说明，不报误导性红错；
   - 底部状态栏同步更新为最高水位摘要（例如 `额度 · Codex 86%`）。
3. **紧张/耗尽视觉与取消验收**：点击浮层「刷新」立刻点「取消」，确认探测中止且上次观测值不被清空；当某窗口 `>= 90%` 时状态栏呈琥珀色，达 `100%` 呈红色。
4. **情境入口验收**：在右侧 Agent 面板点击底部「运行环境」，看到 Codex 选项旁直接呈现内存缓存的只读额度摘要（如 `7天已用 86%`），打开菜单本身不触发额外探测；点击「全部额度 ↗」直达完整看板。
5. **看板改名与双页互链验收**：在设置导航「AI 与服务」下看到 **「运行时额度」**（搜索“额度”“算力位”“quota”均可命中）；点击页头「查看历史 Token 用量 ↗」跳至「模型用量」，点击「模型用量」页头「查看各运行时实时套餐额度 ↗」跳回「运行时额度」。
6. **Run 后节流更新验收**：在本机 Codex 跑完一轮简单对话（且本会话已查过一次额度），3 分钟节流外观察状态栏自动完成一次本机刷新；3 分钟内再跑一轮确认不会重复探测。

#### 对应工程任务
- `ComputeSlotService` 增加 `computeSlots:changed` 广播、支持 `scope: 'local-only' | 'all'` 刷新，修正卸载取消语义。
- Renderer 新增只读 `useComputeSlotMirrorStore`，重构 `ComputeSlotsSettings` 改读该 store。
- 新增 `StatusBar` 右侧 `QuotaStatusBarItem` + `FloatingSurface` Popover（含去重聚合摘要与遮挡注册）。
- `AgentComposerToolbar` 运行环境浮层接入只读缓存额度行与跳转链。
- `SettingsPage` 改名「运行时额度」、更新搜索索引，补齐与 `ModelUsageSettings` 的双向互链，注册命令面板命令。
- 主进程 Agent Run 完成事件接入 3 分钟节流的单本机节点刷新钩子。

---

### 切片 2：本机 CodexHost 自动发现与确认接入 + Claude 订阅观测闭环

#### 用户能看到什么（真人端到端验收步骤）
1. **未运行时不误报**：停掉本机 `codexhost web`，打开状态栏额度浮层和完整看板，确认不出现本机 CodexHost 发现条，且本机 `local` 运行时照常可用。
2. **启动后只读发现（不静默入库）**：在终端启动 `codexhost web`，再次打开状态栏浮层，顶部出现「检测到本机 CodexHost（`127.0.0.1:4400` · v0.35.1）」发现条；检查 `userData/codexhost/connections.json`，此时尚未写入任何记录。
3. **显式确认与取消边界**：点击「一键接入」弹出安全边界确认框（清晰写出读取来源、令牌权限说明、0600 落盘、只读白名单）；点「取消」后不入库、发现条仍在；点「暂不提示」后浮层不再弹出该发现条。
4. **确认接入与 Claude 订阅观测**：点击「确认读取并接入」，本机 CodexHost 节点自动完成首次探测并展示在浮层与看板：
   - 若该机已装独立 `claude` CLI 且已登录 Claude Pro/Max 订阅：在 CodexHost 节点下看到 **Claude Code 订阅**（脱敏邮箱、套餐、5h / 7d / Opus / Sonnet 窗口、标「仅经宿主观测」），同时在 `local` 卡片的 Claude Code 行看到「本机订阅见下方 CodexHost ↓」；
   - 若该机未装独立 `claude` CLI（如仅装 Claude Desktop）或未登录订阅：界面如实给出分场景原因，不编造 0% 也不误报成 Studio 故障。
5. **停机降级与令牌轮换恢复**：
   - 停掉 `codexhost web` 后点刷新：本机 CodexHost 卡片变为「不可达（未运行）」、给出 `codexhost web` 提示，并灰显保留上次观测数据与双时间戳；本机 `local` 卡片不受影响。
   - 重启 `codexhost web` 并重新生成 Web 令牌后点刷新：卡片报 `认证失败`，点击「重新从本机读取令牌」并确认后恢复在线，无需手工复制粘贴。
6. **远端/局域网提示核验**：断网或无本地网络权限访问局域网 CodexHost 时，失败说明里出现 macOS“本地网络”权限排查指引。

#### 对应工程任务
- 主进程新增 `local-codexhost-discovery.ts`（`lstat` 非软链校验、严格 loopback origin 校验、仅返回非敏感候选信息、`dismissedLocalOrigins` 偏好）。
- 新增确认导入与本机令牌重载 IPC（复用 `CodexHostConnectionStore`、`parseCodexHostOrigin` 与 `CodexHostClient.manifest` 校验，零新凭证文件）。
- Popover 与看板增加发现条、权限确认弹窗、Claude 订阅分场景状态说明、同机 CodexHost 重复项在 Popover 中的折叠视图。
- 补齐诊断复制按钮（脱敏校验单测）与 macOS 本地网络错误文案。

---

### 切片 3（可选增强，视用户拍板）：无 CodexHost 时的本机 Claude 订阅旁路观测

- **前提**：仅在用户拍板确认“不运行 CodexHost 时也要看本机 Claude 订阅”后立项。
- 若选 **方案 E（`statusLine` 只读观测文件）**：
  - 用户验收：在看板点「查看被动观测配置」复制只读脚本片段配到外部 Claude Code 后，在外部终端完成一轮 Claude 订阅对话，回到 Studio 刷新即可看到带观测时间的 5h / 7d 窗口。
  - 工程任务：新增约定观测文件只读解析器 + 复制引导卡（Studio 绝不自动修改 `~/.claude/settings.json`）。
- 若选 **方案 B（SDK `get_usage` opt-in）**：
  - 必须先提交独立 ADR 评审 `NO_SYSTEM_KEYCHAIN` 与 macOS 沙箱边界例外，获批后再设计实现与真机验收。

---

## 八、需要用户拍板的事项

| # | 拍板项 | 备选方案 | 推荐 | 理由 |
|---|---|---|---|---|
| **1** | **设置页菜单命名**（2026-12-08 复盘：用户未明确拍板；改名让远程主机配对入口难找，已按 [远程主机配对入口](../remote-host-entry-2026-12-08/README.md) 方案 B 把配对移出本页） | A. 改为「运行时额度」（副标题保留“本机与多机算力位”）<br>B. 保留「算力位」不变 | **推荐 A** | “算力位”偏架构术语，是用户觉得“还没有查额度的地方”的主因；改名后用户直觉秒懂，同时保留多机扩展语义与旧搜索词兼容。 |
| **2** | **本机 CodexHost 自动发现与接入方式** | A. 按需只读发现非敏感信息 + 弹窗显式确认后一键读取本机令牌入库<br>B. 只自动预填 `127.0.0.1:4400`，令牌仍手工粘贴<br>C. 静默直接读取 `~/.codexhost` 令牌接入 | **推荐 A** | 兼顾零手填体验与安全知情同意；Web 令牌等同本机控制权，绝不能选 C 静默接管，而 B 仍有明显使用门槛。 |
| **3** | **本机 Claude Code 订阅额度获取路线** | A. 主走本机 CodexHost HTTP 观测（零钥匙串风险、完整 5h/7d/模型分项），未接入/未装 CLI 时诚实解释原因<br>B. 在 A 之外，增加可选 `statusLine` 被动观测文件旁路（用户自愿配脚本）<br>C. 允许 Studio 单独开 ADR 放宽沙箱，内置 SDK 直调实验接口 `get_usage` | **推荐先做 A，按需再补 B；不推荐 C** | A 完全严守 `NO_SYSTEM_KEYCHAIN` 与 Studio Claude 沙箱隔离且能拿全量窗口；B 零合规风险但需用户配脚本且无模型分项；C 既冲击钥匙串红线又依赖标记 `DO_NOT_RELY_ON_THIS_API_YET` 的不稳定接口。 |
| **4** | **全局状态栏的自动刷新策略** | A. 启动不探测；按需刷新 + 本会话查过一次后，本机 Agent Run 结束时单节点节流刷新（`>= 3 分钟`），默认零定时轮询<br>B. 在 A 基础上增加默认关闭的可选定时刷新开关（仅本机 + loopback、`>= 5 分钟`、默认 10 分钟、窗口隐藏暂停、连败 2 次停止）<br>C. 默认开启每 5 分钟后台定时轮询 | **推荐 A**（若用户强需要持续盯盘再加 B，不推荐 C） | 每次探测需拉起子进程且外部接口有频控；Run 后单点节流刷新已覆盖最核心的“刚用完想看剩多少”场景，零空转噪声。 |
| **5** | **与「模型用量」页的关系** | A. 保持两个独立设置页 + 双向互链<br>B. 合并为一个页面内的两个 Tab | **推荐 A** | 实时配额窗口与本地 SQLite 历史 Token 账本是两套完全不同的语义与状态模型，分开 + 互链最清晰、零回归风险。 |
| **6** | **状态栏 Popover 中同机重复运行时的展示** | A. 完整看板按来源并排全展示；Popover 紧凑态把本机 CodexHost 与 `local` 重叠的 Codex/agy 默认折叠为 1 行可展开，优先露出 Claude 订阅等独有项<br>B. Popover 与看板完全一致，全部展开 | **推荐 A** | Popover 只有 368px 宽、高度有限，不折叠会导致本机 Codex 和 agy 重复占满整屏，反而把用户最想看的 Claude 订阅挤出首屏；同时不违反完整看板“同机多来源不合并”的事实原则。 |
