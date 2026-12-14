# 会话 Agent 委派本机 agy · 方案

> **现状（2026-12-14）：已实现，随 v0.2.63 发布。** 现行决策见 [ADR 0047](../../decisions/0047-agy-delegation-project-folder.md)。

> 2026-12-07。起因：用户在 Studio 本地会话里说"交给 agy 评估一下"，Codex 回答没有协作入口并反问 agy 是什么。方案由 **agy（gemini-4-carbon-high）起草**，Claude 核对代码并给出修正。只是方案，不授权开发。

## 结论（2026-12-08 按用户决定更新）

> 用户决定：**在哪个项目，就给 agy 哪个文件夹的权限。** 见 [ADR 0047](../../decisions/0047-agy-delegation-project-folder.md)（accepted）。

- 新增固定用途的 Studio MCP 工具 `agy_delegate`，会话 Agent 把任务交给本机 agy，**同步等待**结果后继续对话。
- agy 的工作目录就是发起会话所在的本地项目根目录，能直接读该项目；改、删、移动文件只在全部路径都落在项目根目录内时放行，项目外一律拒绝。`edit` 模式下可在项目目录运行命令（2026-12-08 用户确认允许）。
- 原"第一版只传文本"和"去掉补丁模式"两条作废：agy 能直接读写项目，就不需要会话 Agent 搬运内容，也不需要补丁再转手落盘。`mode` 改为 `review`（只读）\| `edit`（允许在项目内改文件、运行命令）。
- 在角色 Prompt 与工具描述里写明 agy 是什么；未安装/未登录/额度用尽/当前不是本地项目时给出明确话术，不再反问用户。

## Claude 核对意见

**核对属实**

- 会话 Agent 的工具只来自 `src/main/mcp/modules/*`，没有委派工具；`agent-role.ts`、`agent-profile-registry.ts` 没有提到 agy。
- agy 的固定 ACP 档案、可执行文件查找、登录探测已在 `local-acp-backend.ts`；额度探测 `probeLocalAgy` 在 `local-slot-adapter.ts`；Owner 已能用 `{ kind: 'acp', implementationId: 'agy' }` 跑纯文本回合（`owner-runtime.ts:237`）。可以复用，不需要新进程管理。
- 会话自身的运行互斥在 `agent-bridge.ts:410`，所以委派必须走独立的临时子会话，agy 方案这一点正确。

**需要修正**

1. **超时 120s 太短。** 本次实测 agy 写这份方案就用了约 2–3 分钟。Codex 后端给 MCP 设的 `tool_timeout_sec` 是 3600（`local-codex-backend.ts:256`），不存在宿主先断的问题。建议默认 10 分钟，可被会话"停止"取消。Claude 后端的 MCP 超时需在实现时核对。
2. ~~去掉 `patch` 模式~~（2026-12-08 作废：agy 直接在项目内改文件，见 ADR 0047）。
3. **确认弹窗从简。** 会话禁网（`networkAccess=false`）只约束 Codex 沙箱，MCP 工具本来就在主进程执行（`web_search` 也一样联网且不弹窗）。按用户"效率优先、按项开放并提示风险"的偏好：在设置里给"允许会话 Agent 委派给 agy"开关（默认开），工具描述与首次结果卡片提示"内容会发往 Antigravity 云端"，不做每工作区三选一弹窗。
4. **工具不可用时也要注册。** agy 方案已指出，这里强调：若因未就绪而隐藏工具，Agent 仍会说"没有入口"。工具始终存在，调用时返回结构化错误。

## 用户验收

