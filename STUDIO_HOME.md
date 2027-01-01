---
schema: studio-home/v2
project: cclink-studio
repo: AwsomeName/cclink-studio
kind: app
updated: 2026-12-28
reviewed: 2026-12-28
phase: 开发
dev: 0.3.49
---

# CCLink Studio

CCLink Studio 是一款以 AI 为核心、本地优先的桌面工作台。桌面端核心功能已基本具备，初步支持集中管理项目和分布式开发。本文档只记录 Studio 软件产品自身的研发规划、能力进度与验收标准；使用 Studio 开展的具体业务项目（如硬件产品研发、市场宣发活动、公司日常经营）归各自项目与空间维护。

## 项目概览

- 所属产品：CCLink Studio
- 目标用户：兼顾产品研发、内容生产与多项目管理工作的开发者和创业者
- 当前重点：后续研发聚焦四条主线：一是 App 开发产品台优化；二是 CCLink 能力补全；三是自动化前后端托管（梳理并打磨产品入口与体验，项目内 HTML 网页依托原生 Tab 在能力入口统一管理，后端托管聚焦 Cloudflare 与 Google 平台）；四是持续打磨近期落地的宣发、视频等已有能力。同时收口双机接续与工作台稳定性待验收项。
- 统计范围：仅统计 Studio 本身登记的工作项。「待验收」表示已有实现，仍需实测。当前通过验证的都是工程检查，数量不代表产品完成度。
- 精选：APPDEV LINK HOSTING PROMO VIDEO PUB HOST SEND
- 版本说明：截至 2026-12-28，GitHub 公开稳定版已发布至 v0.3.49（含宣发四环节与远程多素材投稿、视频创作 V2 工作台、主机页 SSH 终端与远程桌面、算力位排序、CodexHost 会话分支、个人记忆独立仓等）。
- 排期说明：围绕 App 开发产品台优化、CCLink 能力补全、自动化前后端托管入口打磨与宣发/视频能力收口分步推进，交付日期待定。

## 研发进度

