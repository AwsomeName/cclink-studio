# Agent 对话系统

> 当前事实源。最后更新：2026-12-18。

## 概述

CCLink Studio 的 Agent 是本地工作台里的 AI 协作入口，能够理解自然语言指令并调用工具完成复杂任务。Agent 不是简单的聊天机器人，而是能够操作浏览器、编辑文档、搜索网络的本地工作助手。

> **Studio 不提供托管模型服务。** 使用 OpenCode 时，本机主进程按绑定为 OpenAI、DeepSeek 或 OpenCode Go 的固定服务地址附加密钥，数据不经过 CCLink 云端。

### Agent 后端与新会话默认算力位

未调整顺序时，新建本地交互会话优先使用 `{ kind: 'codex' }`，通过本机官方 `codex app-server` 的 stdio 接口运行。
普通本地会话可在运行环境菜单中手动交接或按顺序自动接力，每次切换开启独立原生会话段。旧会话及缺少 runtimeBinding 的历史数据仍按
Claude Code 读取；旧 Codex ACP 会话只可查看历史，继续工作需切换到 Codex 或 Claude Code（ADR 0028）。主进程 AgentBridge / AgentRuntime 仍统一拥有
会话、run、授权和恢复信任记录；Claude 安装或 Key 缺失不再阻断 Codex。

Codex 自己使用本机 ChatGPT 文件登录和模型配置；默认后端只接入官方账号服务，不回退到
API Key 或自定义提供商。Studio 不复制 token、不修改本机 Codex 配置、不使用
系统钥匙串。它会消耗所登录 Codex 账号的额度，原生会话也保存在该 Codex 的会话目录；这不是
与本机 Codex 的身份隔离。Studio MCP 继续按本轮作用域授权。Codex 不继承插件或 hooks，
普通对话可以使用原生 MCP（[ADR 0064](../decisions/0064-native-cli-mcp.md)）。原生需审批的命令与补丁请求进入现有权限 broker，不接受持久批准。
Codex 会自行放行可信只读命令，因此 Studio 要求确认只读操作时（如严格模式），禁用原生执行器，
仅开放逐次经过 Studio 授权的 MCP 工具；需要原生命令时可使用 Claude Code 备选。
本机 Codex 支持手动压缩，运行中可以按 ⌘ Enter [改变方向](agent-follow-up-actions.md)。对话、工具、取消和恢复的验收见
[Codex 默认本地 Agent](../testing/codex-default-local-agent.md)。

Claude 分两套通道并行（ADR 0050），互不回退：

- **Studio 内置 Claude（现有）**：直接使用 Claude Agent SDK。Runtime 来源（系统、自定义、内置、Studio 管理版本）与模型凭证是两件事，所有来源都只使用 Studio 配置的 Provider API Key；登录、配置和会话目录隔离到 `userData/agent-runtime/claude-api`；缺少 Key 时拒绝请求，鉴权失败不回退到订阅登录。
- **本机 Claude（已实现，待真人验收）**：使用用户本机 `claude` CLI 自己的登录（含 Pro/Max 订阅）和默认目录；Studio 不读取、复制、展示或迁移其凭证，不登录、不退出，不加凭证沙箱。
- Studio 不提供 CCLink 模型服务，不代理 Claude.ai Free/Pro/Max 登录材料。

**普通会话的算力位**

