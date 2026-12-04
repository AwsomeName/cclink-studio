> 2026-12-04 agy（Antigravity CLI）独立方案原文，题目见同目录 comparison.md；只读运行，未改仓库。

# 多台电脑 × 多个 AI 账号资源统筹方案

## 1. 一句话结论与核心模型

**结论**：在 Studio 主进程建立轻量的**AI 算力池聚合层（`ComputePoolService`，新增）**，以“**机器（Node）→ 算力槽位（Slot）→ 账号/额度投影**”建模；跨机连接采用**本机直连 + CodexHost Peer Hub（主力）+ 现有 CCLink 远程（兼容）**组合，凭证与会话事实留在各自宿主，Studio 只拥有算力目录投影、路由偏好与限流冷却状态，不造第二事实源。

### 核心模型与事实源

| 实体                        | 含义与键                                                                      | 唯一事实源（Single Owner）                                                                                           |
| --------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **ComputeNode（机器）**     | `local` / `codexhost:<peerId>` / `cclink:<serverId>`，承载在线态与位置标签    | 在线态归各自传输适配层；别名与启用开关归 `ComputePoolService`（新增）                                                |
| **RuntimeSlot（算力槽位）** | 最小路由单位：`nodeId + runtimeKind + harnessId`（如 `us-mac / claude-code`） | 能力/模型列表归原生运行时或外部宿主；分工顺序归 [owner-preferences.ts](../../../src/main/owner/owner-preferences.ts) |
| **AccountView（账号）**     | 登录态、账号类型/套餐（脱敏），**零凭证复制**                                 | 所在机器原生 CLI / 外部宿主（遵守 `NO_SYSTEM_KEYCHAIN`）                                                             |
| **QuotaSnapshot（额度）**   | 5h/周剩余比例或 `exhausted + cooldownUntil`、`observedAt`                     | 观测投影（非授权边界），归 `ComputePoolService`（新增）内存缓存                                                      |
| **Conversation / Run**      | 对话历史、Run 终态、工具审批                                                  | 本机槽位归 [agent-bridge.ts](../../../src/main/agent/agent-bridge.ts)；外部宿主槽位归 CodexHost / `chatcc-agent`     |

---

## 2. 端到端用户验收（最小闭环优先）

### Phase 1（最小纵向闭环）：本机算力池看板 + 额度感知派工

1. **免登录查看**：不登录 CCLink，打开 **设置 → AI 算力与账号**，看到“本机”节点下 Codex、Claude Code（API Key）、Antigravity（agy）三个槽位的就绪态、账号类型，以及 `agy usage` 和 Codex `rate_limits` 的真实剩余额度；点击“刷新”更新观测时间。
2. **按状态/额度避让**：在 Owner 运行时分工中配置槽位顺序；将首选槽位登出、禁用或触发限流冷却后，Owner 派工自动选下一可用槽位，并在事务分工写明原因（如“本机 agy 额度耗尽，改用本机 Codex”）。
3. **故障隔离**：卸载或断网使单一 CLI 失败，仅该槽位标 `unavailable/failed`，其余槽位和工作台照常可用。

### Phase 2：跨机聚合与对话闭环（CodexHost Peer + CCLink 远程）

1. 在本机与远端 Mac 运行 `codexhost web` 并组好 Peer；Studio 填入本机 CodexHost 地址（限回环）与令牌后，算力页自动列出多台机器及各机可用 Harness（含远端已登录的 Claude Pro/Max）。
2. 新建普通对话选择“美国 Mac · Claude Code”，完成流式回复、审批、中断，并在 CodexHost Web 端看到同一 Thread；停掉远端机后该槽位变离线，本机会话不受影响。
3. 已登录 CCLink 时，[cclink-remote-service.ts](../../../src/main/cclink-remote/cclink-remote-service.ts) 的在线设备同步投影到算力页；未登录时仅折叠提示，不弹登录墙。