| ID       | 工作项                              | 类别   | 优先级 | 状态   | 下一步                                                                                                                                              | 依据                                                                                        |
| -------- | ----------------------------------- | ------ | ------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| APPDEV   | App 开发产品台优化                  | 工作   | P1     | 进行中 | 对照 v2 基线推进真实项目功能树接入、设计确认、用例编写、分批派工与真机验收闭环，复用工作空间与右侧 Agent 绑定。                                     | [产品台基线](docs/design/app-development-2026-12-24/README.md)                              |
| HOSTING  | 自动化前后端托管入口与体验打磨      | 工作   | P1     | 已计划 | 梳理能力入口并打磨产品体验：项目内 HTML 网页直接借助原生 Tab 在能力入口统一管理；后端托管聚焦 Cloudflare 与 Google 平台，完善配置、部署与核验入口。 | [云服务与托管](docs/features/cloud-services.md)                                             |
| PROMO    | 宣发四环节与多素材投稿打磨          | 工作   | P1     | 进行中 | 收口本地与远程项目的素材库、选题、写稿与投稿链路，核对多素材快照版本、平台字段与提交回执。                                                          | [宣发方案](docs/design/editorial-promotion-2026-12-20/README.md)                            |
| SEND     | 远程消息即时回显与失败恢复          | 问题   | P0     | 待验收 | 在 CCLink 和 CodexHost 分别发送图文。输入框立即清空，列表显示发送中，回执到达后只留一条。失败时保留原稿和后续输入。                                 | [发送回归](src/renderer/src/components/agent-panel/project-conversation-providers.test.tsx) |
| STATUS   | 底栏按主机查看连接与额度            | 工作   | P0     | 待验收 | 让一台主机离线，另一台保持在线。核对本机与远端额度分别刷新，额度查询失败时不误报断联。                                                              | [主机状态](docs/features/codexhost-integration.md)                                          |
| RECOVER  | 断线后恢复会话、输出和项目首页      | 问题   | P0     | 待验收 | 实测断网、休眠和重启。对照远端区分运行中、已完成和已中断。送达不明时暂停队列，核对原会话，禁止自动补发。                                            | [恢复与送达核验](docs/design/codexhost-delivery-2026-12-22/README.md)                       |
| HOST     | 两台 Mac 接续远程会话               | 工作   | P0     | 待验收 | 验证主机在线但会话被占用时能看到原因和处理入口，草稿仍在。释放写入权后两端交替发送，每条只执行一次。                                                | [双机验证](docs/design/codexhost-continue-2026-12-17/README.md)                             |
| ISOLATE  | 多项目并行时保持工作现场            | 工作   | P1     | 待验收 | 同时运行两个远程项目并切回本地，核对消息、草稿、审批和通知分别归属原项目，后台回复不抢焦点。                                                        | [隔离验收](docs/reviews/workspace-switch-2026-12-21/acceptance.md)                          |
| S01      | 超大会话保存与恢复                  | 问题   | P0     | 待核实 | 先保全原机记录，再从副本读回，逐项比对最后一轮消息和工具结果。                                                                                      | [保全计划](docs/product-stability-v0.3.27.md)                                               |
| STEP     | 3D 零件与 STEP 编辑能力             | 工作   | P2     | 待验收 | 在测试 STEP 模型副本上验证 AI 参数修改、新版本保存与前后视图对照，确保原件不被覆盖。                                                                | [零件设计能力](docs/features/step-product-design.md)                                        |
| CAD      | KiCad 原理图与电路板编辑能力        | 工作   | P2     | 待验收 | 在测试 KiCad 工程中验证器件定位、原理图与板图联动编辑保护及检查报告回跳。                                                                           | [电路板编辑](docs/features/kicad-board-editor.md)                                           |
| VIDEO    | 视频创作 V2 工作台与专属 Agent 打磨 | 工作   | P1     | 进行中 | 打磨视频创作 V2 独立剪辑台与右侧专属 Agent 绑定体验；用录屏样例验证剪辑、导出 MP4 与重开工程恢复。                                                  | [视频工作台 V2](docs/design/video-workbench-redesign-2026-12-26-v2/reference.md)            |
| PUB      | 文章发布进度与平台结果              | 工作   | P1     | 进行中 | 先用真实草稿检查准备、账号与原稿、图文、平台字段、保存及中断恢复。指定账号和文章获授权后，再核对提交次数与公开页。                                  | [发布边界](docs/features/work-modes-development-plan.md)                                    |
| COMPANY  | 「我的公司」固定空间与资料关联      | 工作   | P1     | 待验收 | 在「我的公司」中创建/打开测试业务项目，关联资料和账目，重启后核对汇总回跳与数据隔离。                                                               | [公司空间](docs/features/company-workspace-development-plan.md)                             |
| ACCOUNTS | 公司账目导入、核对与导出能力        | 工作   | P1     | 待验收 | 用脱敏流水与凭证样本验证导入、去重、人工确认与代账导出包生成。                                                                                      | [账目验收](docs/testing/company-accounts-v1-acceptance.md)                                  |
| SYNC     | 在第二台 Mac 取回同步项目           | 工作   | P1     | 待验收 | 用受控私有仓库核对首次上传范围、第二台下载结果和同一文件冲突处理，确认凭证未同步。                                                                  | [项目同步验收](docs/testing/project-sync.md)                                                |
| LINK     | CCLink 托管远程能力补全与验收       | 工作   | P1     | 进行中 | 补齐配对设备上的远程读写、会话、终端与多能力体验，并在实际在线设备上完成闭环验收。                                                                  | [能力边界](AGENTS.md)                                                                       |
| REMOTE   | 远程缺失首页时起草并回读            | 工作   | P2     | 待验收 | 连接真实配对设备，确认只新建一次且内容一致。                                                                                                        | [接入记录](docs/design/remote-project-home-2026-12-21/README.md)                            |
| HUB      | 对照项目首页与项目管理详情          | 工作   | P1     | 待验收 | 同步后从两个入口查看同一份规划，打开定时任务草稿问题，核对失败记录、复测和原文。                                                                    | [操作说明](docs/features/workspace-memory.md)                                               |
| WORK     | 从工作台恢复上次工作                | 工作   | P1     | 待验收 | 从本地目录重开文档、浏览器和终端，核对归属与恢复入口。                                                                                              | [工作空间](docs/features/workspace-system.md)                                               |
| PIN      | 按项目置顶常用会话                  | 工作   | P1     | 待验收 | 分别在本机、CCLink 和 CodexHost 置顶会话。运行时只显示一次，切换项目互不影响，归档后撤销能恢复位置。                                                | [置顶规则](docs/features/unified-left-navigation.md)                                        |
| SLOT     | 远程会话中途切换算力位              | 工作   | P1     | 待核实 | 对照本机交接流程，核实远端支持范围，评估一轮结束后保留原上下文切换算力位。                                                                          | [会话交接](docs/design/session-handoff-2026-12-18/README.md)                                |
| WEBTAB   | 远程 Agent 操作本机网页             | 工作   | P1     | 进行中 | 先验证真实双机通信。仅在新建 CodexHost 会话中按轮授权指定标签，核对读写范围、结果回传和断线撤权。                                                   | [接入方案](docs/design/remote-web-tab-2026-12-22/README.md)                                 |
| S09      | 远程多选题静置丢选                  | 问题   | P1     | 待核实 | 在两条远程通道分别勾选多项，静置五分钟，检查第二项是否保留并核对实际提交内容。                                                                      | [排查记录](docs/ops/product-stability-v0.3.27.md)                                           |
| S04      | 本机 Codex 命令审批                 | 工作   | P1     | 待验收 | 在真实 CLI 新建对话并重启续聊，核对允许和拒绝。                                                                                                     | [审批记录](docs/design/codex-command-approval-2026-12-20/README.md)                         |
| PASTE    | 从 Finder 粘贴本机文件              | 工作   | P1     | 待验收 | 在对话中确认文件只随本条消息发送，在文件树中粘贴同名文件，核对副本和原件。                                                                          | [粘贴验收](docs/design/finder-paste-2026-12-23/README.md)                                   |
| S02      | Agent 打开 Markdown 正文            | 工作   | P1     | 待验收 | 在正式包切换正文和源码，重启后读回。                                                                                                                | [正文规则](docs/design/markdown-default-body-2026-12-20/README.md)                          |
| S03      | 恢复草稿时提示外部冲突              | 问题   | P1     | 待验收 | 使用含修复的正式包复验，核对原稿与图片。                                                                                                            | [稳定性矩阵](docs/testing/markdown-stability-matrix.md)                                     |
| S05      | 同站登录与多账号隔离                | 工作   | P1     | 待验收 | 在获准站点重启 Studio，让 Agent 新开同站子域和跨站页面，确认首次请求使用目标账号，两个账号互不串用。                                                | [登录约定](docs/decisions/0077-agent-site-login.md)                                         |
| S06      | Google 登录与退出                   | 工作   | P1     | 待核实 | 由本人在独立认证窗口登录，重启再退出。                                                                                                              | [认证范围](docs/testing/browser-on-demand-stage-6.md)                                       |
| S07      | 网页暂停与人工交还                  | 工作   | P1     | 待验收 | 重走暂停、手动修改、恢复、终止，核对只提交一次。                                                                                                    | [交还步骤](docs/features/browser-on-demand-automation-plan.md)                              |
| S08      | 连续关闭与恢复网页                  | 工作   | P1     | 待验收 | 跨项目连关指定网页，核对其他页输入和归属。                                                                                                          | [弹窗规则](docs/features/browser-popup-tabs-development-plan.md)                            |
| S10      | 关闭项目后停止后台工作              | 工作   | P1     | 待验收 | 跨过一次真实触发时间，核对停止前后的执行次数。                                                                                                      | [清理规则](docs/design/background-work-cleanup-2026-12-20/README.md)                        |
| S11      | 新建定时任务切页丢草稿              | 问题   | P1     | 待验收 | 在含修复的正式包中填写任务名称，切换标签和项目再返回，核对未提交内容。                                                                              | [复验记录](docs/ops/product-stability-v0.3.27.md)                                           |
| S12      | 应用内升级与现场恢复                | 工作   | P1     | 待验收 | 完成两次正式升级，重开后逐项核对现场。                                                                                                              | [升级记录](docs/ops/desktop-update-acceptance.md)                                           |
| BOT      | 交办迁移时保留执行现场              | 技术债 | P1     | 进行中 | 交办一次只读板图检查。缺资料时补齐后继续，归档再恢复，对照原文、执行状态和报告版本。                                                                | [交办工程](docs/decisions/0056-affairs-as-markdown-engineering.md)                          |
| MODE     | 文件能力与定时任务接续                | 工作   | P2     | 待验收 | 切项目并重启，核对文件、专属会话、历史记录和定时任务。                                                                                                      | [开发记录](docs/features/work-modes-development-plan.md)                                    |
| APP      | 普通项目启停项目应用                | 工作   | P2     | 待验收 | 核对来源、版本和授权，停用后恢复普通首页。                                                                                                          | [接入记录](docs/design/project-app-2026-12-19/implementation.md)                            |
| REC      | 30 倍速连续录屏半小时               | 工作   | P2     | 待验收 | 中途切换项目，核对成片约一分钟且保存到起始项目。                                                                                                    | [录屏记录](docs/design/studio-recording-2026-12-17/README.md)                               |
| USB      | Android 真机连接                    | 工作   | P2     | 待验收 | 核对 USB 与 Wi-Fi 自有设备的连接、中断和恢复。                                                                                                      | [真机边界](docs/features/agent-device.md)                                                   |
| DATA     | 本地数据源只读查询                  | 工作   | P2     | 待验收 | 用授权测试库核对查询结果、写入拒绝和凭证隔离。                                                                                                      | [数据源](docs/features/data-sources.md)                                                     |
| SHOP     | 淘宝和闲鱼回复辅助                  | 工作   | P3     | 待核实 | 先确认是否采用提案。仅用脱敏咨询核对草稿、修改和人工确认入口。                                                                                      | [交互提案](docs/design/business-channels-2026-12-17/README.md)                              |
| HOME     | 本地首页改期与重排                  | 工程   | P2     | 已验证 | —                                                                                                                                                   | [本地实测](docs/design/workspace-home-2026-12-17/README.md)                                 |
| LOCATE   | 跨项目定位录屏目录                  | 工程   | P2     | 已验证 | —                                                                                                                                                   | [侧栏回归](docs/design/studio-recording-2026-12-17/README.md)                               |
| REL      | v0.3.27 正式发布流程                | 工程   | P2     | 已验证 | —                                                                                                                                                   | [发布记录](docs/ops/product-stability-v0.3.27.md)                                           |

