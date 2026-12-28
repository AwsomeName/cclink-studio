# CCLink Studio 文档索引

> 当前事实源。最后更新：2026-12-26。

## 先读这些

- `README.md`：仓库定位和快速开始。
- `AGENTS.md`：给 Codex/Agent 的项目边界和协作规则。
- `docs/architecture.md`：当前架构事实源。
- [项目能力与自定义侧栏](features/workspace-capabilities.md)在左上角「全部」统一查找、固定和新建能力，保留交办、Bot 直达。[首版交互原型](design/workspace-capabilities-2026-12-21/index.html)已确认 · [改版前文档和代码盘点](reviews/sidebar-inventory-2026-12-21.md) · [ADR 0083 提案](decisions/0083-workspace-capabilities.md)。操作步骤见[现行导航](features/unified-left-navigation.md)。
- [核心功能与核心设计备忘](project-memo.md) · [2026-12-16 核心产品与架构评估](reviews/core-product-architecture-2026-12-16.md)。按工作接续、证据核验与交付审查目录、代码和验收缺口。
- [产品稳定化计划 · v0.3.27 起](product-stability-v0.3.27.md) · [问题清单与验收记录](ops/product-stability-v0.3.27.md)。按真实使用反馈核对数据保护、Agent、网页、远程选择、后台工作与升级恢复。
- [工作空间切换与串仓审查](reviews/workspace-switch-2026-12-21/README.md) · [源码覆盖清单](reviews/workspace-switch-2026-12-21/coverage.md) · [项目隔离开工计划](features/workspace-switch-isolation-plan.md)。记录切换失败、后台回执、跨仓写入与同 ID 绑定风险，按三批安排整改和验收。
- [历史 S0–S4 稳定化](stabilization.md)保留已关闭的工作包和退出证据。
- `docs/reviews/landed-function-independent-review-correction-2026-08-31.md`：当前已落地功能独立审查
  修订后的施工事实源；新增外部 MCP 自动放行、Browser Cookie 明文返回两项 P0 和本机 MCP token
  未强制这一项需立即止血的 P1，并更正定时任务误判、外部 MCP fail-closed 与正式整改顺序。
- `docs/reviews/landed-function-code-audit-and-remediation-plan-2026-08-31.md`：初版跨域代码审查和详细
  验收动作；问题证据保留，优先级和施工顺序已由独立审查修订版取代。
- `docs/decisions/`：架构原则例外和重大取舍的 ADR。
- `docs/development.md`：当前开发事实源。
- [免费资源库与选型速查](research/free-resources/README.md) · [云服务器、域名和开发设施](research/free-resources/cloud.md) · [AI 免费额度和使用政策](research/free-resources/ai.md)。按周期、资格、超额费用和数据使用规则查询，附官方来源和用量算例。
- `docs/project-memo.md`：尚未进入正式方案或计划的候选想法备忘录，不作为当前实现事实源。
- `docs/research/geo-studio-2026-11-05/README.md`：桌面 Studio GEO 方向的源码/验收核对、国内平台技术调研与最小实验提案；附问题集和公开入口核查，尚未批准架构、开发或对外发布，不代表 GEO 效果已验证。
- `docs/features/ai-chip-workbench.md`：独立 AI 芯片产品域的当前设计事实源；定义首版忆阻器模拟闭环、对象模型、核心页面、HTS 导入、AI 边界与阶段路线，尚未实现。
- `docs/architecture/ai-chip-workbench.md`：芯片工程目录、状态所有者、固定 EDA 适配器、运行证据、IPC、生命周期与失败降级架构，尚未实现。
- `docs/design/ai-chip-workbench/pages.html`：聚焦规格、设计、真实运行、波形比较和实现阶段门的六页效果示意；全部项目、工具状态和波形均为示意。
- `docs/features/bionic-brain.md`：仿生大脑产品事实源；定义两个核心页面、线虫模型浏览/刺激/真实仿真/回放/比较/复现闭环、三层验收与 Hardware Target Specification，尚未实现。
- `docs/architecture/bionic-brain.md`：仿生大脑项目目录、对象关系、唯一状态 owner、运行快照、引擎边界和失败降级提案，尚未实现。
- `docs/design/bionic-brain/pages.html`：聚焦模型工作台和实验记录的效果示意；网络、参数、波形与终态均为示意。
- `docs/features/neural-circuit-lab.md`、`docs/architecture/neural-circuit-lab.md`：已取代的混合神经/芯片方案，仅保留迁移说明。
- `docs/ops/local-smoke-check.md`：验证 Studio 可独立启动和本地核心能力可用。
- `docs/ops/package-target-check.md`：唯一 Studio 本地包与正式 Release 的目标、身份和产物检查。
- `docs/ops/cclink-remote-entitlement-audit.md`：CCLink 远程服务端身份与付费门禁审计。
- `docs/ops/cclink-remote-stage-1-acceptance.md`：单一 Studio 远程第一阶段真实 App 验收结果、
  v0.1.65-v0.1.71 审批/分页读取/图片/停止等待/realtime 事故补充与未完成在线闭环。