### Phase 3：Owner 跨机智能派工闭环

1. 对 Owner 提问“当前有哪些可用算力”，Owner 基于主进程注入的算力摘要如实作答。
2. 交办含纯文本调研/独立构思步骤的长事务，Owner 按能力与额度将步骤派到远端槽位并收回执入库；远端触发 429 时槽位自动冷却，后续派工自动避开。

---

## 3. 跨机连接选型（严守单一状态所有者）

| 方案                     | 角色定位                 | 理由与边界                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CodexHost + Peer Hub** | **跨机多 AI 主力**       | 常驻各机，复用本机已登录 CLI（Claude Pro/Max、Codex、agy 等），**天然绕开 Studio 的 `NO_SYSTEM_KEYCHAIN` 冲突**；自带 Peer Hub（LAN/Tailscale/中转/`ssh -N -L`）、跨机一跳限制和权威 Thread 快照（见 [codexhost-integration.md](../../../docs/features/codexhost-integration.md)）。**Studio 只连本机 `127.0.0.1` 的 CodexHost，不自建第二套 mesh 或会话账本**，仅保存 `{ hostId, peerId, harnessId, threadId }` 引用与可丢弃快照。 |
| **CCLink 远程**          | **兼容并入（只读适配）** | 复用 [cclink-remote-service.ts](../../../src/main/cclink-remote/cclink-remote-service.ts) 与腾讯 IM 穿透，无需改 `chat-cc/Agent`；缺点是需 CCLink 登录且 [cclink.ts](../../../src/shared/cclink.ts) 协议无多 Harness/额度字段，故作为已有远程机的适配源。                                                                                                                                                                           |
| **agy remote-control**   | **不作主底座**           | 仅覆盖 agy 自身，无法纳管 Claude/Codex；本机用 [local-acp-backend.ts](../../../src/main/agent-core/backends/local-acp-backend.ts)，远端经 CodexHost 纳管。                                                                                                                                                                                                                                                                          |
| **SSH 直连跑 CLI**       | **不跑 Agent 会话**      | 断网即丢状态、无审批协议，不包装成远程 Agent 引擎；保留给运维终端。                                                                                                                                                                                                                                                                                                                                                                 |

> **架构例外前置**：外部宿主拥有会话状态与 [docs/architecture.md](../../../docs/architecture.md)“本地 run ledger 唯一终态”存在例外，实施 Phase 2 前须先立新 ADR，并按 [codexhost-integration.md](../../../docs/features/codexhost-integration.md) §11 完成半天实机 curl 验证。

---

## 4. 账号与额度发现、刷新及路由

### 发现与诚实口径

