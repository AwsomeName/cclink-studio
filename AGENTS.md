# CCLink Studio — AGENTS.md

> 本文件为 Codex 提供当前项目事实源，每次会话自动加载。

## 默认协作规则

- 默认简短回答，先给结论，直接回应用户问的每一点。简单问题用一两句话说清，不重复总结，不主动扩展到无关背景或方案。用户要求详解或关键风险需要说明时再展开。
- 默认启用 `$grill-me`：每次进行架构方案、实现计划、阶段总结、质量判断或重大技术取舍时，自动执行 `/grilling` 风格审查，不需要用户手动输入 `$grill-me`。
- `/grilling` 审查在内部完成，主动检查假设、完成度、边界条件、失败路径和下一步。回复只保留影响判断的依据、风险和必要行动。
- 对普通小修、小 bug、明确代码实现任务，保持简洁执行；最终总结仍要点出残余风险和验证结果。

## 同类产品逻辑必须共用一套实现

- **相同定位的产品逻辑禁止维护两套代码。** 提方案、画原型或修 bug 前，先查同类功能的实际调用链，明确哪些逻辑已有实现、哪些是业务差异。发现同一操作在不同入口表现不一致，先查实现在哪里分叉。
- 共同行为必须走同一条执行路径，复用同一套状态管理、生命周期、持久化和恢复机制。现有实现缺少能力时，扩展或提取共用逻辑。业务差异通过参数、配置或策略表达，保留各自的数据和权限边界。禁止只复用界面、在底层另写一套流程。
- 例如「我的空间」「我的公司」「项目管理」作为固定入口，必须共用工作空间激活、切换、会话绑定和现场恢复机制。项目管理的汇总来源、只读问答和远程隔离属于业务差异，不能让用户先切到另一个本地项目才能使用。
- 发现已有重复实现时，本次涉及的共同行为应收敛到同一实现，禁止在两处长期同步打补丁。验收时用同一组操作覆盖各入口，核对共同行为一致、各自数据隔离、权限未扩大。

## 产品交付纪律

- **所有产品原型（含初稿、改版和重画）统一由 agy 绘制。** 动笔前，agy 必须亲自查看 Studio 中与本次操作相关的现有界面（运行中的应用或真实应用截图），说明要沿用的布局、控件、样式和交互，再基于它们绘制。缺少参考时先补采界面，不得只凭文字描述、源码或旧原型作画。Codex 负责梳理产品逻辑、准备参考、审查和验证，需要改图时交回 agy。
- 涉及新产品功能或产品交互改版时，先提交产品逻辑和可查看、可操作的原型，等用户明确确认原型后再开发。讨论方案、要求细化或缩小范围不等于确认原型。未确认前只改设计稿和原型，不改应用实现。
- 产品目标必须先写成用户可执行的端到端验收动作，再拆工程任务。没有用户在真实应用中可见、可操作的结果，不得命名为产品里程碑。
- 构建、签名、公证、CI、Schema、Manifest、重构和测试基建属于工程准备度，不得计入或替代用户功能进度。阶段汇报必须分列“用户功能进度”和“工程准备度”，默认先报用户功能进度。
- 单项前置工作超过 60 分钟，或同一阻塞连续失败两次，必须触发止损：暂停继续深挖，先汇报阻塞、替代路径和是否仍值得占用主线时间。
- 持续任务至少每 60 分钟汇报一次用户能力增量；提交数、测试数、代码量和内部里程碑完成度不能冒充产品进度。
- 产品完成声明必须附真人可执行验收步骤和结果。只有 mock、CI、脚本或文档通过时，只能声明对应工程门禁通过。
- 用户明确要求的最终能力尚未形成闭环时，阶段总结第一句必须直接说明“用户现在能做什么、还不能做什么”，不得先用内部编号或加权百分比包装。
- 禁止把局部安全修复、诊断增强、测试补强或前置工程当成用户要求的主线交付。安全修复必须保留，但只能报告其实际解决的问题，不能替代主线验收，也不能通过降低保护条件或关闭原功能完成主线。
- 开始实现前必须明确本轮用户要验收的能力、当前缺口和完成标准；每项改动必须对应主线验收项或有证据的直接阻塞。发现支线工作正在替代主线时立即停止扩张，说明尚未交付的能力和回到主线的下一步，不得等到用户追问才承认偏航。