- 在算力位菜单拖动左侧六点把手，或用 Tab 聚焦右侧 ↑ 后按回车上移一位。所有本地项目共用顺序，调整后立即保存，重启仍生效。运行时也能调序，已有会话、预约和手选 AI 保持不变。旧会话保存的单独顺序不再生效。
- 新建普通会话（含 `/new`）优先使用首位。初始顺序为 Codex、本机 Claude、本机 agy、Studio Key。OpenCode 仅供手选。计费授权仅此会话有效。把 Studio Key 拖到首位后，核对「首位·需授权」，新建会话可看到顺延原因和实际选用的算力位。提示沿用菜单名称，付费项显示为「Claude（Studio Key）」或「GLM（Studio Key）」。
- 只按新建时已知的安装、登录、版本和额度状态排除不可用项。尚未检查或额度读取失败时保留登录算力位的优先级，后到的检查结果不会改写已有会话。全部不可用时保留 Codex 草稿供手选。项目管理会话同样使用此顺序，分支、指定连接、Bot 和委派沿用各自的绑定。
- 点输入框旁的运行环境切换本机 Codex、本机 Claude、本机 agy 或 Studio API。智谱 GLM 使用已配置的 Studio API 和 Claude Code 运行环境。「下一个本机算力位」和自动接手都按本机顺序，从当前项向下查找，到末尾即停。运行中可以预定本轮结束后切换，也可以先停止，收到取消确认后再切换。核对中断前的动作后手动发下一条。
- 普通历史会话、旧版默认会话、Codex 恢复会话及其副本、外部导入会话都能在原记录里切换。导入的副本使用独立授权，重开时还会核对来源和源会话标识。本机算力位之间交接传递至多 10 条消息（每条最多 1200 字，包含首条需求、近期可见对话和工具摘要）及至多 12 个待办。新原生会话段可另带最多 12000 字的早期可见对话摘录，优先保留与当前问题相关的片段。本机算力位之间切换时历史附件需重新添加。原生会话、内部推理、工具授权与登录凭据不迁移。
- 自动接力和 API 计费授权默认关闭。重开后 API 计费需重新勾选。只有明确的 Codex 或本机 Claude 订阅耗尽事件才会触发。限定工具、全机授权、非图片附件、有新草稿或已经使用工具等情况停下供核对。普通限流、网络故障、认证失败和缺少可靠信号的 API 不触发重发。
- CodexHost 不是算力位，不参与手动切换、排序和自动接手（2026-12-25 移除）。升级前停在 CodexHost 上的会话会切回原本机算力位并给出提示，历史和远端回复保留。带图请求自动切换时只选本机 Codex 或本机 agy，跳过无法确定视觉能力的自定义端点。
- 选择「借用远端 Codex」可指定已配对并开启对话的主机。只发送用户确认的文字，最多 16000 字。主机创建独立只读会话并保留目录和记录，使用主机自己的账号。Studio 收回最后一条回复，不自动审批。重新打开后可从菜单查询原任务。停止取回不会停止远端运行。跨机修改本机文件不在此入口内。

详见[分阶段验证](../design/session-handoff-2026-12-18/verification.md)和 [ADR 0066](../decisions/0066-interactive-agent-handoff.md)。

**本机权限与文件范围**

- 主进程统一执行「自动（AI 自评）」「完全访问」「严格」三档权限。新安装默认自动，旧版「分类」和「除删除/终止外自动」迁到严格并提示。严格档保留逐次确认。
- 运行中可在输入框或设置页改档。已开始的轮次、补充消息和待审批操作保留原权限，下一轮按启动时最后保存的选择执行，包括排队和其他会话的新任务。选择与本轮不同时，输入框显示两档权限。如需立即中止本轮，请点击停止（[ADR 0080](../decisions/0080-permission-next-turn.md)）。
- 本人在普通本地项目使用本机 Codex、内置 Claude 或本机 Claude 时，可在自动档首次提示或输入框权限菜单开启「全机访问」。该选择适用于所有普通本机项目，下一轮生效。默认保留原范围，不扩大 Bot、委派、定时、专用工作和远端的权限。可从同一菜单恢复原范围（[ADR 0078](../decisions/0078-automatic-local-machine-access.md)）。
- 开启后，普通跨仓读取、拉取引用、安装依赖、构建和测试直接执行。跨仓写入、覆盖、普通删除、推送和未知脚本交独立 AI 审核。强推、提权、批量删除等需本人单次确认。审核未通过不能自动执行，符合条件的操作可转本人。凭证外发和无法安全展示的危险操作直接拒绝。命令检查无法识别脚本或安装钩子内的全部行为。
- 用户显式选择「完全访问」后，本机 Codex、两套 Claude、OpenCode 和 Bot 在普通本地项目也可以当前系统用户身份跨项目读写、删除、联网和执行命令。授权范围内无需审批卡或 AI 审核。切回其他档后，下一轮恢复对应策略（[ADR 0062](../decisions/0062-agent-full-access.md)）。
- 「我的空间」另有默认开启的全机访问开关。即使没选「完全访问」，主进程也可为该空间中用户亲自发起的普通对话逐条授权，风险操作仍按所选档位处理。此授权不允许文件工具写入 Studio 数据目录，也不授予 Bot 或专用任务（[ADR 0060](../decisions/0060-personal-space-full-machine-access.md)）。
- 限定工具、短工作、定时任务、发布等沿用各自边界。保留 Bot 身份与托管记录保护、人工专属操作、浏览器对外提交及远端强制授权。远程会话不继承本机文件权限。

### 完全访问验收

