---
schema: studio-home/v2
project: cclink-studio
repo: AwsomeName/cclink-studio
kind: app
updated: 2026-12-24
reviewed: 2026-12-23
phase: 开发
dev: 0.3.35
---

# CCLink Studio

CCLink Studio 是一款以 AI 为核心、本地优先的桌面工作台。桌面端核心功能已基本具备，初步支持集中管理项目和分布式开发。下一阶段，我们会在日常研发、宣发和经营中持续使用 Studio，用实际交付检验它。长期目标是把产品研发、生产、宣发和企业经营管理整合到一个平台，让一个人也能高效运转一家科技公司。

## 项目概览

- 所属产品：CCLink Studio
- 目标用户：兼顾产品研发、市场推广和公司经营的开发者与创业者
- 当前重点：用 AIR 眼镜的镜腿改造和 PCB 实板调试检验 AI 辅助研发。先用 Studio 制作自己的演示视频、试验自动投稿，为 AIR 上市积累经验。逐步启用「我的公司」，从核对项目成本开始。本轮先解决两台 Mac 接续工作时的消息送达、断线恢复和项目隔离问题。
- 统计范围：仅统计登记的工作项。「待验收」表示已有实现，仍需实测。当前通过验证的都是工程检查，数量不代表产品完成度。
- 精选：HOST SEND RECOVER STEP CAD VIDEO PUB ACCOUNTS
- 版本说明：截至 2026-12-24，v0.3.35 已发布，包含消息即时回显、按主机查看状态、会话置顶和新版规划时间轴。
- 排期说明：当前先验证双机接续。AIR 研发、Studio 宣发和公司经营可并行推进。桌面端稳定后再推进多端协作，交付日期待定。

## 研发进度