1. 在一台已安装并登录 agy 的电脑上，打开 Studio 本地工作区 A 的会话（Codex 或 Claude），说"让 agy 评估一下这个目录"，agy 直接读到 A 的文件。
1a. 让 agy 改 A 里的一份文档，文件被改写，结果卡片列出改动文件；让它碰 A 以外的文件，被拒绝并写明。
2. 会话里出现 `agy_delegate` 执行中卡片，可点停止取消；完成后卡片显示 agy 原文，主 Agent 再给出整合后的回复。
3. 在终端退出 agy 登录后再说一次，Agent 不反问 agy 是什么，而是提示"在终端运行 agy 登录后重试"，并询问是否先由自己评估。
4. 卸载/改名 agy 后再试，提示未安装及查找位置。
5. 诊断日志里能看到这次委派的记录（不含正文）。

## 最小纵向闭环

| 项 | 内容 |
|---|---|
| 工具 | `agy_delegate`，新模块 `src/main/mcp/modules/agy/` |
| 入参 | `task`（要 agy 做什么）、`context`（可选补充文本，如对话要点）、`mode`: `review` \| `edit` |
| 出参 | 成功 `{ ok, agyVersion, durationMs, reply, changedFiles, commands, deniedActions }`；失败 `isError` + `{ code, message, actionHint }`，code ∈ `AGY_MISSING` / `AGY_INCOMPATIBLE` / `AGY_NOT_LOGGED_IN` / `AGY_QUOTA_EXHAUSTED` / `AGY_TOOL_BLOCKED` / `AGY_TIMEOUT` / `AGY_CANCELLED` / `AGY_DISABLED` / `AGY_NO_LOCAL_WORKSPACE` |
| 执行 | 主进程 `AgyDelegationService`：探测就绪 → 以临时子会话 `agy-delegate-<runId>` 调 `startStudioRun`（`runtimeBinding` 为 agy，用途标记为会话委派，工作目录为父会话的本地项目根目录，权限按 ADR 0047 逐条判定）→ 等终态 → 回传 |
| 复用 | `AGY_PROFILE`、`probeAcpRuntime`、`probeLocalAgy`、Owner 的纯文本投递与回复收集（抽成共享函数，不复制） |
| 防递归 | agy/Owner 子会话不注册该工具 |

## 边界与生命周期

- **状态所有者**：`AgyDelegationService` 只拥有在途委派表与开关；ACP 进程仍归 `AgentBridge` / `LocalAcpBackend`。子会话标记临时，不进会话列表与历史。
- **取消与超时**：MCP `signal` 中止、父会话停止、10 分钟超时，均走 `cancelRun`（`session/cancel`）并清理临时工作区；父会话关闭、App 退出时幂等取消全部在途委派。
- **失败降级**：agy 不可用不影响会话其余能力；工具返回错误码，由主 Agent 决定是否自己做。
- **诊断**：`agent.delegation.agy` 记录 `delegationId`、`parentConversationId`、`parentBackend`、`childRunId`、`agyVersion`、`readiness`、`contextBytes`、`durationMs`、`outcome`；不记 task/context/reply 正文。
- **验证**：服务单测覆盖各错误码与取消；真实应用按"用户验收"五步走一遍。mock 通过不算完成。

## 明确不做

- 通用多 Agent 编排、自定义启动命令（ADR 0006）。
- 把 agy 放进会话运行时菜单；代管 agy 登录。
- `--dangerously-skip-permissions` / auto / accept-edits；agy 写文件或执行命令。
- 补丁模式、异步轮询、独立子会话聊天面板。

## 开放问题

1. ~~是否允许运行命令~~：已确认允许（`edit` 模式）。
2. ~~只读开关~~：不另设，由 `mode` 区分。
3. agy 在项目内读文件和联网搜索都不请求权限，只能靠设置说明和结果卡片提示。
4. Claude 后端的 MCP 工具超时是否足够 10 分钟，需实现时核对。

---

## agy 设计原文

# 会话 Agent 委派本机 agy