1. 普通本地项目选择「全部 → 完全访问」，分别用本机 Codex、内置 Claude、本机 Claude、OpenCode 和项目 Bot 主聊天开始新一轮。新建一条十分钟后的测试提醒，读取并修改它，再发送一次本机通知。检查提醒页只出现一条记录，授权过程不弹审批卡。通知仍遵守系统和 Bot 免打扰设置。
2. 在未关联资源的项目要求列出指定 Cloudflare 连接的资源。核对账号资源和项目关联各自的结果，再按[云服务验收](cloud-services.md)测试绑定、部署和回滚。检查提案请求没有发起执行。
3. 在当前轮改为严格，下一轮验证直接管理工具不可调用。禁用模块，检查旧会话调用也被拒绝。切换项目不带出原项目的关联和运行历史。
4. 在自有测试机连接后读取 Android 版本。在普通对话中保存一条个人偏好并确认项目范围。定时任务验收覆盖保存、启停、运行和取消，核对同一份运行历史。
5. agy 编辑委派继承宿主授权，评审仍按用户选择只读。专用任务保留明确的工具和资源范围。远端由本轮归属与远端授权共同决定。能力未实现、未配置、被用户关闭和审批拒绝应分别呈现实际原因。
6. 在「全部 → 完全访问」的新一轮挂载网页，要求参考该页修改测试文件并运行测试。网页操作仍指向挂载页，项目工具与命令按本轮授权执行。显式选择「浏览器」时仍只操作指定页面。开启「我的空间」的全机访问后重测本机命令，切回自动或严格后检查下一轮恢复相应授权。
7. 在未绑定项目的本机完全访问会话，使用已连接的自有设备查询版本，并保存一份测试数据源的查询定义。项目云服务、定时任务管理和项目记忆仍需有归属的本地项目。

**使用本机 CLI 已启用的 MCP**

在普通本地对话选择「全部」，使用本机 Codex 或「本机 Claude（我的登录）」，直接要求调用指定服务器的工具。新消息和续接都会重新加载。严格模式可拒绝或仅允许这一次，自动档交给独立 AI 审核，完全访问档沿用用户已有的授权。服务可能在第一次工具审批之前就启动，启用前应确认来源可信。

- Codex 采用 app-server 的有效配置，保留禁用项、工具过滤和凭证来源。请将 `cclink_studio` 留给 Studio 内部工具。
- 本机 Claude 读取用户级来源（`user`），不加载项目或 `local` 设置、仓库 `.mcp.json` 和自动发现的云端连接器。CLI 的项目级禁用状态按它识别的项目根目录生效。
- 绑定可视浏览器、指定工具范围、Bot、短工作、定时任务、文章发布、图片调研和内部审核等均不继承。Studio 内置 Claude 继续使用独立配置。设置页单独保存的外部服务器不参与这条链路。

```
┌──────────┐    IPC    ┌────────────┐   stdin/stdout   ┌──────────────┐
│ 渲染进程  │ ←──────→ │  主进程     │ ←──────────────→ │ Claude Code   │
│ (React)  │          │ AgentBridge│                  │ CLI 子进程     │
└──────────┘          └────────────┘                  └──────────────┘
                                                        │
                                                        │ AI 配置
                                                        ↓
                                                   Studio 独立 API 凭证
```

**Claude Code 备选配置层级：**

```
CCLink Studio 设置页（VSCode 风格，在主工作区 Tab 中打开）
│
├── Agent 引擎：Local Claude Code
├── Runtime 来源：内置 / 本机 / 自定义路径
├── Provider：格式 / API 地址 / 模型 / 本地凭证引用
├── 权限模式：auto / full / strict
└── 费用策略：只统计，不设置预算或阻止调用
```

CCLink Studio 可以保存用户主动配置的模型 API Key，并只在主进程创建 Agent backend 时使用。当前存储是 ADR 0003 定义的本地明文凭证文件，由统一 `CredentialService` 管理。

Studio 不读取、迁移或退出本机 Claude 登录。用户在 Claude 桌面端及独立 CLI 的正常使用保持独立。
macOS 下 Studio 内置 Claude 的进程（含版本探测与连接测试）受凭证访问限制；保护启动失败即报错，
不会改用无保护进程。该限制不拦截 `com.apple.SecurityServer`（否则 HTTPS 证书校验失败），
也不用于 Codex 和本机 Claude（ADR 0050）。完整验收与限制见 [Claude 登录隔离](../testing/claude-auth-isolation.md)。

### 本机 agy

