# 算力位看板（第一版，只读）· 设计

> **现状（2026-12-14）：看板已实现，随 v0.2.56 发布，支持本机与 CodexHost。** CCLink 来源的适配器（`cclink-slot-adapter.ts`）没有实现。

> 2026-12-04。**agy（Antigravity CLI）设计，Claude 核对。** 用户要求由 agy 出方案，Claude 只写题目、核对事实、整理落盘，没有改动 agy 的设计取舍。题目与原始输出留在会话 scratchpad，没有入库。
>
> **版本说明**：这是第二版。第一版只按“远端经 SSH 探测”设计；之后用户明确，看板要**同时支持 CCLink（chatcc-agent）、CodexHost、原始 SSH（含 frp 穿透）三种跨机来源，地位平等**，agy 据此重写。第一版已被取代，不再保留。
>
> 依据：[跨机执行通道调研](../../research/codexhost-vs-chatcc-agent-2026-12-04.md)（含 CodexHost 本机实测）、[两份方案对比](../../research/global-resources-2026-12-04/comparison.md)。这里只有设计和效果图，没有实现，不授权开发。

效果图：[mockup.html](./mockup.html)，用 `?screen=normal|offline|nologin|unknown|add` 或页面顶部按钮切换 5 个状态。数据是虚构的。

## 用户决定（2026-12-04）

**全部拍板项都按推荐执行**，具体如下：

| 拍板项                         | 决定                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| 额度口径（agy 1）              | 统一显示“已用 X%”                                                                                            |
| CodexHost 跨机方式（agy 2）    | Studio 直连每台 Host，地址和 Web 令牌存在 0600 文件里                                                        |
| SSH/frp 登记范围（agy 3）      | 两种方式都支持：从 `~/.ssh/config` 选择，或手填 frps 地址、端口和用户名；不存密码，不允许手填 `ProxyCommand` |
| 未安装的 Harness（agy 4）      | 默认折叠                                                                                                     |
| 起点（agy 5）                  | 先做切片 1（看板骨架 + 本机 + CodexHost），同时实测一次本机 Codex 的 `account/rateLimits/read`               |
| 1970 窗口（Claude A）          | 只把重置时间显示为“未知”，已用百分比照常显示                                                                 |
| CodexHost 薄适配层（Claude B） | 由 CodexHost 会话在 `src/main/codexhost/` 里写，前提是先建好 `src/shared/compute-slots.ts`                   |

仍未定：**看板服务和界面由谁实现**（Claude C）。这一项没有推荐，需要另外指派。

## 模型修订（2026-12-06，用户确认，取代下文冲突条款）

这一轮由 Claude 提案、agy 评审（agy 只读评审，未改文件）、用户确认采用 agy 的修正版。下文“核心设计”和“agy 设计原文”里与本节冲突的地方，一律以本节为准。

### 算力位的定义

**算力位 = 一个接入节点上的一个 AI 运行时**，是“可以派活或观测的最小单位”。

| 层         | 含义                                                                                            | 身份                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 节点       | 一个接入来源：`本机（Studio 内置）`、`CodexHost · Mac A`、CCLink 设备、SSH 条目                 | `nodeId = source + hostId`，例如 `local:self`、`codexhost:<hostId>`                      |
| **算力位** | 节点上的一个 AI 运行时，例如 `Claude Code · Studio 内置`、`Claude Code · 经 CodexHost（Mac A）` | `slotId = nodeId + runtimeId`，与会话绑定 `{kind, hostId, runtimeId, threadId}` 一一对应 |
| 能力标签   | 挂在算力位上：见下表                                                                            | 不进身份                                                                                 |
| 账号观测   | 运行态观测值：已知 / 未知 / 未登录，认证类型，可选的账号名                                      | **不进身份**；切号、读不到账号都不影响算力位和已有绑定                                   |
| 额度池     | 计费层，多个算力位可以对应同一个池（N:1）                                                       | 只有已知账号才能确认同池；账号未知但重置时间完全相同时只提示“疑似共享”，**禁止加总余量** |

能力标签：

| 字段           | 取值                                                     | 说明                                                                                                                                                                   |
| -------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ownership`    | `studio_managed` / `external_host` / `observe_only`      | 会话和 Turn 终态归谁。`external_host` 的终态只读宿主，Studio 不推测                                                                                                    |
| `studioTools`  | `full` / `text_only` / `none`                            | 能否用 Studio 的浏览器、编辑器、事务等 MCP 工具。agy 按 ADR 0030 为 `text_only`；CodexHost v1 为 `none`                                                                |
| `authBoundary` | `studio_api_key` / `local_chatgpt_file` / `host_managed` | 凭证属于谁。Studio 内置 Claude 固定 `studio_api_key`（ADR 0007），本机 Codex 固定 `local_chatgpt_file`（ADR 0022），宿主里的运行时为 `host_managed`，Studio 不碰其凭证 |
| `dispatchable` | 布尔                                                     | 能否接活。SSH 节点目前只观测，为 `false`                                                                                                                               |

### 不做的事

- **不以机器为顶层实体，不做机器指纹自动去重。** 同一台电脑被多个来源看到时，仍然并排显示多张节点卡片。机器名只作展示信息；连回环地址的 CodexHost 可以带“本机”徽章。以后要按物理机分组，以用户手动标记为准。
- **账号不进算力位身份。**
- **通道不隐藏。** 它决定会话归属、审批主体、Studio 工具可用性和凭证边界，必须用能力标签显示给用户。

### 内置 Claude 与 CodexHost Claude 的显示

- `Claude Code · Studio 内置`：Studio 直用，可用 Studio 工具；只用 Studio API Key，与本机订阅隔离。
- `Claude Code · 经 CodexHost（Mac A）`：由宿主执行，v1 无 Studio 工具；用宿主自己的账号或订阅，Studio 不碰凭证。

本机 Codex 与 CodexHost 里的 Codex 用同一套写法区分。

### 界面名称（2026-12-06）

- 整个看板、设置分区和状态栏入口叫 **运行时额度**（`505e061a` 起）。
- 看板里的每一项（一台电脑上的一个 AI）叫 **算力位**；Bot 设置的“运行时分工”和交办详情排序、指定的都是算力位。
- 看板说明写明“每台电脑上的每个 AI 是一个算力位”，Bot 设置指向“设置 → 运行时额度”查看各算力位的额度。代码里的 `compute-slots` 命名不改。
- 2026-12-08 用户选定方案 B：配对入口移到“设置 → 资源管理 → 远程设备与主机”（上方「CodexHost 主机」，下方「CCLink 账号与设备」）；新增远程主机统一从这里进入；运行时额度页不再有添加按钮，改为“管理远程主机 ↗”和空状态跳转，保留本机 CodexHost 一键接入及已有节点的更新连接、移除。见 [远程主机配对入口](../remote-host-entry-2026-12-08/README.md)。

### 对后续切片的影响

- 切片 1（只读看板）不需要 ADR，只把 `src/shared/compute-slots.ts` 按“节点 → 算力位 + 能力标签 + 账号观测 + 额度窗口”定义。
- Agent 面板直接选择 CodexHost 算力位，需要先通过“外部宿主拥有的会话”ADR（见 `docs/features/codexhost-integration.md` 第 4 节）。
- Bot 按算力位排序和显式指定，见 [ADR 0043](../../decisions/0043-bot-compute-slot-order.md)（accepted，排序、固定与按交办指定已实现），修订 ADR 0027；ADR 0023 的其余自主任务不受影响。

## 核心设计（摘要）

- **位置**：设置 → AI 与服务 → 算力位。
- **中立模型**：节点来源分为 `local`、`cclink`、`codexhost`、`ssh` 四种，每种来源一个适配器。节点下依次挂运行时、账号、额度窗口。宿主专有字段不进入看板模型。
- **额度口径**：统一显示“已用 X%”。缺失的值显示“未知”，不补 0。重置时间为 1970 的一律当作“重置时间未知”。
- **区分谁能用**：每个运行时标注“Studio 直用”或“仅经宿主/远端”。本机 Claude Code 固定写明“只用 Studio API Key，与本机订阅隔离”。（2026-12-06 起每个运行时就是一个算力位，用能力标签表达，见上方“模型修订”。）
- **同机多来源**：同一台电脑被多个来源看到时，并排显示多张卡片，不合并。
- **添加机器**：一个“添加机器”入口，弹窗里有三个地位相同的标签页：
  - CCLink：随登录自动出现，标签页里只放引导；
  - CodexHost：填地址和 Web 令牌，令牌存在 0600 文件里，不离开主进程；
  - SSH/frp：从 `~/.ssh/config` 选择，或手填 frps 地址、端口和用户名；不存密码，不允许手填 `ProxyCommand`。
- **刷新**：只按需刷新，启动时不对外连接。
- **交付顺序**：
  - 切片 1：本机 + CodexHost，单机就能验收；
  - 切片 2：CCLink；
  - 切片 3：SSH/frp；
  - 切片 4：联动入口与跨机验收。

## Claude 核对意见

### 核对属实

- **CodexHost 代码**：`src/main/codexhost/` 已有四个文件：`codexhost-origin.ts`、`codexhost-connection-store.ts`、`codexhost-client.ts`、`codexhost-probe.ts`。
  - client 只允许 5 个只读 RPC 加 `manifest` 调用，`plugins/list` 会过滤掉 `kind: "usage"` 的条目；
  - origin 规定公网地址必须用 https，并会去掉地址里的 `?token=`；
  - connection store 最多保存 32 台主机；
  - agy 指出的三个缺口（外部取消信号、`rename`、`updateToken`）在核对时确实存在。CodexHost 会话随后已补上：取消返回新的错误码 `cancelled`，`probeCodexHost` 取消后立即停止，返回的摘要里不含令牌。
- **CCLink 代码**：
  - `listServers()` 第一步就调用 `auth.ensureIdentity()`（`cclink-remote-service.ts:308`），所以 agy 提的“未登录先短路”是必要的；
  - `isConfigured()` 和 `getUser()` 存在；
  - `runtime_probe.checked_at` 存在；
  - `CclinkServer.status` 的取值是 `online`、`offline`、`connecting`。
- **ssh 参数**：已按第一版核对意见补上 `-o IgnoreUnknown=UseKeychain -o UseKeychain=no`。

### 需要修正或注意的地方

| #   | agy 原文                                                        | 核对结果                                                                                                                                                                                                                                                                                                                                                          |
| --- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 方案 B 下 `chc_` 令牌“**无法获取** `accounts/list` 额度明细”    | **属于推测。** 实测只确认 `read` 权限能调 `host/info`、`harness/list`，`delegate/start` 被拒；没有用 `chc_` 令牌试过 `accounts/list`。推荐 A 的结论可以成立，但这条理由应改成“未验证”。                                                                                                                                                                           |
| 2   | CCLink 在线判断用 `realtimeStatus.state`                        | 仓库里 `realtimeStatus` 是一个 IPC 事件名（`cclink-remote-ipc.ts:146`），不是 `CclinkServer` 的字段。实现时要以实际状态对象为准。                                                                                                                                                                                                                                 |
| 3   | 窗口重置时间为 1970 时只把 `resetsAt` 置空，`usedPercent` 保留  | 约束原文是“没用过的窗口当成未知处理”。agy 理解为“重置时间未知、已用值照常显示”（例如 agy 的 Claude & GPT 窗口会显示“已用 0%”）。这两种读法都说得通，需要定下来，见拍板项 A。                                                                                                                                                                                      |
| 4   | `ComputeSlotErrorCode` 和运行时状态枚举                         | 与 CodexHost 适配器的实际输出（`codexhost-probe.ts`）不完全对应：适配器错误码里的 `remote-error`、`protocol` 在看板枚举里没有对应项；运行时状态 `error` 要映射成 `probe-failed`；适配器的 `accounts` 按 `harnessId` 放在顶层，看板把账号挂在运行时下面，需要规定“有账号但没有对应运行时行”时怎么处理；窗口没有 `windowId`，需要由适配器生成。对齐结果见下面一节。 |
| 5   | 薄适配层 `codexhost-slot-adapter.ts` 放在 `src/main/codexhost/` | 这个目录归 CodexHost 会话所有。薄适配层由谁写、放在哪个目录，需要两边约定；否则看板服务直接依赖 `CodexHostProbeSnapshot`，又会让宿主字段渗进看板。                                                                                                                                                                                                                |
| 6   | Codex 账号额度经 CodexHost 获取                                 | CodexHost 会话说明：Codex 自己的账号和额度要走 `codexhost/account/list`，这个方法还没接入，所以切片 1 里 CodexHost 节点下的 Codex 额度会显示“未知”。本机 `local` 节点仍可以直接调用 Codex 的 `account/rateLimits/read`，但这个方法还没有真实调用过。                                                                                                              |
| 7   | 切片 1 估算 3–4 天                                              | 调研文档对同一闭环的估算是 4–5 天。两者差不多，以较保守的为准。                                                                                                                                                                                                                                                                                                   |

### 与 CodexHost 适配器的对齐（CodexHost 会话的建议，由写薄适配层的人落实）

| 适配器输出                                                                        | 看板对应                                                                                       |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 错误码 `unreachable`、`timeout`、`not-ready`、`auth`、`incompatible`、`cancelled` | `UNREACHABLE`、`TIMEOUT`、`NOT_READY`、`AUTH_FAILED`、`INCOMPATIBLE`、`CANCELLED`              |
| 错误码 `protocol`（响应不是 JSON、缺 result、体积过大）                           | `PROBE_PARSE_FAILED`                                                                           |
| 错误码 `remote-error`                                                             | `UNKNOWN`，保留原 message                                                                      |
| 节点能连上，但 `errors` 非空                                                      | `PARTIAL_FAILURE`                                                                              |
| 运行时状态 `error`                                                                | `probe-failed`                                                                                 |
| 某个 harnessId 有账号，但没有对应的运行时行                                       | 合成一行运行时：名称取 `harnessName`，状态记为未知；不能丢掉这份额度，也不能显示成 ready       |
| 窗口没有 id                                                                       | 生成稳定的 `${harnessId}:${scope ?? '-'}:${periodType}:${序号}`，序号按 CodexHost 返回的顺序计 |

### 效果图核对

- 新版效果图是 agy 在第一版基础上改出来的，HTML 原样落盘，Claude 没有改动。第一版里修过的两处显示问题（额度行折行、弹窗居中），agy 这次已经沿用。
- 在浏览器里逐个检查了 5 个状态：都能切换，没有报错；“添加机器”弹窗在第一屏居中显示；界面上没有派工按钮。
- 有一处不一致：离线状态里显示的错误码是 `CODEXHOST_NOT_RUNNING`，但 agy 自己定义的 `ComputeSlotErrorCode` 里没有这一项。按中立模型，应显示 `UNREACHABLE`，再用说明文字补充“CodexHost 未运行”。

### Claude 做的格式调整

- agy 原文里的链接是 `file:///` 绝对路径，已改成仓库相对路径；
- 标题统一降了一级，放到“agy 设计原文”下面；
- 正文文字没有改动。