### 文章发布执行计划的交付红线

- “细化执行计划”必须落在用户看到的执行计划和真实执行链路上，覆盖准备、账号与原稿核验、正文与图片、平台字段、保存、提交发布及结果核验；只增加文案、静态子步骤或恢复／Runtime／首次检查的局部动作，不算交付。
- 每个可执行小步骤必须明确：执行者（Studio／Agent／用户）、要做的动作、进入条件、当前实际状态、完成条件与核验证据、失败或等待原因、允许的下一步。粒度以能独立判断“是否开始、是否完成、为何卡住”为准，不以凑步骤数量为准。
- WebAffair 是唯一发布进度状态所有者；细步骤状态必须由真实执行事件和核验结果驱动，UI 只呈现事实，不得按计时、Agent 自述或前端推测标记成功。复用现有 current operation、transition、长 Agent Run 和 Runtime handshake，不借此新增完整 operation 账本、claim/report MCP、短 Run 调度或通用框架。
- 执行计划可观测性与提交发布闭环必须分别验收：前者必须在真实应用中看到小步骤随执行、等待、失败、中断恢复而变化；后者必须完成实际提交及平台结果核验。首次 inspect 成功、保存草稿成功或自动测试通过，均不能宣称文章发布闭环完成；未获具体账号和文章的公开发布授权时不得擅自发布，也不得把未验收写成已完成。

## 发版执行效率