普通本地会话的算力位菜单可以直接切到「本机 agy」，也可以把它排进自动接手的顺序。登录、默认模型和额度都来自本机 agy，Studio 不读取其凭证。权限按用户当前选择的档位执行，没有 agy 专属限制。没有绑定项目时，每个会话使用固定的工作目录，自动和严格档只能访问其中的文件。绑定可视浏览器或限定目标的轮次与其他 Agent 一样，不放行需要授权的原生工具。Studio 联网搜索对 agy 默认开启，可在设置中关闭；这个开关管不到 agy 自带的搜索。agy 自身读取项目内文件和联网搜索时不发权限请求，严格档下也不会询问。用户拒绝一次操作后，agy 会结束本轮，会话中有提示。额度耗尽以本轮失败加当场查询额度为准。项目管理使用普通本地会话，可选 agy。实测依据和边界见 [ADR 0092](../decisions/0092-local-agy-session-slot.md)，真实窗口回归用 `scripts/agy-slot-smoke.mjs`。

### 本机 OpenCode

在普通本地项目的运行环境菜单手动选择「本机 OpenCode」。未安装或未配置时直接进入「设置 → Agent 与模型 → 本机 OpenCode」。同一安装任务也可从「组件管理」操作。首批支持 Apple 芯片 Mac，安装包和二进制摘要随 Studio 分发。只提供登记版本间的一键更新。不会更新系统 CLI 或跟随上游 latest。

在「设置 → 服务商与密钥」添加 OpenAI 项目 Key、DeepSeek 官方 Key 或 OpenCode Go 个人 Key，再关联本机 OpenCode。已有 DeepSeek 主账户和搜索专用账户都可以直接选择。内置 Claude Code 和搜索分别关联，搜索需要单独验证并启用。密钥按账户保存在 Studio 本机明文凭证文件，不导入本机 CLI 的个人登录。

验证模型列表不启动推理。首发及重启后单独确认计费，模型偏好只影响新会话。Go 发送前检查订阅用量，超限或未知时暂停，服务端余额策略仍可能产生费用。OpenCode 不参与自动接力。用量统计来自 Responses 或 Chat Completions 事件，赠金抵扣以服务商账单为准。

每轮启动独立 ACP 进程，原生工具默认拒绝，只暴露本轮 Studio MCP 工具。工具走现有三档权限，交接不转移原生会话。验证范围和剩余限制见 [设置页与实际验证](../design/studio-connections-2026-12-19/implementation.md)。

### 当前开发阶段

> **当前阶段**：本仓库已经具备 Agent 内核、Codex 与 Claude 后端、Runtime
> 选择与探测、设置页、会话持久化、流式事件、工具桥接、权限确认、诊断和图片输入。
> HTTP API / OpenAI 兼容直连暂不作为完整工具 Agent。

### 本地 Runtime 闭环复审（2026-08-22）

Studio 已经用主进程 `AgentBridge -> AgentRuntime -> LocalClaudeCodeBackend` 提供本地 Agent，
默认启动不依赖 CCLink 登录、配对、腾讯 IM、业务云或外部 `chatcc-agent` 服务。因此不新增
`chatcc cclink-studio --local-runtime`，现有 `chatcc cclink-studio` 继续只服务远程调试与
集成。建立第二套本地服务会复制 Thread/run/Session 生命周期和错误语义，不符合 ADR 0006
的单一运行事实源。

现有能力与本次修复状态必须分开描述：

- 已有：未登录启动、本地发送、Claude 流式事件，以及兼容 Session 的续聊；
- 已实现：主进程 run ledger 原子拒绝同 Thread 并发、重复 ID 和停止中的新 run；
- 已实现：精确取消先进入 `cancelling`，等 Runtime 读取循环退出才写 `cancelled`；
- 已实现：近期 run 和唯一终态由主进程原子持久化，可按 run 查询并在重开后对账；
- 已实现：旧 Session 恢复严格校验 conversation、工作区、Runtime 和完整配置指纹，
  恢复失败可见且不自动创建新 Session。

第一批（2026-08，早于 Codex 成为默认）只修 Claude Code / Claude Agent SDK 主线，复用现有 `conversationId`、`runId`、IPC、
Thread 和 Session 字段：主进程原子接受每个 run 并拒绝同 Thread 覆盖；取消先进入
`cancelling`，确认请求结束后才写 `cancelled`；近期 run
由主进程原子持久化并可查询唯一 `succeeded/failed/cancelled`；携带非空 Session 的严格续聊
失败时不得自动或在下一次普通发送中静默开新 Session。Browser、MCP、文件、Terminal、权限
UI、其他 runtime 和远程通信均不在本批新增范围，已有能力不删除。

这四项通过自动化还不算产品完成。必须在真实 Studio + 真实 Claude Runtime 中验证重复发送、重复取消、
取消/完成竞态、renderer 重建、应用重开、有效续聊和无效 Session 拒绝，并证明每个 run 最终
只有一个终态。

### 产品方向：CCLink Agent + 可替换模型服务