| ID | 工作项 | 类别 | 优先级 | 状态 | 下一步 | 依据 |
| --- | --- | --- | --- | --- | --- | --- |
| SEND | 远程消息即时回显与失败恢复 | 问题 | P0 | 待验收 | 在 CCLink 和 CodexHost 分别发送图文。输入框立即清空，列表显示发送中，回执到达后只留一条。失败时保留原稿和后续输入。 | [发送回归](src/renderer/src/components/agent-panel/project-conversation-providers.test.tsx) |
| STATUS | 底栏按主机查看连接与额度 | 工作 | P0 | 待验收 | 让一台主机离线，另一台保持在线。核对本机与远端额度分别刷新，额度查询失败时不误报断联。 | [主机状态](docs/features/codexhost-integration.md) |
| RECOVER | 断线后恢复会话、输出和项目首页 | 问题 | P0 | 待验收 | 实测断网、休眠和重启。对照远端区分运行中、已完成和已中断。送达不明时暂停队列，核对原会话，禁止自动补发。 | [恢复与送达核验](docs/design/codexhost-delivery-2026-12-22/README.md) |
| HOST | 两台 Mac 接续远程会话 | 工作 | P0 | 待验收 | 验证主机在线但会话被占用时能看到原因和处理入口，草稿仍在。释放写入权后两端交替发送，每条只执行一次。 | [双机验证](docs/design/codexhost-continue-2026-12-17/README.md) |
| ISOLATE | 多项目并行时保持工作现场 | 工作 | P1 | 待验收 | 同时运行两个远程项目并切回本地，核对消息、草稿、审批和通知分别归属原项目，后台回复不抢焦点。 | [隔离验收](docs/reviews/workspace-switch-2026-12-21/acceptance.md) |
| S01 | 超大会话保存与恢复 | 问题 | P0 | 待核实 | 先保全原机记录，再从副本读回，逐项比对最后一轮消息和工具结果。 | [保全计划](docs/product-stability-v0.3.27.md) |
| STEP | AIR 镜腿修改与实物试装 | 工作 | P2 | 待验收 | 在 STEP 副本上调整喇叭槽和走线，保存新版本。用实物检查余厚、合盖和开合时软线是否受拉。 | [试装范围](docs/features/step-product-design.md) |
| CAD | AIR 电路设计与实板调试 | 工作 | P2 | 待验收 | 在 KiCad 工程定位一个待调试器件，对照原理图和板图实测，记录板卡版本、测量结果和修改后的复测结论。 | [电路板编辑](docs/features/kicad-board-editor.md) |
| VIDEO | 制作 Studio 产品演示片 | 工作 | P1 | 进行中 | 选一段实际画板录屏，检查剪辑是否保留指令、板图变化和人工复核。导出 MP4 后完整播放并重开工程。 | [视频创作与验收范围](docs/design/video-editing-2026-12-22/README.md) |
| SUBMIT | Studio 视频自动投稿 | 工作 | P1 | 已计划 | 先确定试投平台、账号和成片版本。提交须单独授权，结果不明时只核对平台记录。 | — |
| PUB | 文章发布进度与平台结果 | 工作 | P1 | 进行中 | 先用真实草稿检查准备、账号与原稿、图文、平台字段、保存及中断恢复。指定账号和文章获授权后，再核对提交次数与公开页。 | [发布边界](docs/features/work-modes-development-plan.md) |
| COMPANY | 从公司项目追溯业务资料 | 工作 | P1 | 待验收 | 从「我的公司」打开 AIR 项目，关联已有资料和账目，重启后从汇总返回原记录。 | [公司空间](docs/features/company-workspace-development-plan.md) |
| ACCOUNTS | 核对 AIR 月度研发支出 | 工作 | P1 | 待验收 | 导入一个月的脱敏流水与凭证，人工确认后与手工账比对，再核对代账导出包。 | [账目验收](docs/testing/company-accounts-v1-acceptance.md) |
| SYNC | 在第二台 Mac 取回同步项目 | 工作 | P1 | 待验收 | 用受控私有仓库核对首次上传范围、第二台下载结果和同一文件冲突处理，确认凭证未同步。 | [项目同步验收](docs/testing/project-sync.md) |
| LINK | 配对设备上的远程文件、对话与终端 | 工作 | P1 | 待验收 | 在实际在线设备上核对读写、会话回放和 PTY 续接。 | [能力边界](AGENTS.md) |
| REMOTE | 远程缺失首页时起草并回读 | 工作 | P2 | 待验收 | 连接真实配对设备，确认只新建一次且内容一致。 | [接入记录](docs/design/remote-project-home-2026-12-21/README.md) |
| HUB | 对照项目首页与项目管理详情 | 工作 | P1 | 待验收 | 同步后从两个入口查看同一份规划，打开定时任务草稿问题，核对失败记录、复测和原文。 | [操作说明](docs/features/workspace-memory.md) |
| WORK | 从工作台恢复上次工作 | 工作 | P1 | 待验收 | 从本地目录重开文档、浏览器和终端，核对归属与恢复入口。 | [工作空间](docs/features/workspace-system.md) |
| PIN | 按项目置顶常用会话 | 工作 | P1 | 待验收 | 分别在本机、CCLink 和 CodexHost 置顶会话。运行时只显示一次，切换项目互不影响，归档后撤销能恢复位置。 | [置顶规则](docs/features/unified-left-navigation.md) |
| SLOT | 远程会话中途切换算力位 | 工作 | P1 | 待核实 | 对照本机交接流程，核实远端支持范围，评估一轮结束后保留原上下文切换算力位。 | [会话交接](docs/design/session-handoff-2026-12-18/README.md) |
| WEBTAB | 远程 Agent 操作本机网页 | 工作 | P1 | 进行中 | 先验证真实双机通信。仅在新建 CodexHost 会话中按轮授权指定标签，核对读写范围、结果回传和断线撤权。 | [接入方案](docs/design/remote-web-tab-2026-12-22/README.md) |
| S09 | 远程多选题静置丢选 | 问题 | P1 | 待核实 | 在两条远程通道分别勾选多项，静置五分钟，检查第二项是否保留并核对实际提交内容。 | [排查记录](docs/ops/product-stability-v0.3.27.md) |
| S04 | 本机 Codex 命令审批 | 工作 | P1 | 待验收 | 在真实 CLI 新建对话并重启续聊，核对允许和拒绝。 | [审批记录](docs/design/codex-command-approval-2026-12-20/README.md) |
| PASTE | 从 Finder 粘贴本机文件 | 工作 | P1 | 待验收 | 在对话中确认文件只随本条消息发送，在文件树中粘贴同名文件，核对副本和原件。 | [粘贴验收](docs/design/finder-paste-2026-12-23/README.md) |
| S02 | Agent 打开 Markdown 正文 | 工作 | P1 | 待验收 | 在正式包切换正文和源码，重启后读回。 | [正文规则](docs/design/markdown-default-body-2026-12-20/README.md) |
| S03 | 恢复草稿时提示外部冲突 | 问题 | P1 | 待验收 | 使用含修复的正式包复验，核对原稿与图片。 | [稳定性矩阵](docs/testing/markdown-stability-matrix.md) |
| S05 | 同站登录与多账号隔离 | 工作 | P1 | 待验收 | 在获准站点重启 Studio，让 Agent 新开同站子域和跨站页面，确认首次请求使用目标账号，两个账号互不串用。 | [登录约定](docs/decisions/0077-agent-site-login.md) |
| S06 | Google 登录与退出 | 工作 | P1 | 待核实 | 由本人在独立认证窗口登录，重启再退出。 | [认证范围](docs/testing/browser-on-demand-stage-6.md) |
| S07 | 网页暂停与人工交还 | 工作 | P1 | 待验收 | 重走暂停、手动修改、恢复、终止，核对只提交一次。 | [交还步骤](docs/features/browser-on-demand-automation-plan.md) |
| S08 | 连续关闭与恢复网页 | 工作 | P1 | 待验收 | 跨项目连关指定网页，核对其他页输入和归属。 | [弹窗规则](docs/features/browser-popup-tabs-development-plan.md) |
| S10 | 关闭项目后停止后台工作 | 工作 | P1 | 待验收 | 跨过一次真实触发时间，核对停止前后的执行次数。 | [清理规则](docs/design/background-work-cleanup-2026-12-20/README.md) |
| S11 | 新建定时任务切页丢草稿 | 问题 | P1 | 待验收 | 在含修复的正式包中填写任务名称，切换标签和项目再返回，核对未提交内容。 | [复验记录](docs/ops/product-stability-v0.3.27.md) |
| S12 | 应用内升级与现场恢复 | 工作 | P1 | 待验收 | 完成两次正式升级，重开后逐项核对现场。 | [升级记录](docs/ops/desktop-update-acceptance.md) |
| BOT | 交办迁移时保留执行现场 | 技术债 | P1 | 进行中 | 交办一次只读板图检查。缺资料时补齐后继续，归档再恢复，对照原文、执行状态和报告版本。 | [交办工程](docs/decisions/0056-affairs-as-markdown-engineering.md) |
| MODE | 短工作与长期任务接续 | 工作 | P2 | 待验收 | 保存后重开工作文件，核对执行者、等待原因和成果链接。 | [开发记录](docs/features/work-modes-development-plan.md) |
| APP | 普通项目启停项目应用 | 工作 | P2 | 待验收 | 核对来源、版本和授权，停用后恢复普通首页。 | [接入记录](docs/design/project-app-2026-12-19/implementation.md) |
| REC | 30 倍速连续录屏半小时 | 工作 | P2 | 待验收 | 中途切换项目，核对成片约一分钟且保存到起始项目。 | [录屏记录](docs/design/studio-recording-2026-12-17/README.md) |
| USB | Android 真机连接 | 工作 | P2 | 待验收 | 核对 USB 与 Wi-Fi 自有设备的连接、中断和恢复。 | [真机边界](docs/features/agent-device.md) |
| DATA | 本地数据源只读查询 | 工作 | P2 | 待验收 | 用授权测试库核对查询结果、写入拒绝和凭证隔离。 | [数据源](docs/features/data-sources.md) |
| SHOP | 淘宝和闲鱼回复辅助 | 工作 | P3 | 待核实 | 先确认是否采用提案。仅用脱敏咨询核对草稿、修改和人工确认入口。 | [交互提案](docs/design/business-channels-2026-12-17/README.md) |
| HOME | 本地首页改期与重排 | 工程 | P2 | 已验证 | — | [本地实测](docs/design/workspace-home-2026-12-17/README.md) |
| LOCATE | 跨项目定位录屏目录 | 工程 | P2 | 已验证 | — | [侧栏回归](docs/design/studio-recording-2026-12-17/README.md) |
| REL | v0.3.27 正式发布流程 | 工程 | P2 | 已验证 | — | [发布记录](docs/ops/product-stability-v0.3.27.md) |

