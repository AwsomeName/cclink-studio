# CCLink Studio 架构说明

> 当前事实源。最后更新：2026-12-27。

## 结论

CCLink Studio 是 CCLink 唯一的 GPL-3.0-only 桌面 App。它不是“开源壳 + 商业覆盖层”两套桌面产品，也不拥有独立于 CCLink 云服务的账号体系。

本仓库提供本地优先的工作台，以及按需登录的 CCLink 托管远程客户端。本地工作区、浏览器、文档、Android、Terminal、Agent、数据源和 MCP 能力免费且免登录；用户可在右上角主动登录或注册 CCLink，只有使用托管远程服务时才要求登录。CCLink 云服务与远程 Agent runtime 仍独立部署/发布，远程服务的授权和收费由服务端事实源强制。

**产品定位**　Studio 是以项目为中心、让人与 AI 共同完成工作的本地优先桌面工作台。项目保留资料和工作现场，用户可以亲自操作、与 Agent 协作或向项目 Bot 交办，再回到原始资料和成果核验。

**已确认的产品方向**　用户按项目组织和定义工作能力，工作模式是其中一类能力。交办与 Bot 保持直达。详见[项目能力与自定义侧栏](features/workspace-capabilities.md)和 [ADR 0083 提案](decisions/0083-workspace-capabilities.md)。开发版共用 `CapabilityGrid` 和 `WorkspaceState` 的 `layout.capabilities`，原有能力负责各自的执行与状态。旧的 `hiddenWorkModes` 只用于兼容读写。操作见[左侧导航](features/unified-left-navigation.md)。

**授权边界**　一个 Studio App，本地能力永久免费免登录，CCLink 托管远程服务按入口登录并由服务端收费。

## 项目边界