ADR 0006 已确定产品边界：CCLink 提供一致的 Agent Runtime，拥有 Thread、上下文、工具
循环、MCP、权限、角色、调度、诊断和用量事实；用户只选择受支持的模型服务、模型和本地
凭证。更换模型服务不能更换 Agent 产品语义或绕过 Studio 的工具与人工确认边界。

当前已交付的本地工具 Agent 是 Codex（默认）、Studio 内置 Claude 和本机 Claude。供应商无关的模型
Adapter 与自有模型循环是后续目标，尚未实现。任意 Agent 可执行文件、Agent Registry 和外部 Agent 框架
不进入当前产品路线；例外是固定档案 agy，用于普通本地会话的算力位（ADR 0092）、Bot 的纯文本步骤（ADR 0030）和会话内委派（ADR 0047）。
CodexHost 远程会话由 CodexHost 执行（ADR 0045），不属于本地 Agent。

## 设计原则

1. **Human-in-the-loop** — 所有修改性操作必须经过用户确认
2. **透明可观测** — 用户能看到 Agent 的每一步推理和操作
3. **可中断** — 用户随时可以暂停或取消 Agent 操作
4. **上下文感知** — Agent 知道用户当前打开的文件、浏览的页面

费用不是权限。Agent 模型和第三方图片生成的用量由主进程统一记录，但费用、credits
或估算金额不得参与权限判断、预算限制或调用拦截。

### 诊断与排障

真实浏览器任务必须支持一键复制诊断日志。用户遇到“Agent 一直在想”“网页登录失败”“投稿没有填进去”时，应能从右侧 Agent 面板复制当前会话诊断包，直接粘贴给开发者或 Agent 分析。

诊断包设计见 `docs/features/agent-diagnostic-log.md`。第一版重点是当前会话、当前浏览器 tab、浏览器任务日志、工具调用时间线、页面错误摘要和默认脱敏，不做云端日志上传。

## Agent 会话产品模型

这里记录 Agent 系统必须遵守的核心规则：

- 用户只理解 Thread / 会话，不理解 `assistant-panel`、`workbench-tab` 这类工程 surface。
- 有激活工作空间时，新 Thread 自动归属当前工作空间。
- 无激活工作空间时，新 Thread 归属未归档。
- 右侧 Agent Panel 是当前工作流控制台，结构为 Quick Switcher / Messages / Composer。
- Quick Switcher 负责当前 + 运行中 + 最近 Thread 的快速切换和新建，单列表混排，默认最多 5 条，可展开。
- Messages 使用高密度 turn 视图，工具调用默认折叠，raw MCP 名称和 JSON 参数只在展开详情中显示。
- Composer 区域展示已挂载资源，并承载输入框、`@资源`、`/技能` 和发送。
- 左侧 Activity Bar 的“会话”视图是 Thread Center，负责完整历史、搜索、过滤、归档和工作空间级管理。
- Workbench 只打开同一个 Thread 的深度工作视图，关闭 Tab 不删除 Thread。
- Skill 的安装与长期管理，以及模型、Provider、API Key、默认模式等长期配置只放设置页；
  Composer 负责会话级挂载，角色配置页只提供建议和显式挂载入口。

详细产品模型和推进里程碑见 `docs/features/agent-panel-product-model.md`。

内置角色是会话配置。当前应用提供 Composer 快速选择、Activity Bar“角色”入口、角色
Sidebar 和工作空间内唯一的角色配置 Tab；点击不同角色只原位切换该 Tab 的查看目标，切换
已应用角色时保留同一用户会话和可见历史，只重建目标会话的内部 Runtime Session。角色
定义归主进程只读 Registry，会话绑定归
`AgentConversationState.configuration`，每轮运行通过主进程配置回执对账。详细事实和
验收步骤见 `docs/features/agent-role-configuration.md`。“反方挑战者”已作为首个切片在同一
配置页增加只读 `SOUL.md` 和建议 Skill；建议 Skill 必须由用户明确挂载，不能改变权限或在
后台自动生效。其余角色和真实模型行为验收尚未完成。

## 系统架构

### 整体流程

```
┌─────────────────────────────────────────────────────────┐
│                    Agent 对话面板                         │
│                                                         │
│  用户: "帮我搜一下字节跳动的前端岗位并投递简历"           │
│                                                         │
│  🤖 Agent:                                              │
│  ┌─────────────────────────────────────────────┐        │
│  │ 我来帮你完成以下步骤:                          │        │
│  │ 1. 搜索字节跳动前端岗位                       │        │
│  │ 2. 分析匹配的 JD                             │        │
│  │ 3. 优化你的简历                              │        │
│  │ 4. 在招聘网站投递                             │        │
│  │                                              │        │
│  │ 现在开始第 1 步...                            │        │
│  └─────────────────────────────────────────────┘        │
│                                                         │
│  🔧 工具调用: browser_navigate("https://www.zhipin.com")│
│  ┌──────────────────────────────────┐                   │
│  │ 📸 [截图预览]                     │  [✅ 确认] [❌ 拒绝]│
│  └──────────────────────────────────┘                   │
│                                                         │
│  ⏸️ 暂停  ⏹️ 停止                                        │
└─────────────────────────────────────────────────────────┘
```

