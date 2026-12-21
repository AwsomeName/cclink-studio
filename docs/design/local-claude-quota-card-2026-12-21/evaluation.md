# 「本机 Claude 用量卡片」产品逻辑重评估

- 评估日期：2026-12-21
- 范围：只评估产品逻辑与技术边界，不修改 `src/` 代码
- 关联基线：[AGENTS.md](../../../AGENTS.md)（NO_SYSTEM_KEYCHAIN、同类产品逻辑共用一套实现、产品交付纪律）、[docs/architecture.md](../../architecture.md)（架构宪法）、[ADR 0050](../../decisions/0050-two-claude-lanes-and-local-agent-credentials.md)
- 交互原型：[mockup.html](./mockup.html)（本地静态 HTML，覆盖全部 6 种状态及同机 CodexHost 去重态）

> **2026-12-21 实测更正（Claude 复核，优先于下文）**
>
> 用 Studio 本机 Claude 通道实际使用的 CLI（Claude Desktop 自带 `2.1.353`，干净环境、本人订阅登录、`--output-format stream-json`）发一句话，收到的 `rate_limit_event.rate_limit_info`（已去掉账号信息）为：
>
> ```json
> {"status":"allowed","resetsAt":1797855000,"rateLimitType":"five_hour",
>  "overageStatus":"rejected","overageDisabledReason":"org_level_disabled","isUsingOverage":false,
>  "unifiedWindows":{"five_hour":{"utilization":0.22,"resetsAt":1797855000,"status":"allowed"},
>                    "seven_day":{"utilization":0.26,"resetsAt":1798196400,"status":"allowed"}},
>  "usageScopes":{"others":{}}}
> ```
>
> 1. 常规 `allowed` 轮次**带比例**，在 SDK 类型未声明的 `unifiedWindows` 里。`LocalClaudeQuotaStore.record()` 已经读取 `unifiedWindows`，这条事件会记下 5h 22%、一周 26%。下文 1.3 的 B、D 两条（“allowed 不带比例被丢弃”“unifiedWindows 不存在”）**不成立**；C（rejected 无比例）未实测，`rejected` 很可能同样带 `unifiedWindows`。
> 2. 因此本机看不到卡片的**唯一实际原因**是从未在 Studio 用「本机 Claude」对话过，加上 ADR 0050 规定首次收到数据前隐藏该卡。
> 3. 下文状态 3（用过但无比例）的大部分设计失去依据；P0 中“放宽 schema、6 态状态机、`accountInfo()` 旁路”应重新评估，不应照做。
> 4. 仍然成立、值得处理的：同一订阅两条显示路径（`claude-local` 与本机 CodexHost `claude-code`）、`RUNTIME_ORDER` 缺 `claude-local`、过重置点仍标「已耗尽」、是否给“已安装未用过”显示空态卡（需改 ADR 0050，待用户决定）。

## 先给结论

1. **为什么底栏弹窗「本机」节点现在没有本机 Claude 卡片？**
   不是前端没写位置（弹窗的 `localRuntimes` 会用 `<RuntimeCard>` 渲染 `claude-local`），而是**四重门禁叠加**导致现实中几乎永远出不来：
   - ① 从未在 Studio 里用「本机 Claude（我的登录）」发过真实对话，就没有 `local-claude-quota.json`（本次核实 `~/Library/Application Support/CCLink*` 下确实均无该文件，而本机其实已安装 Claude 桌面版自带 CLI `2.1.353`）；
   - ② 即使在 Studio 用过，`LocalClaudeQuotaStore.record()` 强校验 `utilization` 必填（`0..1`），但 SDK 的 `SDKRateLimitInfo.utilization` 是**可选字段**，常规 `status: 'allowed'` 甚至无比例的 `status: 'rejected'` 都会被**整条静默丢弃**；
   - ③ `LocalSlotAdapter` 不检测本机 Claude CLI 是否安装，无窗口时 `observedRuntimes()` 直接返回 `[]`，前端也不显示任何空态说明；
   - ④ 弹窗底部只有「内置 Claude 走按量 API（deepseek）」，与本机订阅完全混在一起，用户自然以为漏做或不支持本机 Claude。
2. **现行实现违反「同类产品逻辑共用一套实现」**：
   本机 Claude 订阅在 `local` 节点叫 `claude-local`（走 `<RuntimeCard>`），在本机 CodexHost 节点叫 `claude-code`（走独立组件 `<ClaudeSubscriptionCard>`）。因为 `runtimeId` 分叉，去重全面失效：**同一台机器同时跑了本机 CodexHost 且在 Studio 用过本机 Claude 时，弹窗主区会同时出现「本机 Claude」和「Claude 订阅」两张卡，底栏也会塞进两个 `Claude` 段**；同时存在过期记录仍标红 `已耗尽`、被动观测显示「待刷新」误导用户点刷新的逻辑缺陷。
3. **有没有合规的主动查额度途径？**
   - **稳定、公开、无风险的官方主动查额度接口：没有。**
   - `@anthropic-ai/claude-agent-sdk` `0.3.211` 存在实验性控制方法 `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()`（control `get_usage`），Studio 不碰凭证、不发模型请求；但官方明示随时改名/移除、依赖用户本机 CLI 版本、可能触发 CLI 读钥匙串弹窗与 `/usage` 429 限流，且违反 ADR 0050 现行“手动刷新不请求 Claude 额度”条款。**不可作为唯一或主路径**。
   - 公开稳定接口 `query.accountInfo()` 与 `claude auth status --json` **均不含额度百分比**，仅返回账号/套餐/认证态。
4. **推荐方案（P0 立即落地，P1 严格门控）**：
   - **P0（不改 ADR 0050 红线，零实验 API 风险）**：
     1. 补齐本机 Claude 安装探测（复用 `detectLocalClaudeForOwnLogin()`）与完整的 6 态被动观测状态机（不再因缺 `utilization` 丢弃 `allowed`/`rejected` 事件，区分“未用过 / 用过无比例 / 用过无事件 / 有比例 / 被拒 / 已过重置点”）；
     2. 已安装但无数据时，**底栏不占位，弹窗与完整看板显示紧凑空态卡**，诚实说明机制边界；
     3. 在 `quota-view.ts` 建立统一的「同机订阅归并」逻辑，把 `local:claude-local` 与本机 `codexhost:claude-code` 合并为唯一一张「本机 Claude」卡，删除重复组件 `<ClaudeSubscriptionCard>`；
     4. 修复过期仍标 `已耗尽`、被动来源显示 `待刷新`、底栏 `RUNTIME_ORDER` 缺 `claude-local`、`probedAt === null` 掩盖 Codex/agy 未检查等缺陷。
   - **P1（可选探索，不阻塞 P0）**：仅当 P0 上线后用户仍强需求“未对话也能刷新看额度”时，再单独做真机实验验证 `get_usage`（是否弹钥匙串、耗时、429、旧 CLI 降级）并先提交 ADR 修订。