- Studio 独立拥有桌面 App、生命周期、本地 Agent 内核和可选远程客户端。
- 独立维护的 CCLink 业务云提供桌面登录、续期、设备配对、业务同步及权益。源码拆分未切换生产部署。统一账号服务目前只完成隔离联测，Studio 保持现有业务云入口。
- [远程 Agent](https://github.com/AwsomeName/agent) 独立维护和发布，安装包为 `chatcc-agent`。开发分支、npm 包和设备实装版本分别核实。
- 旧移动端仓库中的副本与旧商业层只作历史参考。各仓库独立构建，Studio 不依赖相邻检出或内部协作资料。详见 [项目边界](../AGENTS.md#项目边界)。

## App 开发台的后台任务

重画与开发从界面创建同项目的普通本地会话，复用会话协调器、AgentBridge 和当轮工具授权。运行状态归 AgentRuntimeStateStore，功能目录中的重画与开发记录保存范围、运行标识和回执。跨功能合批共用一次运行，各功能分别回传。运行结束缺少回执时仅提示「已结束，未回传」，由用户查看过程或显式重试。

宿主将回传工具绑定到已派发的任务、会话和运行。独立工作树仅改变执行目录，账本按宿主核验的工作空间主根读写。确认与撤回定稿、拍板歧义、本人走查和最终签收仅开放界面操作。持有普通文件写权限的 Agent 仍有可能改写磁盘，防代签依靠产品约定和摘要、签名校验，不构成硬沙箱隔离。

## Bot 与项目交办

- [ADR 0096](decisions/0096-global-bot-fixed-workspace.md) 定义统一的 Bot 督导内核。
  当前只开放项目 Bot，从顶栏右侧进入。`BotSupervisorRuntime` 按项目隔离状态，执行会话由宿主签发和核验。
- [ADR 0097](decisions/0097-project-affairs.md) 定义独立的项目交办。项目中的 `交办/` 工单由
  `ProjectAffairFiles` 与 `ProjectAffairHarness` 管理。交办入口可以独立使用，Bot 通过 `BotAffairBridge`
  复用同一执行链路。遇到旧员工日志目录时跳过，原文件保留。
- 两个入口均沿用主进程的工具授权、资源归属与任务范围校验。

## 架构宪法

本节是 CCLink Studio 后续设计、实现和评审的最高工程约束。功能文档只能细化这些原则，不能覆盖这些原则；与本节冲突的实现不得以“先上线再治理”为理由合入。

### 1. 单一产品边界

- Studio 是本地优先的 Electron 桌面工作台，必须可以单仓库、免 CCLink 账号启动并完整使用本地能力。
- CCLink 账号、设备/消息网络和 RemoteProvider 是 Studio 内置但可选、可降级的远程功能域；不得成为默认启动前置条件。
- 登录只在用户主动进入 CCLink 托管服务入口时触发，包括右上角账号入口和远程面板。禁止全局 LoginPage 守卫。顶栏登录及账号恢复均不登记远程设备、不请求配对列表。纯账号会话需用户明确连接后才能用于远程工作空间。
- 恢复历史登录 Session 本身不得启动 CCLink realtime；当前为远程工作空间、项目条仍有打开的
  远程工作空间，或用户明确进入远程入口时，才构成连接理由。当前激活本地工作空间与后台仍有
  打开远程工作空间可以同时成立，诊断不得把两者混为一谈。
- 客户端 entitlement 只能显示提示，远程服务授权与收费必须由服务端强制；开发模式和网络错误不得形成正式授权结论。
- renderer 不得直接依赖官方实现、Node.js 或主进程内部模块。
- 产品、工程和持久化领域统一使用“工作空间 / workspace”，不把“项目 / project”
  作为同义状态对象。当前 `projectId`、`project.json`、`ProjectStrip` 和
  `ProjectOpsService` 是待迁移兼容命名；新增代码不得继续扩散，迁移必须通过
  双读、单写新格式和回滚保护现有用户状态。

### 2. 最小权限与不可信内容隔离

- renderer、内嵌网页、用户文档、网页下载和 Agent 输出都按不可信输入处理。
- preload 只暴露完成当前界面职责所需的最小 API；主进程必须校验 sender、参数和资源作用域。
- HTML、Markdown、SVG、网页内容不得未经清洗进入拥有高权限 preload 的执行上下文。无法证明安全时，必须放入无 preload 的隔离视图或明确降级。
- 第三方凭证不得进入工作空间、普通设置、日志、诊断报告或 renderer 全量状态。OSS 使用 `userData` 下受限权限的独立明文凭证文件，不依赖系统钥匙串；renderer 默认只获知是否已配置，显示或复制单条凭证必须由用户明确触发。
- 会校验浏览器完整性的第三方登录必须使用应用内独立认证子进程：禁用 preload、CDP 和自动化挂钩，启用 sandbox 与 context isolation，并使用按 Profile 隔离的持久化 session。认证子进程只能通过受校验的 contract 回传允许列表内的站点状态，不能把认证窗口变成通用自动化窗口。

### 3. 能力独立、失败可降级

- Agent 核心、浏览器、编辑器、Terminal、Android、数据源和可选插件是独立能力模块。
- 任一可选模块初始化失败，只能使该模块不可用，不得阻断应用启动或无关能力。
- 能力状态必须可查询、可诊断，并区分 `ready`、`degraded`、`unavailable` 和 `failed`，不能只写控制台日志。

### 4. 生命周期必须对称

- 服务由同一个运行时注册表拥有，启动、失败回滚、窗口重建和停止必须使用同一份声明。
- 注册 IPC、事件监听器、子进程、文件监听器和 session 监听器时，必须同时定义释放路径。
- 初始化和清理必须幂等；禁止在不同文件里手工维护两份服务或 IPC 清单。

### 5. 契约先于实现

- IPC、MCP 和持久化数据先定义共享 contract 与运行时 schema，再实现 handler 和调用端。
- 通道名、参数校验、权限、错误模型和清理逻辑应来自同一声明源，不能靠 main、preload、renderer 三处字符串同步。
- 跨边界错误必须结构化并可诊断，不得依赖 UI 猜测或解析日志文本。

### 6. 状态只有一个所有者

- 工作区、浏览器 Profile、会话、标签页和 Terminal 状态必须有明确唯一所有者及作用域标识。
- 跨 store 协作通过显式 command、service 或 transition 完成，禁止多个 store 相互修改内部状态形成隐式事务。
- 持久化写入必须串行、原子、可迁移、可恢复；快照型分区在写入进行中只保留最新待写值，不能把 Agent 流式中间态排成无界磁盘队列；切换工作空间时必须验证旧任务、视图和监听器已经解绑。

### Agent 工具统一授权

所有 Agent 使用主进程签发的本轮授权。工具可见性、直接调用和续接使用同一份策略，服务端校验同一目标和版本。完全访问下已实现且在授权范围内的操作可以直接执行，禁止模块自行追加审批、按后端隐藏能力或强制只读、仅提案。明确请求提案时保留提案语义。参见 [ADR 0062](decisions/0062-agent-full-access.md)。

### 7. 外部副作用需要有界授权，特殊卡点由人处理

- AI 可以准备内容、填写表单，并在用户明确授权的任务范围内执行目标动作。
- 结构化产品已经向用户展示目标网站、账号、对象、内容或材料快照、预期结果和影响范围时，用户
  点击“开始执行”或等价动作即构成本次有界授权；与该快照完全一致的单对象常规发帖、提交或发送
  不因位于流程末尾而机械地再次确认。
- 验证码、扫码、人脸、电子签名、付款、法律或版权声明、账号/权限/所有权变更、破坏性删除、批量
  影响、授权范围变化，以及系统无法可靠判断后果的动作必须暂停并由用户处理；未知默认暂停。
- 通用权限模式不能扩大任务授权、替用户作出人工专属声明或绕过平台风控；用户始终可以主动接管。

### 8. 可观测性是功能的一部分

- 每个长任务必须有稳定 ID、状态、当前步骤、开始/结束时间、失败原因和所属工作区。
- 诊断日志必须覆盖 renderer、IPC、主进程、工具调用、浏览器/Profile 和持久化状态，同时默认脱敏。
- 工作空间切换、窗口重建或后台运行不得让任务状态变成不可判断。

### 9. 质量门禁优先于功能数量

- 开发会话核对本任务的文件和针对性验证结果，通过后直接提交本地 `main` 并结束，不查询或等待 CI。
- 独立发版会话统一双向同步、检查和修复 CI。候选源码通过 Linux CI、本机 `pnpm verify`、六组 smoke 和受影响的专项检查后才可正式发布。
- 修复失败门禁、P0/P1 缺陷和架构违规，优先级高于新增功能。
- 大功能必须拆成可独立验证的小批次；不得长期在一个工作树堆积跨域改动。

### 10. 用户命令只有一个定义源

- 工具栏、快捷键、命令面板和上下文菜单必须引用同一个稳定 command ID、可用条件和领域执行入口，不能分别复制业务逻辑。
- 菜单只拥有瞬时 UI 状态；文件、Tab、Browser、Terminal、Thread 等业务副作用仍由对应领域模块拥有。
- 各模块通过 contribution 注册上下文操作，不得持续扩张一个包含所有业务的全局菜单组件。
- Browser `WebContentsView` 的网页菜单使用主进程原生适配器和有界 shared contract，不得依赖
  DOM 改写、CDP 或高权限 preload。ADR 0013 允许无通信通道的 isolated world 按用户点击位置
  命中纯文本 HTTP(S) URL，并继续经过现有主进程 URL 与生命周期校验；ADR 0015 仅允许同等隔离的
  监听器为被网站隐藏的横向滚动范围提供手势兜底，不读取或回传网页内容。
- Browser `WebContentsView` 不属于 renderer DOM，必须由 `BrowserManager` 在主进程独占 bounds
  所有权。renderer 上报必须携带工作台顶部保护线，主进程完成 zoom/DIP 换算后再次裁剪；原生
  View 的显示和点击区域不得进入 Tab 栏或浏览器工具栏。回归与事故证据见
  `docs/testing/browser-tab-bar-native-view-occlusion.md`。
- 任何入口都不能绕过权限、有界任务授权、特殊敏感动作阻断或人工接管边界。
- 上下文操作 owner 必须登记在 `docs/ops/context-action-inventory.md` 并通过 `pnpm verify:context-actions`；重复 command/contribution、孤儿 owner、未覆盖 target、第二个菜单 Store 或未登记原生菜单属于架构门禁失败。
- 上下文操作诊断只记录失败分类、稳定 ID、target kind 和脱敏消息，不记录凭证、target payload 或网页正文。

### 11. 用户闭环先于工程完成度

- 新功能必须先定义用户在真实应用中可执行的端到端验收动作，再设计 contract、服务、
  UI、发布和测试任务。只有内部产物、CI 或脚本的阶段不得标记为产品里程碑。
- 构建、签名、公证、Manifest、Schema、重构和测试基建只计入工程准备度，不计入
  用户功能进度。汇报必须分列两者，并默认先报告用户功能进度。
- 实施顺序优先形成最小纵向闭环，使用户尽早看到真实行为；横向基础设施只做到当前
  闭环所需的最小范围，再按失败证据补强。
- 连续开发超过 60 分钟没有产生新的用户可验收能力时，必须执行偏航检查。单项前置
  工作超过 60 分钟或同一阻塞连续失败两次时，必须停止扩张并重新确认主线取舍。
- 产品完成声明必须附真实应用中的用户验收结果。mock、单元测试、CI、公开 Release
  或文档通过，只能证明相应工程门禁，不能证明用户功能完成。
- 阶段总结必须先回答“用户现在能做什么、还不能做什么”，再报告内部里程碑、提交、
  测试或工程准备度。

## 架构变更规则

如果需求确实需要违反上述原则，必须先在 `docs/decisions/` 新增 ADR，写清问题、选择、风险、替代方案、迁移与回收条件，并在实现前完成评审。没有 ADR 的例外视为架构缺陷，而不是默认的新模式。

ADR 0003 已实施 Studio 本地明文凭证存储，并取代此前“必须使用本机加密存储”的要求。`CredentialService` 是通用本地凭证的唯一状态所有者；CCLink refresh token 只使用 ADR 0009 规定的独立 Session 文件。`verify:credential-boundary` 负责阻止系统钥匙串依赖回流。

ADR 0009 已取代 ADR 0004 的“双桌面制品长期并存”前提。不可变 Tag、发布可审计和凭证不入库的要求继续有效；旧 commercial overlay 只在首阶段真实 App 验收通过前作为回滚制品。

ADR 0006 已确定 Agent 产品边界：CCLink 拥有 Thread、上下文、工具循环、MCP、权限、
调度、诊断和用量事实。ADR 0012 引入固定的本地 ACP 备选；ADR 0022 进一步将新本地
交互会话默认改为官方 Codex app-server，并保留 Claude Code SDK API Key 备选。Claude 安装
或凭证不再是 Agent 核心的启动前提。已有会话绑定保持不变；公共 Registry、任意 Agent
executable 和远程 ACP 仍是非目标；ADR 0030 只放行经本机验证的固定档案（首个为 agy），ADR 0028 已停用
Codex ACP。供应商无关的 Model Adapter 与自有模型循环尚未交付，不得把 Provider
设置、HTTP 连通性、普通 Chat 或单个 Codex adapter 宣称为通用多 Runtime 平台已经完成。

已关闭的稳定化阶段、修复顺序和退出证据见 `docs/stabilization.md`。后续功能按本架构宪法和 `docs/development.md` 的门禁受控推进。

## 网站账号与网页事务领域

“网站与账号”和“事务”是两个独立领域，但作用域不同。ADR 0014 将网站账号从单一工作空间
资源调整为 Studio 本机全局资源；事务继续只属于当前本地工作空间：

- `WebResourceService` 是全局网站、主体、账号、运营矩阵、Browser Profile 绑定和未保存
  草稿清理账本的唯一 owner；Cookie/Session 仍由 `BrowserManager` 持有，密码和 Token
  不进入资源快照。工作空间不得复制或重新拥有全局账号。
- 产品与代码只有一种 Browser Tab 和一套浏览生命周期。“浏览器”入口承载网页现场、历史和
  收藏；“网站与账号”Activity 入口保留，用于管理已命名账号和运营矩阵。两个入口共享同一个
  Tab Store、`BrowserManager`、popup/新标签链路和恢复生命周期，不得创建第二种 Browser Tab、
  第二套窗口或第二个 Session owner。
- 普通 Browser Tab 在首次加载前由 `WebResourceService` 按项目和站点解析默认账号或可持久化的草稿 Profile（ADR 0074）。用户可先
  正常浏览和登录，点击“保存账号和登录状态”时只把当前草稿 Profile 原地登记为正式账号；不得
  reload、切换 partition、复制 Cookie 或要求再次登录。同站普通页共享默认登录，多账号且无默认时由用户选定，
  「添加账号」始终新建独立草稿。popup 和网页新标签继承来源 Tab 的 Profile 与草稿引用。
- `WebResourceService` 缺失或创建草稿失败时，普通浏览必须降级到 `BrowserManager` 默认 Session
  并继续可用；降级 Tab 不得伪装成可保存账号。已保存账号始终复用保存前的同一 Profile，关闭
  Tab、切换工作空间和重启 Studio 都不得改变其登录环境。
- `WebAffairService` 是事务、流程版本、节点、Attempt、人工交接、证据、等待计划和流程
  建议的唯一 owner，并继续以稳定 `workspaceId` 隔离事务、本地物料和证据；renderer、
  Agent、BrowserTask 和模板只持有引用或可丢弃投影。
- 该 owner 可以委托无状态领域函数：`web-affair-flow.ts` 集中节点转换、依赖放行与流程状态
  规则；`web-affair-flow-revision.ts` 生成修订流程、应用差异并校验资源引用、历史依赖和 DAG；
  `article-publishing-lifecycle.ts` 统一生成文章发布生命周期的新快照；
  `article-publishing-checkpoint-rules.ts` 判定检查点的页面事实、动作凭证与平台 URL 是否满足
  既有完成条件；`article-publishing-asset-rules.ts` 计算图片上传转换、重试上限及人工确认投影。
  `WebAffairService` 在调用规则前校验报告者身份、执行代次、Runtime binding
  和页面证据时效，继续统一拥有版本冲突检查、建议确认、执行排队、持久化、事件通知与
  定时器，并在同一提交中更新动作凭证与收敛生命周期；辅助模块不保存快照，也不签发执行
  权限或派发动作。分批拆分的工程验证边界见
  `docs/testing/web-affair-service-refactor.md`。
- “网站与账号”侧栏以及 Browser 新标签页中的账号快捷区查询全局 WebResource Snapshot。用户手动打开账号时，renderer 提交
  `workspaceRef + accountId`，主进程解析全局账号、URL 和唯一 Profile，Workspace/Tab 层
  只在当前工作空间创建或激活 Browser Tab 投影。renderer 不得按当前 Tab、URL 或 Profile
  猜账号，也不得移动其他工作空间的 Tab。
- 普通 Browser Tab 无可复用环境时及“添加账号”快捷操作创建临时 Browser 草稿和独立 Profile，登录后只以一个显示名称保存；主进程
  从真实 Browser View 反查 URL、标题和 Profile。草稿记录可以保留发起工作空间用于 Tab
  和清理对账，但保存结果进入全局账号库。关闭未保存 Tab 会清理 Profile，异常退出遗留项
  由启动对账继续清理；正式资源与 Session 不随 Tab、工作空间或项目删除而删除。
- Browser Tab 保存全局 `accountId` 与当前工作空间归属，只是可丢弃运行投影；同一账号在
  多个工作空间可以分别拥有 Tab，但必须复用一个正式 Profile/Session。
- 事务可以保存全局账号或运营矩阵的稳定引用，但不复制账号、Profile 或 Session。运营矩阵
  只保存账号 ID 和版本；矩阵变化不得静默扩大既有事务绑定范围。
- ADR 0016 允许 Agent 在用户明确交代的任务中使用显式全局 `accountId` 打开登录环境并通过
  可见 Browser Tab 执行读取、点击、填写、上传和下载。账号目录可见本身仍不是执行授权；
  账号有歧义、已归档、实时身份无法核验或运行关联不完整时必须 fail-closed。
- Agent 账号执行必须复用人工启动的同一账号解析和 Workspace/Tab 投影入口：主进程校验
  `accountId`，renderer 只负责在当前工作空间创建或激活可见 Tab。依据 ADR 0077，用户发起的本地交互式浏览任务未挂载时，主进程按项目和站点解析默认账号或共享草稿，多个候选无默认时由用户选择。只将已校验的绑定交给本轮新建的后台页，不接管前台页或扩大受限任务的权限。依据 ADR 0065，用户直接关联
  的网页先固定 Tab，首次操作已保存账号时主进程自动校验并取得账号租约，保存中的任务沿用同一
  Profile。账号操作前固定
  `accountId + tabId + profileId + conversationId + agentRunId`。模型永远不取得 Profile、密码、
  Cookie、Token 或验证码，也不得通过全局活跃页面、URL 或 Cookie 猜测账号。
- 用户明确任务覆盖普通网页操作；对外提交、发布、发送、删除、注销、法律声明、付款、
  电子签名和账号安全变更由 Browser 工具动作守卫暂停 BrowserTask 并进入人工接管，
  `PermissionManager` 的通用确认不能覆盖这条产品级禁令；验证码、扫码、
  人脸和 2FA 同样只允许人工处理。首版同一账号只允许一个 Agent BrowserTask 执行，不开放
  矩阵批量执行。
- 一次网页执行由 Attempt 记录。人工接管和交还是持久状态转换；应用重启会把未结束运行
  标为中断。进入外部等待时当前 Attempt 结束；到期或错过后才能创建新的检查 Attempt，
  不用常驻 Agent 伪装后台跟踪。
- 最终外部动作继续受产品级确认卡约束；同节点同流程版本的副作用 key 阻止重复确认。

> 2026-08-27 边界修订：ADR 0016 已把目标规则收窄为“明确任务执行 + 特殊卡点人工接管”。结构化
> 产品中与用户启动快照完全一致的单对象常规目标动作不再仅因位于流程末尾而强制人工；验证码、
> 法律/财务/账号后果、破坏性或批量影响、范围变化和未知动作仍必须暂停。当前稳定基线的动作守卫
> 尚未完成该三态迁移，因此在迁移和真人验收前，运行时仍可能按旧规则把发布、提交或发送转人工。

现有 `WebAccount.projectId` 是待迁移的 v2 账号所有权字段，不能继续成为新增事实；v3 迁移
必须保留原 `accountId`、`browserProfileId`、事务引用和回滚备份，疑似重复账号不得自动
合并。事务领域继续使用 `workspaceId`，不得由 renderer 自报或按可移动路径推断。

## Studio 本地能力

CCLink Studio 免费、免登录保留这些本地能力：

- Electron + React + TypeScript 桌面工作台。
- VSCode 风格布局：Activity Bar、Sidebar、Workbench、Agent Panel、Status Bar。
- 本地工作空间、标签页、浏览器、Markdown 编辑器、Android/设备视图、Terminal。
- 本地 Agent 会话：默认本机 Codex，另有 Studio 内置 Claude 与本机 Claude 两条独立通道（ADR 0022、
  0050）；MCP 工具系统和权限确认。权限分为自动、完全访问、严格。普通本机项目中本人发起的 Codex 和
  两套 Claude 对话可在自动档启用全机访问。主进程每轮核验授权，跨仓写入等交给独立 AI 审核，高危操作
  由本人单次确认。审核失败不自动放行，符合条件的操作可以转本人（ADR 0076、0078）。Bot 代批和远端不扩权。
  付款、验证码、浏览器对外提交等仍由人处理（ADR 0061）。用户主动选择“完全访问”时，本机 Agent 和
  Bot 可跨项目读写、联网和执行命令，Studio 发起的远程轮次自动应答审批和提问，详见 ADR 0062。
- Agent 产品边界由 Studio 统一拥有，不开放任意 Agent 可执行文件或外部 Agent Registry。例外只有固定
  档案 agy：用于普通本地会话的算力位（ADR 0092）、Bot 的纯文本步骤（ADR 0030）和会话内委派（ADR 0047）。
- Bot 与交办、文件能力和定时任务（ADR 0110、0038–0056，另见 [0102 提案](decisions/0102-scheduled-tasks.md)）。
- KiCad 原理图与电路板编辑，KiCad 只作后台引擎（ADR 0054）；Altium、Gerber 等只读预览。
- 我的空间、我的公司、项目管理、主机与设置五个固定能力空间（ADR 0024、0094），以及项目首页与项目日志、项目同步、科技日报、语音输入与本地朗读。
- Markdown 自动配图；`ImageGenerationService` 统一调度 Meshy 与即梦 Provider，
  `MarkdownIllustrationService` 负责文档哈希、资产写入和引用插入事务。
- 用户自有第三方凭证的本地明文管理；凭证不依赖 CCLink 账号、云服务或系统钥匙串。
- 本地设置、诊断、文件访问和工作台状态恢复。依据 [ADR 0094](decisions/0094-settings-fixed-workspace.md)，
  「Studio 设置」作为第 5 个固定能力空间绑定 `~/CCLink Studio/设置` 与专属本地设置 Agent，复用统一的工作空间激活、会话绑定、布局记忆与安全返回机制（不改现有顶栏入口与三栏设置界面）：
  - **声明式配置与 `userData` 机密物理分离**：`userData` 继续留在 `FileService` 的 `protectedRoots` 内，集中保管 `CredentialService` 明文凭证、CodexHost/CCLink 令牌、配对私钥、Browser Profile Cookie、运行态账本与按需二进制组件；`~/CCLink Studio/设置` 只存放非敏感声明式 JSON/Markdown 与不透明 `credentialId` 引用。
  - **主进程唯一状态所有者与双向热同步**：`SettingsService` 及各领域主进程服务保持唯一运行状态所有权。UI 经既有 IPC 校验生效并原子落盘（带自写入摘要防回声）；设置 Agent 或外部编辑器修改声明文件经 `O_NOFOLLOW`、路径围栏、Zod Schema、明文密钥特征拦截与受控路径/权限防静默扩权校验后，热更新主进程内存、执行副作用并实时广播 UI；校验失败保旧运行态、不覆盖磁盘文件并输出字段级结构化诊断。`browserAutomationMode` 同步镜像至 `userData/settings.json` 以满足 `app.ready` 前的 Chromium 启动开关读取。
- updater 的中性检查框架，以及只针对本仓库不可变 Tag 的开源版签名、公证和制品发布链路。

### 本地桌面标签与屏幕录制

本地项目在标签栏的「桌面」入口复用 `remote-desktop` 标签、工作台挂载、分屏、全屏控制、状态投影和最近关闭恢复。「＋」始终新建。主机、远程项目、全局空间及有独立作用域的页面沿用 VNC。旧标签有设备目标时默认 VNC。

- 只有主工作台 preload 暴露 `localCapture`。进入选源页先检查 macOS 屏幕录制授权，已授权才枚举缩略图。未授权时仅用户点击「打开系统设置」才触发系统登记。辅助窗口、内嵌网页和 Agent 没有采集入口。
- 主进程预检来源并过滤自身窗口。媒体策略保留语音输入的纯音频规则，只有主工作台持有 10 秒内有效的一次性授权时才放行显式空的 `mediaTypes`。同一 session 的显示采集处理器再次核对主框架与纯视频请求，原子消费绑定来源的授权。取消、重载、进程退出及服务停止均清空授权。摄像头和混合请求继续拒绝。
- 本机控制器独占流，首帧到达才替换旧流。无帧时仅在页面可见时检查在屏状态，连续两次缺失或轨道结束才中断。查询失败不推断目标关闭。同项目切标签继续预览，停止、关标签、切项目、切作用域或切 VNC 即释放。本机采集不参与 VNC 的十分钟保活。
- `desktop-session-store` 只投影运行状态。标签快照仅保留模式、显示偏好和上次来源的类型、应用名、标题，窗口号、PID、缩略图及视频不落盘。恢复和撤销关闭均需用户点击才能起流。主进程不记录标题或画面。
- macOS 通过固定 JXA 脚本按窗口号查询所属进程并激活应用，不申请辅助功能权限。同应用多窗口、最小化或其他桌面空间可能需手动选择。无系统音频与键鼠转发，VNC 沿用既有整桌面能力。非 macOS 隐藏应用激活按钮，平台兼容性待实测。

### 本地 Agent 的唯一运行面

Studio 主进程内的 Agent Runtime 是本地 Thread、run、Claude Session、取消、错误和诊断的
唯一运行事实源。它已经支持免 CCLink 登录启动、本地聊天、流式回复和兼容 Session 续聊；
本地 Agent 不依赖远程 Agent daemon、配对、腾讯 IM 或业务云。

2026-08-22 复审否决了新增 `chatcc cclink-studio --local-runtime` 的方案。该服务会复制
Studio 已有的进程生命周期、会话、取消和恢复状态，违反“状态只有一个所有者”。现有
`chatcc cclink-studio` 只保留为远程 Agent 的显式 debug/integration surface，不参与本地
Agent 默认启动。

ADR 0018 在 2026-08-24 接受一个默认关闭的最小实验例外：显式设置
`CCLINK_STUDIO_EXPERIMENTAL_AGENT_BACKEND=cclink-agent` 时，Studio 启动并拥有现有
`chatcc cclink-studio` loopback HTTP/SSE 进程，把它作为 `IAgentBackend` 的文本执行适配器。
Studio 仍唯一拥有 Thread、run ledger、终态、Session 绑定、兼容指纹和 renderer 事件；服务不
拥有或持久化第二份 Studio 产品状态。实验目标只含发送、文本流、保存 `runtime_session_id` 和
第二轮续聊，不接工具/权限。2026-08-24 真实 smoke 证明现有 chatcc SSE 未返回 Runtime Session
ID，因此当前只能声明服务启动和文本流，不能声明两轮续聊完成。服务还缺少按 `request_id`
精确取消与状态查询，Studio 必须明确拒绝取消，不能以断流伪造 `cancelled`。普通启动不受该实验影响；
当前默认后端见下文“默认本地 Agent”。

ADR 0019 自 2026-08-25 起冻结该实验之后的默认切换、运行控制和工具/权限桥接工作。实验代码与
两轮文本验收证据暂时保留且继续默认关闭；没有新的明确决策时，不得继续扩张
`cclink-agent` 的 Studio 本地控制职责。未来若恢复，默认从“Studio 控制本地 Agent，
`cclink-agent` 在 Studio 同步场景只负责登录后的消息转发与设备通信”重新评审。该冻结不取消
`cclink-agent` 在没有运行 Studio 的远程电脑上作为独立 Runtime 的现有职责。

四项修复已进入代码与自动化验证，但在真实 Studio + Claude Runtime 验收完成前，
不能写成产品闭环：

1. 主进程持久 run ledger 原子接收单活动 run，重复 ID、同 Thread 并发和
   `cancelling` 期间的新运行均拒绝，不排队、不覆盖。
2. 取消 IPC 必须带 `conversationId + runId`；请求后先保持 `cancelling`，等待中的同 run
   工具确认同时失效。工具宿主按 run 跟踪所有已开始的 Studio 工具调用，发送协作式取消信号
   并等待它们全部返回；只有 Claude Query 读取循环和在途工具都结束后才写 `cancelled`。工具
   忽略信号时继续保持 `cancelling`；取消期间迟到的 Runtime `complete`/`error` 不得抢写终态
   或释放 run，`cancelled` 只由取消流程写入。唯一例外是用户明确退出 App：主进程先刷盘
   `running/cancelling`，发出停止信号但不等待不可控工具；下次启动将遗留 run 对账为
   `failed/runtime_owner_lost`。已经提交的不可逆副作用不伪装回滚。
3. 主进程持久近期 run 和唯一终态，renderer 可按 `conversationId + runId` 查询；
   账本独立于 Claude 后端启动，Claude 不可用时仍可查询；重开时失去 Runtime 所有权的遗留
   非终态会以 `runtime_owner_lost` 明确失败，终态竞态只广播一次。
4. 非空 Claude Session 采用严格恢复，必须匹配 conversation、工作区、Runtime binding、
   Provider/模型、会话配置版本和 Skill 指纹；失败明确报错并保留旧 ID，不自动创建新 Session。

第一批修复与真实验收（2026-08-22，早于 Codex 成为默认）只覆盖当时的 Claude Code / Claude Agent SDK 主线。除 ADR 0018 的显式、
loopback、默认关闭实验适配器外，不得借机新建本地 HTTP/SSE 服务、token、端口、任务队列或
第二状态账本；其他已存在的 runtime 选择不在这批保证范围内，也不因本决策删除。

桌面发布与更新的状态所有权、发布权限边界、R0 发布基线和 U0-U5 更新验收以
`docs/features/desktop-release-and-updates.md` 为产品事实源，失败处理和回归检查以
`docs/features/desktop-release-and-updates.md#u0-u5-更新门禁与失败恢复矩阵` 为执行事实源。Developer ID
直接分发是当前默认路线；Mac App Store 需要独立 ADR。

### Runtime 组件与已暂停的能力插件扩展

[ADR 0060](decisions/0060-personal-space-local-app.md) 仅允许固定「我的空间」在用户启用本地 Git 后运行个人应用。Studio 持有加载选择、隔离视图和资料授权。用户确认预览后，当前版本才可访问获准的应用数据。通用插件平台继续暂停。

[ADR 0068](decisions/0068-custom-workspace.md) 与 [ADR 0072](decisions/0072-project-app.md) 允许本地项目按本机选择运行隔离业务页面。依照 [ADR 0081](decisions/0081-project-home-and-app-tabs.md)，项目首页独立于前端和服务。「应用」使用独立标签，「后台」只管理服务和任务。旧自定义空间保留原登记与目录。普通项目经用户明确选用后，由同一工作空间登记与应用运行时核对身份、Git、代码版本和源码保护。停用不解除源码保护。托管服务和数据授权继续遵循 [ADR 0071](decisions/0071-managed-space-services.md)。

Runtime 组件与受限能力插件的产品边界见
`docs/features/runtime-components-and-capability-plugins.md`，暂停范围和重启条件见
`docs/features/runtime-components-and-capability-plugins.md#第二部分已暂停的通用能力插件扩展`。ADR 0007 已实现
固定 Claude Runtime 的 npm 安装与 App 替换复用；ADR 0008 已实现 OCCT WASM、scrcpy server
和 agent-device Android Helper 的固定目录下载、校验与安装，其中 OCCT/scrcpy 已接入领域回退，
Android Helper 仍待宿主注入接口。通用插件安装、隔离 Plugin Host、远程签名目录和真实双版本
更新仍未实现，不能把内置 `ToolModule`、Adapter Registry 或打包资源称为插件系统。
ADR 0010 已将 Claude 可执行文件移出 `.app`，由组件页按需安装；新安装默认使用该管理版本（ADR 0051），
缺失时只影响内置 Claude。

2026-08-15 评审结论：保留上述固定版本安装与复用能力，暂停远程签名版本目录、真实双版本更新/回滚、内容包和通用 Plugin Host。当前 Runtime 均与 App 内 Host/SDK 存在版本配对，且 Claude 移出 `.app` 后的主要体积收益已获得。只有在两个真实版本通过现有 Host/SDK 兼容验收，并能解决已发生的独立发布需求时，才通过新 ADR 重启扩展。

该方案不得改变以下不变量：

- `UpdateService` 继续唯一拥有完整 App 更新；插件或 Runtime 不能修改 Electron、main、
  preload、IPC、主 renderer、凭证或权限核心。
- CCLink Agent 领域继续唯一拥有 Thread、Agent loop、MCP 权限、调度和诊断；插件目录不是
  ACP/Agent Registry，可更新 Claude 执行引擎也不是第二 Agent Runtime。
- 普通能力插件必须在无 Node 的 sandbox Host 中运行，并只通过受校验 capability broker
  访问网络、工作空间和凭证用途；需要系统可执行文件的能力必须作为 Runtime 组件单独评审。
- 新安装必须保留离线启动和内置保底或明确降级，公开源失败不能阻断工作台。
- Studio 本地默认路径不要求账号、私有 Registry 或 CCLink 服务；远程客户端只在显式入口内访问公开配置的服务。

[ADR 0093](decisions/0093-isolated-managed-claude-sdk-worker.md) 将受管 Claude SDK 固定版本和摘要，按需安装，由隔离 Worker 加载。执行引擎和 SDK 分目录管理。组件缺失不阻断本地工作台。

这些能力不需要用户登录 CCLink，也不依赖官方云服务。

## 独立启动边界

`cclink-studio` 必须可以作为单仓库独立启动：

- `pnpm dev` 直接启动开发模式。
- `bash scripts/restart.sh restart` 启动后台开发进程。
- 默认启动不得要求存在任何相邻源码仓库。
- 默认启动不得要求或主动访问 Apple Keychain、Windows Credential Manager、Linux Secret Service 等系统凭证存储。
- CCLink 远程客户端随 Studio 源码发布，但缺少服务配置时必须明确降级；云服务凭证和授权事实不得进入客户端。
- OSS 签名、公证和制品上传只存在于受保护的仓库 Release workflow，不得进入应用默认启动路径。

Android 是本地真机能力：只连接用户自有 USB 或 Wi-Fi ADB 真机。不提供 Android SDK 下载、AVD 创建、模拟器启动或托管设备服务。找不到 `adb` 时，Studio 应继续启动，Android 设备能力降级为不可用。

## CodexHost 远程功能域

ADR 0045 为 `RemoteWorkspaceRef` 增加 `codexhost` transport。用户连接自己电脑上的 CodexHost，不需要 CCLink
登录，也不经过 CCLink 云服务。已实现配对与连接、远程项目、文件浏览／搜索／预览／下载，以及会话的新建、
发送、图片、停止、审批和提问应答。

- Thread、Turn 和终态归 CodexHost；Studio 只保存连接配置和会话索引，其余为可重建投影，不按断流推测终态。
- 能力按 `RemoteCapabilitySet` 声明：远程文件视图只读，[交互终端](decisions/0091-codexhost-terminal.md)限支持该能力的直连主机，Relay v2 和共享目录不可用，Bot 不能使用 CodexHost 算力位。
- 访问令牌由主进程持久化在 0600 文件中。用户手动粘贴时 renderer 的输入框会短暂接触令牌；已保存的令牌不回传
  renderer，也不进入日志或诊断。
- CodexHost 故障只影响对应远程项目。单机真机脚本已通过；跨两台电脑的连接与断网恢复、
  远端 Claude Code 对话和提问卡片等尚未验收，见
  `docs/design/codexhost-conversation-2026-12-06/p4-implementation.md`。

## CCLink 远程功能域与暂停范围

Studio 内置手机号登录、Session 文件/token 刷新、CCLink 身份与设备状态、腾讯 IM transport、request/protocol router、实时连接和 RemoteProvider。当前 Studio 代码已接入远程项目选择、文件树/读取/创建/修改/重命名/删除、远程 Agent 会话与流式事件，以及经 Studio Terminal execution adapter 路由的远程 PTY。这些能力的产品完成状态以真实在线 Agent 验收记录为准，不以代码或测试通过替代。

当前所谓“商业版本”只保留这组 CCLink 托管远程能力及其服务端授权/收费事实，不代表存在
第二套商业桌面 App。商业模板、运营适配器、团队协作和其他旧商业功能不进入当前范围
（Bot／交办是本地能力，见上文“Bot 与项目交办”）；本地 Skill、工作空间、浏览器、事务、定时任务和其他 Studio 本地能力不得因此
增加登录或 Pro 门控。

暂停且不得迁移：WebDAV sync、桌面支付与套餐 UI、本地能力 Pro 门控、重复 updater/Terminal/orchestrator、商业层 App/Settings/Sidebar/preload/main.css 整文件快照、旧商业层的 AI 员工实现、商业模板、通用插件平台和 Android SDK/AVD 托管。

Studio 基础层唯一拥有 `RemoteWorkspaceRef`、Workspace、Tab、Workbench、项目条、WorkspaceState、RemoteProvider 契约、Terminal adapter 接入点、受信 IPC/schema、生命周期和诊断；CCLink 功能域只拥有账号、设备连接、远程请求和远程会话事实。

远程工作空间身份由 Agent 规范化路径后生成并通过 `workspace_id` 返回。Studio 必须把该值当作不透明身份保存、校验和回传，不得按路径或设备 ID 本地重算，也不得用路径相等替代身份相等。能力探测同样以运行中 Agent 的原始 `capability_probe_response` 为事实源：只有收到可关联、协议兼容的响应且所有受支持表达均为 false/缺失时，才报告能力未声明；发送失败、超时、协议不兼容和响应类型/关联错误必须保留各自诊断语义。

## 默认本地 Agent

ADR 0022 将新本地交互会话默认改为本机 Codex app-server，保留 Claude Code API Key 隔离路径作为
备选；ADR 0050 再增加本机 Claude 通道，使用用户自己的 CLI 和登录，两套 Claude 不互相回退。旧会话绑定不迁移；Claude Runtime 缺失不再阻断 Codex。两者复用同一 AgentBridge、
AgentRuntime、MCP 工具宿主和权限 broker，不引入第二状态所有者。Codex 自己管理本机文件登录，
Studio 不复制 token，不使用系统凭证存储。Codex 故障只影响对应会话，不能自动回退消费 Claude。

## 运行时分层

```text
renderer
  React UI, Zustand stores, workbench tabs, settings, local Agent panel

preload
  contextBridge exposes local-safe APIs only
  browser / agent / editor / fs / terminal / settings / updater / android ...

main
  Electron app lifecycle
  Browser WebContentsView
  Agent bridge and local backends (Codex, built-in Claude, local Claude, OpenCode, agy; agy also runs bounded Bot steps)
  Bot supervisor, work tasks (including project affairs), scheduled tasks
  MCP tool host
  image generation providers and Markdown illustration transaction
  append-only usage ledger (statistics only; never an execution gate)
  local filesystem, editor, terminal, diagnostics, updater shell

CodexHost remote feature domain (optional and degradable)
  user-owned host connection, read-only remote files, host-owned threads

CCLink remote feature domain (optional and degradable)
  phone auth/session refresh, device/message transport, remote requests and sessions
  never owns Workspace, Tab, Workbench, Terminal or local Agent state
```

## 状态与诊断基线

稳定化后的状态边界如下。运行事实不能由 renderer 的恢复快照反向覆盖；工作空间切换只改变可见投影，后台运行是否继续由各自主进程事实源决定。

| 状态域             | 运行事实                                                    | renderer 投影                        | 持久化与恢复                                                           |
| ------------------ | ----------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------- |
| workspace/tab      | `workspace-transition` 的 generation 与单一提交事务         | `workspace-store` / `tab-store`      | `WorkspaceStateService` 按 workspace 分区                              |
| Agent conversation | main Agent runtime 的 run/session                           | `agent-store` 的消息与可见运行状态   | workspace conversation snapshot；恢复后与 main 状态对账                |
| Browser/Profile    | `BrowserManager` 的 Tab 绑定与 Electron 持久 Session        | Browser Tab 的 URL/Profile/View 状态 | 默认 partition 恢复普通登录；账号 Profile partition 隔离持久化         |
| BrowserTask        | `BrowserTaskRuntime` 的 task/action 状态                    | `browser-task-store`                 | 当前进程内可诊断任务；终态不伪装为持久后台任务                         |
| Terminal           | `TerminalSessionRegistry` / `TerminalSessionStore`          | Terminal Tab 与 renderer store       | 主进程 session record；工作空间恢复后通过 `listSessions` 对账          |
| Usage              | `UsageLedgerService` 的追加事件                             | 会话费用与 credits 的只读投影        | `{userData}/usage-events.jsonl`；统计失败不得阻断能力调用              |
| WebResource        | `WebResourceService` 的全局账号、矩阵和 Profile 引用        | 全局侧栏与工作空间 Browser Tab 投影  | `{userData}/web-resources/`；v2→v3 原子迁移和备份恢复                  |
| WebAffair          | `WebAffairService` 的流程版本、Attempt、等待和证据          | 事务列表、流程图与节点详情只读投影   | `{userData}/web-affairs/web-affairs.json`；v1 迁移、原子备份恢复       |
| 文件能力 | 各业务服务与普通会话授权（[ADR 0110](decisions/0110-file-based-capabilities.md)） | 统一能力目录、工作台与绑定会话 | 文稿、视频工程、板子目录的检查报告、零件目录的 `design.json` |
| 历史记录 | `HistoryReader` 只读解析，本机索引只读查询 | 历史 Markdown 原文、原会话、关联 WebAffair | 原文件逐字节保留。转换结构设计须核验来源、装配、版本与试装 |
| 定时任务 | 主进程 `ScheduledTaskService` | 定时任务侧栏与标签 | 项目任务定义、本机启停和运行账本。历史 `.longterm.md` 仅供用户查看或预填 |
| Bot / 交办 | `BotSupervisorRuntime`、`ProjectAffairHarness` | 督导面板、交办侧栏与工单页 | 督导按作用域隔离，交办文件在所属项目（ADR 0096、0097） |
| CodexHost 会话     | CodexHost；Studio 不写终态                                  | CodexHost 会话快照                   | 连接与会话索引在 `{userData}/codexhost/`                               |
| Studio 设置        | `SettingsService` 及各领域主进程服务                        | 设置三栏 UI 与 `settings-store` 投影 | `~/CCLink Studio/设置` 声明式文件双向热同步；密钥与账本留 `{userData}` |

网页事务的 BrowserTask、AgentRun、Profile、定时唤醒、模板和平台适配器都只保存自身事实或
关联 ID，不能拥有事务节点状态。进程内 Attempt 在应用重启后必须对账为中断或人工处理；外部
等待在 App 退出期间不运行，重启后显示错过检查。最终外部提交仍受产品级人工确认约束。

Agent 发起的浏览器任务在创建时固定 `workspaceKey`、`conversationId`、`agentRunId`、进程内随机 `agentSessionRef`、`tabId` 和 `profileId`。浏览器工具必须由 conversation 找到活动 BrowserTask，再直接使用该 `tabId` 注册的 Playwright Page；不得在同步后重新读取全局活跃 Page，否则工作空间切换会造成跨工作空间竞态。浏览器动作通过 `taskRunId` 归因。复制诊断必须报告关联链是 `matched`、`incomplete` 还是 `mismatch`，并列出缺失或错配字段；同一 Tab 上其他会话的任务不能被误选。

`agentSessionRef` 只在主进程当前生命周期内稳定，由随机值生成，不是 Session ID 的哈希或截断，也不能用于认证。诊断可以比较 UI/Main Session 是否一致，但不得输出 Session ID、Cookie 值、密码、验证码或 token。旧任务和手动 BrowserTask 没有关联块时保持兼容，但必须标为 `incomplete`，不能伪称已完整归因。

## 架构复审基线

2026-07-21 的稳定化退出复审在当时门禁范围内未发现需要 ADR 的架构例外。2026-08-28 的全库存复审进一步发现 Terminal、Android/Scrcpy、数据源及若干后续能力仍存在 main/preload channel 双写，Terminal/Android/Editor 还有未完全对称的事件 disposer；S3.2 因此重新打开并按 `docs/architecture/ipc-contract-convergence.md` 完成工程补救。当前生产 main/preload IPC 边界已由全量源码门禁禁止裸 channel，现行 invoke 库存校验 shared definition、唯一 handler 和 preload consumer，全部生产事件库存记录 definition、真实 producer、consumer、disposer 与 payload 边界；AST 门禁核对 shared 事件声明、真实 main 发送/监听、preload 订阅/发送及解绑，不再以字符串命中代替边界证据，动态 helper 调用点也不能使用未登记常量绕过。临时 allowlist 为空，事件库存不再允许仅靠 TypeScript 类型转发；全部保留的有 payload main→renderer 事件均在 preload 校验核心字段与体积边界，并有畸形 payload 行为测试。Terminal 保留旧容错归一化。该问题没有改变开源/官方边界、renderer 隔离、密钥边界、能力独立降级和状态所有权，也不需要 ADR。完整 Terminal、Android 真机与真实只读数据源真人复验仍待具备环境后补，不能用自动化结果替代三个域的阶段退出和用户闭环。

已知维护债务包括 `AgentPanel`、`SettingsPage`、`BrowserManager`、Browser MCP、文件服务和部分 store 仍超过约一千行。它们当前有领域边界和行为测试保护，未形成已知 P0/P1，因此不以机械拆文件阻塞稳定化退出；后续改动必须先固定行为，再按状态所有者拆分，不能重新引入第二套事务或写入所有者。

## 文档状态

当前事实源：

- `README.md`
- `AGENTS.md`
- `docs/README.md`
- `docs/architecture.md`
- `docs/development.md`
- `docs/features/context-action-system.md`
- `docs/features/runtime-components-and-capability-plugins.md`
- `docs/features/runtime-components-and-capability-plugins.md#第二部分已暂停的通用能力插件扩展`
- `docs/official-integration-contract.md`
- `docs/decisions/0009-single-studio-remote-service-boundary.md`
- `docs/decisions/0045-codexhost-remote-workspace.md`

## 拷问

最容易出错的地方是把“一个 App”误做成“远程登录接管整个 App”，或让 CCLink 功能域复制 Workspace/Tab/Terminal 状态。必须同时证明：本地始终免登录可用、远程按入口登录、远程失败可降级、服务端而非客户端承担收费安全边界，以及 NO_SYSTEM_KEYCHAIN 没有任何例外。