- **开发完成即交付，无需用户重复强调。** 按 [$cclink-release 的开发收尾流程](.agents/skills/cclink-release/SKILL.md#开发收尾)，在共享 `main` 复核本任务文件后，直接用 `pnpm deliver -- -m "说明" -- 文件…` 完成专项检查、登记、提交、推送和两端验证。不要先手动暂存或提交。只有用户明确要求发布时才运行正式发布入口。
- 开始前确认范围。用户要求仅本地提交、暂不推送或不参与发版时，先用 `pnpm deliver -- --isolate 任务名` 创建独立工作树，在该工作树内完成任务并按要求仅本地提交。明确暂不提交则不提交。已有修改不得擅自搬移、丢弃或重写。开发分支不自动并入主线。
- 只列本任务已复核的完整文件。包含他人修改的同一文件、暂存归属不清、未登记的领先提交或冲突必须保留现场并报告。排除私人笔记、缓存、凭证、生产数据。不得代推未登记的提交、强推或擅自合并分支。
- 交付前后用 `pnpm deliver -- --status` 核对任务、已提交内容、工作区和独立补丁。报告提交 SHA、实际推送目标、Linux CI 链接与当前状态、本机 Mac 结果。等待中、取消或被后续提交接替的检查不能算通过。中断先查 `pnpm deliver -- --status`，确认可信后用 `pnpm deliver -- --resume` 接续。不要创建空提交重触发。
- 收到 GitHub 同步、提交推送、正式发版或发布重试请求时，使用项目级 [$cclink-release](.agents/skills/cclink-release/SKILL.md)。只要求同步时，核对本地与远端提交后结束；明确要求发版时，继续执行正式发布入口。
- AI 执行临时发版验证或 smoke 时，先复用已有 CI 结果。确需本地隔离验证时，将本次创建的副本、依赖和测试数据集中到一个临时目录，记录准确路径。在脚本中使用 `finally` 或 shell 的 `trap` 安排退出清理，先结束本次启动的子进程，再回收本次创建的目录。Git worktree 使用 `git worktree remove` 回收。
- 验证结束时检查目录是否已回收。遇到未提交改动、独有提交、仍在使用的进程或需复现的失败，先保留必要的源码或补丁和日志，报告剩余路径、大小和保留原因。不得用通配符批量删除其他任务的目录。
- 版本线：当前为 `v0.3.x`（`v0.1.149` → `v0.2.0` 的升级已完成）。未指定版本时用 `--patch`
  递增，patch 不补前导零；升级次版本由用户指定。版本字段由正式发布脚本更新，本条不触发发布。
- 用户要求“打包发布”“推送新版本”或同义操作时，正式入口统一使用
  `pnpm release -- --patch` 或明确版本的 `pnpm release -- --version X.Y.Z`；不要自行拼装
  版本提交、Tag、签名、公证、上传或 GitHub Release 流程。用户已明确要求发布时即视为
  对该次正式发布的确认，Codex 使用 `--yes`，不得再要求二次口令或发布后人工批准。
- GitHub 普通 CI 只运行 Ubuntu 检查。`deliver` 推送后并行调度本机 Apple Silicon Mac 对已核对提交的完整 `pnpm verify` 和六组 smoke，与 `pnpm verify:mac --report` 共用验证实现。Mac 桌面按阻塞修复、普通专项、全检的顺序排队，同级先到先执行。修复已复现的发布阻塞时，开发会话可用 `pnpm deliver -- --repair -m "说明" -- 文件…`，用户无需额外指定。已登记推送且包含旧目标的更新提交只能接替尚未启动的开发全检。已启动的全检固定 SHA，步骤之间优先处理当时已在排队的专项，后来任务等下一个步骤边界。main 的 Ubuntu CI 按 SHA 分组。接替不算通过，最终提交必须全检。不得让公开 PR 自动在开发机运行。
- 正式发布同时要求当前 `main` 精确 SHA 的 Linux CI 和本机 Mac 完整检查成功。发布脚本缺少
  Mac 结果时自动补跑。已通过同一 SHA 的检查直接复用，禁止另行重复运行。
- 常规正式发版禁止默认增加 `--local-artifacts`、运行 `pnpm package:local`、下载远端 DMG
  做二次哈希/Manifest 复核，或重复执行 GitHub Actions 已覆盖的签名、公证、staple、
  Gatekeeper 与 Manifest 检查。
- 必要流程仅包括：确认仓库、分支、版本、工作区与目标 Tag；确认精确 SHA 的远端 CI 全绿；
  执行正式发布脚本；确认 `release-oss.yml` 最终成功并生成包含预期资产的公开稳定 Release；
  向用户给出公开地址。等待远端工作流期间只监控状态，不追加无关本地检查。
- 只有以下情况才追加上述必需检查以外的本地验证、额外打包或独立下载复核：用户明确要求；没有精确匹配
  的绿色 CI；CI/发布工作流失败；本次修改触及发布脚本、签名、公证、打包边界、更新 Manifest
  或发布工作流。执行额外流程前必须先说明触发原因和预计价值。
- `--no-wait` 只在用户明确要求“只触发后返回”或接受后台完成时使用；否则应等待正式工作流
  给出成功或失败结论，但不得用等待时间扩张验证范围。
- 正式发布前汇总已交付、检查中、失败和未纳入内容。要求等其他会话时还要核对原会话和补丁，未登记工作不能推定已交付。
  发布与重试共用 `studio-publisher.lock`，只排斥其他发布。持有 `cclink-release.lock` 写入期间禁止其他任务提交或推送 `main`。
  等待源码验证和云端发布时允许正常交付。版本提交前后须核对本地与远端 SHA，漂移则停止，重新核对范围，禁止自动混入并行提交。
- 正式 Release 在全部自动门禁通过后直接公开，真实用户安装与更新反馈属于公开后的测试；
  不再设置发布前真人安装确认或 Draft 转正步骤。自动门禁失败时仍禁止公开半成品。

## 架构宪法与稳定基线

- `docs/architecture.md` 的“架构宪法”是所有方案、实现和评审的最高工程约束。
- `docs/stabilization.md` 定义的 S0-S4 已关闭，当前 `main` 是稳定基线。允许按模块受控开发新功能，但不得重新引入跨能力硬依赖、第二状态所有者、生命周期分叉、重复 IPC 契约或未经验证的权限扩张。
- 新功能开始实现前，必须明确能力边界、失败降级、状态所有者、生命周期、权限面、人工确认点、诊断方式和验证方式。
- 统一上下文操作遵守 `docs/features/context-action-system.md`；M1 完成前不得继续为新区域添加独立右键菜单实现。
- 需要违反架构宪法时，先在 `docs/decisions/` 提交 ADR；没有 ADR 不得把例外实现成新默认模式。
- **Codex 可以编写 ADR**（2026-12-15 用户决定）。需要新 ADR 时，Codex 可直接在 `docs/decisions/` 起草并更新索引。未定稿的方案标记为 `proposed`，不得自行将提案当作已接受的架构例外。未经用户确认，不得删除已有 ADR、改写已接受的结论或移除已确认的入口和能力。
- `pnpm verify` 或受影响 smoke 未通过时，不得宣称功能完成或可交付。
- 即使工程门禁全部通过，只要产品文档定义的用户端到端验收未通过，也不得宣称产品能力完成。

## 产品定位

**CCLink Studio 是 CCLink 唯一的 GPL-3.0-only 桌面 App。**

这个仓库提供可以从源码直接运行的完整桌面端：本地工作区、内嵌浏览器、Markdown 编辑、Agent 面板、Terminal、数据源查询、Android 真机连接，以及按需登录的 CCLink 托管远程入口。

用户心智和桌面产物都只有一个：启动 Studio 即可免登录使用全部本地能力；右上角「CCLink 登录 / 注册」是可选的托管账号入口，只有使用托管远程服务时才要求登录。顶栏登录和恢复账号不得登记远程设备、启动 IM、拉取配对列表或开启同步。远程服务的授权与收费事实由 CCLink 云服务强制执行，桌面 entitlement 只能做 UI 提示，不能成为安全边界。

## 项目边界

- 本仓库（`cclink-studio`）是唯一桌面 App 与最终装配入口，拥有本地工作台、本地 Agent 内核及可选远程客户端。
- CCLink 业务云已独立维护云函数源码、测试和打包，负责桌面登录与续期、配对、设备、业务同步和权益。拆仓没有切换生产部署。统一账号服务已完成隔离联测，尚未接管生产登录。Studio 继续调用业务云，不能直接集成服务端账号包。
- 远程 Agent 由独立公开仓库 [AwsomeName/agent](https://github.com/AwsomeName/agent) 维护，通过 npm 包 `chatcc-agent` 独立发布。源码、已发布版本和设备实装版本分别核验。
- 旧移动端仓库保留的云函数与 Agent 副本仅供历史参考。`cclink-dev` 中的旧商业层不得作为桌面源码覆盖层或第二发布入口。缺少相邻目录时不要猜测或新建。

### 跨仓协作

- 涉及外部服务时，从本仓库级 Git 配置核对项目身份、协作仓与固定约定版本。用协作仓最新主分支的项目登记、档案和未关闭变更核对职责。缺少配置时保留现有集成，不能按本机路径推断职责或线上版本。
- 跨仓接口、权限、身份或发布顺序有变化时，实施前在私有协作仓登记同一份变更，写明唯一提供方、用户验收、兼容及回退。采用已确认的固定版本契约。研发有实际变化时按授权增量回填验证依据。
- 公开仓库的文件、提交、PR 和制品不得包含私有仓库元数据、内部变更编号、凭证或生产数据。桌面构建、启动和运行无需协作仓。用户主动连接的项目管理数据源仅按授权读取。

## Studio 免费本地能力

- Electron + React + TypeScript 桌面工作台。
- VSCode 风格布局：Activity Bar、Sidebar、Workbench、Agent Panel、Status Bar。
- 内嵌浏览器和 Playwright 自动化。
- Markdown/Tiptap 编辑器和本地文件读写。
- 本地 Agent：默认本机 Codex，另有 Studio 内置 Claude 和本机 Claude；MCP 工具系统和权限确认。
- Bot 与交办：Bot 归属项目，持续负责交办，可用本机 agy 处理部分步骤（代码里叫 Owner，ADR 0038–0056）。
- 工作模式：五种短工作（`.work.md`）和长期任务（`.longterm.md`）（ADR 0035）。
- KiCad 原理图与电路板编辑，以及 Altium、Gerber 只读预览。
- 我的空间、我的公司、项目首页与项目日志、项目同步、科技日报、语音输入与本地朗读。
- 本地 Terminal，本地工作区和标签页恢复。
- 本地数据源只读查询，凭证只由用户本机配置和管理。
- Android 真机连接：只支持用户自有 USB 或 Wi-Fi ADB 真机。

以上能力全部免费且免登录。当前完整清单见 [docs/README.md](docs/README.md)。CCLink 配置缺失、未登录、token 失效、消息网络离线、远程 Agent 不兼容或云服务故障时，它们必须完整可用。

## Studio 内置的 CCLink 远程功能域

- 右上角手机号登录和首次注册、本地 Session 文件、token 刷新。账号登录与「登录并连接远程服务」分开，只有明确连接才将纯账号会话用于远程设备登记；
- CCLink 身份、设备状态、腾讯 IM transport、request/protocol router 与实时连接；
- `RemoteProvider`、远程项目选择、文件树、文件读取与有边界的创建/修改/重命名/删除；
- 绑定 `RemoteWorkspaceRef` 的远程 Agent 会话、流式事件和远程 PTY（含断线 attach/输出续接）。

上述写入、会话和 PTY 已完成 Studio 代码及自动化门禁，但只有在已登录、已配对的真实在线 Agent 上通过客户端验收后，才能宣称用户闭环完成。

该功能域只能拥有账号、设备连接、远程请求和远程会话事实。`RemoteWorkspaceRef`、Workspace、Tab、Workbench、项目条、`WorkspaceState`、RemoteProvider 契约、Terminal adapter 接入点、IPC schema、生命周期和诊断由 Studio 基础层统一拥有。

## CodexHost 远程项目（另一条远程通道）

除 CCLink 外，Studio 也能连接用户自己的 CodexHost（ADR 0045），不需要 CCLink 登录：

- 已实现：配对和连接、打开远程项目、浏览／搜索／预览／下载文件、新建会话、发消息和图片、停止、审批、
  回答提问、断线恢复、底栏显示远端额度。
- 限制：远程文件只读（要改只能让远端 Agent 改），没有远程 Terminal，Bot 不能使用 CodexHost 算力位。
- 会话和运行状态归 CodexHost，Studio 只做投影。真机验收范围和未验项见
  [P2–P4 实现记录](docs/design/codexhost-conversation-2026-12-06/p4-implementation.md)。

## 不迁移范围

- WebDAV sync；
- PricingPage、PaymentModal、ProBadge、套餐比较和桌面支付；
- 本地浏览器、编辑器等 Pro 门控；
- 商业层重复 updater、重复本地 Terminal、通用 orchestrator 以及 App、Settings、Sidebar、preload、main.css 整文件快照；
- 旧商业层的 AI 员工实现、商业模板和通用插件平台（Studio 的 Bot／交办是重新实现的本地能力，不在此列）；
- Android SDK 下载、AVD 创建、模拟器启动或托管设备服务。

桌面任务不隐含修改、迁移或发布业务云、统一账号服务及远程 Agent 的授权。ADR 0009 取代 ADR 0004 中“双桌面制品长期并存”的前提。

## NO_SYSTEM_KEYCHAIN

- 本节约束 Studio 自己的代码和进程。用户本机安装的 Agent CLI（Codex、本机 Claude）用它们自己的
  登录与凭证存储，不受本节约束，Studio 也不为此限制它们，但不读取、复制或迁移其凭证（ADR 0050）；
- 本节只约束 Studio 应用运行时、打包进应用的代码以及用户设备，不约束隔离的 GitHub
  Release runner；禁止应用使用 `safeStorage`、`keytar`、Apple Keychain API、`security`
  命令及任何系统凭证存储；
- 禁止读取或迁移历史钥匙串数据；旧密文只能隔离并要求重新登录；
- Session 使用 `userData` 下权限收紧的本地文件；refresh token 可持久化，access token、IM UserSig 和完整远程身份只驻留内存；
- 正式 Release 必须在受保护的 GitHub Environment 中使用 Developer ID 签名并完成 Apple
  公证；证书和公证凭证只进入临时 runner/临时钥匙串，任务结束即销毁，不得进入源码、
  App、安装包、日志或用户设备。详见 ADR 0011。

## 独立启动要求

- `pnpm dev` 必须能直接启动开发模式。
- `bash scripts/restart.sh restart` 必须能启动后台开发进程。
- 默认启动不得要求检出其他仓库、运行远程 Agent 或提供 CCLink 服务配置。
- 找不到 `adb` 时，应用仍应启动，Android 能力降级为不可用。

## 技术栈

| 层级         | 技术                                   |
| ------------ | -------------------------------------- |
| 桌面框架     | Electron 43                            |
| 前端         | React 19 + TypeScript 5                |
| 构建         | electron-vite + Vite                   |
| 包管理       | pnpm                                   |
| 状态管理     | Zustand                                |
| 浏览器自动化 | Playwright over CDP                    |
| Android 连接 | @yume-chan/adb + scrcpy + agent-device |
| 文档编辑     | Tiptap/ProseMirror                     |
| MCP 工具     | @modelcontextprotocol/sdk              |
| Schema       | Zod                                    |
| 样式         | CSS variables + component CSS          |

## 项目结构

```text
cclink-studio/
├── docs/                  # 当前架构、开发和功能文档
├── scripts/               # 本地开发和本地打包脚本
├── src/
│   ├── main/              # Electron 主进程与本地服务
│   ├── preload/           # contextBridge 白名单 API
│   ├── renderer/          # React 工作台 UI
│   └── shared/            # 跨进程共享 contract
├── electron-builder.yml   # 开源本地打包配置，不包含官方发布源
└── package.json
```

## 开发规范

- 语言：TypeScript，严格模式。
- 命名：文件名 kebab-case，组件 PascalCase，函数/变量 camelCase。
- Electron 安全：禁用 `nodeIntegration`，启用 `contextIsolation`。
- 文件读写：渲染进程不得直连 Node.js，统一通过主进程 IPC。
- Agent 后端：默认本机 Codex（用其自己的登录）；Claude 两套并行：Studio 内置 Claude 只用 Studio API Key，本机 Claude 用用户自己的登录（ADR 0050，已实现，待真人验收）。官方 runtime 通过官方集成层接入。
- UI：遵循 VSCode 风格工作台精神，优先键盘、清晰状态、可审计操作。

## 常用命令

```bash
pnpm install
pnpm dev
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm verify
bash scripts/restart.sh restart
bash scripts/restart.sh status
```

## 拷问重点

- 是否让登录页或远程初始化故障挡住了本地工作台？
- `preload` 是否只暴露有界、类型化、可信 renderer 校验后的远程 API，且不泄露 token/UserSig？
- CCLink 功能域是否复制了 Workspace、Tab、Terminal 或本地 Agent 状态？
- 缺配置、未登录、远程离线或协议不兼容时，本地项目、Agent、浏览器、编辑器、Terminal、数据源和 Android 是否仍可用？
- 收费是否由服务端真正强制；客户端是否误把开发模式或网络错误当作正式授权结论？
- 是否触碰了系统钥匙串或读取了历史密文？
- 文档是否只描述当前事实源，不再保留研发阶段已废弃的历史路线？

## 内嵌浏览器 30% 缩放事故记忆（已关闭，禁止回归）

- 2026-08-20 真实根因已定位：博客园登录页的可见 pane、`documentElement.clientWidth`
  和 body 均为 `633px`，但页面外溢元素把 `documentElement.scrollWidth` 撑到 `2110px`。
  旧代码直接应用 `633 / 2110 = 0.3`，又缓存该值，因此新页被锁在 30%。
- 现行不变式：导航先恢复 100%；主进程调度三次隔离世界快照；只接受与 pane
  匹配且后两次稳定的测量；自动适宽结果低于 50% 时拒绝应用和缓存，保持
  100% 并使用横向滑动降级；主框架及页内导航都使旧测量失效。
- 运行时诊断必须保留 trigger、导航代次、pane/View bounds、三次样本、raw/applied
  factor、拒绝原因、`WebContents.getZoomFactor()` 以及 visual scale 复位前/后值，不得回退成只看
  toolbar 百分比。Electron page zoom 与 Chromium visual/pinch scale 是两套状态；只有
  `getZoomFactor() === 1` 不能证明用户实际看到 100%。
- BrowserManager 应用自动/手动缩放和跨 host 激活时，必须从主进程串行复位 Chromium visual page
  scale；renderer 或辅助窗口不得成为第二缩放 owner。迁移不得通过 reload 掩盖比例异常。
- `24a3e4ea`、`151b1aeb`、`f3240667`、`0a328c67` 证明单纯重测、缓存、增加
  `requestAnimationFrame` 或跳过重复 bounds 不能关闭问题。后续禁止未取真实宽度证据就调延时或
  缩放阈值。
- 回归验收见 `docs/testing/browser-fit-width-30-percent.md`。变更该链路后，mock 单测不足以
  证明无回归，必须在真实 Electron `WebContentsView` 中重跑新 Tab、页内导航、面板变宽、
  手动 30% 恢复和重启恢复。