- `docs/ops/oss-release-runbook.md`：Studio 打包、签名、公证和公开发布手册。
- `docs/features/desktop-release-and-updates.md`：桌面发布、自动检查、受控下载、确认安装和 U0-U5 开发计划。
- `docs/features/desktop-update-development-plan.md`：桌面更新 U0-U5 的任务编号、代码落点、工作量、失败矩阵、真人验收和退出证据。
- `docs/features/runtime-components-and-capability-plugins.md`：已交付的固定 Runtime 管理、已暂停的
  双版本更新/能力插件边界，以及当前启动降级、同 owner 重试与单向模块依赖。
- `docs/features/npm-updatable-capability-inventory.md`：当前 npm 只用于固定 Runtime 下载的事实清单、暂停项与必须走完整 App 更新的边界。
- [结构设计 · STEP 与眼镜外壳调试](features/step-product-design.md)已接入曲面开槽、直线与弯曲走线、静态合盖、镜腿开合、跨铰链软线检查、[拉力与循环寿命评估](design/hinge-load-2026-12-16/README.md)和试装记录。真实镜腿、盖板、喇叭与软线试验待验证。
- [结构设计开发计划](features/step-product-design-development-plan.md)：本周优先完成单件定位、开槽和复核，分列软件验收、实物试装与后续整机能力。
- [眼镜 STEP 截面修改](features/eyewear-step-ai-editing.md)：现有加宽、加长功能与真实左镜框验收记录。
- `docs/features/work-modes-development-plan.md`：工作模式开发计划与实施记录；写作、板子检查、文章发布、零件修改、AI 视频短工作和长期任务均已有实现，文章公开发布闭环未验收。
- [自定义工作模式](features/custom-work-modes.md)：从通用基础版创建评审或比选模式，三栏核对并确认成果。
- `docs/features/work-modes.md`：工作模式与任务文件 `.work.md` / `.longterm.md` 的整体方案；基础能力自 v0.2.47，五种短工作与长期任务自 v0.2.48 齐备，各项验收与残余问题见开发计划。
- `docs/features/work-tab.md`：工作 Tab 旧方案；已被工作模式和 ADR 0035 取代，未按此实现，仅作参考。
- `docs/features/part-design-tab.md`：零件设计 Tab 产品定稿；S1「认出版本」已实现，S2、S3 未实现；零件修改入口已并入短工作。
- `docs/features/part-design-tab-development-plan.md`：零件设计 Tab 第一版开发计划；S1 已完成待真人验收，S2、S3 未开工。
- [眼镜 STEP 截面修改开发与验收记录](features/eyewear-step-ai-editing-development-plan.md)：原单件截面插入范围及回归依据。
- `docs/design/eyewear-step-ai-editing/pages.html`：收缩后的 STEP 查看、参数快照确认和新版结果自动打开三页效果示意；示例数据不代表当前实现状态。
- `docs/features/company-accounts-product-design.md`：公司账目首版产品事实源，定义一个月份的导入、核对、汇总、导出和备份闭环。
- `docs/features/company-workspace-product-design.md`：用户已确认的公司经营首版基线；第一批公司组织与原记录下钻已实现，AI 经营闭环尚待后续批次。
- `docs/features/personal-company-spaces-product-design.md`：“我的空间 / 我的公司”双固定入口；定义顶栏与侧栏、默认落点、旧公司原位关联及混合资料兼容；已随 v0.1.144 发布。
- [项目管理](design/project-management-2026-12-16/README.md) 作为第三个固定入口，提供研发总览、产品和项目详情、GitHub 提交与发布、日记和变更依据，支持在右侧会话中引用所选资料。
- [主机管理工作台分期开发计划](design/hosts-hub-2026-12-25/plan.md) 定义第四个固定入口「主机」（SSH、CodexHost、CCLink 主机聚合与终端跨主机保活）。
- [Studio 设置固定空间与声明式配置开发计划](design/settings-workspace-2026-12-26/plan.md) · [ADR 0094](decisions/0094-settings-fixed-workspace.md) 将「Studio 设置」升级为第五个固定能力空间（`~/CCLink Studio/设置`），绑定专属设置 Agent，实现声明式配置与 `userData` 机密保险箱物理分离及主进程双向热同步。
- `docs/features/personal-company-spaces-development-plan.md`：双固定入口 P1–P3 实施顺序、唯一状态所有者、兼容提交、中断回退及未执行验收边界。
- `docs/testing/personal-company-spaces.md`：双固定入口、旧公司接回、侧栏与真实浏览器验收证据及真人操作路径。
- `docs/design/personal-company-spaces/preview.html`：个人、公司、专项目录、旧公司接回、首次启用及路径恢复六种可交互效果图；全部内容为示意。
- `docs/features/company-workspace-development-plan.md`：公司工作空间的状态所有权、存储、IPC、AI 工作绑定、财务与发布复用，以及当前实现状态与四批验收方案。
- `docs/testing/company-workspace-first-loop.md`：第一批真人操作步骤、真实 Electron 自动化证据及残余验收项。
- `docs/design/company-workspace/preview.html`：公司工作空间两种布局与可点击业务路径；全部交易、任务和发布结果均为演示。
- `docs/features/company-accounts-development-plan.md`：公司账目最小开发计划与真实业务退出条件。
- `docs/testing/company-accounts-v1-acceptance.md`：公司账目代表性桌面样本、自动门禁和仍待真实资料关闭的业务验收。
- `docs/features/robotics-remote-simulation-workbench.md`：通过 frp 连接远程 Ubuntu Robot Runner，在 Studio 启动仿真、推理和训练并查看画面、日志与运行证据的低优先级讨论稿，尚未实现。
- `docs/features/remote-mac-workspace-discussion.md`：美国 Mac 远程桌面与简化接入讨论；noVNC 远程桌面标签页试验已实现（v0.2.7 起，见 `src/main/remote-desktop`），面向普通用户的网络方案未定。无需先打开项目，可在「主机」概览或标签栏打开 SSH 终端和远程桌面。首次确认地址并连接成功后，主机页和同机远程项目共用本机绑定，快捷入口可切回已有连接。切走后桌面保活 10 分钟。自动验证使用模拟 SSH 和 RFB，真实设备尚待验收。
- `docs/features/workbench-personalization.md`：工作台名称、图标与 macOS 桌面替身；含系统菜单和固定 Dock 图标的限制，替身图标已真人确认，Dock 图标外观待确认。
- `docs/features/component-management-settings.md`：组件管理配置页、首次安装自动打开、清单字段、状态所有权和页面验收标准。
- `docs/features/runtime-components-and-capability-plugins-development-plan.md`：已暂停的参考计划；只有重启门禁成立并提交新 ADR 后才可恢复。
- `docs/ops/stabilization-s0-acceptance.md`：S0 自动化证据和必须真人执行的核心流程验收记录。
- `docs/official-integration-contract.md`：已降级为兼容缝的 official integration 契约及当前边界。
- `docs/ops/cclink-dev-official-integration-handoff.md`：已被 ADR 0009 取代的旧 overlay 交接说明。
- `docs/features/workspace-system.md`：当前 Studio 统一的本地与远程工作空间模型。
- `docs/features/default-workspace-data-design.md`：第一批已实现的默认工作空间入口及业务资料归属设计，定义公司、账目、运营、账号和任务的目录及本机边界。
- `docs/features/default-workspace-data-development-plan.md`：默认入口、旧事务目录化、备份移动与副本恢复的三批施工计划，以及迁移提交点、中断恢复和版本回退规则。
- `docs/testing/default-workspace-data-acceptance.md`：上述三批的真人操作、迁移故障和权限矩阵；第一批自动验收已通过，真人签收及后续批次待执行，发布步骤与实际提交分别验收。
- `docs/testing/default-workspace-first-batch.md`：默认入口、公司、账目、运营稿与定时任务的实际实现、真实模型运行、保存切换重启、旧数据保护证据及待真人签收步骤。
- `docs/features/workspace-layout-development-plan.md`：已实现的工作空间级三栏布局记忆；复用 WorkspaceState
  与现有切换守卫。2026-10-16 用户初步确认本地可用并要求收尾，未扩张为跨域事务重构。