## 功能清单

| 功能 | 用户要做的事 | 验收方式 | 关联 |
| --- | --- | --- | --- |
| 结构设计 | 打开 STEP 装配，选中镜腿，让 AI 在副本上修改并保存零件版本 | 对照原件和修改件，用真实喇叭、盖板和软线试装 | STEP |
| 电路开发 | 用 KiCad 编辑原理图和 PCB，查看 Agent 摆件、布线和铺铜 | 按位号找到器件，对照对应版本的实板测量结果 | CAD |
| 视频创作 | 录制工作台、编辑分镜、发起渲染。完整演示片仍需实测 | 核对画面与原始操作，播放导出的成片，重开后能继续编辑 | REC LOCATE VIDEO |
| 文章发布 | 在发布任务中查看执行步骤、等待原因和草稿 | 先核对草稿与恢复过程。获授权后另验平台账号、正文、图片和公开结果 | PUB S05 S07 |
| 我的公司 | 按业务项目组织资料、关联账目并查看原始记录 | 从 AIR 项目汇总追溯一笔支出和对应凭证 | COMPANY ACCOUNTS |
| 项目管理 | 在项目内维护首页，在项目管理中集中查看各项目的汇报 | 对照同一份原文的阶段、待办及测试记录。远端缺首页时确认创建后回读 | HOME HUB REMOTE |
| 项目同步 | 选择要同步的本地项目，在另一台电脑下载打开 | 核对上传范围、文件版本和冲突处理，保留本机私有配置 | SYNC |
| 工作空间 | 从「我的空间」进入日常工作，切换项目后继续编辑文档、浏览网页或使用终端 | 重开项目后核对标签与会话归属，停用项目应用后恢复普通首页 | WORK APP ISOLATE |
| Agent 与会话 | 在本机发起任务、审批命令、继续长对话。开发版可置顶常用会话 | 重启后核对最后一轮及工具结果，确认拒绝的命令未执行 | S01 S04 PIN |
| 本地文件与文档 | 编辑 Markdown，恢复草稿。开发版可从 Finder 粘贴附件或复制文件 | 外部修改时保留两份内容，消息附件不自动带入下一轮 | S02 S03 PASTE |
| CodexHost 远程项目 | 连接自己的主机，浏览、下载文件并继续远端对话。文件面板只读，无远程终端 | 断线后找回原会话，换机时确认写入权，每条消息只执行一次 | HOST STATUS RECOVER SEND S09 |
| CCLink 托管远程 | 登录并连接配对设备，操作授权目录、会话和远程终端 | 用在线设备核对文件读写、会话回放和终端续接 | LINK SEND RECOVER |
| 内嵌浏览器 | 复用已选账号，在 Agent 操作中暂停、接管和交还 | 重启后核对登录身份，切换账号和关闭网页时不影响其他项目 | S05 S06 S07 S08 |
| Bot 与交办 | 指定执行者，查看短工作或长期任务的等待原因与成果 | 补齐资料后继续原任务，重启后找回同一份报告 | BOT MODE |
| 后台计划 | 管理定时任务和项目后台工作 | 切页保留草稿，明确停止后不再触发 | S10 S11 |
| 本地设备与数据 | 连接自有 Android 真机，查询已配置的数据源 | 分别检查 USB 和 Wi-Fi 重连，数据源拒绝写入 | USB DATA |
| 桌面更新 | 在应用内升级后继续工作 | 连续两次正式升级后核对项目、标签和会话 | S12 REL |
| 计划中 · 视频投稿 | 在 Studio 核对成片、平台和账号，再授权自动投稿 | 从目标账号找回同版作品，区分已提交、审核中和已公开 | SUBMIT |
| 探索中 · 远程操作 | 远程 Agent 操作本机网页仅做过同机实验，远程切换算力位仍待核实 | 分别验证单轮授权与撤权、切换算力后的上下文保留 | WEBTAB SLOT |
| 提案 · 店铺回复 | 评估淘宝和闲鱼咨询回复辅助 | 仅验证人工审核和修改流程 | SHOP |