## 功能清单

| 功能                        | 用户要做的事                                                                                  | 验收方式                                                                       | 关联                         |
| --------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------- |
| App 开发产品台              | 在功能树中组织需求、设计、用例、派工与换包复测，协同右侧 Agent 推进迭代                       | 在真实 App 项目走通从需求定义、设计确认到真机复测与签收的完整闭环              | APPDEV                       |
| 自动化前后端托管            | 在能力入口统一管理项目内 HTML 网页（原生 Tab 打开），并将后端托管到 Cloudflare 或 Google 平台 | 本地项目从入口统一管理并打开 HTML 页面，后端完成配置、测试部署、状态核验与回滚 | HOSTING APP                  |
| 宣发与文章发布              | 管理素材库、选题、写稿、多素材投稿，并在发布任务中查看执行步骤与平台结果                      | 先核对本地/远程项目草稿、素材快照与恢复过程；获授权后再验平台账号与公开结果    | PROMO PUB S05 S07            |
| 结构设计                    | 打开 STEP 装配，在副本上用 AI 修改零件并保存版本                                              | 对照原件与修改副本，核对保存保护与几何视图更新                                 | STEP                         |
| 电路开发                    | 用 KiCad 编辑原理图和 PCB，查看 Agent 辅助检查与修改                                          | 按位号定位器件，核对图纸保存保护与报告回跳                                     | CAD                          |
| 视频创作                    | 在视频创作 V2 剪辑台录制工作台、编辑分镜、联动右侧 Agent 并渲染导出                           | 核对画面、专属 Agent 协作与原始操作，播放导出的成片，重开后能继续编辑          | REC LOCATE VIDEO             |
| 我的公司                    | 在独立固定空间按业务项目组织资料、管理账目并查看原始记录                                      | 从汇总视图追溯一笔样本支出及对应凭证，核对与普通项目的数据隔离                 | COMPANY ACCOUNTS             |
| 项目管理                    | 在项目内维护首页，在项目管理中集中查看各项目的汇报                                            | 对照同一份原文的阶段、待办及测试记录。远端缺首页时确认创建后回读               | HOME HUB REMOTE              |
| 项目同步                    | 选择要同步的本地项目，在另一台电脑下载打开                                                    | 核对上传范围、文件版本和冲突处理，保留本机私有配置                             | SYNC                         |
| 工作空间                    | 从「我的空间」进入日常工作，切换项目后继续编辑文档、浏览网页或使用终端                        | 重开项目后核对标签与会话归属，停用项目应用后恢复普通首页                       | WORK APP ISOLATE             |
| Agent 与会话                | 在本机发起任务、审批命令、继续长对话。开发版可置顶常用会话                                    | 重启后核对最后一轮及工具结果，确认拒绝的命令未执行                             | S01 S04 PIN                  |
| 本地文件与文档              | 编辑 Markdown，恢复草稿。开发版可从 Finder 粘贴附件或复制文件                                 | 外部修改时保留两份内容，消息附件不自动带入下一轮                               | S02 S03 PASTE                |
| CodexHost 远程项目          | 连接自己的主机，浏览、下载文件并继续远端对话。文件面板只读，无远程终端                        | 断线后找回原会话，换机时确认写入权，每条消息只执行一次                         | HOST STATUS RECOVER SEND S09 |
| CCLink 托管远程             | 登录并连接配对设备，操作授权目录、会话和远程终端                                              | 用在线设备核对文件读写、会话回放和终端续接                                     | LINK SEND RECOVER            |
| 内嵌浏览器                  | 复用已选账号，在 Agent 操作中暂停、接管和交还                                                 | 重启后核对登录身份，切换账号和关闭网页时不影响其他项目                         | S05 S06 S07 S08              |
| Bot 与交办                  | 指定执行者，查看交办或定时任务的等待原因与成果                                              | 补齐资料后继续原任务，重启后找回同一份报告                                     | BOT MODE                     |
| 后台计划                    | 管理定时任务和项目后台工作                                                                    | 切页保留草稿，明确停止后不再触发                                               | S10 S11                      |
| 本地设备与数据              | 连接自有 Android 真机，查询已配置的数据源                                                     | 分别检查 USB 和 Wi-Fi 重连，数据源拒绝写入                                     | USB DATA                     |
| 桌面更新                    | 在应用内升级后继续工作                                                                        | 连续两次正式升级后核对项目、标签和会话                                         | S12 REL                      |
| 计划中 · 远端网页与算力切换 | 远程 Agent 操作本机网页仅做过同机实验，远程切换算力位仍待核实                                 | 分别验证单轮授权与撤权、切换算力后的上下文保留                                 | WEBTAB SLOT                  |
| 提案 · 店铺回复             | 评估淘宝和闲鱼咨询回复辅助                                                                    | 仅验证人工审核和修改流程                                                       | SHOP                         |