- `docs/testing/workspace-layout-memory.md`：布局工程门禁、真实 Electron 回归与用户收尾反馈；本地逐项
  结果未完整补录，真实在线远程及事故页专项复验仍待完成。
- `docs/testing/remote-session-controls.md`：远程会话列表紧凑排版、真实停止、确认删除及失败保留的验收边界。
- `docs/features/recent-session-switcher.md`：本地/远程工作空间统一最近会话切换器、唯一新建入口、标题策略和验收边界。
- `docs/features/unified-agent-panel.md`：本地/远程 Agent Panel 统一方案；UAP-1 必须原子切换为单一 Panel/Composer 并删除远程重复 UI，不以独立 IME 补丁代替统一；UAP-2 再按契约强化远程事务生命周期。
- `docs/features/agent-follow-up-actions.md`：Agent 后续消息产品规则与实现边界；本地 Claude Code 已支持入队、补充当前任务和停止后执行。
- `docs/testing/agent-follow-up-actions.md`：本地真实 Runtime 的补充与停止后执行证据、复验动作及未覆盖范围。
- `docs/design/agent-follow-up-actions/README.md`：对应交互效果图、浅深色及停止/切换/远程能力边界截图，均为设计示意。
- `docs/features/local-tts.md`：Kokoro 本地朗读、MD/网页统一底栏入口、消息朗读与 Git 右侧播放器；0.1.149 修复原生引擎漏打包，2026-11-18 用户反馈当前使用可接受。
- `docs/testing/local-tts.md`：模型实测、应用及安装包验收证据、复验步骤，以及本地朗读会话的实现、自查、故障修复与收口记录。
- `docs/features/context-action-system.md`：已实现的统一右键、命令与上下文操作系统。
- `docs/features/configurable-keybinding-system.md`：已实现的统一可配置快捷键系统事实源，定义命令事实源、作用域路由、设置页录制与冲突处理、Browser `WebContentsView` 适配和验收门禁。
- `docs/features/detachable-workbench-tabs.md`：方案、P0a/P0b 与 ADR 0017 已通过；Browser-only M1
  生产实现和真实 App 自动门禁已完成，物理双屏/真实账号真人签收待执行，拖拽和其他 Tab 类型仍未授权。