**结论**：新增固定用途的 Studio MCP 工具 `agy_delegate`（`src/main/mcp/modules/agy/`），由主进程 `AgyDelegationService` 复用 `AGY_PROFILE` 与 `AgentBridge.startStudioRun` 同步调用本机 `agy acp`。用户说“交给 agy 评估/做”时，会话 Agent 传入任务与代码摘录拿回评估结论或补丁继续对话，文件落盘仍由主会话 Agent 执行。**第一版按“最小纵向闭环”做 ADR 0030 内的纯文本摘录委派**；**推荐紧接立 ADR 0047 按项开放只读用户工作空间**，消除主 Agent 手工搬运代码的名义隔离。

## 1. 用户验收动作

1. 在本机终端安装 `agy`（≥1.5.0）并完成 Google 登录。
2. 打开 Studio 本地工作空间会话（Codex，`workspace-write`、`networkAccess=false`），发送：“把当前方案交给 agy 评估一下风险”。
3. Studio 弹窗提示摘录文本将经本机 `agy` 发往 Antigravity 云端（突破当前会话禁网限制），点击“本工作空间始终允许”。
4. 会话显示 `agy_delegate` 执行中（可点停止取消），完成后 Codex 整合 `agy` 意见回复；若说“交给 agy 做”，`agy` 返回代码补丁，由 Codex 在本地沙箱落盘。
5. 退出 `agy` 登录后再试，Codex 不反问“agy 是什么”，直接提示在终端运行 `agy` 登录后重试，并询问是否先自行评估。

## 2. 最小纵向闭环

- **模块与工具**：新建 `src/main/mcp/modules/agy/index.ts`（`AgyToolModule`，对 `acp`/`owner` 调用方隐藏防递归）与 `src/main/agent/agy-delegation-service.ts`，仅暴露单工具 `agy_delegate`（遵守 ADR 0006，不做通用多 Agent 互调平台）。
- **入参与出参**：入参 `{ task: string, context?: string, mode?: 'review' | 'plan' | 'patch' }`（`context` ≤64KB）；成功返回 `{ ok: true, version, durationMs, reply }`，失败返回 `isError: true` 及 `{ ok: false, code, message, actionHint }`。
- **同步还是异步**：**单工具同步等待**（主进程内订阅 `AgentBridge` 终态事件 Promise 返回，非轮询；默认超时 120s，透传 MCP `AbortSignal`），避免拆成 `start/poll` 浪费主 Agent 多轮推理 Token。
- **复用现有代码**：
  - `local-acp-backend.ts`：复用 `AGY_PROFILE`、`buildAcpEnvironment`、`probeAcpRuntime`（可执行文件、版本、登录态探测）。
  - `local-slot-adapter.ts`：复用 `probeLocalAgy`（`agy usage`）识别配额耗尽。
  - `owner-runtime.ts`：抽离 `agent.send` 的 `startStudioRun` 纯文本投递与 `(conversationId, runId)` 回复收集逻辑——使用独立瞬态子会话 `agy-delegate-${runId}`（避开 `agent-bridge.ts:410` 父会话 `activeRun` 互斥），传入 `runtimeBinding: { kind: 'acp', implementationId: 'agy' }, allowedTools: [], disableBuiltinTools: true`。

## 3. agy 能看到什么

- **推荐：按项开放只读用户工作空间（立 ADR 0047 修订 0030）**。理由：① 主 Agent 本就有工作空间权限，空目录拦不住主 Agent 读文件后粘进文本外发，属“名义隔离”，只会逼主 Agent 搬运代码（慢、耗双倍上下文、长文件截断漏检），且 `agy acp` 无启动参数可卸载内置工具，见到路径极易调 `read_file` 触发 ADR 0030 取消整轮；② 写文件/跑命令/越界读仍由拒绝全部 `session/request_permission` 硬性拦死，真正的云端出境与内置联网搜索风险通过风险提示+按项授权治理。
- **第一版做哪个**：**先做“只传会话 Agent 摘录的文本”（ADR 0030 内）**。零改动 `LocalAcpBackend` 空目录隔离与 `agent-bridge.ts:424` 纯文本守卫，由宿主前置包裹“当前为空目录、严禁调用任何工具”指令最快跑通闭环；待 ADR 0047 获批后再放开只读工作空间 `cwd`。

