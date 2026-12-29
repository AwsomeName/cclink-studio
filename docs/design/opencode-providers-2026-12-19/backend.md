# 本机 OpenCode 多服务商后台方案

> 历史方案。凭证和账户以[现行连接设计](../studio-connections-2026-12-19/README.md)为准。保留来源差异、协议验证与费用风险。

凭证归属、授权和数据迁移以[共享密钥后台提案](../studio-connections-2026-12-19/backend.md)为准。本页保留 OpenCode 的协议、兼容性和计费核验细节。

2026-12-19 · proposed · [用户验收与原型](./README.md) · [架构宪法](../../architecture.md#架构宪法) · [ADR 0067](../../decisions/0067-local-opencode.md) · [ADR 0003](../../decisions/0003-plaintext-local-credentials.md)

## 结论与现状

**可以做，复用一个受管 OpenCode 和 ACP 后端。** 把主进程里固定的 OpenAI 请求处理扩展成三种已知连接、两种受限协议。新增代码都在桌面端，模型服务商各自负责身份、额度和结算。不新建云端网关、不改 CCLink 登录、远程 Agent、桌面订阅与权限档，不把第三方 Key 交给 CLI。原型不改变现行 ADR 结论。实施前将拓展的目的域和凭证范围写入 ADR 0067 的补充提案，按确认范围落地。

| 已检查的位置 | 当前行为 | 改动边界 |
| --- | --- | --- |
| [共享契约](../../../src/shared/opencode.ts) | 单 Key、GPT 模型正则、全局推理强度 | 按固定来源区分操作和选项，不允许自由 URL、包名或额外请求头 |
| [组件管理](../../../src/main/runtime-components/opencode-manager.ts) | 验证 OpenAI 模型，逐轮读取全局选择，现有安装和会话目录 | 保留安装器。每家独立连接状态、凭证代次和新会话偏好。运行时读取已绑定选择 |
| [ACP 启动](../../../src/main/agent-core/backends/opencode-acp.ts) | 只启用 openai，模型探测、默认模型和小模型固定 | 每轮只配置选中来源的内置适配器，扩展真实能力探测，继续禁用额外推理 |
| [本机请求入口](../../../src/main/agent-core/backends/opencode-openai.ts) | 限定 Responses、store=false、流式、工具白名单 | 保留原校验，另建严格的 Chat Completions 请求和流解析。每轮只能选择一个固定上游 |
| [后端](../../../src/main/agent-core/backends/opencode-backend.ts) · [AgentBridge](../../../src/main/agent/agent-bridge.ts) | 会话恢复、MCP、终态与计量标签，计费确认仅传模型名 | 保持单一生命周期，加入来源、绑定版本、计费目标、恢复检查和按请求计量 |
| [设置页](../../../src/renderer/src/components/settings/opencode-settings.tsx) · [交接菜单](../../../src/renderer/src/features/agent-composer/HandoffMenu.tsx) | 一个连接和手动入口 | 统一读取脱敏状态。搜索跳转、菜单、设置复用同一选择动作 |

## 一次发送的实际路径

~~~text
设置页 ──现有受限 IPC──→ RuntimeComponentManager / OpenCodeManager
                         ├─ CredentialService 读写专用凭证
                         └─ 官方只读验证、兼容目录、组件任务
输入框 ──现有会话命令──→ AgentBridge / AgentRuntime 核验会话绑定、审批和队列
                         └─ local-opencode 获得单轮固定配置，建立 ACP 进程
                              ├─ 模型请求 → 单轮本机入口 → 唯一官方域名
                              │                             └─ 真实用量 → 现有用量服务
                              └─ Studio MCP → 现有授权 broker → 现有工具执行与回执
~~~

1. 在创建会话或显式选源时，主进程校验普通本地工作空间、可用模型、凭证代次和当前组件。生成固定的会话选择。未选择时只展示选择器。新会话默认值只读取一次。
2. 发送前核对绑定、版本指纹、活动操作、附件与工具能力。Go 检查用量。费用确认通过后，按当前会话构造一份不可变的单轮使用授权。确认后再次核对代次和取消信号，防止确认期间被另一个窗口改动。
3. 每轮重新创建独立进程、MCP 授权和回环入口。模型服务只接受本轮令牌、指定路径、当前模型和 Studio 提供的工具集合。主进程逐次校验授权，最后一步才将真实 Key 加入固定 HTTPS 请求。禁止重定向。CLI 看到的仅为临时令牌。
4. 每个上游请求单独采集用量。一次任务可能因为工具调用发生多次推理。Go 在每个新推理请求前重新检查限额，不能只检查第一条。接到权限拒绝、断流、超限或取消，停止后续推理，不重放已完成的工具。已发出的请求可能计费。
5. 终态由现有 AgentRuntime 产生一次。等待正在执行的工具完成取消或给出实际状态，然后释放进程组、连接、令牌、监听和锁。重建窗口仅重新订阅，应用退出撤销费用确认。恢复时重新检查原生会话，拒绝跨来源加载。

## 服务商契约与事实核验

固定来源 ID 与固定上游一一对应。下列为拟采用协议，需用 Studio 登记的实际 CLI 构建验证。网页文档反映公开接口，不能替代该版本兼容性测试。

| 来源 | 保存前只读校验 | 推理路径与关键要求 |
| --- | --- | --- |
| openai | [GET api.openai.com/v1/models](https://platform.openai.com/docs/api-reference/models/list)，沿用现有兼容列表 | 继续 POST api.openai.com/v1/responses。固定所选模型、stream、store=false、原有 Responses 工具结构和 response.completed 计量 |
| deepseek | [GET api.deepseek.com/models](https://api-docs.deepseek.com/api/list-models/)。余额仅在主动查看时可选查[官方余额](https://api-docs.deepseek.com/api/get-user-balance/)，余额失败不等于密钥失效 | [POST api.deepseek.com/chat/completions](https://api-docs.deepseek.com/api/create-chat-completion/)。核验流式增量、函数参数拼接、工具调用 ID、思考回传及末帧 usage |
| opencode-go | 个人 Key 请求 [GET opencode.ai/console/api/v1/models](https://opencode.ai/docs/console/api/models/)，仅保留 opencode-go 集合。再查 [GET opencode.ai/inference/go/v1/usage](https://opencode.ai/docs/console/go/)，确认当前 Key 被覆盖 | 根据[官方客户端接入路径](https://opencode.ai/docs/console/harnesses/)优先 POST opencode.ai/inference/go/openai/v1/chat/completions。使用真实产品 User-Agent 和每个原生会话段稳定、不含路径的随机 x-opencode-session。禁止退回不含 go 的按量路径 |

**Go 的可行性边界**

- [Go 订阅说明](https://opencode.ai/docs/console/go/)支持编码助手场景。只用于用户主动发起的本地编码会话，不拿订阅做批量服务、后台机器人、自动摘要、标题或其他平台任务。原型里的 Go Key 指个人 API Key。服务账号、其他成员与套餐的覆盖规则有差异，资格由 usage 接口确认。
- 公开模型目录可能无需认证。只用公开目录不能证明订阅有效。验证先按只读权限查成员模型列表，区分模型读取权限不足、工作区策略屏蔽、无 Go 资格、额度窗口受限。401 引导换 Key，403 按具体接口解释，不能把所有 403 都判成未订阅。仅能取得公开目录时不降级成「已验证」。
- 订阅用量展示 rolling、weekly、monthly 的已用比例和各自重置时间。以服务端状态判断受限，遇到缺失、未知结构、超时或限流暂停，保留旧读数并标记过期。页面刷新与发送前查验分开，菜单打开不发请求。重置时间到达后重新查验，不自动发送。
- Studio 不自动选择其他连接。Go 自身可能按控制台 Use balance 策略扣款。用量预查无法消除其他设备并发、单请求越过窗口和策略变化。首发告知并链接控制台。若[推理响应](https://opencode.ai/docs/console/api/inference/)明确回报余额结算，显示实际来源，暂停后续模型请求并引导用户核对。缺失来源显示未知，绝不标注为订阅内免费。若要求严格零额外扣费，需要可核验的服务端约束，单靠本地开关做不到。

**模型和协议兼容**

- 每个发行版本独立维护已实测的来源、模型 ID、协议、可用推理选项、图片、工具调用、上下文限制及兼容恢复范围。上游元数据不能动态指定执行包、上游域名或任意 SDK。服务端可见集合 ∩ 已验证 CLI 能力 ∩ Studio 工具兼容表，按连接显示。某家无可用模型时不阻塞另两家。
- [DeepSeek 官方 OpenCode 接入](https://api-docs.deepseek.com/quick_start/agent_integrations/opencode/)能证明上游有驱动。还要验证隔离 ACP 启动时能否注入本地地址并禁用其他服务。先用临时 Key 和回环假服务抓测试流量，检查实际路径、模型 ID、工具结构、默认请求、恢复及二次外连。禁用自动安装包、插件、外部配置和原生工具。探测不通过就禁用该组合，不能绕过 Studio 让 CLI 拿真实 Key。
- 对 Chat Completions 必须校验 tools[].function.name 和 tool_choice，禁止原生、联网、外部 URL 引用等未批准输入。限制请求大小、模型、输出长度和协议字段，按支持范围申请流式 usage。既有工具上限 128 仅是上界，实际取模型限制与作用域交集。工具参数和结果只在原调用范围流转，不放进日志。
- [DeepSeek 思考模式](https://api-docs.deepseek.com/guides/thinking_mode/)有携带工具时的历史推理回传要求。让已验证的 CLI 适配器维护原生上下文，不在 Studio 消息、诊断、跨服务商交接或计量中另存推理内容。先测关闭思考的可用组合；若启用思考时多轮调用及恢复不可靠，隐藏该选项。Go 的格式转换也须单独测试。
- 本机入口只绑定 127.0.0.1 随机端口。除当前模型调用外不代理任何 URL，拒绝未授权请求及模型、工具、会话不匹配。不转发 CLI 提供的 Authorization、代理头、Cookie 或任意附加头。固定超时，限制错误体和流缓冲，拒绝自动重试可能已付费的请求。

## 状态与数据迁移

| 唯一所有者 | 保存内容及写入规则 |
| --- | --- |
| RuntimeComponentManager 下的 OpenCodeManager | 安装任务、版本指针、受支持能力、新会话默认连接及按来源偏好。使用现有目录和原子写入。连接健康、用量快照、轮次借用和费用确认常驻主进程内存 |
| CredentialService | 保留 agent:opencode:openai，新增 agent:opencode:deepseek 和 agent:opencode:go。凭证附加非密钥派生的随机 revision，替换成功才改变。通用查看、导出和编辑不可绕过专门操作 |
| AgentBridge、会话存储和 AgentRuntime | runtimeBinding 仍为 acp/opencode。给原会话段元数据增加固定选择、恢复指纹和绑定版本。队列携带绑定版本，调度时复核。没有第二份活动轮次状态 |
| OpenCode 原生目录 | 只持有原生上下文。新会话按 workspaceKey、会话段、providerId、credentialRevision 隔离。Go 另存随机会话标识，重启同段复用，换段生成新的 |
| 现有模型用量服务 | 按请求 ID 去重，无上游 ID 时用本轮本地请求 ID。记录提供方、模型、输入输出、缓存、推理统计和服务端明确给出的费用及单位。缺失不补零。账单与订阅窗口另列 |
| renderer | 表单输入、当前选中项、弹窗及只读状态。离开或提交时清空明文，不在全局 store、普通设置或持久快照保存 Key |

**共享契约草案**。在现有 runtimeComponents.openCode 判别联合上演进，沿用 trusted renderer 检查和 Zod strict 校验，使用现有会话命令处理对话选择。安装与订阅查询不启动 Agent。

~~~ts
type Provider = 'openai' | 'opencode-go' | 'deepseek'
type OpenCodeEffort = 'default' | 'low' | 'medium' | 'high' | 'xhigh'
type Selection =
  | { provider: 'openai'; model: string; effort: OpenCodeEffort }
  | { provider: 'opencode-go'; model: string }
  | { provider: 'deepseek'; model: string; thinking: 'default' | 'off' | 'on' }
type ConnectionAction =
  | { action: 'verify'; provider: Provider; key: string; expectedRevision: string | null }
  | { action: 'remove'; provider: Provider; expectedRevision: string }
  | { action: 'refresh'; provider: Provider; scope: 'models' | 'usage' }
  | { action: 'select'; selection: Selection; expectedRevision: string }
  | { action: 'setDefault'; provider: Provider | null }
  | { action: 'open'; provider: Provider; page: 'keys' | 'usage' | 'credits' | 'subscription' }
type BoundSelection = {
  selection: Selection
  credentialRevision: string
  bindingVersion: number
  compatibilityId: string
}
~~~

- status 为唯一脱敏投影，返回组件状态、默认值、逐连接配置状态、可选模型及能力、最近检查时间、用量窗口、结构化错误和恢复动作。保留现有 status/check/install/cancel。主进程验证动作与服务商组合、固定外链枚举及模型列表。禁止 UI 传 URL、原生命令、费用结论或决定可用权限。
- 每家验证请求带代次，迟到结果不得覆盖新值。提交串行比较 revision，失败保留旧值。活跃轮次和待审批期间禁止替换对应凭证；共享组件变更则等待所有轮次结束。密钥变更撤销对应授权，清除缓存，使已排队的旧请求失效。若凭证已落盘而偏好写入失败，按凭证代次重新投影，要求重新选择，禁止沿用旧授权。
- 费用确认指纹含工作空间、会话段、服务商、模型参数、目的域、费用说明版本和凭证代次，不能以模型名推断费用。保留现有本机受限明文凭证策略，不用系统钥匙串。完全访问档下同用户可读文件的既有边界保持，不能声称可隔离任意同用户进程。
- 工具沿用 AgentToolAuthorizationBroker、五档权限、现有自动审批规则、我的空间逐条授权、人工专属操作和工作空间范围。更换来源不解锁工具，不复制旧的一次性决定。不能可靠地执行前授权时拒绝调用。严禁通过原生 shell、插件或项目配置绕过授权。

**升级、重启和回退**

1. 旧 OpenAI 凭证原位保留，首次赋予稳定代次，不复制明文。读取旧偏好为 OpenAI 新会话值。旧版仅有 OpenAI 的用户保留该默认项。全新用户没有默认，首个 Key 保存成功后提示主动设置。
2. 只有可证实由单来源旧版创建的 OpenCode 会话才允许映射到 OpenAI。若原生会话目录、账户连续性或原模型缺少证据，显示原记录、要求重新核对选择。无法确认的旧历史不随新 Key 发送，必要时保留只读并新建。新格式缺字段、未知 provider 或损坏记录一律阻断，不能当旧版处理。
3. 会话持久层必须先完成旧客户端兼容性试验。旧程序只识别 acp/opencode，可能把新来源当 OpenAI。需要旧端明确拒绝的存储版本或独立受版本保护的会话分区。验证真实旧版不会读错、覆盖或交接新数据后才允许降级。无法保证时只在新版内停用相关连接，保留历史，禁止直接回退到会误读的构建。
4. 更新前验证原生数据可恢复。重启先恢复绑定，校验目录归属、版本兼容、凭证代次、模型能力和来源，再请求计费授权。校验失败保留旧历史，不降级到 OpenAI、不自动重建或重放。诊断仅收集脱敏类别、版本、阶段、匿名 ID、耗时、拒绝原因和进程退出结果。

## 实施前验证与放行

| 层次 | 检查 | 通过证据 |
| --- | --- | --- |
| 协议与安全 | 用真实受管版本逐个探测 OpenAI、DeepSeek、Go。回环模拟成功、缺帧、工具反复调用、错误域名、无效头、重定向、断流和恶意项目配置 | 脱敏记录确认只有本轮目标、模型和预期工具，工具环境无真实密钥，无额外模型调用或自动重试 |
| 会话与恢复 | 同模型两来源并行、排队后换 Key、多窗口并发替换、重启、升降版本、组件更新失败 | 各自会话目录、请求归属及授权正确，无串发、误恢复、重复扣费请求或重复工具写入 |
| 权限与生命周期 | 覆盖既有五档自动决策、严格档拒绝和允许、完全访问项目外写入、人工专属操作、审批中停止、退出重启 | 核验磁盘、命令、审批和取消后的实际结果。停止后无残留进程、令牌或额外外发 |
| 设置与可用性 | Electron 验收无 Key 入口、跨页安装更新、兼容模型筛选、离线、403、429、超限、密钥删除 | 一个服务商故障不阻塞启动、其他来源或其他 Agent；默认与当前会话状态一致 |
| 三个真实账户 | 获明确付费测试授权后，分别用单独测试账户、一次性项目执行短对话、一次工具、续聊、停止并核账 | OpenAI 平台核对项目使用和赠金，DeepSeek 核对直连记录，Go 核对窗口、实际计费来源及余额。无对应凭证或账单证据则标待验，不发布支持声明 |

先完成受影响类型、单测、smoke 与真实 CLI 兼容性验证，再按产品验收表逐项核对。性能重点观察 Go 的每请求预查延迟、工具流式调用和组件探测耗时。若预查成为瓶颈，先查是否有服务端硬约束，再考虑减少查询。不能靠跳过权限或费用确认改善体验。