- `docs/ops/detachable-workbench-tabs-p0-acceptance.md`：Electron 43.1.1 / macOS arm64 的跨窗口
  Browser 身份、回滚、Recovery Host、事件路由与释放证据。
- `docs/ops/detachable-workbench-tabs-m1-acceptance.md`：Browser-only M1 的生产能力、真实 App 7/7
  自动验收、故障门禁和待执行物理双屏真人签收。
- `docs/features/git-source-control.md`：左下角 Git 状态、Diff、提交、推送与一键同步；已有 HTTPS 上游的分支已可用，首次关联远端和旧备份收敛未做。
- `docs/features/git-source-control-development-plan.md`：Git 状态与提交推送 E0、G1-G5 开发顺序、用户验收、失败矩阵和退出门禁。
- `docs/features/manual-git-backup.md`：已实现的单用户手动 Git 备份；真实 GitHub 人工验收仍待执行。
- `docs/features/local-credentials.md`：已确认的 OSS 本地明文凭证产品与架构边界。
- `docs/features/local-credentials-development-plan.md`：移除系统钥匙串依赖的 M0-M6 详细开发计划。
- `docs/features/markdown-auto-illustration.md`：Markdown 自动配图的产品边界、MCP 工具、资产事务和失败降级。
- `docs/features/article-platform-publishing.md`：已进入首版实现的独立文章发布中心；Activity Bar
  入口和侧栏历史连接专用控制 Tab、持久发布事务、可见网页与发布 Agent，第一目标平台为 CSDN；
  v0.1.72 仍存在 Attempt 假运行阻塞，真实站点闭环未完成。
- `docs/features/article-platform-publishing-development-plan.md`：CSDN 单篇图文发布的历史阶段计划；当前施工已由逐步可观测执行方案接管。
- `docs/features/article-publishing-observable-execution-protocol.md`：文章发布“双黑盒”拆解需求；规定每个
  AI/Studio 小步骤的起点、命令、终点、证据、Runtime 身份和失败归属。
- `docs/features/article-publishing-observable-execution-development-plan.md`：当前文章发布修复施工事实源；
  先关闭“恢复草稿 → Page 改代 → BrowserTask → Agent 第一次 inspect”，再逐步迁移图片、保存和发布。