## 研发动态

### 进展

| 日期 | 进展 | 依据 |
| --- | --- | --- |
| 2026-12-23 | 开发版发送远程消息后可立即看到发送状态，失败时保留原稿。双机送达次数待核对。 | [发送逻辑](src/renderer/src/features/agent-conversations/conversation-submission.ts) |
| 2026-12-23 | 开发版底栏按主机显示连接状态，本机与远端额度分开查看和刷新。 | [主机状态](docs/features/codexhost-integration.md) |
| 2026-12-23 | 开发版可在各项目独立置顶常用会话，运行中的置顶会话只显示一次。 | [会话侧栏](docs/features/unified-left-navigation.md) |
| 2026-12-23 | 开发版首页并排列出各阶段工作，可展开全部内容，也可选中阶段查看验收方式。 | [首页操作](docs/features/workspace-memory.md) |
| 2026-12-23 | 开发版从 Finder 粘贴文件时，对话按消息引用，文件树在目标目录创建副本。 | [文件粘贴](scripts/finder-paste-smoke.mjs) |
| 2026-12-23 | 开发版从组件管理安装、核验和维护 CodexHost，跨设备接续仍需验证原会话写入权 | [组件管理](docs/design/codexhost-component-2026-12-22/README.md) |
| 2026-12-22 | 视频创作工作区整合了录屏剪辑与预览。用真实操作录屏制作宣发成片仍待验收。 | [剪辑检查](scripts/video-agent-cut-smoke.mjs) |
| 2026-12-22 | 已修复部分请求超时仍显示在线、重连后旧会话覆盖新内容的问题，真实跨机恢复待验 | [重连记录](docs/design/codexhost-delivery-2026-12-22/README.md) |
| 2026-12-22 | 远程 Agent 操作本机网页已完成本机双进程验证，正式应用尚未接入 | [验证范围](docs/design/remote-web-tab-2026-12-22/README.md) |
| 2026-12-21 | 项目首页和项目管理详情可以查看同一份汇报，按风险筛选工作并追溯测试记录。 | [复验脚本](scripts/studio-home-v2-smoke.mjs) |
| 2026-12-21 | 项目会话侧栏统一了本机、CCLink 和 CodexHost 的操作入口 | [会话说明](docs/features/conversation-import.md) |
| 2026-12-21 | 远程项目缺少首页时，可起草、确认创建并回读原文 | [接入说明](docs/design/remote-project-home-2026-12-21/README.md) |
| 2026-12-21 | 项目管理链接跨项目跳转修复，统一浏览器与侧栏会话逻辑 | [项目管理](docs/design/project-management-2026-12-16/README.md) |
| 2026-12-20 | 首轮稳定化排查复现定时任务草稿和文档冲突提示问题，修复待正式包复验 | [排查记录](docs/ops/product-stability-v0.3.27.md) |
| 2026-12-20 | 录屏结束后可在侧栏定位原项目的录屏目录 | [回归记录](docs/design/studio-recording-2026-12-17/README.md) |