### 组件结构

```typescript
// Agent 系统由以下模块组成

// 1. 对话管理器 — 管理对话历史和上下文
class ConversationManager {
  conversations: Map<string, Conversation>
  createConversation(): Conversation
  addMessage(convId: string, message: Message): void
  getHistory(convId: string): Message[]
}

// 2. 工具注册器 — 注册 Agent 可调用的工具
class ToolRegistry {
  private tools: Map<string, ToolDefinition>

  register(tool: ToolDefinition): void
  execute(toolName: string, params: any): Promise<ToolResult>
  listTools(): ToolDefinition[]
}

// 3. 确认管理器 — 管理需要用户确认的操作
class ConfirmationManager {
  private pending: Map<string, PendingAction>

  requestConfirmation(action: Action): Promise<boolean>
  approve(actionId: string): void
  reject(actionId: string): void
}

// 4. Agent 编排器 — 协调以上模块
class AgentOrchestrator {
  constructor(
    private conversation: ConversationManager,
    private tools: ToolRegistry,
    private confirmation: ConfirmationManager,
  ) {}

  async processMessage(userMessage: string): AsyncGenerator<AgentEvent>
}
```

## 工具定义

### 浏览器工具组

```typescript
const browserTools = {
  browser_navigate: {
    description: '导航到指定 URL',
    parameters: { url: { type: 'string', description: '目标 URL' } },
    requiresConfirmation: false, // 只读不修改
    mode: 'async',
  },
  browser_click: {
    description: '点击页面元素',
    parameters: { selector: { type: 'string', description: 'CSS 选择器' } },
    requiresConfirmation: true, // 可能触发表单提交
  },
  browser_fill: {
    description: '填写表单字段',
    parameters: {
      selector: { type: 'string' },
      value: { type: 'string' },
    },
    requiresConfirmation: true, // 写入操作
  },
  browser_screenshot: {
    description: '截取当前页面截图',
    parameters: {},
    requiresConfirmation: false, // 只读
  },
  browser_extract: {
    description: '提取页面文本内容',
    parameters: {
      selector: { type: 'string', description: '可选，提取特定元素' },
    },
    requiresConfirmation: false,
  },
  browser_select: {
    description: '选择下拉框选项',
    parameters: {
      selector: { type: 'string' },
      value: { type: 'string' },
    },
    requiresConfirmation: true,
  },
  browser_wait: {
    description: '等待元素出现',
    parameters: {
      selector: { type: 'string' },
      timeout: { type: 'number', default: 5000 },
    },
    requiresConfirmation: false,
  },
  browser_scroll: {
    description: '滚动页面',
    parameters: {
      direction: { type: 'enum', values: ['up', 'down'] },
      amount: { type: 'number' },
    },
    requiresConfirmation: false,
  },
}
```

### 编辑器工具组

```typescript
const editorTools = {
  editor_write: {
    description: '将 Markdown 写入编辑器（替换全部内容），无 Tab 时自动创建',
    parameters: {
      content: { type: 'string' },
      filePath: { type: 'string' },
      title: { type: 'string' },
    },
    requiresConfirmation: false,
  },
  editor_append: {
    description: '在文档末尾追加 Markdown',
    parameters: { content: { type: 'string' }, filePath: { type: 'string' } },
    requiresConfirmation: false,
  },
  editor_insert: {
    description: '在指定位置（start/end）插入 Markdown',
    parameters: { content: { type: 'string' }, position: { type: 'string' } },
    requiresConfirmation: false,
  },
  editor_read: {
    description: '读取当前编辑器的 Markdown 内容',
    parameters: { filePath: { type: 'string' } },
    requiresConfirmation: false,
  },
  editor_save: {
    description: '保存当前编辑器内容到磁盘（需已关联文件路径）',
    parameters: { filePath: { type: 'string' } },
    requiresConfirmation: false,
  },
}
```

### 搜索工具组

```typescript
const searchTools = {
  search_web: {
    description: '搜索互联网',
    parameters: {
      query: { type: 'string' },
      maxResults: { type: 'number', default: 5 },
    },
    requiresConfirmation: false,
  },
  search_read_page: {
    description: '读取网页内容',
    parameters: {
      url: { type: 'string' },
    },
    requiresConfirmation: false,
  },
}
```