- `docs/reviews/article-publishing-observable-execution-independent-review-prompt-2026-09-07.md`：逐步执行
  方案的施工前独立评审指令；重点裁决 Agent Run 粒度、跨 owner handshake、旧入口切断和 P0 范围。
- `docs/features/image-research.md`：图片调研 V0 产品事实源；首个平台为小红书，仅做 Agent 可见搜索、
  单张候选、用户自行保存或跳过、继续和操作记录统计，不提供图片文件能力。
- `docs/features/image-research-development-plan.md`：图片调研 V0 最小纵向计划；M1-M3 工程实现已完成，
  自动化门禁已过，真实登录小红书 M0/R1 真人闭环待执行。
- `docs/testing/article-publishing-runtime-convergence.md`：文章发布旧恢复门禁；继续用于防倒退，但不足以
  证明逐步可观测执行和真实 CSDN 闭环。
- `docs/reviews/article-publishing-runtime-convergence-review-prompt.md`：可直接交给新 Codex
  会话的独立审查指令；要求对照源码寻找假运行、误中断和重复发布反例。
- `docs/features/promotional-video-workbench.md`：宣发视频工作台产品事实源，定义稿件、分镜、素材、AI 生成、合成和导出的用户闭环与架构边界。
- `docs/features/promotional-video-development-plan.md`：宣发视频 M0-M6 开发事实源；M0 已完成，后续连续推进 Agent 分镜、素材、国内云视频、合成导出和统一验收。
- [视频与硬件导航分离](features/video-hardware-navigation-separation-plan.md)是历史修复记录。在本地项目点「全部」可分别打开「视频创作」和「硬件生产」。
- [文字横排导航方案](features/activity-bar-text-navigation-product-design.md)记录 v0.1.116 的布局。当前入口与尺寸见[左侧导航](features/unified-left-navigation.md)。
- `docs/features/activity-bar-text-navigation-development-plan.md`：已实施的最小导航方案；包含入口定向修复、完整手势提交、有效栏宽和精简计数夹具；验证见文字横排验收记录。
- `docs/features/agent-role-configuration.md`：Agent 角色中心事实源；包含已实现待异机验收的会话配置、工作空间内单例配置页、运行回执和 Session 隔离，Skill / `SOUL.md` 内容扩展，以及 AI 员工暂停后的 R0-R4 角色开发里程碑。
- [Bot 与交办（代码名 Owner）](features/ai-employees.md) 依据 ADR 0038–0056 归属项目，一个 Bot 可负责多件交办。当前入口和三栏联动见 [ADR 0079](decisions/0079-handoff-workbench.md)。
- **Owner 0.1 历史资料**　[Owner 工作模式、固定侧栏与存储设计](design/owner-0.1/workbench-mode.md) · [事务流程与六步效果图](design/owner-0.1/README.md)：用同一主对话和一段执行会话走通芯片调研的交办、核对、补查与交付；独立调研见 [AgentOp](research/owner-0.1/agentop.md) 和 [pi-missions](research/owner-0.1/pi-missions.md)，与 [Orca](research/owner-0.1/orca.md) 的 Bot/编排对照。固定侧栏工作台的真人验收见 [owner-workbench-sidebar.md](testing/owner-workbench-sidebar.md)。
- `docs/features/agent-profiles.md`：v0.1.14 旧角色方案的兼容与迁移说明。
- `docs/features/ai-web-affairs-agent.md`：AI 网页事务代理人产品事实源；网站与账号按 ADR 0014
  全局管理，事务继续属于项目，Agent 账号执行按 ADR 0016 使用明确任务、显式账号和人工接管。
- `docs/features/global-web-accounts-development-plan.md`：全局网站账号、跨项目 Profile/Session 复用、运营矩阵、v2→v3 迁移和事务引用兼容的 E0、G1–G4、T1、R1 正式施工计划。
- `docs/testing/browser-http-basic-auth.md`：内嵌浏览器 HTTP Basic Auth challenge 被 Electron 默认取消的
  P1 缺陷记录、凭证安全边界、修复方案和真实 FRP 验收门禁。
- `docs/testing/browser-playwright-cdp-recovery.md`：`v0.1.58` 可见 Browser 正常但 Playwright/CDP
  自动化断线后无法自愈的 P1 缺陷证据、正式修复方案、任务终态边界和真实 Electron 验收门禁。
- `docs/testing/browser-tab-bar-native-view-occlusion.md`：`v0.1.54` 内嵌浏览器原生层覆盖 Tab 栏、
  当前本地与后台打开远程项目状态误判的事故记录，以及 `v0.1.55` 不可回归约束。