## 4. 让会话 Agent 知道 agy 与异常降级

- **角色 Prompt**（`src/shared/agent-role.ts`、`src/main/agent/agent-profile-registry.ts`）：注入“`agy` 指本机 Antigravity CLI；用户说‘交给 agy 评估/做’时调用 `agy_delegate`，禁止反问 agy 是什么；需改代码时由 `agy` 出方案或补丁，你在当前工作空间核对落盘”。
- **工具描述**：写明“`agy` 看不见工作空间文件与对话历史，必须在 `context` 传足相关代码/diff/方案；传入内容将发往 Antigravity 云端”。**注意：`agy` 未就绪时不隐藏该工具**，否则主 Agent 仍会报“无协作入口”。
- **异常报错与回复**：
  - 未安装/版本过低（`AGY_MISSING` / `AGY_INCOMPATIBLE`）：返回候选路径与 `≥1.5.0` 要求；Agent 告知安装升级方式并提议先代为评估。
  - 未登录（`AGY_NOT_LOGGED_IN`）：返回 `AGY_PROFILE.loginHint`；Agent 指引用户在终端运行 `agy` 登录。
  - 额度用尽（`AGY_QUOTA_EXHAUSTED`，结合 `probeLocalAgy` 判定）：返回配额耗尽摘要；Agent 说明是 `agy` 额度用尽而非故障，询问是否由当前会话继续。

## 5. 状态所有者、生命周期、权限与诊断

- **状态所有者**：`AgyDelegationService`（注册进统一运行时注册表）唯一拥有在途委派表、能力四态（`ready/degraded/unavailable/failed`）及 `userData` 下的工作空间授权配置；ACP 进程仍由 `AgentBridge`/`LocalAcpBackend` 唯一拥有。
- **生命周期**：① **取消/超时**：MCP `signal` 中止、父会话点停止或 120s 超时，均调 `bridge.cancelRun` 发 `session/cancel` 并清理 `acp-workspaces` 临时目录；② **会话关闭/App 退出**：对称注销监听、幂等取消该会话全部在途委派，退出时兜底回收 `agy acp` 子进程。
- **权限确认点**：父会话 `networkAccess=false` 或该 `workspaceId` 首次调用时，主进程弹窗明示“摘录将经本机 `agy` 发往 Google 云端”，提供**仅本次允许 / 本工作空间始终允许 / 拒绝**（设置页可撤回）。
- **诊断日志字段**：记录 `agent.delegation.agy`，含 `delegationId`、`workspaceId`、`parentConversationId`、`parentBackend`、`parentNetworkAccess`、`childRunId`、`agyVersion`、`readinessState`、`approvalMode`、`contextBytes`、`durationMs`、`outcome`（**严禁记录 prompt/reply 明文与凭证**）。

## 6. 明确不做什么

- 不做通用多 Agent 编排平台或自定义启动命令（ADR 0006），禁止递归互调。
- 不把 `agy` 放进会话面板主运行时菜单，不代管 `agy` OAuth 登录与凭证。
- 不用 `--dangerously-skip-permissions`/auto，不让 `agy` 直接写文件或执行命令。
- 不做异步轮询工具或独立子会话聊天面板。

## 7. 风险与开放问题

1. **纯文本模式误调工具导致整轮取消**：靠宿主禁工具包裹词 + `AGY_TOOL_BLOCKED` 去路径重试 1 次缓解，落地 ADR 0047 后根治。
2. **只读工作空间的连带联网搜索**：`agy acp` 读工作空间与联网搜索均不发权限请求，评审 ADR 0047 时需确认在授权框一并提示联网行为。
3. **超时阈值对齐**：需核对 Codex/Claude 宿主 MCP `tool_timeout`，确保 120s 小于宿主断连阈值。
4. **瞬态子会话隔离**：`agy-delegate-*` 子会话须标记瞬态，不写入用户会话列表与历史记录。