### 发布

| 日期 | 渠道 | 版本 | 事件 | 依据 |
| --- | --- | --- | --- | --- |
| 2026-12-20 | GitHub Release | 0.3.24 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.24) |
| 2026-12-20 | GitHub Release | 0.3.25 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.25) |
| 2026-12-20 | GitHub Release | 0.3.26 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.26) |
| 2026-12-20 | GitHub Release | 0.3.27 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.27) |
| 2026-12-21 | GitHub Release | 0.3.28 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.28) |
| 2026-12-21 | GitHub Release | 0.3.29 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.29) |
| 2026-12-22 | GitHub Release | 0.3.31 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.31) |
| 2026-12-23 | GitHub Release | 0.3.32 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.32) |
| 2026-12-23 | GitHub Release | 0.3.33 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.33) |
| 2026-12-23 | GitHub Release | 0.3.34 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.34) |
| 2026-12-24 | GitHub Release | 0.3.35 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.35) |

## 技术架构

- 桌面工作台由 Electron 43、React 19 和 TypeScript 5 构建。本地工作免登录，工作空间统一管理项目、标签和会话归属。
- 文件、终端和浏览器由主进程管理。渲染端通过受限的 preload 接口访问，项目切换时沿用同一套恢复机制。
- 默认使用本机 Codex。内置 Claude 使用 Studio 配置的 API Key，本机 Claude 使用自己的登录。
- 项目首页和项目管理共用一份 Markdown 汇报格式。项目内维护原文，项目管理只读展示已同步的副本。
- 视频工程保存素材和剪辑版本。文章发布由网页事务记录真实执行进度，界面根据执行和核验结果展示状态。
- CCLink 和 CodexHost 独立接入，远程服务中断时本地项目仍可使用。