- `docs/testing/browser-session-mode-separation.md`：普通浏览、已保存账号和添加新账号三种 Session
  模式的事故根因、架构边界与真人端到端验收步骤。
- `docs/features/ai-web-affairs-agent-development-plan.md`：AI 网页事务代理人的开发管理事实源；保留项目账号和事务历史证据，当前账号施工以全局账号专项计划为准。
- [通知与提醒](features/reminders.md) 说明项目与个人计划、Markdown 格式、Agent 修改权限和 Mac 通知验收。
- `docs/features/scheduled-tasks.md`：工作空间定时任务的 Activity Bar、侧栏、Workbench Tab、App 内统一调度、本机启用和保存快捷键产品事实源。
- `docs/features/scheduled-tasks-development-plan.md`：工作空间定时任务 E0、M8.1-M8.3、R1 的详细开发顺序、任务拆解和真人验收计划。
- `docs/features/scheduled-task-git-sharing.md`：定时任务定义显式随项目共享、目标设备默认暂停、
  Git 运输边界和双设备产品验收提案。
- `docs/features/scheduled-task-git-sharing-development-plan.md`：可移植 v2 定义、local/shared 存储、
  Git exclude 迁移、外部冲突与分阶段施工方案。
- `docs/reviews/scheduled-task-git-sharing-review-prompt.md`：供新会话独立复核该需求和方案的只读
  审查指令。
- `docs/features/agent-device.md`：Android 真机和 agent-device 边界。

## 其余功能文档

以下文档按领域归类，补充上面的清单。“状态”只写代码事实，真人验收情况见各文档。

### 远程、运行时与额度

- [CodexHost 远程项目与对话](features/codexhost-integration.md)：已实现。macOS 开发版新增[本机开启远程访问与另一台 Mac 添加主机](design/remote-devices-2026-12-21/README.md)。远程文件只读，Bot 不能使用其算力位。决策见 [ADR 0045](decisions/0045-codexhost-remote-workspace.md)。
- [Studio 托管 Claude Runtime](features/managed-claude-runtime-development-plan.md) · [受管 Runtime 资源](features/managed-runtime-resources-development-plan.md)：固定版本安装已实现。
- [第三方工具盘点与安装入口](features/external-tools-inventory.md)：检测、引导与部分一键安装。
- [模型用量统计](features/model-usage.md)：已实现。
- [实验性 cclink-agent 后端](features/experimental-cclink-agent-backend.md)：默认关闭，已按 ADR 0019 冻结。
- [ACP Runtime 最小方案](features/acp-runtime-development-plan.md)：历史；Codex ACP 已由 ADR 0028 停用。

### 会话与 Agent

- [本地会话委派与验收](design/local-session-delegation-2026-12-27/README.md) · [ADR 0099](decisions/0099-local-session-delegation.md)。已接入会话发现、追问、盯防与汇总、独立 worktree、左右列表徽章和重启续接提示。重启后可手动汇总符合条件的本地任务，远程任务只供核对或忽略。真人桌面验收待执行。
- [会话待发送消息队列](features/agent-message-queue.md) · [右栏会话列表](features/right-agent-conversation-navigation.md) · [消息中的命令运行](features/conversation-command-run.md)：已实现。
- [上下文压缩恢复](features/agent-compaction-recovery.md) · [Studio 缺失的内容](features/codex-conversation-recovery.md) · [导入会话](features/conversation-import.md)。
- [Agent 与工作台诊断日志](features/agent-diagnostic-log.md)：D0–D3.5 已实现。
- **Bot 早期实施记录**　[Bot 第一刀开发计划](features/owner-slice-1-development-plan.md) · [Bot 面板问题清单](features/bot-panel-gaps-2026-12-08.md)。
- [全局资源统筹](features/global-resources-discussion.md)：未实现（ADR 0036、0037 已接受）。

### 项目、个人与公司