### 需要用户拍板（在 agy 的 5 项之外补充）

- **A. 1970 窗口怎么显示**：只把重置时间显示为“未知”，已用百分比照常显示（agy 的读法）；还是整个窗口都显示“未知”（更保守）？推荐 agy 的读法，CodexHost 会话的意见相同：没开始计时的窗口返回“已用 0%”加 1970，这个 0% 是真实值，把整个窗口标成未知会把它也藏掉。
- **B. 谁写 CodexHost 的看板适配层**：推荐由 CodexHost 会话在 `src/main/codexhost/` 里写，CodexHost 会话自己也这样推荐。适配层只做字段映射，但映射规则和 CodexHost 的协议细节绑在一起。前提是实现看板的人先建好 `src/shared/compute-slots.ts`。
- **C. 看板服务和界面由谁实现**：本会话只做设计，需要你另外指派。

---

## agy 设计原文

## 算力位看板（第一版，只读）设计文档（多来源修订版）

> **一句话结论**：在 **Studio 设置 → AI 与服务 → 算力位** 新增全局只读看板，用**宿主中立模型 + 每来源一个适配器**同时接入本机（`local`）与三种地位平等的跨机来源——**CCLink 远程（`cclink`）**、**CodexHost（`codexhost`）**、**原始 SSH / frp（`ssh`）**；按需刷新、不轮询、不派会话、不碰会话所有权（无需 ADR）、不改 `chat-cc/Agent` 与 `chat-cc/deploy`。数据层与界面**统一采用「已用 %」（`usedPercent`）口径**，缺失一律显示「未知」不补 0，并显式区分 **「Studio 本机直用」** 与 **「仅经宿主/远端可用」**。
>
> **当前进度事实**（2026-12-04）：
>
> - **用户功能进度**：0（用户尚不能在 Studio 中看到算力位看板或查看任何来源的算力/额度）。
> - **工程准备度**：[src/main/codexhost/](../../../src/main/codexhost/codexhost-probe.ts) 已存在只读底座（`codexhost-origin.ts`、`codexhost-connection-store.ts`、`codexhost-client.ts`、`codexhost-probe.ts`），单机实测通过；[cclink-remote-service.ts](../../../src/main/cclink-remote/cclink-remote-service.ts) 已有配对设备与能力探测基础；看板契约、看板服务、SSH/frp 探测与渲染 UI 尚未实现。

---

### 1. 放在哪：主入口与联动定位

#### 1.1 主入口：**Studio 设置 → AI 与服务 → 算力位**

核对 [StudioSettingsPanel.tsx](../../../src/renderer/src/components/settings/StudioSettingsPanel.tsx)、[SettingsPage.tsx](../../../src/renderer/src/components/settings/SettingsPage.tsx) 与 [app-page-store.ts](../../../src/renderer/src/stores/app-page-store.ts)：

| 候选位置                                                                                               | 评估                                                                                                                                                                                                                                                                                                                                    | 结论               |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| **Studio 设置 → AI 与服务 → 算力位**（新增 `compute-slots`，位于「API Key 与连接」与「模型用量」之间） | 1. 作用域为跨项目全局资产，占据完整主区域，适合展示多来源 × 多机 × 多窗口额度。<br>2. 与「API Key 与连接」「模型用量」组成「配凭证 → 看实时算力位 → 看历史用量」链路，避免与「资源管理 → 远程设备」（CCLink 专属入口）混淆。<br>3. 天然复用 `useAppPageStore.getState().openSettings('compute-slots')` 并接入 `SETTINGS_SEARCH_INDEX`。 | **选为主入口**     |
| 资源管理 → 远程设备                                                                                    | 目前绑定 `CclinkPanel`（CCLink 专属），把 CodexHost 与 SSH 塞进去会破坏「三种跨机来源地位平等」的心智。                                                                                                                                                                                                                                 | 仅保留双向只读跳转 |
| Activity Bar / Owner 内部                                                                              | 侧栏过窄；Owner 并非所有用户入口。                                                                                                                                                                                                                                                                                                      | 仅作只读跳转联动   |

---