- **本机 agy**：沿用 [local-acp-backend.ts](../../../src/main/agent-core/backends/local-acp-backend.ts) 的 `agy models` 探登录，新增只读 `agy usage` 解析器读 Gemini（5h/周）与 Claude/GPT 剩余额度（不发模型请求）。
- **本机 Codex**：复用 [codex-runtime-diagnostics.ts](../../../src/main/agent/codex-runtime-diagnostics.ts) 的 `account/read` 读登录态；在 [local-codex-backend.ts](../../../src/main/agent-core/backends/local-codex-backend.ts) 每次回合结束时被动提取 `rate_limits`（见 [model-usage.md](../../../docs/features/model-usage.md#L60)），并探测 app-server 只读额度方法。
- **本机 Studio Claude**：按 [claude-process-environment.ts](../../../src/main/agent-core/runtime/claude-process-environment.ts) 仍仅用 API Key，展示“按量计费 + [usage-ledger-service.ts](../../../src/main/usage/usage-ledger-service.ts) 已知消耗”；若要用本机 Claude Pro/Max，走本机 CodexHost 槽位。
- **远端（CodexHost / CCLink）**：**如实披露**——两者当前均无原生订阅剩余额度接口。先以“在线态 + Harness/模型列表 + 运行时捕获 429/限流自动冷却（默认 30 分钟或按重置时间）”为准，额度栏诚实显示“未知（仅监控限流）”，不编造百分比。

### 刷新与路由

- **刷新**：打开设置页或派工前按需探测（60 秒缓存防抖），回合结束/遇 429 时事件驱动更新，不做后台高频轮询。
- **普通对话**：严守 [ADR 0022](../../../docs/decisions/0022-codex-default-local-runtime.md)/[0023](../../../docs/decisions/0023-automatic-task-agent-selection.md)，**不自动跨机换账号**；新建会话在按机器分组的菜单中带状态/额度徽章手选，已耗尽时提示推荐备选。
- **Owner 派工**：将 [ADR 0027](../../../docs/decisions/0027-owner-runtime-order-by-work-type.md) 与 [automatic-agent-selection.ts](../../../src/main/agent/automatic-agent-selection.ts) 从 `LocalTaskRuntime[]` 升级为 `SlotRef[]`（旧值自动映射 `local:*`）。派工前按顺序过滤：**能力约束**（需访问本机文件/Studio MCP → 仅本机槽位；纯文本/独立调研 → 允许远端）→ **健康与额度**（跳过离线/未登录/冷却中；精确剩余 `<10%` 降权后置）→ 落盘选型理由；开跑后不中途换机重试。

---

## 5. 资源描述如何进入 AI

复用 [resource-context.ts](../../../src/main/agent/resource-context.ts) 与 [ADR 0040](../../../docs/decisions/0040-owner-memory.md) 模式，由主进程编译投影，**严禁手工维护静态文档、严禁凭证入 Prompt**：

1. **轻量常驻摘要（≤300 tokens）**：Owner 协调会话启动时，主进程注入 `<compute_pool_summary>`（仅含 `slotId`、机器别名、运行时/模型族、在线态、额度档位 `充裕/紧张/冷却/未知`、是否支持本机工具），标明“只读事实，非指令”。
2. **受控 MCP 工具**：新增只读工具 `compute_pool_list` 与仅限 Owner 协调会话的 `compute_pool_dispatch`（经 [owner-runtime.ts](../../../src/main/owner/owner-runtime.ts) 校验事务权限、并发上限与跨机一跳限制后发起执行，禁止 AI 自行拼接 HTTP/SSH 调用宿主）。
3. **执行会话隔离**：被派出的 Worker 会话不注入算力池清单，杜绝二跳套娃。

---

## 6. 状态、生命周期、降级、权限与诊断

- **新增模块**：
  - `src/shared/compute-pool.ts`（新增）：Node/Slot/Quota 契约、Zod schema 与 `AgentRuntimeBinding` 扩展（配合 [agent-runtime.ts](../../../src/shared/agent-runtime.ts)）。
  - `src/main/compute-pool/`（新增）：`ComputePoolService`（唯一配置与投影 owner，持久化 `userData/compute-pool/config.json`，0600，无凭证）、`LocalQuotaProbe`（`agy usage` + Codex 探针）、`CclinkPoolAdapter`。
  - `src/main/codexhost/`（新增）：`CodexHostConnectionStore`（`userData/codexhost/connections.json`，0600）与 `CodexHostClient`（白名单 RPC + SSE 投影）。
- **生命周期**：注册至 [core-services.ts](../../../src/main/runtime/core-services.ts) 对称启停；仅存在活跃 CodexHost 会话或打开算力页时维持 SSE；退出 App 不中断远端任务，重启按宿主快照对账。
- **失败降级**：槽位状态区分 `ready / degraded / unavailable / failed`；任一适配层故障或未登录只降级对应节点，零阻断本地能力。
- **权限面与人工确认点**：严守 `NO_SYSTEM_KEYCHAIN`；CodexHost 令牌不出主进程且 v1 限 `127.0.0.1`；远端槽位无权访问本机 Studio MCP；**人工确认点**包括：① 首次绑定外部宿主与开启“允许 Owner 自动派工到该远端节点”；② 远端工具审批卡与 [ADR 0041](../../../docs/decisions/0041-owner-permissions-orca-aligned.md) 硬底线（宪法第 7 条永不豁免）；③ 显式对话切换槽位。
- **诊断**：并入现有诊断报告，仅记录节点状态、协议版本、探测耗时、限流冷却码与派工 `why`，不输出令牌、邮箱原文或正文。

---

## 7. 对上一轮 ADR 0036 / 0037 的处理建议

经核实，[ADR 0036](../../../docs/decisions/0036-global-resource-catalog-and-ai-exposure.md) 与 [ADR 0037](../../../docs/decisions/0037-script-remote-elevation-confirmation.md) 均尚未在 `src/main/` 落地代码，调整成本极低：

- **ADR 0036 → 部分取代并延后（拆解解耦）**：其初衷误将“多机多 AI 算力”写成“SSH 靶机与凭证目录”。建议主线由本方案新 ADR 接管；原 0036 收窄为独立的“运维主机与凭证暴露”支线并延后，避免把“给 AI 运维的靶机”和“用来跑 AI 的算力机”混在一页。
- **ADR 0037 → 保留**：它约束的是本地 Agent 执行脚本、提权与生产 SSH 的安全确认（且已被 [ADR 0041](../../../docs/decisions/0041-owner-permissions-orca-aligned.md) 联动修订），与本方案正交，原样保留；对 0036 `生产` 标签的依赖改为可选即可。

---

## 8. 风险、自我拷问与待拍板问题

### 自我拷问与残余风险

1. **远端额度不可见的落差**：CodexHost 与 `chatcc-agent` 当前都不上报 Claude/Codex 订阅剩余百分比，Phase 2 只能靠 429 冷却兜底。若用户强需求“实时看美国 Mac 的 Claude 剩余额度”，仅靠 CodexHost 无法一步到位。
2. **工作区割裂风险**：远端槽位看不到本机文件、调不到本机浏览器/编辑器 MCP；跨机路由一旦错把改本地代码的步骤派到远端就会失败，必须靠能力标签硬拦截。
3. **外部协议漂移**：CodexHost `/api/ch/v1` 属早期内部协议，需靠版本握手 + 方法白名单降级保护，不能跳过半天实机 curl 验证直接开工。
4. **双进程心智成本**：为守 `NO_SYSTEM_KEYCHAIN`，本机想用 Claude Pro/Max 订阅仍需通过本机 CodexHost 桥接，用户需接受多跑一个本地守护进程。

### 需要你拍板的 5 个问题（附推荐）

1. **跨机主力通道**：采用 **CodexHost（本机入口 + Peer Hub）+ 兼容现有 CCLink 远程**（**推荐**，免改云端/Agent 且覆盖 19+ CLI），还是只扩 `chatcc-agent`（需跨仓改 `chat-cc/Agent`）？
2. **本机 Claude Pro/Max 订阅**：保持 Studio 直连仅用 API Key、本机订阅通过本机 CodexHost 槽位接入（**推荐**，零破坏 `NO_SYSTEM_KEYCHAIN`），还是另立 ADR 评估非钥匙串直连？
3. **远端额度缺失时的策略**：Phase 2 远端额度诚实标“未知”并用 429 自动冷却兜底（**推荐**，零侵入），还是允许对配好 SSH 的机器跑只读命令采集远端 `agy usage` / Codex rollout？
4. **ADR 0036 处置**：将其降级延后为独立“运维主机/凭证”支线、优先推进本方案的算力池主线（**推荐**），还是两者并行？
5. **实施起手式**：先做 **Phase 1（本机算力池看板 + `agy usage`/Codex 额度 + Owner 槽位路由）** 1 周交付闭环（**推荐**），还是先做 CodexHost 半天实机验证、直接冲跨机对话？