- [项目云服务 · Cloudflare 接入与验收](features/cloud-services.md) · [产品逻辑](design/cloud-services-2026-12-22/README.md) · [项目工作台](design/cloud-services-2026-12-22/index.html) · [能力入口](design/cloud-services-2026-12-22/index.html#capabilities) · [设置管理](design/cloud-services-2026-12-22/index.html#settings) · [添加服务](design/cloud-services-2026-12-22/index.html#add) · [部署审查](design/cloud-services-2026-12-22/index.html#deploy)。第四版已确认。已接入连接、项目关联、状态、日志、用量、Agent 提案与 Worker 部署和回滚，待真实账户验收。
- [项目首页产品逻辑](features/project-home-product-logic.md)：已实现（v0.2.78）。[项目首页重设计](features/project-home-redesign.md) 是另一份未实现的提案，两者取舍待定。
- [多 Mac 同步提案（我的空间、账号偏好、远程打开）](design/mac-sync-2026-12-18/README.md) · [双机交互原型](design/mac-sync-2026-12-18/index.html)：待确认，尚未接入应用或业务云。
- [直接添加 CCLink 主机](design/cclink-host-pairing/README.md) · [双机配对原型](design/cclink-host-pairing/index.html)（已接入 Studio 源码，待双机实测）。
- [项目日志与进度看板](features/project-journal.md) · [项目同步](features/project-sync-product-design.md) · [Git 同步设置](features/git-sync-settings.md)：已实现。
- [我的空间主页](features/personal-space-home-redesign.md) · [饮食](features/personal-diet.md) · [科技日报](features/personal-techdaily.md)：已实现，科技日报有明确列出的未实现项。
- [公司推广与客户愿景](features/company-marketing-product-vision.md)：未实现。[公司经营账讨论](features/company-accounts-discussion.md)：历史讨论。
- [本地优先身份](features/local-first-identity.md) · [本地链接目录](features/local-linked-directories.md) · [文件复制粘贴](features/file-resource-clipboard.md)：已实现。
- [左侧导航](features/unified-left-navigation.md)记录当前入口、网格宽度、常用项管理和固定空间差异。另见[顶部标签](design/tab-two-rows-2026-12-13/README.md)。

### 文档、网页与发布

- [文档编辑器](features/document-editor.md) · [文档格式总览](features/wysiwyg-editor.md) · [Markdown 稳定化](features/markdown-editor-review-and-stabilization-plan.md) · [自动保存评估](features/document-autosave.md)。
- [网站与账号重新设计](features/web-accounts-redesign.md) · [Slide Markdown](features/slide-markdown.md)：未实现。
- [AI 工作浏览器路线](features/ai-work-browser.md) · [v0.1 工单](features/ai-work-browser-v0.1-tasks.md) · [浏览器新窗口接管](features/browser-popup-tabs-development-plan.md)：核心链路已实现。
- [浏览器按需接管改造计划](features/browser-on-demand-automation-plan.md) · [第 0、1 阶段隔离验证](testing/browser-on-demand-stage-0-1.md) · [第 2 阶段生命周期验证](testing/browser-on-demand-stage-2.md) · [第 3 阶段任务与工具验证](testing/browser-on-demand-stage-3.md) · [第 4 阶段页面与会话验证](testing/browser-on-demand-stage-4.md) · [第 5 阶段事务与故障验证](testing/browser-on-demand-stage-5.md) · [第 6 阶段工作台与切换评估](testing/browser-on-demand-stage-6.md) · [兼容性验收清单](testing/browser-on-demand-automation.md)。
- [平台自动化边界](features/platform-automation.md) · [发布恢复规则](features/article-publishing-restart-recovery.md) · [发布恢复开发方案](features/article-publishing-restart-recovery-development-plan.md) · [第 188 天发布记录](features/air-diary-platform-publishing-plan-2026-09-11.md)。

### 硬件、3D 与视频

- [KiCad 原理图](features/kicad-schematic-editor.md) · [KiCad 电路板](features/kicad-board-editor.md) · [KiCad 查看与导出](features/kicad-view-export.md) · [Altium 预览](features/altium-readonly-preview.md)：已实现。
- [硬件工作区](features/hardware-workspace.md) · [FPC 改版](features/fpc-shape-change-assistant.md) · [CAD 转换](features/cad-conversion-plugins.md)：部分实现。
- [AI 自由建模](features/ai-free-modeling.md)：首个闭环已实现。
- [机位稿开发计划](features/camera-layout-development-plan.md)：C0 前置实验已有实测记录，Studio 内的机位稿工作流尚未交付。[视频创作工程设计](features/video-creation-project-design.md) · [首步交付计划](features/video-creation-step-one-plan.md)：部分实现。
- [个人微信只读收件箱](features/wechat-inbox.md)使用已连接的本机 wx-cli-again，真实账号待验收。
- [数据源](features/data-sources.md) · [数据源开发计划](features/data-sources-development-plan.md) · [工作空间内运营助手](features/workspace-operations-assistant.md)：部分实现或待验收。

### 桌面更新

- [更新前工作现场保存修复](features/desktop-update-workspace-flush-fix.md)（v0.1.107）· [更新去除 Xcode 依赖](features/desktop-update-xcode-independence-fix.md)（v0.1.118）：已发布。

## 当前边界

CCLink Studio 是唯一桌面 App。本地能力免费免登录；账号、设备、消息 transport 和远程工作区作为可选内置域，只在用户明确进入远程入口，或项目条仍有打开的远程工作空间时按需启动。当前激活本地工作空间与后台打开远程工作空间可以同时成立，连接不会改变本地工作空间类型。云服务、Agent runtime NPM 发布、支付和发布凭证仍保持独立。

Studio 默认可单仓库独立启动，不要求 `cclink-dev`、`chat-cc/deploy` 或 `chat-cc/Agent` 存在。当前凭证实现不依赖系统钥匙串，用户主动配置的第三方凭证保存在本机独立明文文件；发布验收状态见 `docs/features/local-credentials-development-plan.md`。Android 默认只支持用户自有 USB / Wi-Fi ADB 真机；缺少 adb 时只降级设备能力，不阻断启动。

另有可选的 CodexHost 通道：连接用户自己的 CodexHost，不需要 CCLink 登录。

相关代码库位置（后三个在维护者机器上，当前机器上可能没有）：

- Studio：本仓库
- 迁移期只读参考与云端/发布运维工作区：`/Users/apple/Desktop/cclink-dev`
- CCLink 云函数：`/Users/apple/Desktop/chat-cc/deploy`
- CCLink Agent runtime：`/Users/apple/Desktop/chat-cc/Agent`

不存在额外拆分出的云端或 Agent 独立项目。

## 当前文档集

- 架构与开发：`docs/architecture.md`、`docs/stabilization.md`、`docs/development.md`、`docs/decisions/`。
- 本地验收与发布：`docs/ops/local-smoke-check.md`、`docs/ops/oss-release-runbook.md`、`docs/features/desktop-release-and-updates.md`。
- 桌面更新验收证据：`docs/ops/desktop-update-acceptance.md`。
- 兼容缝与迁移记录：`docs/official-integration-contract.md`、`docs/ops/cclink-dev-official-integration-handoff.md`。
- 工作台能力：`docs/features/workspace-system.md`、`docs/features/recent-session-switcher.md`、`docs/features/unified-agent-panel.md`、`docs/features/context-action-system.md`、`docs/features/configurable-keybinding-system.md`、`docs/features/detachable-workbench-tabs.md`、`docs/features/local-credentials.md`、`docs/features/local-credentials-development-plan.md`、`docs/features/git-source-control.md`、`docs/features/git-source-control-development-plan.md`、`docs/features/manual-git-backup.md`、`docs/features/agent-system.md`、`docs/features/agent-panel-product-model.md`、`docs/features/agent-role-configuration.md`、`docs/features/ai-employees.md`、`docs/features/agent-profiles.md`、`docs/features/ai-web-affairs-agent.md`、`docs/features/global-web-accounts-development-plan.md`、`docs/features/ai-web-affairs-agent-development-plan.md`、`docs/features/browser-automation.md`、`docs/testing/browser-http-basic-auth.md`、`docs/testing/browser-playwright-cdp-recovery.md`、`docs/testing/browser-tab-bar-native-view-occlusion.md`、`docs/features/document-editor.md`、`docs/features/markdown-wysiwyg.md`、`docs/features/markdown-auto-illustration.md`、`docs/features/article-platform-publishing.md`、`docs/features/article-platform-publishing-development-plan.md`、`docs/features/image-research.md`、`docs/features/image-research-development-plan.md`、`docs/features/promotional-video-workbench.md`、`docs/features/scheduled-tasks.md`、`docs/features/scheduled-tasks-development-plan.md`、`docs/features/file-type-support.md`、`docs/features/terminal-tab-model.md`、`docs/features/agent-device.md`、`docs/features/runtime-components-and-capability-plugins.md`、`docs/features/runtime-components-and-capability-plugins-development-plan.md`。
- 行业能力：数据源、硬件工作空间、FPC 改版、CAD 转换、工作空间内运营助手。

架构、开发和功能规格描述当前事实；`docs/decisions/` 和带日期的 `docs/ops/`
验收记录保留当时的决策与证据。历史文档与当前实现冲突时，必须通过 superseded
说明指向新的 ADR 或当前事实源，不得静默改写历史证据。