### 文件工具组

```typescript
const fileTools = {
  file_read: {
    description: '读取文件内容',
    parameters: { path: { type: 'string' } },
    requiresConfirmation: false,
  },
  file_write: {
    description: '写入文件',
    parameters: {
      path: { type: 'string' },
      content: { type: 'string' },
    },
    requiresConfirmation: true,
  },
  file_list: {
    description: '列出目录内容',
    parameters: { path: { type: 'string' } },
    requiresConfirmation: false,
  },
}
```

## 确认机制

### 操作分类

| 类别       | 示例                 | 需要确认               |
| ---------- | -------------------- | ---------------------- |
| 只读       | 截图、读取内容、搜索 | ❌ 自动执行            |
| 轻微修改   | 滚动、导航           | ❌ 自动执行            |
| 内容修改   | 填写表单、编辑文档   | ✅ 需要确认            |
| 不可逆操作 | 提交表单、删除文件   | ✅ 需要确认 + 二次确认 |

### 确认 UI

操作请求以卡片形式展示在对话中：

```
┌──────────────────────────────────────┐
│ 🔧 Agent 请求执行操作                 │
│                                      │
│ 操作: 填写表单                        │
│ 目标: #resume-upload input[type=file] │
│ 内容: /Users/xxx/简历.docx            │
│                                      │
│ 📸 [操作预览截图]                      │
│                                      │
│       [✅ 允许]  [❌ 拒绝]  [✏️ 修改]  │
└──────────────────────────────────────┘
```

### 批量确认

当 Agent 连续执行多个相关操作时，可以打包请求确认：

```
┌──────────────────────────────────────┐
│ 🔧 Agent 请求执行 3 个操作            │
│                                      │
│ 1. 导航到 boss.zhipin.com            │
│ 2. 填写登录邮箱 xxx@gmail.com        │
│ 3. 填写密码 *******                   │
│                                      │
│  [✅ 全部允许]  [逐个确认]  [❌ 全部拒绝]│
└──────────────────────────────────────┘
```

## 上下文管理

### Agent 感知的环境信息

Agent 在每次对话时自动获得以下上下文：

```typescript
interface AgentContext {
  // 当前打开的文件
  activeFile: {
    path: string
    name: string
    type: 'markdown' | 'docx' | 'xlsx' | 'pptx' | 'text'
    content: string // 当前编辑器内容
    selection: string | null // 当前选中的文本
  } | null

  // 当前浏览器状态
  browser: {
    url: string | null
    title: string | null
    screenshot: string | null // base64 截图
  }

  // 当前工作区
  workspace: {
    rootPath: string
    recentFiles: string[]
  }

  // 对话历史摘要
  conversationSummary: string
}
```

## AI 模型调用

### Studio 内置 Claude：Runtime 与 Provider 分离

本节只适用于 Studio 内置 Claude。Studio 不代理模型服务，但可以保存用户配置的 Provider API Key，并在创建子进程时注入：

`LocalClaudeCodeBackend` 和模型连接测试共用 `buildClaudeProcessEnvironment`、
`prepareClaudeConfigDirectory` 和受保护的进程启动入口。清除所有继承的 `CLAUDE_*`、
`ANTHROPIC_*` 认证与路由值，只注入 Studio 保存的 Key、端点及独立配置目录。
`settingSources: []` 禁止本机或项目 settings 文件覆盖认证；Studio 自己的角色、Skill 提示和 MCP
仍走原来的显式注入链。Key 不进入命令参数、会话快照或诊断。旧共享目录中的 SDK 会话不迁移，
兼容指纹升级后保留 Studio 可见消息，使用新的隔离 SDK 会话。

CCLink Studio 设置页负责：

- 选择内置、本机或自定义 Runtime。
- 配置 Provider 格式、API 地址、模型和本地凭证。
- 配置权限模式。
- 查看模型费用统计；费用数据不参与调用限制。

### 后续方案：自有 Agent Loop 与 Model Service Adapter

后续模型服务接入必须复用同一套 CCLink Thread、MCP 工具、权限、取消、诊断和恢复语义。
Model Service Adapter 只归一化模型请求、流式内容、结构化工具请求、工具结果、用量、取消
和错误，不拥有第二份 Agent Session 或直接调用业务工具。

- `HTTP Chat`：如单独提供，只是纯对话、写作或总结能力，不能冒充完整工具 Agent。
- `Model Service Adapter`：必须经过真实 tool calling、多轮工具结果、图片、取消、上下文、
  用量和失败降级能力矩阵；不能因为端点自称 OpenAI-compatible 就推断全部支持。