## 研发动态

### 进展

| 日期       | 进展                                                                                                                                                                       | 依据                                                                                 |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 2026-12-28 | 确认下一阶段四大开发重点：App 开发产品台优化、CCLink 能力补全、自动化前后端托管（HTML 原生 Tab 入口统一管理 + Cloudflare/Google 后端托管体验打磨）以及宣发与视频能力打磨。 | [项目备忘](docs/project-memo.md)                                                     |
| 2026-12-28 | 稳定版已推进至 v0.3.49：新增项目宣发四环节与远程项目多素材投稿、主机页直开 SSH 终端与远程桌面、算力位排序、CodexHost 会话分支及个人记忆独立仓。                            | [能力清单](AGENTS.md)                                                                |
| 2026-12-26 | 完成视频创作 V2 工作台重设计原型，确定保留独立剪辑台并补充右侧固定 Agent 绑定。                                                                                            | [视频工作台 V2](docs/design/video-workbench-redesign-2026-12-26-v2/reference.md)     |
| 2026-12-24 | 完成 App 开发产品台 v2 基线、交互原型与开工交叉评审。                                                                                                                      | [App 产品台 v2](docs/design/app-development-2026-12-24/README.md)                    |
| 2026-12-23 | 开发版发送远程消息后可立即看到发送状态，失败时保留原稿。双机送达次数待核对。                                                                                               | [发送逻辑](src/renderer/src/features/agent-conversations/conversation-submission.ts) |
| 2026-12-23 | 开发版底栏按主机显示连接状态，本机与远端额度分开查看和刷新。                                                                                                               | [主机状态](docs/features/codexhost-integration.md)                                   |
| 2026-12-23 | 开发版可在各项目独立置顶常用会话，运行中的置顶会话只显示一次。                                                                                                             | [会话侧栏](docs/features/unified-left-navigation.md)                                 |
| 2026-12-23 | 开发版首页并排列出各阶段工作，可展开全部内容，也可选中阶段查看验收方式。                                                                                                   | [首页操作](docs/features/workspace-memory.md)                                        |
| 2026-12-23 | 开发版从 Finder 粘贴文件时，对话按消息引用，文件树在目标目录创建副本。                                                                                                     | [文件粘贴](scripts/finder-paste-smoke.mjs)                                           |
| 2026-12-23 | 开发版从组件管理安装、核验和维护 CodexHost，跨设备接续仍需验证原会话写入权                                                                                                 | [组件管理](docs/design/codexhost-component-2026-12-22/README.md)                     |
| 2026-12-22 | 视频创作工作区整合了录屏剪辑与预览。用真实操作录屏制作宣发成片仍待验收。                                                                                                   | [剪辑检查](scripts/video-agent-cut-smoke.mjs)                                        |
| 2026-12-22 | 已修复部分请求超时仍显示在线、重连后旧会话覆盖新内容的问题，真实跨机恢复待验                                                                                               | [重连记录](docs/design/codexhost-delivery-2026-12-22/README.md)                      |
| 2026-12-22 | 远程 Agent 操作本机网页已完成本机双进程验证，正式应用尚未接入                                                                                                              | [验证范围](docs/design/remote-web-tab-2026-12-22/README.md)                          |
| 2026-12-21 | 项目首页和项目管理详情可以查看同一份汇报，按风险筛选工作并追溯测试记录。                                                                                                   | [复验脚本](scripts/studio-home-v2-smoke.mjs)                                         |
| 2026-12-21 | 项目会话侧栏统一了本机、CCLink 和 CodexHost 的操作入口                                                                                                                     | [会话说明](docs/features/conversation-import.md)                                     |
| 2026-12-21 | 远程项目缺少首页时，可起草、确认创建并回读原文                                                                                                                             | [接入说明](docs/design/remote-project-home-2026-12-21/README.md)                     |
| 2026-12-21 | 项目管理链接跨项目跳转修复，统一浏览器与侧栏会话逻辑                                                                                                                       | [项目管理](docs/design/project-management-2026-12-16/README.md)                      |
| 2026-12-20 | 首轮稳定化排查复现定时任务草稿和文档冲突提示问题，修复待正式包复验                                                                                                         | [排查记录](docs/ops/product-stability-v0.3.27.md)                                    |
| 2026-12-20 | 录屏结束后可在侧栏定位原项目的录屏目录                                                                                                                                     | [回归记录](docs/design/studio-recording-2026-12-17/README.md)                        |