---

## 1. 当前链路：何时能显示、何时永远显示不出来（代码证据）

当前从事件到界面的完整链路如下：

```text
用户选「本机 Claude」发消息
  → AgentBridge.bindConversationRuntime (agent-bridge.ts:2353-2358)
  → LocalClaudeCodeBackend (credentialMode: 'own-login')
  → SDK rate_limit_event (local-claude-code-backend.ts:1195-1201)
  → onLocalClaudeRateLimit (agent-runtime.ts:234)
  → LocalClaudeQuotaStore.record() (local-claude-quota-store.ts:44-76)
  → 落盘 userData/local-claude-quota.json
  → LocalSlotAdapter.observedRuntimes() (local-slot-adapter.ts:141-171)
  → ComputeSlotService.getBoard() (compute-slot-service.ts:127-141)
  → quota-view.ts (popoverSections / quotaStatusSummary)
  → QuotaStatusItem.tsx (<RuntimeCard>) / ComputeSlotsSettings.tsx
```

### 1.1 先核实：弹窗里 `claude-local` 到底有没有位置？

**有位置，但只在「有至少一条有效窗口」时出现；没有任何空态或说明。**

- `popoverSections()`（[quota-view.ts:757-764](../../../src/renderer/src/features/runtime-quota/quota-view.ts#L757-L764)）过滤 `local.runtimes` 时只排除 `not-installed`、按量计费和 `isStudioDirectPaygClaude`（仅匹配 `runtimeId === 'claude-code'`，[quota-view.ts:108-123](../../../src/renderer/src/features/runtime-quota/quota-view.ts#L108-L123)）。因此 `runtimeId: 'claude-local'` 只要进入 `local.runtimes`，就会进入 `sections.localRuntimes`。
- `QuotaPopover`（[QuotaStatusItem.tsx:708-711](../../../src/renderer/src/features/runtime-quota/QuotaStatusItem.tsx#L708-L711)）遍历 `sections.localRuntimes` 渲染 `<RuntimeCard>`，标题为 `本机 Claude`、图标复用 Claude 星芒（[RuntimeIcon.tsx:38-44](../../../src/renderer/src/features/runtime-quota/RuntimeIcon.tsx#L38-L44)）、账号栏写死 `本机 Claude Code 登录`（[local-slot-adapter.ts:160](../../../src/main/compute-slots/local-slot-adapter.ts#L160)），测试 [QuotaStatusItem.test.tsx:405-425](../../../src/renderer/src/features/runtime-quota/QuotaStatusItem.test.tsx#L405-L425) 也覆盖了这种有数据态。
- 但 `claudeSubscriptionCard(board)`（[quota-view.ts:805-823](../../../src/renderer/src/features/runtime-quota/quota-view.ts#L805-L823)）只扫描 `host.source !== 'local' && host.thisMachine` 的本机 CodexHost 节点，与 `claude-local` 完全脱节；且 [QuotaStatusItem.tsx:712-713](../../../src/renderer/src/features/runtime-quota/QuotaStatusItem.tsx#L712-L713) 明确注释 `no placeholder card`。

### 1.2 唯一能显示本机 Claude 卡片的条件（全部同时满足）

必须**同时满足**以下 5 条，卡片才会出现：

| # | 必要条件 | 代码证据 |
| --- | --- | --- |
| 1 | 用户在 Studio 中显式选择 `本机 Claude（我的登录）`（`runtimeBinding.kind === 'claude-local'`）发起过至少一次对话 | [agent-bridge.ts:2353-2358](../../../src/main/agent/agent-bridge.ts#L2353-L2358)、[local-claude-code-backend.ts:226-227](../../../src/main/agent-core/backends/local-claude-code-backend.ts#L226-L227)（内置 Claude 的 `onRateLimit` 为 `undefined`） |
| 2 | 本机 CLI 使用的是 Anthropic 第一方 claude.ai 订阅（非 API Key / Bedrock / Vertex / 第三方代理），且服务端在对话流中下发了 `type: 'rate_limit_event'` | [local-claude-code-backend.ts:1195-1201](../../../src/main/agent-core/backends/local-claude-code-backend.ts#L1195-L1201)、[claude-process-environment.ts:81-88](../../../src/main/agent-core/runtime/claude-process-environment.ts#L81-L88) |
| 3 | 事件必须命中 4 个写死窗口名之一（`five_hour` / `seven_day` / `seven_day_opus` / `seven_day_sonnet`），且必须携带数值型 `utilization` 且 `0 <= utilization <= 1` | [local-claude-quota-store.ts:5-10](../../../src/main/compute-slots/local-claude-quota-store.ts#L5-L10)、[19-22](../../../src/main/compute-slots/local-claude-quota-store.ts#L19-L22)、[52-68](../../../src/main/compute-slots/local-claude-quota-store.ts#L52-L68) |
| 4 | 至少一个窗口写入 `this.windows`（重启后需 `userData/local-claude-quota.json` 存在且通过 `snapshotSchema` 校验） | [local-claude-quota-store.ts:32-36](../../../src/main/compute-slots/local-claude-quota-store.ts#L32-L36)、[69-75](../../../src/main/compute-slots/local-claude-quota-store.ts#L69-L75) |
| 5 | `observedRuntimes()` 读到 `windows.length > 0` 才会生成 `claude-local` 运行时 | [local-slot-adapter.ts:141-171](../../../src/main/compute-slots/local-slot-adapter.ts#L141-L171) |

> **补充路径**：如果用户在**本机**额外运行并接入了 CodexHost（`thisMachine: true`），且该 CodexHost 上报了非按量 `claude-code` 且 `windows.length > 0`，弹窗会通过另一套路径 `claudeSubscriptionCard()` 显示一张叫「Claude 订阅」的卡（[quota-view.ts:805-823](../../../src/renderer/src/features/runtime-quota/quota-view.ts#L805-L823)）。

### 1.3 永远显示不出来的条件（逐条代码证据）

| 场景 | 为什么永远出不来 | 代码证据 |
| --- | --- | --- |
| **A. 已安装本机 Claude，但从未在 Studio 用过该通道**（例如默认用 Codex、或只在终端/Claude Desktop 用） | `LocalSlotAdapter.probeNode()` 只探测 `codex`、`antigravity`、`claude-code`（Studio Key），不探测本机 Claude CLI 安装态；`local-claude-quota.json` 不存在 → `observedRuntimes()` 返回 `[]` → 弹窗和完整看板完全无此项 | [local-slot-adapter.ts:96-100](../../../src/main/compute-slots/local-slot-adapter.ts#L96-L100)、[141-170](../../../src/main/compute-slots/local-slot-adapter.ts#L141-L170) |
| **B. 用过本机 Claude，但 `rate_limit_event` 处于常规 `allowed` 且不带 `utilization`** | SDK 定义 `SDKRateLimitInfo.utilization?: number` 为可选；但 `sampleSchema` 要求 `utilization: z.number().min(0).max(1)` 必填，解析失败直接 `continue`，`changed === false` 静默丢弃且**无任何日志** | [sdk.d.ts:4151-4155](../../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4151-L4155)、[local-claude-quota-store.ts:19-22](../../../src/main/compute-slots/local-claude-quota-store.ts#L19-L22)、[57-69](../../../src/main/compute-slots/local-claude-quota-store.ts#L57-L69) |
| **C. 本机 Claude 被限流拒答（`status: 'rejected'`），但事件不含 `utilization`** | `claudeUsageLimit()` 能识别 `{ rateLimitType: 'five_hour', status: 'rejected' }` 为超限（单测 [local-claude-code-backend.test.ts:322](../../../src/main/agent-core/backends/local-claude-code-backend.test.ts#L322) 明确构造了无 `utilization` 的 `rejected` 事件），但 `LocalClaudeQuotaStore.record()` 仍因缺 `utilization` 整条丢弃！用户已经被限流了，额度卡却一片空白 | [quota-handoff.ts:1-15](../../../src/main/agent-core/backends/quota-handoff.ts#L1-L15)、[local-claude-quota-store.ts:19-22](../../../src/main/compute-slots/local-claude-quota-store.ts#L19-L22) |
| **D. 事件是 `overage` / `seven_day_overage_included` 或缺 `rateLimitType`** | `claudeWindowTypes` 仅包含 4 个窗口，`unifiedWindows` 在 `SDKRateLimitInfo` 中并不存在；不命中白名单即丢弃 | [local-claude-quota-store.ts:5-10](../../../src/main/compute-slots/local-claude-quota-store.ts#L5-L10)、[23-26](../../../src/main/compute-slots/local-claude-quota-store.ts#L23-L26)、[sdk.d.ts:4151-4166](../../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts#L4151-L4166) |
| **E. `utilization` 量纲不为 `0..1`（若 CLI 变更返回 `0..100`）** | `sampleSchema` 硬编码 `.max(1)`，任何 `> 1` 的值直接拒收 | [local-claude-quota-store.ts:20](../../../src/main/compute-slots/local-claude-quota-store.ts#L20) |
| **F. 本机 CLI 走 API Key / 第三方代理 / Bedrock / Vertex** | `buildOwnLoginClaudeEnvironment()` 继承用户环境（包含 `ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY`），不产生订阅 `rate_limit_event` | [claude-process-environment.ts:81-88](../../../src/main/agent-core/runtime/claude-process-environment.ts#L81-L88) |
| **G. 本机仅装了内置 Claude（Studio Key）或未安装本机 CLI** | 内置 Claude 故意屏蔽 `onRateLimit`，且被 `isStudioDirectPaygClaude()` 过滤出弹窗主区（只留底部按量说明） | [local-claude-code-backend.ts:227](../../../src/main/agent-core/backends/local-claude-code-backend.ts#L227)、[quota-view.ts:108-123](../../../src/renderer/src/features/runtime-quota/quota-view.ts#L108-L123)、[762](../../../src/renderer/src/features/runtime-quota/quota-view.ts#L762) |

### 1.4 顺带查出的 4 个现有显示缺陷（即使满足条件也会出错）

1. **底栏排序缺失导致被挤进 `+1`**：`RUNTIME_ORDER = ['codex', 'antigravity', 'claude-code']`（[quota-view.ts:183](../../../src/renderer/src/features/runtime-quota/quota-view.ts#L183)）没有 `'claude-local'`，导致 `claude-local` 排在最后（权重 99），超过 `MAX_STATUS_SEGMENTS = 3` 时会被折叠。
2. **过期记录仍显示红色 `已耗尽` 且无法刷新消除**：`observedRuntimes()` 调用 `quotaStatus(windows)`（[local-slot-adapter.ts:154](../../../src/main/compute-slots/local-slot-adapter.ts#L154)、[478-480](../../../src/main/compute-slots/local-slot-adapter.ts#L478-L480)）不检查 `resetsAt <= now`。若昨天 5h 窗口到过 100%，今天卡片顶部仍挂红色 `已耗尽` 徽章，下方进度条却写 `上次 100% · 已过重置点 · 待刷新`——而且点“刷新”永远不会更新本机 Claude，底栏也永远挂着 `Claude 待刷`（[quota-view.ts:349-352](../../../src/renderer/src/features/runtime-quota/quota-view.ts#L349-L352)）。
3. **首次未探测前掩盖 Codex/agy 探测提示**：只要磁盘已有 `local-claude-quota.json`，`ComputeSlotService.getBoard()`（[compute-slot-service.ts:127-141](../../../src/main/compute-slots/compute-slot-service.ts#L127-L141)）在 `local.probedAt === null` 时就会塞进 `claude-local`，使弹窗第 704 行跳过“正在检查本机 Codex、agy…”占位提示（[QuotaStatusItem.tsx:704-708](../../../src/renderer/src/features/runtime-quota/QuotaStatusItem.tsx#L704-L708)）。
4. **Agent 运行环境选择器不一致**：非 compact 菜单里 Codex 显示了缓存额度（[managed-runtime-options.tsx:122-126](../../../src/renderer/src/features/agent-composer/managed-runtime-options.tsx#L122-L126)），「本机 Claude（我的登录）」按钮下完全没接 `runtimeQuotaLine`（[146-161](../../../src/renderer/src/features/agent-composer/managed-runtime-options.tsx#L146-L161)）；compact 菜单虽接了，但只读 `local` 节点 `claude-local`（[316](../../../src/renderer/src/features/agent-composer/managed-runtime-options.tsx#L316)），读不到本机 CodexHost 的 `claude-code`。

---

## 2. 产品状态矩阵：6 种状态分别应该显示什么

### 2.1 空态到底该不该显示卡片？要不要写“在 Studio 用一次本机 Claude 后才有数据”？

**核心判断（反乐观拷问）：**

1. **已安装本机 Claude 时，弹窗和完整看板应该显示轻量空态卡；未安装时不显示；底栏任何空态都不占位。**
   - 之前 commit `4ff4b2d3` 删掉占位卡是因为当时还没有「本机 Claude」通道，旧卡是在推销 CodexHost，对没装的用户是噪音。
   - 现在 Studio 已经原生提供「本机 Claude（我的登录）」，且可以靠纯文件系统探测 `detectLocalClaudeForOwnLogin()` 精准判断“本机是否安装了 CLI”（零凭证、零子进程、零网络）。对**确实装了 CLI** 的用户完全隐藏，只会制造“为什么没有本机 Claude？”的困惑（本次问题本身就是证明）。
   - 但**底栏**空间极窄，不能把灰色 `Claude 暂无` 常驻底栏，否则挤占 Codex/agy 或触发 `+1`。
2. **文案切忌写成“在 Studio 用一次本机 Claude 后才有数据”！**
   - **为什么这句话会翻车？** 因为 Anthropic 在 `status: 'allowed'` 常规状态下**可能不下发 `utilization`**，且本机 CLI 也可能配的是 API Key / 第三方代理。如果提示“用一次就有数据”，用户照做发了一句“你好”后还是看不到百分比，信任感会直接崩塌。
   - **诚实文案**：
     - 空态（未用过）：`不主动读取本机凭证；在 Studio 用「本机 Claude」对话时自动记录订阅额度（仅当服务端返回比例或限额时显示）。`（弹窗里精简为一行：`不读本机凭证；在 Studio 对话后自动记录订阅额度`）
     - 用过但无比例：必须立即切到“状态 3”，反馈“刚才已对话，服务端未返回比例（当前正常）”或“未收到订阅事件”，**绝不能还停留在“从没用过”**！

### 2.2 六态完整展示规格

> 原则：严守 [src/shared/compute-slots.ts](../../../src/shared/compute-slots.ts#L5-L7) 铁律——**未报告的百分比保持 `null`，绝不编造 `0%` 或 `100%`**；被动观测来源绝不用“待刷新”误导用户点击刷新按钮。

| 状态 | 触发条件 | 底栏（Status Bar） | 额度弹窗（Popover） | 设置 → 运行时额度（完整看板） |
| --- | --- | --- | --- | --- |
| **1. 未安装** | `detectLocalClaudeForOwnLogin().installed === false`（且无本机 CodexHost Claude 数据） | 不显示 | **不显示** | 收进「另有 N 个未安装的 Agent」默认折叠区，展开后标 `未安装` |
| **2. 已安装，从未在 Studio 用过** | `installed === true` 且 `lastRunAt === null` 且无任何观测窗口（且无本机 CodexHost Claude 数据） | **不显示**（不占槽位） | 显示紧凑空态卡：<br>• 标题：`本机 Claude` + 灰徽章 `暂无数据`<br>• 右侧：`本机登录`<br>• 正文：`不读本机凭证；在 Studio 用「本机 Claude」对话后自动记录订阅额度` | 「本机」节点下显示 `本机 Claude（我的登录）` 行，灰徽章 `暂无数据`，标签 `Studio 直用 · 被动记录`，附同款说明 |
| **3. 用过但无比例** | 分两种子态：<br>**3a.** 收到 `rate_limit_event`（`allowed` / `allowed_warning`）但缺 `utilization`<br>**3b.** 完成过本机 Claude 对话（`lastRunAt != null`）但从未收到任何 `rate_limit_event` | **不显示**（`allowed_warning` 无比例时不伪造数字；可在弹窗中突出提示） | **3a.** 绿/黄徽章 `正常`（若 `allowed_warning` 则黄徽章 `接近上限`）+ 右侧 `更新于 X 分钟前`<br>• 若带 `rateLimitType + resetsAt`：显示窗口行（灰空条 + `比例未返回` + `XhYm 后重置`；若含 `surpassedThreshold` 可补 `已超 75% 阈值`）<br>• 若无窗口信息：正文 `最近对话状态正常，服务端未返回用量比例`<br>**3b.** 灰徽章 `无订阅数据` + 正文 `最近对话未收到订阅限额事件（若本机 CLI 使用 API Key 或第三方中转，无订阅窗口）` | 同弹窗状态与说明；若对话时通过 `accountInfo()` 获知 `apiProvider !== 'firstParty'`，直接写明“当前本机 CLI 未使用 claude.ai 订阅” |
| **4. 有比例** | 至少一个未过期窗口有 `usedPercent`（0–100）且 `status !== 'rejected'` | 正常显示段：`[图标] 5h12%`（纳入 `RUNTIME_ORDER` 固定顺序，颜色按 `<80 / 80-89 / 90-99 / 100`） | 卡片：`本机 Claude` + 徽章 `可用`（或 `已耗尽` 当=100%）+ 右侧账号/套餐或 `被动记录 · X分钟前`<br>• 窗口行复用 `QuotaWindowRows`（5h / 一周 / Opus / Sonnet）<br>• 卡片底部小字（或 tooltip）：`被动记录 · 仅在对话后更新` | 「本机」节点下显示完整多窗口进度条、重置时间与观测时间 |
| **5. 被拒（`rejected`）** | 收到 `rate_limit_event` 且命中 `claudeUsageLimit()`（`status === 'rejected'` 且非 overage 放行），且**未过 `resetsAt`** | **高优先级红段**：<br>• 有比例：`[图标] 5h100%·1h12m`<br>• 无比例：`[图标] 已限·1h12m` | 红左边框 + 红徽章 `已达上限`<br>• 窗口行：红色满格条；有 `utilization` 显示 `已用 100%`，**无 `utilization` 显示 `已达上限`（不伪造 100%）** + `XhYm 后重置`<br>• 若无 `resetsAt`：正文 `最近对话因订阅限额被拒绝（未返回重置时间）` | 红徽章 `已耗尽` + 窗口行高亮 + 重置倒计时 |
| **6. 数据过期** | 所有已记录窗口均已过重置点（`resetsAt <= now`），或无 `resetsAt` 且超过周期时长（5h 窗口 >5h / 周窗口 >7d） | **退出底栏分段**（不常驻无法通过刷新消除的 `Claude 待刷`） | **不再标红 `已耗尽`、不再标绿 `可用`**！<br>• 灰左边框 + 灰徽章 `已过重置点`<br>• 窗口行虚线灰条：`上次 45%`（或 `上次已达上限`）+ **`已过重置点 · 下次对话更新`**（严禁写“待刷新”） | 徽章降级为 `已过重置点`（不再计入 `tight` 告警统计），提示“下次在 Studio 对话后更新” |

---

## 3. 三者边界与「同类逻辑共用一套实现」审查

### 3.1 现状盘点：确实维护了两套实现，且同机必然重复打架

对照 `AGENTS.md`「同类产品逻辑必须共用一套实现」，当前代码在 **4 处**出现明确分叉：

1. **同一订阅被拆成两个 `runtimeId`，导致所有去重失效**：
   - `local` 节点用 `'claude-local'`（[local-slot-adapter.ts:153](../../../src/main/compute-slots/local-slot-adapter.ts#L153)），而 `'claude-code'` 被 Studio 内置按量通道占用（[local-slot-adapter.ts:421](../../../src/main/compute-slots/local-slot-adapter.ts#L421)）。
   - 本机 CodexHost 节点用 `'claude-code'`（[codexhost-slot-adapter.ts:446](../../../src/main/codexhost/codexhost-slot-adapter.ts#L446)）。
   - 结果：
     - **弹窗同时渲染两张卡**：`QuotaPopover` 在同一个 `.rq-section` 里先渲染 `sections.localRuntimes`（`claude-local` → 标题 **`本机 Claude`**），紧接着第 713 行又渲染 `{claudeCard && <ClaudeSubscriptionCard />}`（CodexHost `claude-code` → 标题 **`Claude 订阅`**）（[QuotaStatusItem.tsx:708-713](../../../src/renderer/src/features/runtime-quota/QuotaStatusItem.tsx#L708-L713)）。
     - **底栏同时产出两个 Claude 段**：`quotaStatusSummary()` 用 `localSubIds.has(runtime.runtimeId)` 对本机 CodexHost 去重（[quota-view.ts:487-506](../../../src/renderer/src/features/runtime-quota/quota-view.ts#L487-L506)），`'claude-local' !== 'claude-code'` 导致两边全保留！
     - **`localHostRow()` 重复统计**：[quota-view.ts:388-404](../../../src/renderer/src/features/runtime-quota/quota-view.ts#L388-L404) 同样把两者都塞进 `runtimes`。
2. **弹窗存在两套复制粘贴的卡片组件**：
   - `<ClaudeSubscriptionCard>`（[QuotaStatusItem.tsx:830-861](../../../src/renderer/src/features/runtime-quota/QuotaStatusItem.tsx#L830-L861)）与 `<RuntimeCard>`（[983-1013](../../../src/renderer/src/features/runtime-quota/QuotaStatusItem.tsx#L983-L1013)）结构、样式、`sortedCardWindows`、`worstLiveUsedPercent`、`QuotaWindowRows` 几乎一字不差。
3. **`popoverSections` 对 Claude 做单独特判，与其他运行时走不同路径**：
   - `codex` / `antigravity` 在本机与本机 CodexHost 之间走 `localIds` 去重 + `duplicates` 折叠；
   - `claude-code` 却在 [quota-view.ts:769](../../../src/renderer/src/features/runtime-quota/quota-view.ts#L769) 被硬编码排除出 `hosts`，另起一个 `claudeSubscriptionCard()` 单独捞出来。
4. **运行环境菜单 `runtimeQuotaLine()` 另写了一套只查 `local` 节点的读取**：
   - [quota-view.ts:716-733](../../../src/renderer/src/features/runtime-quota/quota-view.ts#L716-L733) 不复用底栏/弹窗的同机合并逻辑，读不到本机 CodexHost 的 Claude 订阅额度，也没复用 `compareWindowsByUrgency`。

### 3.2 收敛方案：如何让三者不重复、不打架、共用一套逻辑

把概念收敛成**两条正交线**，所有入口共享同一个归并函数：

| 概念 | 归属与含义 | 展示位置 |
| --- | --- | --- |
| **① 本机 Claude 订阅**（同一台机器的 `~/.claude` 订阅，有两个观测源：`local:claude-local` 与本机 `codexhost:claude-code`） | 同机同一订阅池；**底栏最多 1 个 `Claude` 段，弹窗主区最多 1 张 `本机 Claude` 卡** | • 底栏：固定排序位 `['codex', 'antigravity', 'claude-subscription']`<br>• 弹窗主区：统一使用 `<RuntimeCard>`，彻底删除 `<ClaudeSubscriptionCard>`<br>• 弹窗「经本机 CodexHost」：若主区已显示，归入 `duplicates` 折叠区（与 Codex/agy 同规则）<br>• 完整看板：保留 `local` 与 `codexhost` 节点并排（遵循既有看板设计“节点不合并”，方便排障核对） |
| **② 内置 Claude（Studio Key）** | 仅走 Studio 设置的 API Key（如 DeepSeek / Anthropic API），与本机订阅物理隔离，按量计费无订阅窗口 | • 底栏：不进入订阅分段<br>• 弹窗：固定底部说明行 `内置 Claude（Studio Key）走按量 API（deepseek）· 按量 Token 统计 ↗`<br>• 完整看板：「本机」节点下独立一行 `内置 Claude（Studio Key）`，保留隔离说明与「打开模型用量 ↗」 |

**同机两个 Claude 订阅观测源（`local:claude-local` vs `codexhost(thisMachine):claude-code`）的统一合并规则**（放在 `quota-view.ts` 的共享 helper `resolveThisMachineRuntimes(board, now)`，供 `quotaStatusSummary`、`localHostRow`、`popoverSections`、`runtimeQuotaLine` 共同调用）：

1. 建立规范槽位映射：`subscriptionSlotKey(runtime)` 把 `'claude-local'` 和非按量 `'claude-code'` 都映射到 `'claude-subscription'`，其余保持 `runtime.runtimeId`。
2. 对同一槽位下的候选来源（`local` 与在线/离线 `thisMachine` CodexHost）按以下确定性优先级选主来源：
   - **优先级 1**：有**未过期有效窗口**（含未过期 `rejected`）> 无有效窗口（空态/过期/离线）；
   - **优先级 2**：若两边都有未过期有效窗口，取 **`observedAt` 更新鲜**的一方（例如刚在 Studio 触发 `rejected` 则以 `local` 为准；刚点过“刷新”且在线本机 CodexHost 刚拉回完整 5h+7d 百分比则以 CodexHost 为准）；
   - **优先级 3**：若 `observedAt` 接近或相同，优先窗口更完整/有账号信息的一方（通常是可主动刷新的在线本机 CodexHost）；
   - **优先级 4**：若一边在线有有效数据、另一边为空态/过期，主区直接展示有效一方，**绝不同时弹出空态卡**；
   - **优先级 5**：两边都没有有效窗口时：若有离线 CodexHost 历史缓存则优先于“从未用过”空态（标注 `机器离线`），否则显示 `local` 对应状态（状态 2/3/6）。
3. 来源透明标注：
   - 主来源为本机 CodexHost 时：底栏保留现有 `宿` 角标，弹窗卡片右侧显示 `zh****@gmail.com · Max`（或 `经本机 CodexHost`），并支持点刷新更新；
   - 主来源为 `local:claude-local` 时：弹窗卡片右侧显示 `本机登录 · 被动记录`（或脱敏邮箱+套餐），并清晰告知“仅在对话后更新”。

---

## 4. 不读凭证的前提下，有没有合规的主动获取途径？

**直接给结论：目前没有稳定、公开、生产可用的官方主动查额度接口。** 下面逐条核实全部可能途径：

| 候选途径 | 实际情况（代码/本机 CLI 核实） | 是否合规（NO_SYSTEM_KEYCHAIN / ADR 0050） | 结论与硬伤 |
| --- | --- | --- | --- |
| **A. SDK `query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()`**（control `subtype: 'get_usage'`） | **真实存在**：`node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts:2389-2401`、`3122-3200`、`sdk.mjs`；返回 `subscription_type`、`rate_limits_available`、`rate_limits.{five_hour, seven_day, seven_day_opus, seven_day_sonnet, model_scoped, extra_usage}`（`utilization` 为 `0-100`，`resets_at` 为 ISO 8601）。理论上可像 `probeNativeCommands()`（[local-claude-code-backend.ts:285-327](../../../src/main/agent-core/backends/local-claude-code-backend.ts#L285-L327)）一样用 idle prompt 建控不发模型请求。 | **代码边界不违 NO_SYSTEM_KEYCHAIN**（ADR 0050 §4 允许本机 CLI 自行管理凭证，同 Codex/agy 探针边界）；**但违背 ADR 0050 现行“手动刷新不请求 Claude 额度”段落**，需先修订 ADR。 | **不能作为主路径（极高不稳定风险）**：<br>1. 官方在方法名和注释中明示不稳定、随时改名或删除；<br>2. 依赖**用户本机 CLI 版本**，旧版 CLI 不认识 `get_usage` 直接报错；<br>3. `get_usage` 同时扫描本地 transcripts 算 `behaviors`（`sdk.d.ts:3200`），重度用户机器可能极慢或超时；<br>4. Anthropic `/api/oauth/usage` 限流严，频繁刷新易 429；<br>5. CLI 自己读 macOS 钥匙串时可能弹系统密码授权框，用户观感等同“Studio 读钥匙串”；<br>6. 本次只读评估未在真实登录态实测 idle query 能否稳定返回 `rate_limits`。 |
| **B. SDK `query.accountInfo()`** | **真实存在且正式稳定**：`sdk.d.ts:23-35`、`2434`，返回 `initialize` 握手中的 `{ email, organization, subscriptionType, apiProvider, ... }`。 | 同 A，由本机 CLI 自行返回，Studio 不碰凭证。 | **不含任何额度窗口或百分比**！只适合在用户**已经发起真实对话**时顺手调用（零额外进程开销），补全脱敏邮箱、套餐（Pro/Max）及判断是否 `firstParty` 订阅。 |
| **C. `claude auth status --json`** | **真实存在**：本机 Claude Desktop CLI `2.1.353` 的 `auth status --help` 确认支持 `--json`。 | 同 A。 | **只返回登录/认证状态，不返回用量额度**；同样有旧版 CLI 兼容和子进程开销问题。 |
| **D. 非交互执行 `/usage` 或 PTY 模拟终端** | `sdk.d.ts:3108` 注明非交互 `/usage` 只输出会话费用文本（空会话 `$0.00`）；PTY 抓 TUI 输出极脆弱。 | 风险高（可能触发 trust prompt / 意外执行 / 模型计费）。 | **否决**，违反契约优先原则。 |
| **E. 直接读钥匙串 / `~/.claude` 凭证调 `api.anthropic.com/api/oauth/usage`** | 技术上可拿到数据（CodexHost / 第三方小工具做法）。 | **明令禁止**：直接违反 `NO_SYSTEM_KEYCHAIN`、`verify:credential-boundary`、架构宪法第 2 条与 ADR 0050。 | **绝对禁止**。 |
| **F. 扫描本地 `~/.claude/projects/*.jsonl` 自算 token 百分比** | 只能统计本机 token 数。 | 不读凭证，但违背数据真实性契约。 | **不可行**：不知道服务端动态额度上限、不同模型权重、以及网页/手机/他机消耗，算出的百分比是编造的，违反 `compute-slots.ts`“绝不伪造百分比”底线。 |

---

## 5. 推荐方案、改动清单、验收步骤与硬风险

### 5.1 推荐路线：两步走（P0 立即落地，P1 严格门控）

#### P0（推荐立即做，完全符合现行 ADR 0050 & NO_SYSTEM_KEYCHAIN）

1. **后端状态机补全（不再丢事件、区分全部 6 态）**：
   - `LocalClaudeQuotaStore`：
     - 快照 schema 向下兼容旧 `local-claude-quota.json`，升级支持：
       - 每个窗口保存 `{ usedPercent: number | null, status: 'allowed' | 'allowed_warning' | 'rejected', resetsAt: string | null, surpassedThreshold?: number | null, observedAt: number }`；
       - 顶层保存元数据 `{ lastRunAt: number | null, lastEventAt: number | null, lastEventStatus: 'allowed' | 'allowed_warning' | 'rejected' | null, account: { emailMasked: string | null, plan: string | null, apiProvider: string | null } | null }`；
     - `record(info)` **不再因为缺 `utilization` 丢弃事件**：
       - 保留无 `utilization` 的 `allowed` / `allowed_warning` / `rejected`（命中 `claudeUsageLimit()` 时记为 `status: 'rejected'`，绝不硬填 `100`）；
       - 若收到无法识别结构的事件，打印脱敏诊断日志（仅字段键名与枚举状态，严禁打印原始对象或任何敏感值）。
     - 新增 `recordRunOutcome({ sawRateLimitEvent, account })`：在 `ownLogin` 对话完成且获取到 `sdkQuery.accountInfo()`（顺带获取，不启新进程）时更新 `lastRunAt` 与脱敏账号/套餐，从而把“从没用过”与“用过但走 API Key/无事件”彻底分开。
   - `LocalSlotAdapter`：
     - `probeNode()` 并行执行 `detectLocalClaudeForOwnLogin()`（复用现有检测器，**不新建第二套检测**，零凭证、零子进程），缓存本机 CLI 安装状态；
     - `observedRuntimes()` 与 `probeNode()` 统一根据 `(installed, snapshot, now)` 产出 `claude-local` 的 6 种状态，且在 shared model 上显式标注观测模式（如 `observationMode?: 'active' | 'passive'`，默认 `'active'`）；
     - 修复 `quotaStatus(windows, now)`：**只看未过期窗口**；全部过期时降级为 `quota-unknown`（不再永久标红 `exhausted`）。
   - `ComputeSlotService`：
     - 修复 `getBoard()` 在 `local.probedAt === null` 时仅因存在历史 `claude-local` 快照就跳过初次探测提示的问题。

2. **前端同机归并 + 一套渲染实现（消除重复打架）**：
   - `quota-view.ts`：
     - 将 `'claude-local'` 纳入 `RUNTIME_ORDER`（与 `'claude-code'` 同一规范位 `'claude-subscription'`）；
     - 提取唯一真源 `resolveThisMachineRuntimes(board, now)`，统一服务 `quotaStatusSummary`、`localHostRow`、`popoverSections`、`runtimeQuotaLine` 四处入口；
     - 实现第 3.2 节的 5 条优先级归并规则；
     - 空态（状态 2）、无比例态（状态 3）、全过期态（状态 6）不占底栏分段，只在弹窗与完整看板显示；状态 5（`rejected` 未过期）作为高优先级红段进入底栏；
     - `formatResetParts` / `formatReset` 支持按 `observationMode === 'passive'` 区分文案：`已过重置点 · 下次对话更新`（而非 `已过重置点 · 待刷新`）。
   - `QuotaStatusItem.tsx`：
     - **删除 `<ClaudeSubscriptionCard>`**，统一由 `<RuntimeCard>` 渲染所有运行时卡片（含空态说明行、被动来源说明、无比例 `rejected` 展示 `已达上限`）；
     - 弹窗底部按量文案微调为 `内置 Claude（Studio Key）走按量 API（deepseek）· 按量 Token 统计 ↗`，与上方 `本机 Claude` 清晰区分。
   - `ComputeSlotsSettings.tsx` & `managed-runtime-options.tsx`：
     - 完整看板「本机」节点下清晰区分 `本机 Claude（我的登录）` 与 `内置 Claude（Studio Key）`；
     - `managed-runtime-options.tsx` 非 compact 菜单也为「本机 Claude（我的登录）」展示统一归并后的额度行。

#### P1（可选后续，绝不绑进 P0）

- 仅当 P0 上线并收集真实使用反馈后，如果用户仍然强烈希望“一次对话都没发、只点刷新就能看到本机 Claude 精确百分比”：
  1. 先用独立脚本在本机真实登录态验证 `query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()`：测量耗时、确认是否弹 macOS 钥匙串框、确认 idle prompt 能否拿回 `rate_limits`、测试 429 和旧版 CLI 行为；
  2. 实验全部过关后，起草 ADR 修订（修订 ADR 0050「本机 Claude 额度」段），明确“仅手动点击刷新触发、硬超时 8 秒、限频冷却（如 3 分钟）、失败静默回退 P0 被动快照、永不阻断 Codex/agy”；
  3. 否则彻底放弃主动探针，维持 P0 + 本机 CodexHost 互补。

### 5.2 需要改动的文件清单（仅针对 P0；实施前需用户确认原型）

| 文件 | 改动职责 |
| --- | --- |
| [src/shared/compute-slots.ts](../../../src/shared/compute-slots.ts) | `ComputeSlotRuntime` 新增可选 `observationMode?: 'active' | 'passive'`；`ComputeSlotQuotaWindow` 可选增加 `limitState?: 'normal' | 'warning' | 'rejected'`（或复用现有字段扩展，保持向后兼容） |
| [src/main/compute-slots/local-claude-quota-store.ts](../../../src/main/compute-slots/local-claude-quota-store.ts) | 放宽 `sampleSchema` 接受无 `utilization` 事件和 `rejected`；持久化 `lastRunAt` / `lastEventStatus` / 脱敏 `account`；兼容旧 JSON；增加脱敏诊断日志 |
| [src/main/compute-slots/local-claude-quota-store.test.ts](../../../src/main/compute-slots/local-claude-quota-store.test.ts) | 覆盖 6 态解析、旧快照兼容、无 `utilization` 的 `allowed`/`rejected` 保留、敏感字段剥离 |
| [src/main/agent-core/backends/local-claude-code-backend.ts](../../../src/main/agent-core/backends/local-claude-code-backend.ts) | `ownLogin` 真实对话时顺带读取 `sdkQuery.accountInfo()`（仅脱敏元数据）并在本轮结束回调 `onRunObserved` |
| [src/main/agent-core/backends/types.ts](../../../src/main/agent-core/backends/types.ts) & [backend-factory.ts](../../../src/main/agent-core/backends/backend-factory.ts) & [src/main/agent/agent-bridge.ts](../../../src/main/agent/agent-bridge.ts) & [src/main/runtime/agent-runtime.ts](../../../src/main/runtime/agent-runtime.ts) | 透传 `onLocalClaudeObserved`（或复用现有 `onLocalClaudeRateLimit` 扩展回调，保持最小契约） |
| [src/main/compute-slots/local-slot-adapter.ts](../../../src/main/compute-slots/local-slot-adapter.ts) & [local-slot-adapter.test.ts](../../../src/main/compute-slots/local-slot-adapter.test.ts) | 复用 `detectLocalClaudeForOwnLogin()` 探测安装态；按 6 态构造 `claude-local`；修复 `quotaStatus()` 过期窗口不再标 `exhausted` |
| [src/main/compute-slots/compute-slot-service.ts](../../../src/main/compute-slots/compute-slot-service.ts) | 修复 `probedAt === null` 时不因历史 `observedRuntimes` 掩盖未探测态 |
| [src/renderer/src/features/runtime-quota/quota-view.ts](../../../src/renderer/src/features/runtime-quota/quota-view.ts) & [quota-view.test.ts](../../../src/renderer/src/features/runtime-quota/quota-view.test.ts) | 统一 `resolveThisMachineRuntimes()` 同机去重与择优；修复 `RUNTIME_ORDER`；区分主动/被动过期文案；统一 `runtimeQuotaLine` |
| [src/renderer/src/features/runtime-quota/QuotaStatusItem.tsx](../../../src/renderer/src/features/runtime-quota/QuotaStatusItem.tsx) & [QuotaStatusItem.test.tsx](../../../src/renderer/src/features/runtime-quota/QuotaStatusItem.test.tsx) | 删除 `<ClaudeSubscriptionCard>`，统一 `<RuntimeCard>` 渲染 6 态与来源标注；微调底部按量说明 |
| [src/renderer/src/components/settings/compute-slots/ComputeSlotsSettings.tsx](../../../src/renderer/src/components/settings/compute-slots/ComputeSlotsSettings.tsx) & [compute-slots-view.ts](../../../src/renderer/src/components/settings/compute-slots/compute-slots-view.ts) | 完整看板区分「本机 Claude（我的登录）」与「内置 Claude（Studio Key）」，同步被动过期文案与 `boardSummary` 不把过期窗口计入 `tight` |
| [src/renderer/src/features/agent-composer/managed-runtime-options.tsx](../../../src/renderer/src/features/agent-composer/managed-runtime-options.tsx) | 非 compact 运行环境选择器也为「本机 Claude（我的登录）」显示合并后的额度行 |
| [src/renderer/src/features/runtime-quota/runtime-quota.css](../../../src/renderer/src/features/runtime-quota/runtime-quota.css) | 补充空态/被动提示微弱样式（若有需要，复用现有 `.rq-card`、`.rq-muted`） |

> 注：如果仅做 P0，**不需要**改 `NO_SYSTEM_KEYCHAIN`，也**不需要**引入新的架构例外；仅需在完成后同步更新 [ADR 0050](../../decisions/0050-two-claude-lanes-and-local-agent-credentials.md) 末尾「本机 Claude 额度」中“首次收到数据前隐藏该卡”那半句描述，保持文档与事实源一致。

### 5.3 用户可执行的端到端验收步骤（实施后真人验收标准）

1. **未安装态**：在临时隔离环境（或无 `claude` CLI 的路径配置）启动 Studio，点开底栏额度弹窗，确认**不出现**本机 Claude 卡片；打开「设置 → 运行时额度」，确认「本机 Claude」折叠在「未安装的 Agent」下。
2. **已安装未用过（当前机器开箱即测）**：在已安装 Claude Desktop（含 `claude-code/2.1.353`）且无 `local-claude-quota.json` 的环境中启动 Studio：
   - 确认底栏**不**多出灰色占位段；
   - 点击底栏额度，确认弹窗「本机」下出现紧凑的 `本机 Claude` 卡，徽章 `暂无数据`，文字诚实说明“不读本机凭证；在 Studio 用「本机 Claude」对话后自动记录订阅额度”，且与底部「内置 Claude（Studio Key）走按量 API」不混淆；
   - 点击「刷新」，确认不会触发任何钥匙串弹窗或网络报错。
3. **真实对话触发更新（覆盖有比例 / 无比例）**：在 Studio 新建会话并切换为「本机 Claude（我的登录）」，发送一条简单消息等待回复完成：
   - 立即打开底栏额度弹窗，确认卡片**不再停留在「暂无数据」**；
   - 若服务端下发了 `utilization`：底栏与弹窗同步展示真实百分比与重置倒计时，重启 Studio 后数据仍在；
   - 若服务端下发无 `utilization` 的 `allowed`：卡片切为 `正常` 并如实显示“服务端未返回用量比例”（而非假 0% 或继续要求“用一次”）；
   - 若本机 CLI 实际配了第三方 API Key：卡片切为 `无订阅数据` 并提示原因。
4. **被拒态与过期态**：
   - 触发或注入一条无 `utilization` 的 `rejected` 事件（`resetsAt` 在未来）：底栏红段报警，弹窗显示红徽章 `已达上限` 与倒计时，**不伪造 `已用 100%`**；
   - 当 `resetsAt` 过去后重开弹窗：红徽章自动消失变为灰徽章 `已过重置点`，进度条行写 `已过重置点 · 下次对话更新`（不再写“待刷新”），底栏不再常驻红色或 `待刷`。
5. **同机 CodexHost 共存去重**：在本机接入回环 CodexHost 且其返回了 Claude 订阅窗口：
   - 确认底栏最多只有 **1 个** `Claude` 分段，弹窗主区最多只有 **1 张** `本机 Claude` 卡（不会再同时出现「本机 Claude」与「Claude 订阅」两张卡）；
   - 确认「经本机 CodexHost」下 `Claude Code` 折叠在同机重复项中；
   - 停止本机 CodexHost 后刷新，若 `local` 有未过期记录则平滑保留，不报错崩溃。
6. **隔离与安全门禁**：`pnpm verify`（含 `verify:credential-boundary`）全绿；全程未读取系统钥匙串、未修改内置 Claude API Key 隔离行为。

### 5.4 硬质疑与残余风险（不要乐观）

1. **最大产品落差风险：P0 仍然无法让用户在“发第一条对话之前”看到精确百分比。**
   - 即使做了 P0，从没在 Studio 用过本机 Claude 的用户看到的仍是「暂无数据」空态卡；甚至对话后如果 Anthropic 常规 `allowed` 不发 `utilization`，用户看到的依然是「正常 · 比例未返回」而不是 `已用 12%`！
   - **判断**：这是 Anthropic SDK 未提供稳定主动查额度 API + Studio `NO_SYSTEM_KEYCHAIN` 边界共同决定的客观天花板。产品必须诚实面对这个限制，不能靠编造数字或偷偷读钥匙串掩盖。
2. **Anthropic `rate_limit_event` 载荷实测缺口**：
   - 本次只读评估没有用真实订阅账号发对话抓包，因此**尚未实证**当前 Claude Desktop CLI `2.1.353` 在常规 `allowed` 轮次中到底是一定不带 `utilization`、还是偶发带、还是连 `rate_limit_event` 本身都不发（仅在 `allowed_warning` / `rejected` 时才发）。
   - **缓解**：P0 里加的脱敏诊断日志会在首轮真人测试时立刻给出真相；即便 CLI 常规轮次根本不发 `rate_limit_event`，我们的状态 3b（`lastRunAt` + `无订阅数据/未收到限额事件`）也能兜底，不会让用户卡死在“未用过”。
3. **`detectLocalClaudeForOwnLogin()` 在 `probeNode()` 中的延迟风险**：
   - 当已知路径都不存在时，`detectLocalClaudeForOwnLogin()` 会调用 `/bin/zsh -lc 'command -v claude'`（最长 5 秒超时，[claude-code-detector.ts:37-53](../../../src/main/agent/claude-code-detector.ts#L37-L53)），用户如果 `.zshrc` 很慢可能拖慢本机刷新。
   - **缓解**：在 `LocalSlotAdapter` 里并行执行，并优先走快路径（已知路径 + Claude Desktop `.verified` 目录纯 `stat`，均 <10ms），将 shell lookup 放到最后且做进程内缓存 + 响应 `options.signal` 中止。
4. **`sdkQuery.accountInfo()` 的时序与兼容风险**：
   - 需确认在真实对话调用 `sdkQuery.accountInfo()` 不会阻塞首 token 流式输出，也不能因为旧版 CLI 未返回 `account` 而中断对话（必须 `.catch(() => null)` 异步旁路）。
5. **双通道同时存在但实际登录了不同 Claude 账号的边缘情况**：
   - 极少数用户可能用不同环境变量/配置让本机 CodexHost 与本机 `claude` CLI 登了不同账号，按同机合并会隐藏其中一个（仍可在 `duplicates` 折叠区和完整看板中看到）。这是“绝大多数用户同机同一订阅不重复”与“极少数同机双订阅”之间的取舍，且完整看板保留独立节点作为逃生口。
6. **关于是否值得上 P1（实验性 `get_usage`）的冷思考**：
   - 即使今天实测 `2.1.353` 的 `get_usage` 能跑通，Anthropic 已经把方法名写成了 `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`，意味着后续任何一次 SDK/CLI 更新都可能静默失效，维护成本高；并且每次点刷新额外拉起一个 Claude CLI 子进程扫描本地 transcripts 既重又可能触发系统钥匙串弹窗。因此**强烈建议先把 P0 交付验收，再看真实用户是否真的需要冒 P1 的维护和体验风险**。