- `ACP / BYO Agent`：非目标。Studio 不安装或运行用户自带 Agent 框架。

### AgentBridge — 统一接口

```typescript
export interface IAgentBackend {
  start(): Promise<void>
  sendMessage(message: string): Promise<void>
  stop(): Promise<void>
  onEvent(callback: (event: AgentEvent) => void): void
}

export class LocalClaudeCodeBackend implements IAgentBackend { ... }
```

### System Prompt

```
你是 CCLink Studio 的 AI 助手，运行在用户的 Mac 桌面上。

你可以通过以下工具帮助用户：
- 浏览器操作：导航网页、填写表单、提取内容
- 文档编辑：修改当前打开的文档
- 文件操作：读写工作区文件
- 网络搜索：搜索信息

重要原则：
1. 所有修改操作都需要用户确认
2. 描述你要做的操作，让用户理解
3. 如果不确定，先询问用户
4. 操作过程中提供实时反馈

当前环境信息：
{context}
```

### 模型选择

- **Claude Code 模式**：用户通过 CCLink Studio 设置页配置模型、API 地址和 API Key
- **直连 API 模式**：未来独立后端，不得把普通 HTTP Chat 伪装成当前完整工具 Agent
- 流式输出：当前 Claude Code 后端支持

## 对话管理

### 对话持久化

```typescript
interface Conversation {
  id: string
  title: string // 自动生成
  messages: Message[]
  createdAt: number
  updatedAt: number
  context: {
    workspacePath: string
    activeFiles: string[]
  }
}

interface Message {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  toolCalls?: ToolCall[]
  toolResults?: ToolResult[]
  timestamp: number
}
```

### 对话历史

- 自动保存所有对话
- 支持搜索历史对话
- 支持从历史对话恢复上下文
- 对话摘要（长对话自动压缩）

## 当前能力矩阵

| 能力                                  | 状态     | 边界                                                                                                   |
| ------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------ |
| Agent Panel、消息和流式事件           | 已实现   | 同一 Thread 可在右侧和 Workbench 展示                                                                  |
| Codex backend                         | 已实现   | 新会话默认后端（ADR 0022）                                                                             |
| Claude Code backend                   | 已实现   | Studio 内置 Claude 与本机 Claude 两条通道（ADR 0050）                                                  |
| Runtime 来源                          | 已实现   | 内置 Claude 的 `managed` / `system` / `custom`；新安装默认 `managed`（ADR 0051）                       |
| Provider 与 API Key                   | 已实现   | Key 由主进程 `CredentialService` 保存                                                                  |
| 工具调用与权限确认                    | 已实现   | 修改性和高风险操作按权限模型确认                                                                       |
| Browser、Editor、FS、Terminal 工具    | 已实现   | 通过主进程和 MCP 边界调用                                                                              |
| 工作空间 Thread 持久化                | 已实现   | 可见消息可恢复；Runtime Session 按主进程信任严格恢复                                                   |
| 取消、错误状态和诊断复制              | 已实现   | 精确取消、`cancelling` 和近期持久终态；真实 Runtime 待验收                                             |
| 图片输入                              | 已实现   | PNG/JPEG/GIF/WebP；单条最多 5 张、原图最多 100MiB，自动处理为单张最多 3MiB；处理后可直接发送，预览可选 |
| HTTP/OpenAI Compatible 完整工具 Agent | 未实现   | 不与普通 Chat Completion 混为一谈                                                                      |
| ACP / 用户自带 Agent                  | 非目标   | 不开放任意 Agent；固定档案 agy 例外（ADR 0030、0047、0092）                                            |
| 多 Agent、跨会话记忆、操作回放        | 部分实现 | Bot 已有跨会话记忆和多会话推进（ADR 0039、0040）；操作回放未实现                                       |

图片可以通过文件选择、粘贴或拖放加入 Composer。图片正文只进入当前待发送消息，
发送成功后从 Composer 清除，不写入工作空间或 conversation 持久化快照。当前本地
Claude Code backend 使用原生多模态输入；诊断只记录数量、MIME 和大小，不记录
base64 正文。

待发送附件和已发送消息中的图片都可以单击预览。长截图可以滚动查看，也可以切到「查看原尺寸」。
在缩略图或预览图上右键选择「复制图片」，剪贴板会收到整张图片。已发送消息使用实际发送的版本，
如果发送前压缩或缩小过，复制的也是处理后的尺寸。历史消息通过附件引用读取图片，资源失效时显示「图片不可用」。
