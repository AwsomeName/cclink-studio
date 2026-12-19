# 服务商密钥复用 · 后台方案与迁移

2026-12-19 · 已确认方案 · [实际验证与限制](./implementation.md) · [产品验收](./README.md) · [离线原型](./index.html) · [架构宪法](../../architecture.md#架构宪法) · [本机凭证策略](../../decisions/0003-plaintext-local-credentials.md) · [本机 OpenCode](../../decisions/0067-local-opencode.md)

## 1. 设计决策

用户可从密钥详情或 Agent 设置发起同一个关联动作，反向列表由同一组关联计算。每把已保存的 Key 只有一个凭证记录，功能只引用 ID。认证、允许用途、功能开关、模型默认值、已建立会话和费用许可各有明确边界。整个方案只涉及桌面，不引入服务端、云同步、系统钥匙串、后台模型网关或新运行时。

此版取代[上版后台提案](../opencode-providers-2026-12-19/backend.md)中「每个服务商只存一把 OpenCode 专用 Key」和由组件管理器统一管理模型连接的部分。保留其受限协议、会话隔离、用量和失败处理约束。不能把这份设计视为已批准的架构例外。实现前为 ADR 0067 的新增域名、凭证复用和 Claude 进程边界补充提案。

### 现状与直接缺口

| 当前源码 | 应调整的位置 |
| --- | --- |
| [SettingsService](../../../src/main/settings/settings-service.ts) 用 agent:default 管理内置 Claude 的单个 Key，保存时比较 provider 与地址 | 迁移时冻结实际服务商和可信目的域。保存另一家时不得覆盖旧连接，更不能沿用上家密钥 |
| [core-services](../../../src/main/runtime/core-services.ts) 中搜索仅当全局 provider 为 deepseek 时读取 agent:default，另有 [own 与 agent 模式](../../../src/shared/web-search/web-search-types.ts) | 将跟随 Claude 当前选择改为引用原来的 DeepSeek 凭证。保留搜索独立 Key、验证状态、来源开关、已用量与月上限 |
| [OpenCodeManager](../../../src/main/runtime-components/opencode-manager.ts) 目前直接读取 agent:opencode:openai | 保留安装、版本、使用中状态及协议探测。模型来源从已核准的会话选择取得 |
| [本机凭证服务](../../../src/main/credentials/credential-service.ts) 的 consumersFor 以 ID 前缀推测用途 | 新密钥使用真实绑定的反向投影。旧 GitHub、数据源、扩展等沿用原领域。不能根据名称猜身份 |
| [凭证 IPC](../../../src/main/credentials/credentials-ipc.ts) 已保护原 OpenCode Key，但其他旧记录还有通用查看、复制、写入路径 | 新用途必须统一经过同一变更检查。保护新记录与迁移别名，覆盖旧设置写入、清空、重载、导出和调试路径 |
| [内置 Claude 环境](../../../src/main/agent-core/runtime/claude-process-environment.ts) 使用 ANTHROPIC_API_KEY 和 ANTHROPIC_BASE_URL | 现状与 OpenCode 的本地请求入口不同。必须单独核验共享密钥不会被命令、MCP、子进程和重定向获得 |

## 2. 所有权与持久化

~~~text
服务商与密钥 ─┐
Agent 与模型 ─┼─→ 现有共享 IPC 契约 → 主进程校验与串行变更
联网搜索 ─────┘                        ├─ CredentialService   凭证、版本和用途关联
                                       ├─ SettingsService     偏好与默认连接
                                       ├─ WebSearchService    开关、限额和使用记录
                                       └─ RuntimeComponentManager   安装和版本能力

用户发送 → AgentBridge / AgentRuntime 固定本次选择并核授权
          → 只在对应适配器得到当前用途所需的调用权限
          → 服务商固定端点 → 现有用量服务与本轮终态
~~~

**凭证与关联**。在 CredentialService 内新增受限的服务商记录与用途关联操作。建议使用现有 [PlaintextCredentialStore](../../../src/main/credentials/plaintext-credential-store.ts) 的版本化结构，单次提交密钥、元数据与授权边，不新增第二个秘密文件。现有文件严格约束 schemaVersion、字段和凭证 ID。实施前验证老版本读取行为，不能直接向 v1 塞未知字段。优先以 v1 兼容的受保护凭证 ID 和严格字段表达模型凭证及绑定，只有读写和回退验证通过才采用。若需新 schema，必须先交付向前识别和安全回退，再启用迁移。不得让未识别的版本拖垮其他功能凭证。

**建议的逻辑结构**，字段名用于讨论，存储编码在契约评审时固定。

~~~ts
type Provider = 'deepseek' | 'openai' | 'opencode-go' | 'anthropic'
type Consumer = 'managed-claude' | 'local-opencode' | 'web-search'

type Connection = {
  id: string                  // 主进程生成，与密钥内容无关
  provider: Provider          // 创建后不可改服务商
  label: string               // 服务商内唯一的本机名称
  revision: string            // 替换密钥或重新创建时更新
  secret: string              // 只驻留受限凭证记录，绝不进入 DTO
}
type Binding = {
  consumer: Consumer
  provider: Provider
  connectionId: string
  generation: string          // 更换、解除后重新绑定都必须换代
}
type Preference = {
  consumer: Exclude<Consumer, 'web-search'>
  provider: Provider
  generation: string
  modelId: string
  options: ValidatedModelOptions
}
~~~

每个 (consumer, provider) 最多一条 Binding，一把 Key 可被多个用途引用。默认项按运行环境引用一条已验证的绑定。每次运行检查关联、版本、所选模型和能力。改名不换代，删除后重新建同名记录也不能恢复旧授权。计量标识使用稳定 ID 和版本，显示历史标签，不记录 Key 前缀、摘要或后缀。

**偏好与开关**。SettingsService 只保存无密钥的偏好。WebSearchService 保持对搜索行为的唯一解释权，搜索启用必须同时满足原开关、绑定有效、该版本单独验证、月限额和原访问策略。变更后先使旧引用不可执行，再更新偏好。若多文件中途崩溃，旧引用因版本不匹配永远不能生效，重启重新投影并提示重选。安装任务由组件管理器负责，不要求有凭证。UI 只保留短时表单、选择、对话框与可丢弃投影。

## 3. 统一命令与状态转换

沿用现有 preload 白名单和 IPC 声明源。密钥操作归 credentials 的受限子契约，OpenCode 组件契约仅保留程序操作，模型选择和会话创建沿用各自领域。逐项迁移旧调用方，短期兼容入口委托同一主进程命令；新旧契约不能同时拥有写入逻辑。

| 动作 | 主进程校验与结果 |
| --- | --- |
| list / describe | 仅返回随机 ID、别名、已保存、按用途验证状态、当前绑定和版本、可用操作。读取状态不发网络请求 |
| add / verify | 固定 provider 和实际目的域，拒绝调用者指定 URL。只在用户提交后校验。相同服务商同一值已存在时建议复用，不跨服务商试探 Key。验证不复制到另一用途 |
| previewChange | 计算旧、新连接、受影响的默认项、关联数量、活动任务、排队消息、待审批与会话数。返回单次有效的变更标识与状态版本，绝不返回密钥 |
| bind / unbind | 两个入口使用同一动作。核对用途白名单、兼容性、原绑定版本；对受影响用途保留互斥锁。先确认费用来源，再变更用途。仅在用户勾选时修改默认 |
| rotate / remove | 比对变更标识、版本、活动占用及真实影响。候选值短时驻内存，验证失败清除。替换时保留全部引用，撤销旧授权并暂停需独立验证的搜索。删除时同一提交解除全部引用 |
| select / setDefault | 主进程从能力集合校验模型和选项。只影响新会话。未安装时允许保存待核对选择，安装后必须再次检查 |
| refresh / test | 只读取当前提供方有界目录或用量。明确区分「验证密钥」「验证并启用搜索」「发送测试消息」。后两者可能收费，禁止自动探测推理 |
| start / resume | 现有 AgentBridge 核对工作空间、会话段、绑定代次、密钥版本和模型。失败保留历史与草稿，不退回首个可用账户 |

**并发和取消**。验证和提交分离，慢返回携带操作代次，无法覆盖后续请求。执行时按稳定顺序占用受影响的凭证和绑定，锁内再次读取版本、检查冲突。确认框打开期间不长期占锁。旧视图收到 STALE 时刷新并重新预览，不重放用户操作。解除用途只检查对应任务，替换或删除整把 Key 需检查所有引用。活跃搜索请求也算占用，不能只看 Agent 面板。停止等待真实终态和进程回收。窗口刷新仅重新订阅，退出释放监听、令牌和检查任务。凭证变更广播只含版本和受影响 ID。

**可诊断错误**。至少区分缺凭证、账号未授权、模型不可见、版本不兼容、用途未授权、验证超时、额度用尽、额度未知、正在使用、变更过期和写入失败。错误提供恢复动作。日志仅限服务商、用途、阶段、匿名 ID、错误类别以及耗时；不收集请求头、请求体、搜索词、原始错误、环境、密钥或手写交接正文。

## 4. 按用途取用，不能跨域

发起调用时，主进程解析已绑定的 ID 和用途，得到不可跨运行时使用的短期调用授权。校验固定服务商、目标路径、请求结构、模型、版本、连接代次和活动轮次。不能提供 resolveKey(id) 给 renderer，也不能把用户填写的地址或模型服务端下发的 URL 当作凭证目的地。固定 HTTPS 上游拒绝重定向，不能把官方密钥自动交给自定义地址。

| 使用方 | 约束 |
| --- | --- |
| 内置 Claude Code | DeepSeek 官方使用 Anthropic 兼容地址，保留 Anthropic 原生和既有专用配置。优先为共享官方凭证验证受限本机转发，子进程使用短期令牌，只转允许的 Messages 和必要的计数请求。必须评估 SDK 的认证头、模型别名、原生工具、启动请求、流式工具调用、取消、子进程继承和现有隔离策略。若固定 CLI 不兼容，保留原单用途配置，暂不向它开放新增共享；不得静默把共享 Key 写入可继承环境 |
| 本机 OpenCode | 每轮只启用当前服务商，隔离 HOME 和配置。沿用受限回环与 Studio MCP，OpenAI 使用 Responses，DeepSeek 与 Go 依上版协议实测 Chat Completions。只有 Studio 允许的函数可见，仍由 AgentToolAuthorizationBroker 在执行前授权。实际模型支持与思考模式按兼容表开放 |
| 联网搜索 | 搜索和抓取由 WebSearchService 在固定官方地址执行，仍由其统计月上限和访问来源。主进程只在发出请求时使用密钥。模型、网页、外部 MCP、Bot 和科技日报不获得密钥。更换模型服务商不会改搜索账户 |
| Go 订阅 | 只验证所选个人 Key 的 Go 资格、目录和用量。使用真实 User-Agent 和会话段稳定标识。查不到用量或超限时暂停，分开缓存各凭证版本。服务端 Use balance 仍可能引起扣款。禁止自动切换其他连接或余额路径 |

保留工作空间权限五档、人工专属边界、权限自动决策、已授权范围和按轮次控制。费用授权以会话段、工作空间、目的域、用途、凭证版本、绑定代次、模型及参数为维度，只驻内存。切换服务商或 Key 一律新建会话，只有同一连接且格式兼容时才支持原地换模。原生 session 目录按绑定隔离。旧授权、会话历史和排队消息不会自动套到新账户。完全访问档仍有本机同用户可读取受限明文文件的边界，不能承诺系统级凭证隔离。

**参考接口**：[DeepSeek 对接 Claude Code](https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/) · [DeepSeek 对接 OpenCode](https://api-docs.deepseek.com/quick_start/agent_integrations/opencode/) · [Go 订阅](https://opencode.ai/docs/console/go/) · [成员可用模型](https://opencode.ai/docs/console/api/models/) · [上版协议约束](../opencode-providers-2026-12-19/backend.md)。上游说明不代表 Studio 固定版本已经验收。

## 5. 旧数据迁移和回退

**不要求用户重输已有 Key。** 首次启动只在主进程读取 Studio 自己的记录和原有配置，离线计算迁移，不扫描用户目录或 CLI 个人登录，不访问历史钥匙串，不发送网络请求。原有密钥在本机原位转换或在同一个原子提交内变更记录 ID，不做双写。

| 原状态 | 目标状态 |
| --- | --- |
| agent:default 的 provider、协议和有效地址确认为官方 DeepSeek | 建立 DeepSeek 主账户并只绑定内置 Claude Code，保留原模型偏好。若搜索原本有效地沿用它，再增加搜索引用 |
| 搜索来源为 agent，但原来没有有效 DeepSeek 凭证 | 显示缺连接，保留计数和范围。以后添加 DeepSeek 也不自动启用 |
| extension:deepseek-search:default 为独立来源 | 建立单独的搜索专用记录。原来使用 own 时恢复原绑定；若只是留存备用则不擅自授权。转模型用途需用户主动选择并验证 |
| agent:opencode:openai | 复用原记录，仅绑定本机 OpenCode 的 OpenAI，保留偏好。不影响 ChatGPT 登录 |
| 自定义地址、代理地址、未知类型、孤立记录 | 保留原用途和隔离状态。只有可信固定目的域可转为可复用连接，不凭密钥格式或用户别名判定提供方 |
| 多条历史记录恰好相同 | 不因值相同合并原来独立的替换和删除语义。可让用户预览后主动合并。正常新增引用永远不复制明文 |
| 旧会话只有运行时标识 | 只在能证实原来源、绑定、账户连续性和原生会话归属时恢复。否则保留历史并提示重新选择、新建会话，不能套用新默认 |

1. 写入前验证旧记录、固定域和上一次迁移状态。迁移凭证与引用一次提交。仅保留无秘密的迁移进度，按原 ID 建立稳定映射，重启可重入，不重复生成凭证。
2. 无密钥偏好按映射恢复。新旧路径只能有一个写入者，迁移未完成时不启用新绑定。失败保留可读历史及原版本恢复能力。对损坏或无权限的凭证库沿用现有故障处理，禁止用空库覆盖原文件。
3. 处理旧设置保存、清除所有、热重载和窗口并发。通用 set/remove/reveal/copy 不能绕过共享记录的保护。全量清空属于独立高影响操作，走同一影响检查与撤销路径。
4. 回退首先在兼容版本内停止新增用途，保留历史。真实旧程序若会读错、隔离或改写新记录，禁止直接启动该程序处理新数据。只有能够无损表达的旧单账户关系才允许反向转换。必须验证不会把新账户的对话路由到旧 agent:default。

## 6. 验收次序

| 可见功能 | 工程验证 | 尚需现场证据 |
| --- | --- | --- |
| 旧用户打开设置，原密钥、独立搜索、原模型均保留 | 覆盖共有、独立、禁用、无效、旧 OpenAI、自定义地址、异常中断、迁移重入、旧版回退，检查明文记录数量 | 隔离 Electron 打开升级前后的同一数据样本，原功能可操作，启动无第三方请求 |
| 一把 DeepSeek Key 可在两个 Agent 和搜索中复用 | 模拟服务检查实际目的域、协议、权限和计量归属。检查密钥对 UI、日志、工具子进程、导出和非目标端点不可见 | 经授权的测试账户完成三条独立请求，核对费用，严格拒绝不写盘、允许后写盘、停止后无追加调用 |
| 换一项或换整把均有清楚影响 | 两窗口交叉替换、迟到验证、活动轮次、排队、搜索中途、重启、解除再绑定同一 Key | 旧会话不向新账号发送，独立搜索用量不归零，其他功能不受误伤 |
| Go 账户与 OpenAI 不串用 | Go 资格与限额、状态未知、不同密钥缓存隔离、无隐式重试、安装升级和取消 | 真实受管 CLI 核对实际收费来源及上游使用记录，缺少账单证据不得宣称已抵扣 |

实现顺序建议先完成现有数据的无损接入，再分批开放深度复用和其他服务商。高风险项是旧数据回退、内置 Claude 的密钥隔离和跨会话续接。可在不影响其他用途的情况下逐项关闭不通过的组合。本文是设计与验收条件，不是实现通过记录。
