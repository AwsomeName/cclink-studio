# Agent Panel 产品模型与推进计划

> ADR 0048 将 Bot 实例绑定到项目。项目左栏「Bot」打开本项目实例，右栏「项目会话列表」包含本项目普通会话和以普通会话绑定的新项目交办讨论，排除旧 Owner 专属会话。见[右栏会话导航](right-agent-conversation-navigation.md)。

> 当前产品规格。现行说明复核于 2026-12-28，末尾保留早期规划。

## 下一句建议交互与隐私边界

每个会话只保留最新一轮，本机缓存上限 256 个会话。审批、提问、压缩和队列等待只暂时隐藏。输入、组字、录音或打开输入菜单会暂时隐藏预览并取消在途的手动请求。新增挂载资源或开始新轮会丢弃旧建议。发送按钮不会采纳灰字，关闭开关保留已经采纳的草稿。空框主动请求只用于支持该操作的本地普通项目，远端只接收原轮匹配的自动建议。

建议只在空闲可写且没有草稿或待发附件时展示。切换会话时隐藏原建议并取消在途的手动请求，迟到结果不能覆盖新输入。已生成的灰字按工作空间、会话、轮次与运行时匹配，本机缓存可在切回或重启后恢复，不加入聊天历史或队列。按 Tab 或 Enter 采纳后，建议填入可编辑草稿，再次发送才提交。清空草稿后可再次看到预览，按 Esc 放弃。生成中按 Esc 可取消请求。关闭默认开启的开关会取消请求并清空建议，重开不找回已清除的内容。见[缓存与取消](../../src/renderer/src/features/agent-composer/use-prompt-suggestion.ts)。

专用工作流程不请求预测。主动生成额外消耗一次请求，只取本地普通项目最近 6 条，每条最多 1200 字符，合计最多 4000 字符，超过 20 秒放弃。远端会话正文不进入本机预测。远程对话中附加的提示指令可能保留在远端原始记录，查看或分享前需核对。见[请求约束](../../src/shared/prompt-suggestion.ts)与[运行时](../../src/main/agent/agent-bridge.ts)。