### 2. 信息层级、统一口径与刷新交互

#### 2.1 额度与可用性两条核心口径（全链路强一致）

1. **额度口径统一为「已用 %」（`usedPercent`）**：
   - **决策**：数据层、IPC 与 UI 全部统一展示 **「已用 X%」**（不再混用上一版的「剩余 %」）。
   - **理由**：① 与 Codex `account/rateLimits/read`、CodexHost [codexhost-probe.ts](../../../src/main/codexhost/codexhost-probe.ts#L24-L32) 的 `usedPercent` 一致，零心智换算误差；② 进度条语义直觉明确（0% 绿 → `>= 90%` 琥珀色「紧张」→ `100%` 红「耗尽」）；③ 仅 `agy usage` 原始输出为剩余 %，由 `local` / `ssh` 适配器在解析边界一次性换算为 `usedPercent = 100 - remainingPercent`。
   - **缺失与占位值规则**：
     - `usedPercent === null` → 显示 **「未知」**，禁止补 `0%` 或 `100%`。
     - `resetsAt` 为 `1970-01-01T00:00:00Z`（epoch `<= 0`，CodexHost 实测与本机 `agy usage` 均出现）→ 适配器层统一归一化为 `resetsAt: null`；UI 展示 **「重置时间未知（未开始计时）」**，禁止渲染 1970 年。
2. **明确区分「Studio 本机直用」与「仅经宿主/远端可用」**：
   - 经核对 [claude-process-environment.ts](../../../src/main/agent-core/runtime/claude-process-environment.ts#L7-L36) 与 [claude-process-launch.ts](../../../src/main/agent-core/runtime/claude-process-launch.ts#L11-L45)，Studio 本机 Claude Code 仅使用设置里的 API Key，并在 macOS 通过 `sandbox-exec` + `security` shim 强制隔离本机 `~/.claude` 与钥匙串。
   - 但用户在同机或远端经 CodexHost、CCLink 或 SSH CLI 能使用各机器自己的 Claude 订阅。
   - 因此每个运行时行必须带中立作用域标签 `executionScope`：
     - **`Studio 直用`（`studio-direct`）**：本机 Codex、本机 `agy`、本机已配 API Key 的 Claude Code（后者附固定说明「仅用 Studio API Key，与本机 Claude 订阅隔离」）。
     - **`仅经宿主/远端`（`host-mediated`）**：CCLink 节点、CodexHost 节点（含本机 CodexHost 暴露的 Claude 订阅）、SSH/frp 节点下的所有运行时。v1 只看不派，防止用户误以为看板上看到的 Claude 订阅已能被 Studio 直接发起本地对话。
3. **同机多来源不合并**：
   - 同一台电脑同时配对了 CCLink、运行了 CodexHost、又登记了 SSH 时，v1 **并排显示为多个独立节点**，卡片头部显著标注来源徽章（`本机` / `CCLink` / `CodexHost` / `SSH`），不按主机名或 IP 自动合并，避免掩盖不同通道的在线态与能力差异。

#### 2.2 四级信息层级

| 层级                    | 承载内容                                                                                                                                                                                                                     | 交互与展示要点                                                                                                                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **L0 页头汇总与筛选条** | 节点总数（按在线/离线统计）、就绪运行时数、紧张/耗尽计数、来源筛选胶囊（`全部` / `本机` / `CCLink` / `CodexHost` / `SSH`）                                                                                                   | 顶部主操作：**「全部刷新」**、**「＋ 添加机器」**；来源级状态提示条（如「CCLink 未登录 · 去登录 ↗」，不阻断其他来源）；顶部固定诚实声明：「仅展示按需只读观测快照，不作授权或计费依据；v1 只看不派」。 |
| **L1 节点卡片**         | 固定置顶 **「本机」**（`local`，不可删除）；其余跨机节点按来源分组或添加序排列，头部带**来源徽章**、节点名、脱敏端点摘要（如 `127.0.0.1:4410`、`mac-b`、`frp.example.com:6000`、`CCLink 设备`）、节点在线态、探测/观测时间   | 单卡操作：**「刷新」**（探测中切换为「取消」）、操作菜单（**重命名 / 查看探测诊断 / 删除**；CCLink 节点不提供删除，仅提供「前往远程设备管理 ↗」）。多节点刷新**逐台回传、先到先渲染**。                |
| **L2 运行时行**         | 节点下的运行时清单（CodexHost 列出 `plugins/list` 过滤 `kind !== 'usage'` 后的 Harness，默认折叠「未安装」项并可展开；本机/SSH 列出 Codex、Antigravity、Claude Code；CCLink 列出当前上报的单运行时及「其他运行时未知」提示） | 展示运行时名、版本、主状态徽章、**作用域标签**（`Studio 直用` / `仅经宿主/远端`）；同机各运行时相互独立。                                                                                              |
| **L3 账号列**           | 脱敏邮箱 / 账号标签 + 套餐（`plan`）+ 余额（如有，如 CodexHost `balance`）+ 可选纯文本只读备注                                                                                                                               | 零明文凭证；无账号名时（如 `agy`）诚实显示「已登录（未提供账号名）」，支持用户补轻备注（如「美区主号」）。                                                                                             |
| **L4 额度窗口列**       | 多窗口分项（如 `Gemini · 5小时`、`Gemini · 周`）：`已用 X%` + 进度条 + 重置时间 + 窗口观测时间                                                                                                                               | `usedPercent === null` 显示「未知」；`resetsAt === null` 显示「重置时间未知」；本机 Claude Code 固定显示「按量计费（无订阅窗口）」并链往 `model-usage`。                                               |

#### 2.3 刷新与时间语义

- **纯按需刷新，零后台轮询**：仅在① 打开看板且距上次全量刷新超过 60 秒；② 点击「全部刷新」；③ 点击单节点「刷新」；④ 新增节点完成首次探测时触发。**应用启动时不发任何网络/SSH/CLI 探测**。
- **双时间戳分离**：
  - `probedAt`：本次 Studio 向该节点发起探测并完成的时刻；
  - `observedAt`：数据本身被观测的时刻（例如离线降级保留上次内存快照，或来源返回缓存探测时间戳如 CCLink `runtime_probe.checked_at`）。两者差值超过 2 分钟时并列显示「观测于 X 分钟前 · 刚刚探测」。
- **并发与单飞去重**：全局刷新按来源并发、单来源内并发上限 4；同一 `nodeId` 在途探测复用同一 Promise（参照 [diagnostics-ipc.ts](../../../src/main/ipc/diagnostics-ipc.ts#L10-L17) 的 `pendingProbe` 模式）。页面可见时仅在前端每 30 秒重算相对时间文案，不触发 IPC。

---

### 3. 三种跨机来源的添加、发现与凭证边界

#### 3.1 入口推荐：**统一「＋ 添加机器」入口 + 弹窗内分来源选卡**

- **推荐理由**：顶栏只保留一个主操作按钮，避免堆出「添加 CodexHost」「添加 SSH」等多个并列按钮；弹窗内以三个等权标签页承载三种跨机来源，同时在各来源空态/筛选页提供直接打开对应标签页的快捷入口。
- **凭证总原则（严守 `NO_SYSTEM_KEYCHAIN`）**：所有凭证只存 `userData` 下 `0700` 目录 / `0600` 文件，不出主进程、不入渲染状态、不进日志与诊断、不碰系统钥匙串；**SSH 严禁存密码**。

#### 3.2 各来源添加与发现机制对比

| 来源                         | 发现 / 添加方式                                                                                                                                                                                                        | 持久化位置与内容                                                                                                                                                                                                   | 弹窗流程与校验                                                                                                                                                                                                                                                                                   | 安全与权限边界                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CCLink 远程**（`cclink`）  | **自动发现**（随 CCLink 手机号登录自动出现已配对设备，不在看板里手工添加/删除）                                                                                                                                        | 沿用现有 [auth-service.ts](../../../src/main/cclink-remote/auth-service.ts) 与 `CclinkSessionStore`；看板只存可选本地显示备注                                                                                      | 弹窗「CCLink」标签页为只读引导卡：显示当前登录状态与已同步设备数，未登录提供「前往远程设备登录/配对 ↗」                                                                                                                                                                                          | 未登录时**绝不自动弹窗登录**，也不主动调用会抛出登录错误的 `listServers()`；未配置/未登录仅在来源状态条提示                                                                                                                                                                                                                                                       |
| **CodexHost**（`codexhost`） | **手动添加每台 Host**（推荐直连方案，见下节拍板分析）                                                                                                                                                                  | 复用 [codexhost-connection-store.ts](../../../src/main/codexhost/codexhost-connection-store.ts)：`userData/codexhost/connections.json`（`0700`/`0600`，含 `id`、`name`、`origin`、`token`、`addedAt`，上限 32）    | 弹窗「CodexHost」标签页：填显示名 + Origin 地址（`http://127.0.0.1:...` / 局域网 / Tailscale / `https://...`）+ 粘贴 Web 访问令牌 → 调用 `parseCodexHostOrigin()` 校验（拒绝公网明文 HTTP 与 URL 内嵌 `?token=`）→ 调 `manifest` + 首次只读探测 → 展示主机名/版本/发现的 Harness 摘要 → 确认保存 | 令牌**仅驻留主进程 `connections.json`**，前端仅见 `CodexHostConnectionSummary`；主进程 [codexhost-client.ts](../../../src/main/codexhost/codexhost-client.ts#L10-L16) 强制 5 个只读方法白名单                                                                                                                                                                     |
| **原始 SSH / frp**（`ssh`）  | **两种等权方式**：<br>① **从 `~/.ssh/config` 选择**（推荐默认，天然支持 `ProxyJump` / `ProxyCommand` 含 frp `stcp`）；<br>② **手填直连或 frp 暴露端口**（`host`、`port`、`username`、可选本地私钥路径 `identityFile`） | 新增 `userData/compute-slots/ssh-hosts.json`（`0700`/`0600`），仅存 `id`、`name`、`mode: 'ssh-config' \| 'direct'`、`sshHostAlias` 或 `{ host, port, username, identityFile? }`、`addedAt`；**零密码、零私钥内容** | 弹窗「SSH / frp」标签页：模式切换 → 3 阶段实时探测（`1/3 SSH 连通` → `2/3 CLI 探测` → `3/3 账号与额度`），支持随时取消 → 失败展示分类排查指引，允许「重试」或「仍先登记为离线」                                                                                                                  | 严格 `execFile('ssh', ..., { shell: false })`，固定带 `-T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes -o IgnoreUnknown=UseKeychain -o UseKeychain=no`（参照 [git-executor.ts](../../../src/main/git-backup/git-executor.ts#L102)）；**禁止用户手填 `ProxyCommand` 字符串**（需要 `ProxyCommand` 一律走 `~/.ssh/config`），防命令注入 |

#### 3.3 CodexHost 跨机方式取舍（回应调研文档拍板项 4）

核对 [codexhost-vs-chatcc-agent-2026-12-04.md](../../../docs/research/codexhost-vs-chatcc-agent-2026-12-04.md#L140-L155) 与已落地的 [codexhost-origin.ts](../../../src/main/codexhost/codexhost-origin.ts)：

| 方案                                                    | 能力覆盖                                                                                                                                                                                                                            | 安全面                                                                                                                                                           | 结论                                                                                 |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **A. 直连每台 Host（存 `origin + Web 令牌`）**          | 可直接调 `/api/peer/v1/manifest` 与 `/api/ch/v1/rpc`（`plugins/list`、`inspect`、`accounts/list`），单机/多机均能拿到完整 Harness 与多窗口额度；[src/main/codexhost/](../../../src/main/codexhost/codexhost-client.ts) 已按此实现。 | Web 令牌无细粒度权限，等同该机控制权；需靠 Studio 主进程白名单 + `codexhost-origin.ts`（仅允许 loopback/LAN/Tailscale 走 HTTP，公网强制 HTTPS）+ 0600 文件缓解。 | **v1 推荐采用**                                                                      |
| **B. 只连本机 Host，经 Peer + `chc_` 只读令牌间接跨机** | 实测表明外部客户端 API（`:4398/v1`）`read` 权限只支持 `host/info`、`harness/list` 等粗粒度委派信息，**无法获取 `accounts/list` 额度明细**；且 Peer 跨机尚未实测。                                                                   | `chc_` 令牌可分 `read`/`dispatch` 权限且可吊销，安全面更小。                                                                                                     | **v1 不满足看板目标**，保留为后续演进方向（若 CodexHost 给 `chc_` 开放只读额度再切） |

---

### 4. 四种来源可观测能力总表

> 下表严格区分**已核实/已实测**与**需实测/未知**；拿不到的项一律如实标「未知」及原因，绝不编造。

| 来源                         | 在线判断依据                                                                                                                                                                                                             | 运行时发现                                                                                                                                                                                                                                                                                                                                                                                              | 账号信息（邮箱 / 套餐）                                                                                                                                                                                                                                                                                           | 额度窗口（`usedPercent` / `resetsAt` / `periodType`）                                                                                                                                                                                                                                        | 不可得项（标「未知」）及原因                                                                                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本机**（`local`）          | 恒为在线                                                                                                                                                                                                                 | **已核实**：<br>• Codex（[codex-app-server.ts](../../../src/main/agent-core/backends/codex-app-server.ts)）<br>• Antigravity `agy`（[local-acp-backend.ts](../../../src/main/agent-core/backends/local-acp-backend.ts)）<br>• Claude Code（[claude-runtime-manager.ts](../../../src/main/agent/claude-runtime-manager.ts)、[claude-code-detector.ts](../../../src/main/agent/claude-code-detector.ts)） | • Codex：`account/read` 返回 `email`、`planType`、`workspaceName`（`account/read` 已核实，新增字段**需实测**）<br>• `agy`：`agy models` 判登录态（已核实）；**账号名未知**（无 `auth`/`whoami` 子命令）<br>• Claude Code：仅读 Studio `SettingsService`/`CredentialService` 的 Provider 名与 Key 布尔态（已核实） | • Codex：`account/rateLimits/read` 返回 `usedPercent`、`windowDurationMins`、`resetsAt`（schema 已确认，**未真实调用，需实测**）<br>• `agy`：`agy usage` 返回多窗口剩余 % 与重置时间，换算 `usedPercent`（**已实测**，epoch 0 转 `null`）<br>• Claude Code：无订阅窗口，固定显示「按量计费」 | • `agy` 账号名：**未知**（CLI 未提供只读身份命令）<br>• 本机 Claude 订阅余量：**不探测**（架构强制与本机订阅隔离）                                                                        |
| **CCLink 远程**（`cclink`）  | `CclinkServer.status === 'online'` 且 `realtimeStatus.state === 'online'`，辅以 `capability_probe_response` 实时探活（[cclink-remote-service.ts](../../../src/main/cclink-remote/cclink-remote-service.ts#L1136-L1176)） | **仅单运行时**：`capability_probe_response.runtime`（如当前激活的 runtime）与 `runtime_probe.count`（[cclink.ts](../../../src/shared/cclink.ts#L192-L199)）                                                                                                                                                                                                                                             | **未知**                                                                                                                                                                                                                                                                                                          | **未知**                                                                                                                                                                                                                                                                                     | • 全部运行时明细、账号、套餐、额度窗口均为 **未知**：当前 `chatcc-agent@0.8.50` 不上报，且本轮不得修改 `chat-cc/Agent` 与 `chat-cc/deploy`；待第二阶段 Agent 升级上报后由同适配器透明承接 |
| **CodexHost**（`codexhost`） | `GET /api/peer/v1/manifest` 与 `POST /api/ch/v1/rpc` 成功响应（[codexhost-client.ts](../../../src/main/codexhost/codexhost-client.ts)）                                                                                  | `codexhost/harness/plugins/list`（过滤 `kind !== 'usage'`）+ `codexhost/harness/inspect` 并发检查（单机 v0.34.0 **已实测** 21 个 Harness，含 `ready` / `notInstalled` / `unavailable`）                                                                                                                                                                                                                 | `codexhost/harness/accounts/list` 返回 `email`、`label`、`plan`、`balance`（单机 `agy` **已实测**；Claude Code / Codex **需实测**）                                                                                                                                                                               | `codexhost/harness/accounts/list` 返回各窗口 `usedPercent`、`periodType`、`resetsAt`（单机 `agy` **已实测** 5h 8% / 周 9%，epoch 0 归一 `null`；Claude Code 额度与远端直连**需实测**）                                                                                                       | • 未接入 accounts source 的 Harness：账号与额度为 **未知**<br>• 未用过的窗口重置时间：epoch 0 归一为 **未知**<br>• 远端 LAN/Tailscale/中转连通与 Claude Code 额度：**需实测**             |
| **原始 SSH / frp**（`ssh`）  | 受限 `ssh -T -o BatchMode=yes ...` 连通并返回带唯一起止定界符的结构化输出                                                                                                                                                | 白名单探测远端 `codex`、`agy`、`claude` 可执行文件与版本（非交互 `PATH` 补齐，**需实测**）                                                                                                                                                                                                                                                                                                              | • 远端 `codex`：经 SSH stdio `app-server` 调 `account/read`（**需实测**）<br>• 远端 `agy`：`agy models` 判登录态（**需实测**）；**账号名未知**<br>• 远端 `claude`：macOS SSH 非交互下钥匙串常锁定（**需实测**，无法判断则标「登录态未知」）                                                                       | • 远端 `codex`：经 SSH stdio 调 `account/rateLimits/read`（**需实测**）<br>• 远端 `agy`：`agy usage` 换算 `usedPercent`（**需实测**）<br>• 远端 `claude`：**未知**                                                                                                                           | • 远端 `agy` 账号名：**未知**<br>• 远端 `claude` 订阅额度：**未知**（无公开稳定只读余额接口）；登录态在 macOS 锁钥匙串时亦为 **未知**<br>• frp 隧道稳定性与非交互代理：**需实测**         |

---

### 5. 状态字典（来源层、节点层、运行时层分离）

| 层级                                       | 状态枚举（中立）    | 触发条件（覆盖新状态）                                                                                            | 界面口径与排查指引                                                                                                                                           |
| ------------------------------------------ | ------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **来源层**（仅用于来源提示条，不污染节点） | `ready`             | 该来源可用且存在节点（或已登录）                                                                                  | 正常，不显示横幅                                                                                                                                             |
|                                            | `unconfigured`      | CCLink 未配置云端地址；或 CodexHost / SSH 尚未添加任何主机                                                        | 提示空态与直达添加入口                                                                                                                                       |
|                                            | `not-logged-in`     | **CCLink 未登录**（`auth.getUser() === null`）                                                                    | 灰/信息条：「未登录 CCLink，已配对设备将在登录后自动显示 · 去登录 ↗」；不阻断其他来源                                                                        |
|                                            | `transport-offline` | **CCLink 腾讯 IM 实时链路断开**或登录恢复离线                                                                     | 琥珀提示条：「CCLink 实时通道离线，设备状态可能不是最新」                                                                                                    |
| **节点层**（`ComputeSlotNodeStatus`）      | `online`            | 本机节点，或跨机节点连通且核心探测完成（允许单运行时局部失败）                                                    | 绿色徽章 + `probedAt` 相对时间                                                                                                                               |
|                                            | `probing`           | 正在执行探测                                                                                                      | 加载态 + 单机「取消」按钮                                                                                                                                    |
|                                            | `offline`           | **CCLink 设备离线**；或目标机停机/网络不可达                                                                      | 灰色徽章；若内存有上次快照，保留灰态内容并标「离线 · 上次观测于 X 分钟前」                                                                                   |
|                                            | `unreachable`       | **CodexHost 未运行 / 连接被拒**；或 **SSH / frp 端口拒绝、frp 隧道断开**                                          | 灰色/警告徽章；按 `errorCode` 细化提示（如 `CODEXHOST_NOT_RUNNING` 提示运行 `codexhost web`、`SSH_TUNNEL_DISCONNECTED` 提示检查 frp 客户端与服务端端口映射） |
|                                            | `timeout`           | CodexHost HTTP 超时（15s）、SSH 连接/探测超时（8s/15s）或 CCLink 探测超时                                         | 警告徽章 + 「连接或探测超时」+ 重试                                                                                                                          |
|                                            | `not-ready`         | **CodexHost 返回 HTTP 503**（正在启动）或 CCLink 能力探测尚未完成                                                 | 蓝灰徽章 + 「远端服务启动中，请稍后刷新」                                                                                                                    |
|                                            | `auth-failed`       | **CodexHost 令牌失效（401 / 403）**；或 **SSH 免密认证失败 / 需要交互密码**                                       | 红色徽章；CodexHost 提示「重新粘贴访问令牌（提供更新入口）」；SSH 提示「请先在终端确认 `ssh -o BatchMode=yes` 免密可用」                                     |
|                                            | `host-key-failed`   | **SSH 主机指纹未信任或已变更**（含 frp 端口指向新主机）                                                           | 红色徽章；硬拒绝自动跳过，指引用户在终端手动 `ssh` 核对指纹                                                                                                  |
|                                            | `incompatible`      | **CodexHost 通道版本不兼容（404 / `-32601` / 缺 manifest 字段）**；或 **CCLink Agent 协议版本过旧**               | 红色/警告徽章 + 显示检测到的版本号与升级提示                                                                                                                 |
|                                            | `degraded`          | 节点在线，但部分探测步骤失败（如 CodexHost `accounts/list` 失败但 `plugins/list` 成功，或 CCLink 能力探测被截断） | 琥珀色徽章 + 保留成功部分 + 可展开诊断查看失败步骤                                                                                                           |
| **运行时层**（`ComputeSlotRuntimeStatus`） | `ready`             | 运行时已安装、已登录/可用且拿到有效额度（任一主窗口 `usedPercent >= 90` 附「紧张」标记）                          | 绿色（紧张时琥珀色）+ 账号与已用 % 进度条                                                                                                                    |
|                                            | `quota-unknown`     | 运行时就绪且已登录（或 CCLink 已知单运行时、或本机 API Key），但无额度窗口或解析失败                              | 中性蓝灰徽章 + 明示原因（如「当前 Agent 不上报额度」「按量计费」「无公开额度接口」）                                                                         |
|                                            | `cooldown`          | 命中限流冷却且带未来 `resetsAt`                                                                                   | 琥珀色徽章 + 「冷却中 · 约 X 分钟后重置」                                                                                                                    |
|                                            | `exhausted`         | 任一主时间窗 `usedPercent >= 100`                                                                                 | 红色徽章 + 「已用 100% · 约 X 后重置」                                                                                                                       |
|                                            | `not-logged-in`     | CLI / Harness 已安装但未登录                                                                                      | 警告徽章 + 对应机器登录指引                                                                                                                                  |
|                                            | `not-installed`     | **Harness / CLI 未安装**（如 CodexHost `notInstalled`、本机/SSH 未找到可执行文件）                                | 灰色徽章（CodexHost 21 个插件中未安装的默认折叠，避免刷屏）                                                                                                  |
|                                            | `incompatible`      | CLI 版本低于最低要求（如 `agy < 1.5.0`）                                                                          | 灰色徽章 + 当前版本与最低要求                                                                                                                                |
|                                            | `unavailable`       | Harness 报告 `unavailable`（如 CodexHost 依赖缺失）                                                               | 灰色徽章 + 脱敏原因                                                                                                                                          |
|                                            | `node-offline`      | 所属节点处于离线/不可达/认证失败态                                                                                | 灰态降级，保留上次快照时间（如有）                                                                                                                           |
|                                            | `probe-failed`      | 节点在线但该运行时探测异常退出、超时或输出畸形                                                                    | 警告徽章 + 脱敏错误码（展开诊断可查）                                                                                                                        |

---

### 6. 看板中立模型、模块分工与适配器接口草案

#### 6.1 目录与模块分工建议

| 模块                             | 目录 / 文件位置                                                                       | 职责与所有权                                                                                                                                                                                                                                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **共享中立模型**                 | `src/shared/compute-slots.ts`（新增）                                                 | 节点、运行时、账号、额度窗口、错误码、来源状态与 Zod 校验 Schema；**严禁引入任何 `cclink` / `codexhost` / `ssh` 专有协议类型**                                                                                                                                                                         |
| **共享 IPC 契约**                | `src/shared/ipc/compute-slots.ts`（新增）                                             | 看板唯一 IPC 通道声明（列表、全量刷新、单机刷新、取消、增删改配置、备注保存、进度推送事件）                                                                                                                                                                                                            |
| **看板核心服务**                 | `src/main/compute-slots/`（新增）                                                     | `compute-slot-service.ts`（聚合调度、内存快照缓存、并发/单飞、取消、备注存储）、`compute-slots-ipc.ts`、`source-adapter.ts`（接口定义）、`local-slot-adapter.ts`（本机适配器）                                                                                                                         |
| **CodexHost 适配器**             | [src/main/codexhost/](../../../src/main/codexhost/codexhost-probe.ts)（另一会话负责） | 复用现有 `codexhost-origin.ts`、`codexhost-connection-store.ts`、`codexhost-client.ts`、`codexhost-probe.ts`，新增薄适配层 `codexhost-slot-adapter.ts` 实现 `ComputeSlotSourceAdapter`（需给 `CodexHostClient` 补外部 `AbortSignal` 透传、给 `CodexHostConnectionStore` 补 `rename` 与 `updateToken`） |
| **CCLink 适配器（建议位置）**    | `src/main/cclink-remote/cclink-slot-adapter.ts`（新增）                               | 放在 CCLink 远程功能域内，只读读取 `CclinkAuthService` 与 `CclinkRemoteService`（在后者新增只读 `inspectPairedServersForSlots()` 方法，不暴露内部 `requestRouter`），在 [core-services.ts](../../../src/main/runtime/core-services.ts) 注入 `ComputeSlotService`                                       |
| **SSH / frp 适配器（建议位置）** | `src/main/compute-slots/ssh/`（新增）                                                 | `ssh-config-reader.ts`、`ssh-host-store.ts`、`ssh-slot-probe.ts`、`ssh-slot-adapter.ts`。v1 仅看板消费，内聚在 `compute-slots/ssh/` 不提前造全局 SSH 框架；未来有第二个消费者（如 [robotics-remote-simulation-workbench.md](../../../docs/features/robotics-remote-simulation-workbench.md)）再外提    |
| **渲染 UI**                      | `src/renderer/src/components/settings/compute-slots/`（新增）                         | 看板页、节点卡、运行时/额度视图、统一添加机器弹窗、诊断抽屉；仅持瞬时 UI 状态                                                                                                                                                                                                                          |

#### 6.2 中立看板模型字段表

| 实体                                   | 字段                   | 类型                                                               | 语义与约束                                                                                              |
| -------------------------------------- | ---------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| **ComputeSlotNode**（节点）            | `source`               | `'local' \| 'cclink' \| 'codexhost' \| 'ssh'`                      | 来源标识，四者地位平等                                                                                  |
|                                        | `nodeId`               | `string`                                                           | 跨来源全局唯一稳定 ID（如 `local`、`cclink:<agentId>`、`codexhost:<connUuid>`、`ssh:<hostUuid>`）       |
|                                        | `name`                 | `string`                                                           | 展示名（用户自定义别名优先，否则主机名/Host 别名）                                                      |
|                                        | `online`               | `boolean`                                                          | 节点当前是否在线可达（`status === 'online' \|\| status === 'degraded'`）                                |
|                                        | `status`               | `ComputeSlotNodeStatus`                                            | 节点细分状态（见第 5 节）                                                                               |
|                                        | `observedAt`           | `number \| null`                                                   | 节点核心内容最近一次成功观测的毫秒时间戳（从未成功为 `null`）                                           |
|                                        | `probedAt`             | `number \| null`                                                   | 最近一次探测尝试完成的毫秒时间戳                                                                        |
|                                        | `endpointSummary`      | `string`                                                           | 脱敏地址/来源摘要（如 `127.0.0.1:4410`、`mac-b`、`frp.host:6000`、`CCLink 配对设备`），绝不含令牌或密码 |
|                                        | `platform`             | `string \| null`                                                   | 操作系统/平台（未知为 `null`）                                                                          |
|                                        | `sourceVersion`        | `string \| null`                                                   | 远端宿主/Agent 版本（如 CodexHost 版本、chatcc-agent 版本；本机/SSH 可为 `null`）                       |
|                                        | `capabilities`         | `ComputeSlotNodeCapabilities`                                      | 声明该节点支持的操作（`canRename`、`canRemove`、`canUpdateAuth`、`reportsAccounts`、`reportsQuotas`）   |
|                                        | `runtimes`             | `ComputeSlotRuntime[]`                                             | 节点下挂的运行时列表                                                                                    |
|                                        | `errorCode` / `detail` | `ComputeSlotErrorCode \| null` / `string \| null`                  | 结构化脱敏错误码与面向用户的简明原因                                                                    |
|                                        | `diagnostics`          | `ComputeSlotDiagnosticEntry[]`                                     | 脱敏步骤明细（阶段、耗时、错误码、退出码/HTTP 状态，不含原文与凭证）                                    |
| **ComputeSlotRuntime**（运行时）       | `runtimeId`            | `string`                                                           | 标准化运行时 ID（如 `codex`、`antigravity`、`claude-code` 或宿主原始 `harnessId`）                      |
|                                        | `name`                 | `string`                                                           | 展示名                                                                                                  |
|                                        | `status`               | `ComputeSlotRuntimeStatus`                                         | 运行时状态（见第 5 节）                                                                                 |
|                                        | `version`              | `string \| null`                                                   | 运行时版本（未知为 `null`）                                                                             |
|                                        | `executionScope`       | `'studio-direct' \| 'host-mediated'`                               | 区分「Studio 本机直用」与「仅经宿主/远端可用」                                                          |
|                                        | `isolationNote`        | `string \| null`                                                   | 显式隔离说明（如本机 Claude Code 固定声明）                                                             |
|                                        | `accounts`             | `ComputeSlotAccount[]`                                             | 挂在该运行时下的账号列表（支持单运行时多账号，如 CodexHost）                                            |
|                                        | `observedAt`           | `number \| null`                                                   | 本运行时观测时间                                                                                        |
|                                        | `errorCode` / `detail` | `ComputeSlotErrorCode \| null` / `string \| null`                  | 运行时级错误码与说明                                                                                    |
| **ComputeSlotAccount**（账号）         | `accountId`            | `string`                                                           | 节点+运行时内稳定键（用于挂载用户可选只读备注）                                                         |
|                                        | `authState`            | `'authenticated' \| 'api-key' \| 'unauthenticated' \| 'unknown'`   | 认证状态                                                                                                |
|                                        | `displayLabel`         | `string`                                                           | 脱敏邮箱（`x***@gmail.com`）、Provider 名（`API Key（DeepSeek）`）或「已登录（未提供账号名）」          |
|                                        | `plan`                 | `string \| null`                                                   | 套餐（如 `Plus` / `Pro` / `Max`，未知为 `null`）                                                        |
|                                        | `note`                 | `string \| null`                                                   | 用户可选纯文本只读备注（1–40 字符，纯本地展示）                                                         |
|                                        | `windows`              | `ComputeSlotQuotaWindow[]`                                         | 额度窗口列表（无数据时为空数组，绝不塞假 0% 窗口）                                                      |
|                                        | `balance`              | `{ amount: number; currency: string; label?: string } \| null`     | 可选余额（如 CodexHost 返回的按量账户余额）                                                             |
|                                        | `observedAt`           | `number \| null`                                                   | 账号与额度实际观测时刻                                                                                  |
| **ComputeSlotQuotaWindow**（额度窗口） | `windowId`             | `string`                                                           | 窗口键                                                                                                  |
|                                        | `label`                | `string`                                                           | 窗口/模型族名（如 `Gemini`、`Claude & GPT`、`Primary`）                                                 |
|                                        | `scope`                | `string \| null`                                                   | 细粒度范围标签（如 CodexHost `scope.label`）                                                            |
|                                        | `periodType`           | `'five_hour' \| 'weekly' \| 'seven_day' \| 'monthly' \| 'unknown'` | 周期类型                                                                                                |
|                                        | `usedPercent`          | `number \| null`                                                   | **0–100 已用百分比；缺失为 `null`（UI 显「未知」，不补 0）**                                            |
|                                        | `resetsAt`             | `string \| null`                                                   | ISO 8601 重置时间；`<= 1970-01-01` 或缺失一律为 `null`                                                  |
|                                        | `observedAt`           | `number \| null`                                                   | 窗口观测时间（与节点 `probedAt` 可不同）                                                                |

#### 6.3 来源适配器接口草案（TypeScript 类型片段，不含实现）

```ts
export type ComputeSlotSource = 'local' | 'cclink' | 'codexhost' | 'ssh'

export type ComputeSlotErrorCode =
  | 'UNREACHABLE'
  | 'TIMEOUT'
  | 'NOT_READY'
  | 'AUTH_FAILED'
  | 'HOST_KEY_FAILED'
  | 'TUNNEL_DISCONNECTED'
  | 'INCOMPATIBLE'
  | 'CLI_NOT_FOUND'
  | 'CLI_NOT_LOGGED_IN'
  | 'PROBE_PARSE_FAILED'
  | 'PARTIAL_FAILURE'
  | 'CANCELLED'
  | 'UNKNOWN'

export interface ComputeSlotSourceCapabilities {
  /** 是否支持免手工配置的自动发现（local、cclink 为 true） */
  readonly autoDiscovery: boolean
  /** 是否支持在看板内手工添加/删除节点（codexhost、ssh 为 true） */
  readonly manualRegistration: boolean
  /** 能否返回完整运行时清单（当前 cclink 为 false） */
  readonly supportsRuntimeCatalog: boolean
  /** 能否返回账号信息（当前 cclink 为 false） */
  readonly supportsAccounts: boolean
  /** 能否返回额度窗口（当前 cclink 为 false） */
  readonly supportsQuotas: boolean
}

export interface ComputeSlotSourceStatus {
  source: ComputeSlotSource
  state: 'ready' | 'unconfigured' | 'not-logged-in' | 'transport-offline' | 'error'
  nodeCount: number
  detail?: string
}

export interface ComputeSlotNodeDescriptor {
  source: ComputeSlotSource
  nodeId: string
  name: string
  endpointSummary: string
  canRename: boolean
  canRemove: boolean
}

export interface ComputeSlotProbeOptions {
  /** 单次或服务退出取消信号；适配器必须中止网络请求与子进程组 */
  signal: AbortSignal
  /** 单节点总超时（毫秒），默认 15_000 */
  timeoutMs?: number
  /** 逐台返回回调，供服务层即时向渲染层推送进度 */
  onNodeResult?: (node: ComputeSlotNode) => void
}

export interface ComputeSlotSourceAdapter {
  readonly source: ComputeSlotSource
  readonly capabilities: ComputeSlotSourceCapabilities

  /** 零外联读取当前来源健康态（用于启动加载与来源提示条） */
  getSourceStatus(): Promise<ComputeSlotSourceStatus>

  /** 零外联返回当前已知/已登记节点清单（启动时不发探测） */
  listNodes(): Promise<ComputeSlotNodeDescriptor[]>

  /**
   * 探测该来源下全部节点。
   * 契约要求：单节点失败不得抛出阻断其他节点，必须转为带 errorCode 的降级 ComputeSlotNode；
   * 仅当 signal 被中止时才停止剩余节点并抛出 AbortError / 返回 CANCELLED。
   */
  probeAll(options: ComputeSlotProbeOptions): Promise<ComputeSlotNode[]>

  /** 探测单个节点；若 nodeId 不存在返回 null */
  probeNode(nodeId: string, options: ComputeSlotProbeOptions): Promise<ComputeSlotNode | null>

  /** 服务销毁时释放句柄并终止全部在途子进程或请求 */
  dispose(): Promise<void>
}
```

**关键语义约束**：

1. **错误与超时**：适配器对内捕获网络/子进程/协议错误并映射为 `ComputeSlotErrorCode`，禁止把原始 stack、token 或 stdout 原文透出到 `detail`；单节点连接超时 8s、总超时 15s。
2. **取消语义**：所有适配器强制监听 `options.signal`——`codexhost` 透传给 `fetch`（需给 [codexhost-client.ts](../../../src/main/codexhost/codexhost-client.ts#L98-L121) 增加外参 `signal` 合并超时信号）；`ssh` 收到中止后按进程组 `SIGTERM` → 2s `SIGKILL`；`cclink` 取消对应 `request_id` 或在 signal 触发时放弃等待。
3. **观测时间语义**：单次探测失败时，`ComputeSlotService` 将新 `probedAt` 与新 `status`/`errorCode` 覆盖上去，但**保留内存缓存中上次成功时的 `observedAt` 与 `runtimes`（降级为 `node-offline`）**，避免一次短暂抖动把刚看到的额度清空。

---

### 7. 第一版交付顺序（最小纵向闭环优先）

三种跨机来源与本机在第一版全部支持，但按**实测可行度最高、已有底座最全、阻塞风险最低**拆成 4 个可独立验收的纵向切片：

| 顺序                        | 切片范围                                                                                                      | 估算工作量          | 排序理由与交付标准                                                                                                                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Slice 1（首个最小闭环）** | 看板中立契约 + `ComputeSlotService` + 看板 UI + **`local`（本机）** + **`codexhost`（CodexHost 只读适配器）** | 3–4 天              | ① [src/main/codexhost/](../../../src/main/codexhost/codexhost-probe.ts) 底座与单机实测（`agy` 真实额度）已就绪；② 单机即可端到端验收多窗口「已用 %」、添加/删除 CodexHost、停服务降级与本机 Claude 隔离口径；③ 优先验证中立模型和 UI，避免返工。 |
| **Slice 2**                 | **`cclink`（CCLink 远程只读适配器）**                                                                         | 1–1.5 天            | ① [cclink-remote-service.ts](../../../src/main/cclink-remote/cclink-remote-service.ts) 已有设备清单与 `capability_probe_response`；② 只写薄适配层，账号与额度诚实标「未知」；③ 快速补齐已登录用户的多机设备可见性，且未登录零影响。              |
| **Slice 3**                 | **`ssh`（原始 SSH / frp 只读适配器 + `~/.ssh/config` 解析 + 手填 frp 入口）**                                 | 3–5 天 + 0.5 天实测 | ① 需新建 `~/.ssh/config` 只读解析、frp 端口登记、防注入白名单、非交互 SSH 探针；② 存在最多「需实测」项（远端 Codex `account/rateLimits/read`、远端 `agy usage`、远端 `claude` 钥匙串、frp 断链错误分类），放第 3 步不阻塞前两个闭环。            |
| **Slice 4**                 | 只读联动入口 + 脱敏诊断集成 + 双机跨机真实验收                                                                | 1–1.5 天            | 接入对话菜单 / Owner 分工 / 模型用量 / 诊断页 / 远程设备互链，并在第二台电脑完成三来源实测收口。                                                                                                                                                 |

---

### 8. 联动入口（第一版严格只读）

| 联动位置                  | 对应文件（已核对）                                                                                                                                                                                                | 第一版只读联动                                                                                                                    | 红线（严禁）                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **普通对话运行时菜单**    | [AgentComposerToolbar.tsx](../../../src/renderer/src/features/agent-composer/AgentComposerToolbar.tsx)                                                                                                            | 底部设置入口旁增加 **「查看算力位与额度 ↗」**，跳转 `openSettings('compute-slots')`；可选展示本机内存缓存摘要（无缓存不触发探测） | 不列跨机节点、不切换远端执行、不往普通对话加 `agy`                |
| **Owner 运行时分工**      | [owner-settings.tsx](../../../src/renderer/src/features/owner/owner-settings.tsx)、[owner-preferences.ts](../../../src/main/owner/owner-preferences.ts)                                                           | 分工区右侧新增 **「查看多机算力位 ↗」**；顶部可选展示一行本机缓存快照提示                                                         | 不改 `OwnerPreferences` 持久化结构、不向 Owner 注入算力表、不派工 |
| **设置 → 模型用量**       | [ModelUsageSettings.tsx](../../../src/renderer/src/components/settings/model-usage/ModelUsageSettings.tsx)                                                                                                        | 页头副操作区新增 **「查看实时算力位 ↗」**，区分历史 Token 账本与当前实时快照                                                      | 不合并 SQLite 账本与实时探测缓存                                  |
| **设置 → 远程设备**       | [SettingsPage.tsx](../../../src/renderer/src/components/settings/SettingsPage.tsx)                                                                                                                                | 提供只读跳转 **「在算力位看板查看全部来源 ↗」**                                                                                   | 不把 CodexHost / SSH 配置混入 CCLink 面板                         |
| **设置 → 运行状态与诊断** | [DiagnosticsSettings.tsx](../../../src/renderer/src/components/settings/DiagnosticsSettings.tsx)、[framework-diagnostic-report.ts](../../../src/renderer/src/features/diagnostics/framework-diagnostic-report.ts) | 扩展 `navigate` 增加 **「查看算力位」**；脱敏报告新增「算力位看板状态」小节（各来源状态、节点数、最近错误码）                     | 不输出邮箱原文、token、完整 IP/主机密钥或原始 stdout              |

---

### 9. 架构约束逐项说明

| 维度           | 设计说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **能力边界**   | 纯只读多来源算力与额度观测；不登录、不派会话、不写远端文件、不发模型请求（0 Token 消耗）、不做后台轮询。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **状态所有者** | • **看板聚合快照与备注**：`ComputeSlotService`（新增，`src/main/compute-slots/compute-slot-service.ts`）为唯一 owner；备注与本机别名存 `userData/compute-slots/metadata.json`（0700/0600 原子写入，参照 [owner-preferences.ts](../../../src/main/owner/owner-preferences.ts)）；探测快照仅驻主进程内存。<br>• **CodexHost 连接配置**：[CodexHostConnectionStore](../../../src/main/codexhost/codexhost-connection-store.ts) 为唯一 owner（`userData/codexhost/connections.json`）。<br>• **CCLink 登录与设备事实**：[CclinkAuthService](../../../src/main/cclink-remote/auth-service.ts) 与 [CclinkRemoteService](../../../src/main/cclink-remote/cclink-remote-service.ts) 为唯一 owner，看板只读投影。<br>• **SSH / frp 登记清单**：`SshHostStore`（新增，`userData/compute-slots/ssh-hosts.json`）为唯一 owner。 |
| **生命周期**   | 统一接入 [core-services.ts](../../../src/main/runtime/core-services.ts)：<br>• **启动**：仅加载各配置清单，**零网络请求、零 SSH 进程、零 CLI 探测**。<br>• **运行**：绑定服务级与单机级 `AbortController`，支持单机取消与并发单飞。<br>• **停止/退出**：调用所有适配器 `dispose()`，abort 全部 `fetch` 并按进程组终止全部在途 `ssh` / `codex` / `agy` 子进程，注销 IPC，确保零孤儿进程。                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **失败降级**   | 四态隔离：`ready` / `degraded`（部分来源离线、未登录、令牌失效或部分运行时失败）/ `unavailable`（配置目录不可写时仍可只读展示本机节点）/ `failed`（配置文件损坏时保留原文件或 quarantine，不静默覆盖）。**任意跨机来源故障绝对不得影响其余来源及一切本机免费能力**。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **权限面**     | 1. 严守 `NO_SYSTEM_KEYCHAIN`：不调用钥匙串，所有 `ssh` 固定带 `-o IgnoreUnknown=UseKeychain -o UseKeychain=no`。<br>2. CodexHost 令牌不出主进程，公网强制 HTTPS，主进程强制 5 方法只读白名单。<br>3. SSH `shell: false`，禁止前端传远端命令/SSH 标志/`ProxyCommand`；`sshHostAlias`、`host`、`username` 严格白名单正则校验（禁 `-` 开头与空白/控制/元字符）；`StrictHostKeyChecking=yes`、`BatchMode=yes`、`ClearAllForwardings=yes`；stdout/stderr 上限 64 KB。                                                                                                                                                                                                                                                                                                                                                    |
| **人工确认点** | 1. 添加 CodexHost：明确告知令牌权限范围、仅用于只读探测及 0600 本地存储位置。<br>2. 添加 SSH / frp：告知通过系统 `ssh` 只读探测且不复制私钥；未知/变更主机指纹硬拒绝，要求终端人工信任。<br>3. 删除节点：二次确认，明确仅移出看板，不动远端主机、`~/.ssh/config` 或 CodexHost 进程。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **诊断与验证** | • **诊断**：单卡可展开脱敏探测明细；主进程记 `[ComputeSlots]` 脱敏日志至 [main-diagnostic-log.ts](../../../src/main/diagnostics/main-diagnostic-log.ts)；并入 `collectFrameworkDiagnosticReport()`。<br>• **工程门禁**：单测覆盖四适配器归一化（含 `usedPercent` 换算、epoch 0 归 `null`、缺失不补 0）、`~/.ssh/config` 与 frp 地址防注入、CodexHost 401/404/503 映射、CCLink 未登录安全短路、并发去重、取消与退出清理；通过 `pnpm verify`（含 IPC 清单与 `verify:credential-boundary`）。                                                                                                                                                                                                                                                                                                                          |

---

### 10. 用户可执行的端到端验收步骤

#### 10.1 单机可验收（无需第二台电脑）

| 场景                                            | 真人操作步骤                                                                                                                                                                                                             | 预期可见结果                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S1. 免登录看本机与口径校验**                  | 1. 确保未登录 CCLink，启动 Studio，打开 **设置 → AI 与服务 → 算力位**。<br>2. 查看「本机」节点下 `agy`、Codex、Claude Code 行，等待 1 分钟后观察相对时间并点击单卡「刷新」。                                             | 1. 无登录墙，直接展示看板；CCLink 仅在来源条提示「未登录」。<br>2. 全部额度窗口统一显示 **「已用 X%」**；`agy` 未开始计时窗口显示「重置时间未知」而非 1970 年；本机 Claude Code 标 **「Studio 直用 · 仅用 Studio API Key，与本机订阅隔离」** 与「按量计费」。<br>3. 相对时间递增，刷新后变为「刚刚」。                          |
| **S2. 添加本机 CodexHost 与同机不合并**         | 1. 本机启动 `codexhost web`（监听 `127.0.0.1`），复制 Web 访问令牌。<br>2. 点「＋ 添加机器」→「CodexHost」，填入名称、`http://127.0.0.1:<port>` 与令牌，点「测试并添加」。<br>3. 观察看板并与本机 `agy usage` 对照读数。 | 1. 看板同时并排显示「本机（`local`）」与「本机 CodexHost（`codexhost`）」两个节点，**不合并**，均带来源徽章。<br>2. CodexHost 节点运行时标 **「仅经宿主/远端」**；`agy` 5h/周「已用 %」与本地实测一致；未安装的 Harness（如未装 `claude`）标「未安装」并默认折叠。<br>3. 重启 Studio 后该节点仍在，且应用启动阶段未发外联探测。 |
| **S3. CodexHost 异常态（401 / 停服 / 协议错）** | 1. 故意填入错误令牌，观察报错。<br>2. 填回正确令牌添加成功后，停止 `codexhost web` 再点刷新。<br>3. 返回工作台发起一次本机对话。                                                                                         | 1. 错误令牌明确报 **「访问令牌无效（401）」**；明文令牌不出现在诊断或日志中。<br>2. 停服后节点变为 **「不可达（CodexHost 未运行）」**，保留上次 `observedAt` 灰态快照。<br>3. 本机节点与工作台全部本地能力完全不受影响。                                                                                                        |
| **S4. 本机回环 SSH 闭环与安全拦截**             | 1. 在 `~/.ssh/config` 配一条免密环回测试 Host（或异常 Host），用「＋ 添加机器」→「SSH / frp」扫描并添加。<br>2. 尝试添加一个未知指纹或需密码的 Host，再测试删除已添加的 SSH 节点。                                       | 1. 候选列表正确展示非通配符 Host，不暴露私钥；异常 Host 明确区分「认证失败」与「主机指纹未信任」，不自动跳过指纹。<br>2. 删除需二次确认，删除后 `~/.ssh/config` 文件内容与 mtime 未变。                                                                                                                                         |
| **S5. 联动入口与诊断脱敏**                      | 1. 分别从对话运行时菜单、Owner 运行时分工、模型用量页、运行状态与诊断页点击跳转算力位。<br>2. 展开单卡诊断并复制框架诊断报告搜索邮箱与令牌。                                                                             | 1. 所有入口直达 `compute-slots`；对话菜单与 Owner 中均无跨机派工控件。<br>2. 诊断内容含时间、阶段、错误码与耗时，**零邮箱原文、零访问令牌、零原始 stdout**。                                                                                                                                                                    |

#### 10.2 需要第二台电脑的跨机验收

| 场景                                                   | 真人操作步骤                                                                                                                                                                                                                                                                         | 预期可见结果                                                                                                                                                                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **M1. 跨机 CodexHost（LAN / Tailscale / HTTPS 中转）** | 1. 第二台电脑运行 `codexhost web`（并登录至少一个 AI，含 Claude Code 订阅优先），经 LAN / Tailscale 或 HTTPS 中转暴露。<br>2. 在 Studio 填入远端地址与令牌（并额外测试公网 `http://` 应被拦截）完成添加。<br>3. 对照第二台电脑本地 CLI `/usage` 核对额度，随后断开第二台网络再刷新。 | 1. 公网 `http://` 被硬拒绝；合法地址成功展示远端主机名、版本、Harness（含 Claude 订阅标「仅经宿主/远端」）与多窗口「已用 %」。<br>2. 断网后该卡降级离线并保留上次观测时间，其余节点正常。                                            |
| **M2. 真实 CCLink 在线/离线设备**                      | 1. 在 Studio 登录 CCLink，确认第二台电脑运行在线 `chatcc-agent`。<br>2. 打开算力位看板查看 `cclink` 节点，随后关闭第二台 `chatcc-agent` 再刷新。                                                                                                                                     | 1. 无需手动添加，已配对设备自动带 `CCLink` 徽章出现，显示在线状态、Agent 版本与当前上报的单运行时，账号与额度明确显示 **「未知（当前 Agent 暂不上报）」**。<br>2. 关闭 Agent 后节点变离线，其余 CodexHost / SSH / 本机节点不受影响。 |
| **M3. 跨机 SSH 与经 frp 穿透探测**                     | 1. 第二台电脑经直连 SSH（`~/.ssh/config`）与经 **frp 映射端口**（手填 `frps:port` 与用户名）分别登记进看板。<br>2. 观察远端 Codex / `agy` / `claude` 展示；随后停掉 frp 客户端（`frpc`）再点刷新。                                                                                   | 1. 两种方式均探测成功：远端 `agy` 显示真实已用 %；远端 Codex 显示账号与额度（或实测不支持时标未知）；远端 `claude` 显示版本、如实标注登录态与「额度未知」。<br>2. 停掉 `frpc` 后明确报连接被拒/隧道断开，不无限转圈。                |
| **M4. 同机三来源并存**                                 | 让第二台电脑同时满足 CCLink 在线、CodexHost 可达、SSH 可达，点「全部刷新」。                                                                                                                                                                                                         | 看板并排展示 3 张带不同来源徽章的独立卡片，状态与额度各归各源、互不覆盖。                                                                                                                                                            |

---

### 11. 自我拷问（`/grilling` 审查）与待拍板事项

#### 11.1 主动拷问与残余风险

1. **最大未验证黑盒集中在三处（高风险，必须先小步实测）**：
   - **本机/远端 Codex `account/rateLimits/read`**：只看过 schema，从未真实调用。若返回结构变动或未登录态报错不同，需在 Slice 1 编码前用 15 分钟真实跑通一次，否则降级标「未知」。
   - **CodexHost 跨机与 Claude Code 额度**：目前只单机实测了 `agy`，未测远端 LAN/Tailscale/中转，也未测装有 Claude Code 订阅的机器 `accounts/list` 真实载荷。
   - **SSH / frp 非交互环境**：远端 `PATH` 缺失、`~/.zshrc` MOTD 污染、代理环境变量、`claude` 在 macOS SSH 下钥匙串锁定、以及 frp 断开时服务端与客户端表现差异，均属**需实测**。
2. **CodexHost Web 令牌安全面偏大（中-高风险）**：采用「直连每台 Host 存 Web 令牌」后，Studio 本地 `0600` 文件里存有能控制远端电脑的不过期令牌。虽然主进程有只读方法白名单、公网强制 HTTPS、令牌不出主进程，但一旦本机文件被其他同用户进程读取仍有风险。**后续应对**：持续跟进 CodexHost 是否给 `chc_` 只读令牌开放 `accounts/list`，一旦开放即提供迁移。
3. **CCLink 适配器切勿误触发登录或拖慢全量刷新（实现陷阱）**：核对 [cclink-remote-service.ts](../../../src/main/cclink-remote/cclink-remote-service.ts#L308-L310) 发现 `listServers()` 会直接调用 `this.auth.ensureIdentity()`。若 CCLink 适配器直接调它，未登录用户点击「全部刷新」会触发不必要的云端 refresh 或抛错。**强约束**：适配器必须先检查 `auth.isConfigured()` 与 `auth.getUser()`，未登录直接短路返回 `not-logged-in` 来源状态与空节点列表。
4. **现有 `CodexHostClient` 与 `CodexHostConnectionStore` 有两个小缺口**：核对源码发现 [codexhost-client.ts](../../../src/main/codexhost/codexhost-client.ts#L98-L113) 尚未支持外部 `AbortSignal` 取消，[codexhost-connection-store.ts](../../../src/main/codexhost/codexhost-connection-store.ts#L69-L108) 尚缺 `rename(id, name)` 和 `updateToken(id, token)`（401 后用户需要原地更新令牌而不是删了重加）。需与负责 `src/main/codexhost/` 的会话对齐补齐。
5. **UI 信息密度风险**：CodexHost 单机就会返回 21 个 Harness 插件，若一台机器展开 21 行，3 台机器就会把看板拉到上百行。**应对**：默认只展开 `ready` / 有账号 / 异常的运行时，`not-installed` 项统一折叠为「其余 N 个未安装运行时（展开）」。

#### 11.2 需要你拍板的 5 个问题（附推荐）

| #     | 待拍板问题                                     | 备选方案                                                                                                                                                                                                 | 推荐与理由                                                                                                                                                                     |
| ----- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1** | **UI 额度展示口径**                            | A. 数据层与 UI 统一展示 **「已用 X%」**<br>B. 数据层存 `usedPercent`，UI 换算展示 **「剩余 Y%」**                                                                                                        | **推荐 A**。与 Codex `account/rateLimits/read`、CodexHost `accounts/list` 原始口径一致，零换算误差，满条即耗尽更直观。                                                         |
| **2** | **CodexHost 跨机连接方式（对应调研拍板项 4）** | A. Studio **直连每台 Host**，0600 文件存 `origin + Web 令牌`（复用现有 `src/main/codexhost/`）<br>B. v1 只连本机 Host，经 Peer + `chc_` 只读令牌间接跨机                                                 | **推荐 A**。B 拿不到 `accounts/list` 额度明细，无法完成看板目标；A 已通过单机实测且有 origin 安全校验与只读白名单。                                                            |
| **3** | **SSH / frp 登记支持范围**                     | A. 同时支持 **`~/.ssh/config` 选择** + **手填直连/frp 端口**（均无密码、禁手填 `ProxyCommand`）<br>B. 仅支持 `~/.ssh/config` 选择，frp 用户先自己改 `~/.ssh/config`                                      | **推荐 A**。用户在需求中明确点名「frps 地址:端口」，手填 `host + port + username + 可选私钥路径` 改动小且零密码/零命令注入风险；高级 `ProxyCommand` 仍引导走 `~/.ssh/config`。 |
| **4** | **CodexHost 21 个插件默认展示策略**            | A. 默认只展示已就绪/已登录/异常项，**折叠「未安装」Harness**<br>B. 全部 21 项平铺展开                                                                                                                    | **推荐 A**。避免多机场景下大量 `notInstalled` 淹没真正有用的算力与额度信息，同时保留一键展开查看。                                                                             |
| **5** | **下一步执行起点**                             | A. 按第 7 节顺序立刻启动 **Slice 1（看板骨架 + 本机 + CodexHost）**，同时顺手用 15 分钟实测本机 Codex `account/rateLimits/read`<br>B. 先补齐第二台电脑把 CodexHost 跨机与 SSH/frp 全部实测完，再启动编码 | **推荐 A**。Slice 1 与 Slice 2 均无第二台电脑阻塞，可最快交付真实可看的单机闭环；Slice 3（SSH/frp）与跨机验收再结合第二台电脑推进。                                            |