### 发布

| 日期       | 渠道           | 版本   | 事件   | 依据                                                                       |
| ---------- | -------------- | ------ | ------ | -------------------------------------------------------------------------- |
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
| 2026-12-24 | GitHub Release | 0.3.36 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.36) |
| 2026-12-24 | GitHub Release | 0.3.37 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.37) |
| 2026-12-24 | GitHub Release | 0.3.38 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.38) |
| 2026-12-25 | GitHub Release | 0.3.39 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.39) |
| 2026-12-25 | GitHub Release | 0.3.40 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.40) |
| 2026-12-25 | GitHub Release | 0.3.41 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.41) |
| 2026-12-26 | GitHub Release | 0.3.42 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.42) |
| 2026-12-26 | GitHub Release | 0.3.43 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.43) |
| 2026-12-27 | GitHub Release | 0.3.45 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.45) |
| 2026-12-27 | GitHub Release | 0.3.46 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.46) |
| 2026-12-28 | GitHub Release | 0.3.47 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.47) |
| 2026-12-28 | GitHub Release | 0.3.48 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.48) |
| 2026-12-28 | GitHub Release | 0.3.49 | 已上线 | [发布页](https://github.com/AwsomeName/cclink-studio/releases/tag/v0.3.49) |

## 技术架构

- 桌面工作台由 Electron 43、React 19 和 TypeScript 5 构建。本地工作免登录，工作空间统一管理项目、标签和会话归属。
- 文件、终端和浏览器由主进程管理。渲染端通过受限的 preload 接口访问，项目切换时沿用同一套恢复机制。
- 默认使用本机 Codex。内置 Claude 使用 Studio 配置的 API Key，本机 Claude 使用自己的登录。
- 项目首页和项目管理共用一份 Markdown 汇报格式。项目内维护原文，项目管理只读展示已同步的副本。
- 视频工程保存素材和剪辑版本。文章发布由网页事务记录真实执行进度，界面根据执行和核验结果展示状态。
- CCLink 和 CodexHost 独立接入，远程服务中断时本地项目仍可使用。

### 依赖

| 服务          | 关系     | 边界                                   | 依据                                                          |
| ------------- | -------- | -------------------------------------- | ------------------------------------------------------------- |
| CCLink 业务云 | 可选上游 | 登录续期、配对、设备和远程权益         | [产品边界](docs/architecture.md)                              |
| CCLink Agent  | 可选远端 | 远程文件、会话与终端，设备版本单独核对 | [项目说明](README.md)                                         |
| CodexHost     | 可选远端 | 远程线程归主机，Studio 展示会话和审批  | [远程契约](docs/decisions/0045-codexhost-remote-workspace.md) |

## 质量与风险

### 测试

| 日期       | ID       | 结果     | 范围与结论                                                                                                             | 依据                                                                                      |
| ---------- | -------- | -------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 2026-10-09 | ACCOUNTS | 部分通过 | 桌面样本验证了导入、去重、确认和导出。真实月份金额与代账交付待核对。                                                   | [账目样本](docs/testing/company-accounts-v1-acceptance.md)                                |
| 2026-11-16 | COMPANY  | 部分通过 | 隔离应用已验证固定入口和旧资料接回，仍需用实际公司项目核对资料及账目。                                                 | [公司入口](docs/testing/personal-company-spaces.md)                                       |
| 2026-11-25 | SYNC     | 部分通过 | 两个隔离应用通过本地 Git 同步。真实私有仓库和第二台 Mac 待验。                                                         | [同步验证](docs/testing/project-sync.md)                                                  |
| 2026-12-18 | HOME     | 通过     | 隔离 Electron 本地项目。改期后五列重排，原文保存与外部替换均能刷新。                                                   | [实测截图](docs/design/workspace-home-2026-12-17/studio-electron.png)                     |
| 2026-12-20 | REL      | 通过     | 版本提交的签名、公证、安装包朗读和发布门禁通过，仅覆盖发布流程。                                                       | [工作流](https://github.com/AwsomeName/cclink-studio/actions/runs/50620810960)            |
| 2026-12-20 | LOCATE   | 通过     | 隔离 Electron 跨项目停止录制，点击定位后在原项目侧栏选中成片。                                                         | [回归记录](docs/design/studio-recording-2026-12-17/README.md)                             |
| 2026-12-20 | S01      | 部分通过 | 160 MiB 合成样本已验证，原机最后一轮仍待保全。                                                                         | [压测记录](docs/testing/oversized-conversation-message.md)                                |
| 2026-12-20 | S03      | 部分通过 | 恢复首屏漏报已复现并在开发版修复，正式包待验。                                                                         | [专项矩阵](docs/testing/markdown-stability-matrix.md)                                     |
| 2026-12-20 | S09      | 部分通过 | 三组隔离测试均未复现，两个远程通道真机测试均为零次。                                                                   | [取证边界](docs/ops/product-stability-v0.3.27.md)                                         |
| 2026-12-20 | S11      | 未通过   | 正式基线切换标签或项目后，未提交的名称变空。                                                                           | [基线复现](docs/ops/product-stability-v0.3.27.md)                                         |
| 2026-12-20 | S11      | 部分通过 | 开发版两条路径已修复，正式包复验未完成。                                                                               | [修复后复测](docs/ops/product-stability-v0.3.27.md)                                       |
| 2026-12-20 | S12      | 部分通过 | 模拟缓存、终端和安装保护已测，正式升级仍为 0/2。                                                                       | [升级验收](docs/ops/desktop-update-acceptance.md)                                         |
| 2026-12-21 | REMOTE   | 部分通过 | 回环 CodexHost 已测，CCLink 使用模拟设备，配对设备待验。                                                               | [远端记录](docs/design/remote-project-home-2026-12-21/README.md)                          |
| 2026-12-21 | HUB      | 部分通过 | 在隔离的 Electron 中对照项目原文与 Hub 工作副本，八个页签和统计一致，旧项目可读。线上同步后待真人验收。                | [复验步骤](scripts/studio-home-v2-smoke.mjs)                                              |
| 2026-12-22 | RECOVER  | 部分通过 | 本机隔离实例已验证断线恢复及输出续接。两台实体 Mac 的休眠、重启与回执丢失仍待验收。                                    | [恢复场景](docs/design/codexhost-delivery-2026-12-22/README.md)                           |
| 2026-12-22 | WEBTAB   | 部分通过 | 本机双进程验证了网页读取、点击、结果回传和断线撤权，尚未验证实际跨机调用。                                             | [验证记录](docs/design/remote-web-tab-2026-12-22/README.md)                               |
| 2026-12-23 | SEND     | 部分通过 | 开发版已通过发送回显和草稿恢复回归，仍需在真实双机上对照远端记录检查送达次数。                                         | [控制器回归](src/renderer/src/features/codexhost-workspace/codexhost-controller.test.tsx) |
| 2026-12-23 | HUB      | 部分通过 | 隔离 Electron 已核对新版首页和旧样例。两个入口的八栏内容与统计一致，本地改期后可重排，项目管理只读。真实同步仍待核对。 | [双入口验证](scripts/studio-home-v2-smoke.mjs)                                            |

## 未来规划

### 待排期 · 后续四大重点 · 当前

- 优化 App 开发产品台
- 补全 CCLink 远程能力
- 梳理自动化前后端托管入口与体验（HTML 原生 Tab 统一管理 + Cloudflare / Google 后端托管）
- 持续打磨宣发、视频等近期落地能力

**验收** 在真实项目中分别核验：App 开发产品台走通功能树设计、派工与真机复测签收；CCLink 在线配对设备核对读写、会话与终端闭环；前后端托管在能力入口直接管理并打开项目 HTML 网页，后端在 Cloudflare 或 Google 平台完成部署与状态核验；宣发四环节与视频创作 V2 完成端到端成片、投稿与发布回执复核。

[App 产品台基线](docs/design/app-development-2026-12-24/README.md) · [云服务与托管](docs/features/cloud-services.md) · [宣发方案](docs/design/editorial-promotion-2026-12-20/README.md) · [视频工作台 V2](docs/design/video-workbench-redesign-2026-12-26-v2/reference.md)

### 待排期 · 双机接续与稳定化收口

- 分辨主机连接状态与额度
- 断线后找回原会话与输出
- 换机续聊不重复执行，保持多项目现场隔离

**验收** 在两台 Mac 间接续同一项工作。发送图文后断网、休眠或重启，恢复后对照两端的消息与结果。送达不明时先核对再继续，草稿和审批留在原项目。

[断线与回执](docs/design/codexhost-delivery-2026-12-22/README.md) · [换机接续](docs/design/codexhost-continue-2026-12-17/README.md)

### 待排期 · 多端协作与远期演进

- 统一账号与跨端会话互通
- 在 iPad 等移动端接续桌面工作

**验收** 桌面端稳定后，用同一账号在移动端找到桌面会话，在 iPad 继续操作并回到桌面核对同一会话的结果。

## 知识与决策

### 决策

- 12 月 28 日明确项目边界：`STUDIO_HOME.md` 只维护 Studio 软件产品自身的研发规划与能力验收；借助 Studio 开展的具体硬件研发（如 AIR 镜腿试装、实板调试）、市场宣发运营和公司账目经营分别归入各自业务项目与空间。
- 12 月 28 日确认后续四大开发重点：一是 App 开发产品台优化；二是 CCLink 能力补全；三是自动化前后端托管（范围收敛为产品入口梳理与体验打磨：项目内 HTML 网页直接借助原生 Tab 在能力入口统一管理，后端托管聚焦 Cloudflare 与 Google 平台）；四是宣发、视频等近期能力的持续打磨。
- 日常使用优先防止丢稿、重复执行和串项目。跨机送达不明时先查原会话，文档出现冲突时先保留原稿，超大会话先保全再复验。
- 桌面端稳定后再推进统一账号、移动端会话互通与 iPad 版本。机器人和芯片设计暂缓。
- [单一桌面应用](docs/decisions/0009-single-studio-remote-service-boundary.md) · 本地工作与可选远程服务共用一个应用。
- [远程会话归属](docs/decisions/0045-codexhost-remote-workspace.md) · CodexHost 持有线程和运行状态。
- [交办工程](docs/decisions/0056-affairs-as-markdown-engineering.md) · 交办归入项目，以 Markdown 组织工程。
- [站点登录](docs/decisions/0077-agent-site-login.md) · 已挂载账号的选择优先于普通页面的默认账号。

### 常用资料

- [App 开发产品台基线](docs/design/app-development-2026-12-24/README.md)
- [云服务与后端托管](docs/features/cloud-services.md)
- [宣发四环节方案](docs/design/editorial-promotion-2026-12-20/README.md)
- [视频创作 V2 工作台](docs/design/video-workbench-redesign-2026-12-26-v2/reference.md)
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