### 依赖

| 服务 | 关系 | 边界 | 依据 |
| --- | --- | --- | --- |
| CCLink 业务云 | 可选上游 | 登录续期、配对、设备和远程权益 | [产品边界](docs/architecture.md) |
| CCLink Agent | 可选远端 | 远程文件、会话与终端，设备版本单独核对 | [项目说明](README.md) |
| CodexHost | 可选远端 | 远程线程归主机，Studio 展示会话和审批 | [远程契约](docs/decisions/0045-codexhost-remote-workspace.md) |

## 质量与风险

### 测试

| 日期 | ID | 结果 | 范围与结论 | 依据 |
| --- | --- | --- | --- | --- |
| 2026-10-09 | ACCOUNTS | 部分通过 | 桌面样本验证了导入、去重、确认和导出。真实月份金额与代账交付待核对。 | [账目样本](docs/testing/company-accounts-v1-acceptance.md) |
| 2026-11-16 | COMPANY | 部分通过 | 隔离应用已验证固定入口和旧资料接回，仍需用实际公司项目核对资料及账目。 | [公司入口](docs/testing/personal-company-spaces.md) |
| 2026-11-25 | SYNC | 部分通过 | 两个隔离应用通过本地 Git 同步。真实私有仓库和第二台 Mac 待验。 | [同步验证](docs/testing/project-sync.md) |
| 2026-12-18 | HOME | 通过 | 隔离 Electron 本地项目。改期后五列重排，原文保存与外部替换均能刷新。 | [实测截图](docs/design/workspace-home-2026-12-17/studio-electron.png) |
| 2026-12-20 | REL | 通过 | 版本提交的签名、公证、安装包朗读和发布门禁通过，仅覆盖发布流程。 | [工作流](https://github.com/AwsomeName/cclink-studio/actions/runs/50620810960) |
| 2026-12-20 | LOCATE | 通过 | 隔离 Electron 跨项目停止录制，点击定位后在原项目侧栏选中成片。 | [回归记录](docs/design/studio-recording-2026-12-17/README.md) |
| 2026-12-20 | S01 | 部分通过 | 160 MiB 合成样本已验证，原机最后一轮仍待保全。 | [压测记录](docs/testing/oversized-conversation-message.md) |
| 2026-12-20 | S03 | 部分通过 | 恢复首屏漏报已复现并在开发版修复，正式包待验。 | [专项矩阵](docs/testing/markdown-stability-matrix.md) |
| 2026-12-20 | S09 | 部分通过 | 三组隔离测试均未复现，两个远程通道真机测试均为零次。 | [取证边界](docs/ops/product-stability-v0.3.27.md) |
| 2026-12-20 | S11 | 未通过 | 正式基线切换标签或项目后，未提交的名称变空。 | [基线复现](docs/ops/product-stability-v0.3.27.md) |
| 2026-12-20 | S11 | 部分通过 | 开发版两条路径已修复，正式包复验未完成。 | [修复后复测](docs/ops/product-stability-v0.3.27.md) |
| 2026-12-20 | S12 | 部分通过 | 模拟缓存、终端和安装保护已测，正式升级仍为 0/2。 | [升级验收](docs/ops/desktop-update-acceptance.md) |
| 2026-12-21 | REMOTE | 部分通过 | 回环 CodexHost 已测，CCLink 使用模拟设备，配对设备待验。 | [远端记录](docs/design/remote-project-home-2026-12-21/README.md) |
| 2026-12-21 | HUB | 部分通过 | 在隔离的 Electron 中对照项目原文与 Hub 工作副本，八个页签和统计一致，旧项目可读。线上同步后待真人验收。 | [复验步骤](scripts/studio-home-v2-smoke.mjs) |
| 2026-12-22 | RECOVER | 部分通过 | 本机隔离实例已验证断线恢复及输出续接。两台实体 Mac 的休眠、重启与回执丢失仍待验收。 | [恢复场景](docs/design/codexhost-delivery-2026-12-22/README.md) |
| 2026-12-22 | WEBTAB | 部分通过 | 本机双进程验证了网页读取、点击、结果回传和断线撤权，尚未验证实际跨机调用。 | [验证记录](docs/design/remote-web-tab-2026-12-22/README.md) |
| 2026-12-23 | SEND | 部分通过 | 开发版已通过发送回显和草稿恢复回归，仍需在真实双机上对照远端记录检查送达次数。 | [控制器回归](src/renderer/src/features/codexhost-workspace/codexhost-controller.test.tsx) |
| 2026-12-23 | HUB | 部分通过 | 隔离 Electron 已核对新版首页和旧样例。两个入口的八栏内容与统计一致，本地改期后可重排，项目管理只读。真实同步仍待核对。 | [双入口验证](scripts/studio-home-v2-smoke.mjs) |

## 未来规划

### 待排期 · 双机接续 · 当前

- 分辨主机连接状态
- 断线后找回原任务
- 换机续聊不重复执行

**验收** 在两台 Mac 间接续同一项工作。发送图文后断网、休眠或重启，恢复后对照两端的消息与结果。送达不明时先核对再继续，草稿和审批留在原项目。

[断线与回执](docs/design/codexhost-delivery-2026-12-22/README.md) · [换机接续](docs/design/codexhost-continue-2026-12-17/README.md)

### 待排期 · AIR 研发

- 修改镜腿并试装
- 核对原理图和板图
- 调试实板并复测

**验收** 保留原件，用 AI 修改镜腿并保存新版本，实装检查合盖和开合。选一个 PCB 调试问题，按位号找到器件，记录修改前后的实测结果和对应板卡版本。

[镜腿试装](docs/features/step-product-design.md) · [电路板编辑](docs/features/kicad-board-editor.md)

### 待排期 · Studio 宣发

- 制作产品演示片
- 试验自动投稿
- 复盘传播效果

**验收** 用 Studio 的真实操作录屏制作一条演示片。核对成片和目标账号，获授权后试投，在平台查到对应作品和发布状态，记录传播效果及可用于 AIR 上市的做法。

[视频制作](docs/features/work-modes-development-plan.md) · [剪辑验收目标](docs/design/video-editing-2026-12-22/README.md)

### 待排期 · 公司经营

- 关联业务资料
- 核对项目成本
- 跟踪市场推广效果

**验收** 从「我的公司」打开 AIR 项目，对照一个月的流水与凭证核实研发支出。结合推广记录和搜索表现，说明下一次投入的依据，并能查回原始资料。

[公司空间](docs/features/company-workspace-product-design.md) · [账目核对](docs/testing/company-accounts-v1-acceptance.md)

### 待排期 · 多端协作

- 统一账号与会话
- 在 iPad 接续工作
- 接入 App 测试台

**验收** 桌面端稳定后，用同一账号在移动端找到桌面会话，在 iPad 继续操作。通过测试台检查目标 App，回到桌面能核对同一任务的结果。

## 知识与决策

### 决策

- 近期用真实项目决定基础能力的投入。跨设备研发重点看远程项目管理、算力调度、记忆和 Hooks，模型优先看推理能力。
- 12 月 23 日先处理远程发送、主机状态和断线接续。用现有能力推进 AIR 试装、调试和 Studio 宣发，记录实际卡住的步骤。
- 日常使用优先防止丢稿、重复执行和串项目。跨机送达不明时先查原会话，文档出现冲突时先保留原稿，超大会话先保全再复验。
- 公司空间先核对项目资料和实际成本，逐步纳入财务管理、市场宣发、SEO、GEO 和经营决策。
- 桌面端稳定后再推进统一账号、移动端会话互通、iPad 版本和 App 产品测试台。机器人和芯片设计暂缓。
- [单一桌面应用](docs/decisions/0009-single-studio-remote-service-boundary.md) · 本地工作与可选远程服务共用一个应用。
- [远程会话归属](docs/decisions/0045-codexhost-remote-workspace.md) · CodexHost 持有线程和运行状态。
- [交办工程](docs/decisions/0056-affairs-as-markdown-engineering.md) · 交办归入项目，以 Markdown 组织工程。
- [站点登录](docs/decisions/0077-agent-site-login.md) · 已挂载账号的选择优先于普通页面的默认账号。

### 常用资料

- [镜腿设计与试装](docs/features/step-product-design.md)
- [电路板开发](docs/features/kicad-board-editor.md)
- [视频制作与文章发布](docs/features/work-modes-development-plan.md)
- [公司账目核对](docs/testing/company-accounts-v1-acceptance.md)
- [双机远程协作](docs/features/codexhost-integration.md)
- [统一首页格式与汇报](docs/features/workspace-memory.md)
- [稳定化验收清单](docs/ops/product-stability-v0.3.27.md)
- [项目说明](README.md)
- [功能清单](docs/README.md)
- [架构说明](docs/architecture.md)
- [开发指南](docs/development.md)
- [项目备忘](docs/project-memo.md)
- [核心产品与架构评估](docs/reviews/core-product-architecture-2026-12-16.md)

### 项目约定

- 交互改版先看可操作的原型，确认后再开发。
- 验收时用真实项目走完一件事，单独记录自动测试结果。
- 本地工作台免登录，远程服务故障时仍能继续本地工作。

[查看完整约定](AGENTS.md)

### 快捷入口

- 启动开发版 · `pnpm dev`
- [项目仓库](https://github.com/AwsomeName/cclink-studio)