在空闲的本地普通项目会话中，本机 Codex、内置 Claude、本机 Claude 和本机 agy 支持主动生成。聚焦空输入框后按 Tab 或 Enter 生成建议，生成中再按不会重复请求，失败或无结果时两个键均可重试。[历史筛选](../../src/renderer/src/features/agent-conversations/payload.ts#L322-L387)不跨工作空间边界，跳过系统、欢迎、流式、评审及未接收补充消息，清理路径和凭证。需要有有效助手答复，上一轮失败、取消或中断时可取更早的有效答复。主动请求开始即关闭该轮自动建议接收窗口，取消后迟到的自动建议也不能覆盖草稿。

## 结论

Agent Panel 是当前工作流的执行控制台，不是全局会话后台，也不是配置页。会话列表由顶栏「项目会话列表」在 Agent 所在位置打开，和当前对话一次只显示一页，不额外占用垂直空间。

选择项目左栏的 Bot 打开其主聊天。顶栏「项目会话列表」切换右栏内容。

```text
右侧 Agent Panel / 会话列表（顶栏「项目会话列表」原位切换）
  搜索 + 当前项目会话（含新交办讨论）或已归档

右侧 Agent Panel / Messages
  高密度 turn 视图，工具调用默认折叠

右侧 Agent Panel / Composer
  输入框 + 图片 + @资源 + /技能 + 发送
```

核心产品规则：

- 用户只理解 Thread / 会话，不理解 `assistant-panel`、`workbench-tab` 这类工程 surface。
- 顶栏「会话列表」打开的右栏列表是会话列表的唯一入口，负责切换、搜索、归档和工作空间级管理；新建在顶栏「新建会话」。
- 右侧 Agent Panel 一次只显示一页：当前会话的 Messages 和 Composer，或会话列表；切回对话时保留草稿。
- 本地、CodexHost 和 CCLink 远程会话共用阅读规则。右栏与中间标签分别记忆。切换会话、项目或从会话列表返回时，如果相对上次滚动定位时有了新回答，或当时还在输出的末条回答已经结束，就定位到最新并继续跟随。否则恢复原消息及阅读偏移。首次打开或本来就在底部时跟随最新。
- 先显示缓存时，只在本次进入关联的读取完成时再核对一次。用户已经滚动、点按或用键盘阅读就取消这次自动定位。停留在历史消息上时，输出、完成、重复同步和补载更早历史均保留阅读位置。滚回底部或主动发送后恢复跟随。
- 打开长会话时只显示最近一段，或上次阅读位置附近到末尾的内容。向上滚到离顶部不足一屏时再分批补出更早的消息，画面不跳动。从分支跳回较早的原回复时，先补出那一段再定位。
- 中间 Workbench 只打开同一个 Thread 的工作视图，关闭 Tab 不删除 Thread。
- Messages 默认展示结果和可审计摘要，不把每个工具事件铺成大卡片。
- Composer 区域承载下一条消息的上下文：输入、已挂载资源、`@`、`/`、发送。
- 本地和 CCLink 远程会话执行中可继续发送消息，在输入框上方形成可编辑、删除、暂停与继续的待发送队列；完整边界和验收见[会话消息队列](agent-message-queue.md)。

界面中的「项目会话」按工作空间和来源匹配。下图是概念关系，持久化的会话与工作台视图分别管理。

## 会话心智

会话事实源是 Thread。

```text
Thread
├─ id
├─ title
├─ workspaceRef | null
├─ status
├─ messages
├─ mountedResources
├─ createdAt / updatedAt / archivedAt
└─ views
   ├─ agent rail current view
   └─ optional workbench tab view
```

Thread 是同一个东西，可以在右侧继续聊，可以在右栏的会话列表里管理，也可以在 Workbench 打开为任务 Tab。

不要把“右侧即时助手会话”和“中间工作会话”做成两种用户概念。工程上可以保留迁移字段，但产品表现必须收敛为同一个 Thread。

## 右侧会话导航

[顶栏右端](../../src/renderer/src/App.tsx#L722-L846)依次为微信（仅本地项目）、个人记忆、设置、账号、Bot 和对话。个人记忆在本地和远程都显示，标为「记忆」。待同步或待撤回数量为零时无徽标，超过 99 显示 99+。点击打开，再点回到工作台。Bot 和对话组内依次为列表、面板和新建。Bot 列表即左栏「Bot」（ADR 0048 §4）。聊天与列表在右栏原位切换，命令面板「打开项目会话列表」打开同一列表。交互和验收见 [右侧会话导航与 Agent 执行关系](right-agent-conversation-navigation.md)。

### 会话列表 / 新建

通过顶栏「项目会话列表」进入，列表原位替换对话。点「对话」返回。再次点列表按钮时，可收起的右栏会收起，无文件的居中布局则返回对话。

```text
[ 项目会话列表                     全部  已归档 ]
[ 搜索项目会话                                ]

● 知乎登录排查          等待确认 · 20 条消息
● 修改文件预览          执行中 · 8 条消息
○ 新会话                刚刚 · 0 条消息

```

排序规则：

1. 按工作空间、项目管理来源及[会话身份](../../src/renderer/src/features/agent-conversations/project-conversations.ts)分组。未绑定会话和已归档会话是不同概念。打开[新项目交办](../decisions/0097-project-affairs.md)时，即使没有 Bot，也会复用或创建普通项目会话。任务绑定不排除其列表行。
2. 左栏与右侧列表共用[置顶、日期及远端时间规则](unified-left-navigation.md)。先按手动置顶顺序排列。未置顶本地会话取最近用户消息时间，无消息才取创建时间。给旧会话发消息会使它上移，后台输出、运行结束和查看结果不会。归档不参与置顶，按更新时间倒序。时间相同再按 ID 排序。见[排序函数](../../src/renderer/src/features/agent-conversations/session-order.ts)和[分组投影](../../src/renderer/src/features/agent-conversations/session-groups.ts)。
3. 默认展示未归档会话。点「已归档」单独查看已归档会话。
4. 本地搜索匹配标题、标注、预览、工作空间标签和后端状态。活动筛选只查未归档组，排除正在查看的会话。
5. 点击 Thread 切换右侧 Messages 和 Composer，不自动创建 Workbench Tab。
6. 顶栏「＋」按当前工作空间路由，核对远端可用性和权限。创建成功才切换会话。

下列是本地行的主要信息与操作，远程来源按实际支持的动作呈现。

- 状态点。
- Thread 标题。
- 简短状态或相对时间。
- [右栏行按钮](../../src/renderer/src/features/agent-conversations/managed-session-row.tsx#L112-L156)按状态提供编辑标题与标注、归档或恢复、删除。运行或待确认时不能归档或删除。
- 有活动运行时，右键本地会话选[停止当前任务](../../src/renderer/src/features/context-actions/domains/thread-context-actions.ts#L151-L176)，左栏「项目会话」对应命令为「停止运行」。要在中间打开，请在支持的会话上用[右键菜单](../../src/renderer/src/features/context-actions/domains/thread-context-actions.ts#L138-L149)「在中间 Tab 打开」。左栏对应操作名为「在中间标签页打开」。

### 统一会话入口

`agent.showConversations` 打开右侧列表，`agent.newConversation` 按当前工作空间路由到本地或远程 owner。既有 `agent.openConversation` 恢复聊天显示。列表关闭后，聊天标题显示当前会话名称。导航不保存第二份消息或运行事实。

## 右侧 Agent Panel 布局

### Messages

Messages 使用高密度 turn 视图。一次 assistant turn 合并展示，不再按 raw event 逐条铺开。

目标形态：

```text
我先确认当前浏览器状态，然后打开知乎登录页。

执行过程  2 个动作
▸ 浏览器导航              成功  1.2s
▸ 读取标签页信息          成功  0.1s

当前页面是知乎登录页。你可以继续告诉我要登录、检查元素，还是提取页面信息。
```

展示规则：

- 用户消息完整展示。
- 助手自然语言结果优先展示。
- 工具调用默认折叠为 timeline row。
- raw MCP 名称、JSON 参数、stdout/stderr 只在展开详情中展示。
- 连续工具事件合并为一个“执行过程”块。
- 连续思考/状态事件合并为摘要，不作为主视觉卡片反复出现。
- 错误和等待确认保持显眼，但仍遵守高密度布局。

工具标题必须产品化：

```text
mcp__cclink_studio__browser_navigate      -> 浏览器导航
mcp__cclink_studio__browser_get_tab_info  -> 读取标签页信息
editor_read                               -> 读取文档
workspace_command                         -> 执行工作空间命令
```

### Composer / 已挂载资源

Composer 是下一条消息的上下文区，已挂载资源必须靠近输入框。

```text
已挂载资源
@ 当前浏览器 Tab   @ README.md   @ 当前工作空间

[ 图片预览 ] [ 输入框                                  ]
[图片] [@资源] [/技能] [权限模式] [发送]
```

规则：

- `@` 挂资源：工作空间文件、打开 Tab、浏览器、Android/设备、任务产物、数据源记录等。
- 图片通过选择、粘贴或拖入添加，并作为模型原生视觉内容块随当前消息发送。
- 支持 PNG、JPEG、GIF 和 WebP；每次最多 5 张、单张原图最多 100MB（按 MiB 计）；后台串行处理为单张不超过 3MiB 的发送副本。符合发送预算的静态小图保持原样。
- 图片处理完成后即可直接发送，包括缩小后的长图。点击缩略图可按原尺寸预览发送副本。GIF / 动画 PNG / 动画 WebP 仅发送首帧。
- 连续粘贴、拖入或选图按添加顺序处理，共用每条 5 张的上限。处理中按 Enter 或点发送，输入框显示等待状态。全部成功后按当前会话的常规发送规则提交一次。编辑文字、增删图片、切换会话、取消处理或失去发送条件会取消自动发送。
- 导入失败不自动发送。切换会话再回来仍显示原草稿的错误。没有图片时点「知道了」，已有图片时点「保留已添加图片」，随后可自行发送。上条消息失败时，若下一批图片仍在处理，失败消息独立保留在暂停队列。
- Markdown 挂载提示只计实际加入草稿的图片。项目管理和普通项目共用图片输入、文档图片挂载、草稿、发送、预览与失败恢复。等待处理时切换资料范围或引用会取消自动发送。
- 原生 Codex、Claude Code 和声明图片能力的远程 Agent 共用处理入口；旧 Codex ACP 会话在添加和提交阶段明确拒绝图片。
- 图片正文只属于当前待发送消息，不写入工作空间和会话持久化快照；发送失败时保留以便重试，发送成功后立即从 Composer 清除。
- 历史消息通过附件引用读取发送副本，快照不内嵌 Base64 正文。引用失效时显示图片不可用。
- `/` 挂 Skill：当前消息或当前会话要使用的流程能力。
- 资源 chip 可移除；资源过多时横向滚动或显示 `+N`。
- Agent 框架、模型、推理模式属于执行选择，可以在输入区底部以紧凑控件出现。
- Skill 的安装与长期管理，以及模型、Provider、API Key、默认模式等长期配置只放设置页；
  用户在输入区显式挂载当前会话使用的 Skill。

## 会话列表与 Workbench 分工

右栏的会话列表是 Thread Center：

- 对应来源已加载的会话历史。
- 搜索和过滤。
- 当前工作空间、未归档、已归档。
- 归档已读会话，单行操作取决于来源和当前状态。
- 打开到 Workbench 的入口。

列表和对话一次只显示一页：显示对话时只有当前 Thread 的 Messages 和 Composer。

Workbench 是 Thread 的深度工作视图：

- 打开同一个 Thread 的任务 Tab。
- 适合长任务、代码修改、浏览器自动化、文件编辑。
- 关闭 Tab 只是关闭视图，不关闭 Thread。

## 推进里程碑

以下至文末为 2026-12-08 的历史里程碑及当时的自查问题，表中状态仅指当时。2026-12-05 ADR 0042 已调整当时的左侧会话工作区，后来增加了左栏下方的项目会话区。现行入口见文首。

| 里程碑                                  | 当时状态                                         |
| --------------------------------------- | ------------------------------------------------ |
| M1 统一 Thread 产品模型                 | 已实现                                           |
| M2 左侧会话工作区 / 新建                | 已实现                                           |
| M3 Messages 高密度 turn 视图            | 已实现                                           |
| M4 Composer / 已挂载资源                | 已实现，已补图片输入                             |
| M5 左侧 Thread Center 与 Workbench 联动 | 已实现                                           |
| M6 回归、迁移和视觉密度验收             | 自动化已覆盖；真实应用集中验收仍需随发布候选执行 |

### M1：统一 Thread 产品模型

目标：

- 收敛当前 `assistant-panel` / `workbench-tab` 的用户心智，建立 Thread 作为会话事实源。
- 明确右侧、左侧、Workbench 都是同一个 Thread 的不同视图。

方案：

- 梳理 `AgentConversationState`、Tab conversation 引用和 workspace snapshot 的字段含义。
- 保留必要兼容字段，但新增或抽象 presentation model，让 UI 不再按 surface 解释“会话类型”。
- 更新新建、切换、归档、恢复、Workbench 打开逻辑，使它们围绕同一个 Thread ID 运转。
- 左侧列表点击默认激活右侧 Thread；“在 Workbench 打开”作为显式动作。

验收标准：

- 右侧新建 Thread 后，左侧当前工作空间能看到同一个 Thread。
- 左侧点击 Thread 只切换右侧当前 Thread，不自动打开 Workbench Tab。
- 显式“在 Workbench 打开”后，中间 Tab 引用同一个 Thread ID。
- 关闭 Workbench Tab 不删除、不归档 Thread。
- 已有 workspace snapshot 能迁移或兼容恢复，不丢现有会话。

### M2：左侧会话工作区 / 新建

目标：

- 将会话切换和新建统一收口到左侧工作区“会话”页。
- 右侧 Agent Panel 只保留当前会话内容，释放纵向空间。

方案：

- 启用 `sessions` Activity 和既有 `SessionsSidebarView`。
- 复用 `projectConversationGroups`，保持当前工作空间、未绑定和已关闭分组。
- `+` 新建 Thread 并绑定当前工作空间；无工作空间时进入未归档。
- 删除 Agent Panel 的 Quick Switcher、展开状态和独立宽度拖拽状态。

验收标准：

- 左侧 Activity Bar 可打开“会话”工作区，支持搜索、新建、切换和已关闭历史。
- 点击任一 Thread 立即切换右侧 Messages 和 Composer。
- 新建 Thread 后右侧立刻切到新 Thread，并出现在左侧列表。
- 右侧与居中 Agent Panel 均不再渲染第二份会话列表。
- 关闭左侧侧栏不影响当前会话继续运行。

### M3：Messages 高密度 turn 视图

目标：

- 降低消息流噪声，把工具调用、思考过程、状态事件合并为可审计但不抢主视觉的 turn。
- 让用户优先看到“结果、执行摘要、下一步”。

方案：

- 新增 `ConversationTurnViewModel`，将 raw messages / content blocks / tool events 聚合为 turn。
- 工具调用默认渲染为折叠 timeline row。
- 对 MCP/raw tool name 做产品化标题映射。
- 连续工具事件合并为“执行过程 N 个动作”。
- 详情展开后再显示 JSON 参数、原始工具名、输出和错误。
- 等待确认和失败状态保留高可见度。

验收标准：

- 浏览器导航、读取标签页信息等工具调用默认只占一行摘要。
- 展开工具 row 能看到 raw tool name、参数和结果。
- 一个 assistant turn 不再被拆成多张“思考过程”大卡片。
- 错误工具调用能在摘要行明确显示失败原因。
- 既有诊断日志仍能获取完整 raw event，不因 UI 折叠丢审计数据。

### M4：Composer / 已挂载资源

目标：

- 把已挂载资源移到输入区附近，明确它们是下一条消息上下文。
- 统一 `@资源`、`/技能`、发送和执行选项的位置。

方案：

- 将 MountedResourceBar 移到 Composer 区域顶部。
- 保留资源 chip 的移除能力，资源过多时横向滚动或折叠为 `+N`。
- Composer toolbar 保留 `@`、`/`、权限模式、发送。
- 输入框聚焦时，资源和技能候选菜单贴近 Composer 弹出。

验收标准：

- 已挂载资源不再占据消息历史上方的诊断行。
- 添加或移除资源后，当前 Thread 的 Composer 立即反映。
- `@` 可以挂文件、Tab、浏览器、工作空间资源。
- `/` 可以挂 Skill。
- 发送消息时携带当前 Composer 中的资源和 Skill 上下文。

### M5：左侧 Thread Center 与 Workbench 联动

目标：

- 左侧保留完整管理能力，右侧专注当前会话。
- Workbench 只作为 Thread 的深度视图，不制造第二套会话。

方案：

- 左侧按当前工作空间、未归档、已归档组织 Thread。
- 搜索、过滤、归档、恢复、删除放在左侧。
- 行内或右键提供“在 Workbench 打开”。
- Workbench Tab title、归档状态、关闭行为都引用 Thread 事实源。

验收标准：

- 左侧能搜索当前工作空间、未归档、已归档 Thread。
- 左侧归档 Thread 后，如果当前正在查看，右侧切换到合理 fallback。
- Workbench 打开的 Thread 与右侧切换到同一 Thread 时消息一致。
- 删除 Thread 前有确认；删除后相关 Workbench Tab 被关闭或进入明确不可用状态。

### M6：回归、迁移和视觉密度验收

目标：

- 确保新会话模型不会破坏本地启动、Agent 流式、工具确认和 workspace 恢复。
- 确保右侧视觉密度明显提升。

方案：

- 补齐 store/view-model 单元测试。
- 补齐 workspace snapshot 恢复测试。
- 用 Playwright 或本地手测覆盖左侧会话工作区、Messages 折叠、Composer 资源挂载。
- 更新本地 smoke check。

验收标准：

- `pnpm typecheck` 通过。
- Agent store、conversation view-model、workspace restore 相关测试通过。
- `pnpm dev` 可独立启动，不要求官方账号、云端 runtime 或生产 API。
- 缺少 adb 时应用仍可启动，Android 能力只降级。
- 右侧同一屏能看到更多有效 assistant 结果，工具详情默认不铺满消息流。

## /grilling

结论：这次重构的成败不在按钮位置，而在是否真正收敛为 Thread。

必须主动拷问：

1. 是否又在 Agent Panel 中复制出第二个会话列表？
2. 是否仍然让用户理解 `assistant-panel` / `workbench-tab`？
3. 是否只是把工具卡片缩小，而没有把 raw event 聚合成 turn？
4. 是否隐藏了审计信息，导致工具调用不可追踪？
5. 是否把官方账号、消息网络、订阅、额度或生产 API 带回 OSS 默认路径？
6. 是否破坏了独立启动、本地 Agent、本地工作空间、浏览器、Terminal 和 Android 降级能力？

下一步最该做的是完成 M6 发布候选真人验收，并把仍残留在代码和持久化字段中的
`project*` 兼容命名迁移到 `workspace*`。在这两项完成前，不能因为 UI 已经可用就
宣称会话模型和工作空间命名已经彻底收口。
