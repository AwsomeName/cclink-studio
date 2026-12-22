---
schema: studio-home/v2
project: cclink-studio
repo: AwsomeName/cclink-studio
kind: app
updated: 2026-12-21
reviewed: 2026-12-20
phase: 开发
dev: 0.3.27
---

# CCLink Studio

CCLink Studio 是一款以 AI 为核心、本地优先的桌面工作台。桌面端核心功能已基本具备，初步支持集中管理项目和分布式开发。下一步将从集中开发逐步转向日常使用，在实际工作中持续改进。长期目标是把产品研发、生产、宣发和企业经营管理整合到一个平台，让一个人也能高效运转一家科技公司。

## 项目概览

- 所属产品：CCLink Studio
- 目标用户：兼顾产品研发、市场推广和公司经营的开发者与创业者
- 当前重点：在 AIR 眼镜研发中，用镜腿修改和 PCB 实板调试检验 AI 辅助设计的可用性。先拿 Studio 自己做宣发试验，打通视频生成和自动投稿，为 AIR 眼镜上市积累经验。同时围绕日常经营需求，逐步启用公司空间。
- 统计范围：v0.3.27 稳定化、工作台与跨设备协作专项
- 精选：STEP CAD PUB LINK HOST S01
- 版本说明：本地基线 5cdf8a03 比发行标签多 19 次提交。统一首页已在开发版接入，尚未随正式版发布。
- 排期说明：2026-12-18 建议排期，日期尚未确认。

## 研发进度

| ID | 工作项 | 类别 | 优先级 | 状态 | 下一步 | 依据 |
| --- | --- | --- | --- | --- | --- | --- |
| S01 | 超大会话保存与恢复 | 问题 | P0 | 待核实 | 先保全原机最后一轮和工具结果，再从副本读回。 | [保全计划](docs/product-stability-v0.3.27.md) |
| S02 | Agent 打开 Markdown 正文 | 工作 | P1 | 待验收 | 在正式包切换正文和源码，重启后读回。 | [正文规则](docs/design/markdown-default-body-2026-12-20/README.md) |
| S03 | 恢复草稿时提示外部冲突 | 问题 | P1 | 待验收 | 使用含修复的正式包复验，核对原稿与图片。 | [稳定性矩阵](docs/testing/markdown-stability-matrix.md) |
| S04 | 本机 Codex 命令审批 | 工作 | P1 | 待验收 | 在真实 CLI 新建对话并重启续聊，核对允许和拒绝。 | [审批记录](docs/design/codex-command-approval-2026-12-20/README.md) |
| S05 | 同站登录与多账号隔离 | 工作 | P1 | 待验收 | 在获准站点确认首次请求使用指定账号。 | [登录约定](docs/decisions/0077-agent-site-login.md) |
| S06 | Google 登录与退出 | 工作 | P1 | 待核实 | 由本人在独立认证窗口登录，重启再退出。 | [认证范围](docs/testing/browser-on-demand-stage-6.md) |
| S07 | 网页暂停与人工交还 | 工作 | P1 | 待验收 | 重走暂停、手动修改、恢复、终止，核对只提交一次。 | [交还步骤](docs/features/browser-on-demand-automation-plan.md) |
| S08 | 连续关闭与恢复网页 | 工作 | P1 | 待验收 | 跨项目连关指定网页，核对其他页输入和归属。 | [弹窗规则](docs/features/browser-popup-tabs-development-plan.md) |
| S09 | 远程多选题静置丢选 | 问题 | P1 | 待核实 | 两条远程通道各静置五分钟，核对第二项和实际提交内容。 | [排查记录](docs/ops/product-stability-v0.3.27.md) |
| S10 | 关闭项目后停止后台工作 | 工作 | P1 | 待验收 | 跨过一次真实触发时间，核对停止前后的执行次数。 | [清理规则](docs/design/background-work-cleanup-2026-12-20/README.md) |
| S11 | 新建定时任务切页丢草稿 | 问题 | P1 | 待验收 | 在含修复的正式包切换标签和项目，核对未提交文字。 | [复验记录](docs/ops/product-stability-v0.3.27.md) |
| S12 | 应用内升级与现场恢复 | 工作 | P1 | 待验收 | 完成两次正式升级，重开后逐项核对现场。 | [升级记录](docs/ops/desktop-update-acceptance.md) |
| HOME | 本地首页改期与重排 | 工程 | P2 | 已验证 | — | [本地实测](docs/design/workspace-home-2026-12-17/README.md) |
| REMOTE | 远程缺失首页时起草并回读 | 工作 | P2 | 待验收 | 连接真实配对设备，确认只新建一次且内容一致。 | [接入记录](docs/design/remote-project-home-2026-12-21/README.md) |
| REC | 30 倍速连续录屏半小时 | 工作 | P2 | 待验收 | 中途切换项目，核对成片约一分钟且保存到起始项目。 | [录屏记录](docs/design/studio-recording-2026-12-17/README.md) |
| LOCATE | 跨项目定位录屏目录 | 工程 | P2 | 已验证 | — | [侧栏回归](docs/design/studio-recording-2026-12-17/README.md) |
| HOST | 两台 Mac 接续远程会话 | 工作 | P2 | 待验收 | 原端占用时保留草稿，释放后只发一次。 | [双机验证](docs/design/codexhost-continue-2026-12-17/README.md) |
| SHOP | 淘宝和闲鱼回复辅助 | 工作 | P3 | 已计划 | 用脱敏咨询核对草稿、修改和发送位置，方案待确认。 | [交互提案](docs/design/business-channels-2026-12-17/README.md) |
| HUB | 统一项目主页与项目管理详情 | 工作 | P1 | 待验收 | 同步后在项目首页与项目管理中分别打开 S11，核对测试历史和原文。 | [操作说明](docs/features/workspace-memory.md) |
| WORK | 从工作台恢复上次工作 | 工作 | P1 | 待验收 | 从本地目录重开文档、浏览器和终端，核对归属与恢复入口。 | [工作空间](docs/features/workspace-system.md) |
| BOT | 交办迁移时保留执行现场 | 技术债 | P1 | 进行中 | 核对交办原文和执行状态，验证归档与恢复不会丢失上下文。 | [交办工程](docs/decisions/0056-affairs-as-markdown-engineering.md) |
| MODE | 短工作与长期任务接续 | 工作 | P2 | 待验收 | 保存后重开工作文件，核对执行者、等待原因和成果链接。 | [开发记录](docs/features/work-modes-development-plan.md) |
| PUB | 文章发布分步执行与结果核验 | 工作 | P1 | 进行中 | 先验真实分步状态，获具体账号和文章授权后另验平台结果。 | [发布边界](docs/features/work-modes-development-plan.md) |
| LINK | 配对设备上的远程文件、对话与终端 | 工作 | P1 | 待验收 | 在实际在线设备上核对读写、会话回放和 PTY 续接。 | [能力边界](AGENTS.md) |
| CAD | 电路板核查与生产资料 | 工作 | P2 | 待验收 | 在真实工程定位器件，核对检查结果与原图。 | [电路板编辑](docs/features/kicad-board-editor.md) |
| STEP | 眼镜结构与软线试装 | 工作 | P2 | 进行中 | 用真实镜腿、盖板、喇叭和软线核对开槽、合盖和开合。 | [试装范围](docs/features/step-product-design.md) |
| USB | Android 真机连接 | 工作 | P2 | 待验收 | 核对 USB 与 Wi-Fi 自有设备的连接、中断和恢复。 | [真机边界](docs/features/agent-device.md) |
| DATA | 本地数据源只读查询 | 工作 | P2 | 待验收 | 用授权测试库核对查询结果、写入拒绝和凭证隔离。 | [数据源](docs/features/data-sources.md) |
| APP | 普通项目启停项目应用 | 工作 | P2 | 待验收 | 核对来源、版本和授权，停用后恢复普通首页。 | [接入记录](docs/design/project-app-2026-12-19/implementation.md) |
| REL | v0.3.27 正式发布流程 | 工程 | P2 | 已验证 | — | [发布记录](docs/ops/product-stability-v0.3.27.md) |

## 功能清单

| 功能 | 用户要做的事 | 验收方式 | 关联 |
| --- | --- | --- | --- |
| 项目首页 | 从本机或远端项目继续工作 | 改期后重排，远端缺文件时确认创建并回读 | HOME REMOTE |
| Agent 与会话 | 长会话重启后继续，逐次确认命令 | 检查最后一轮及工具输出，核对拒绝后没有执行 | S01 S04 |
| 文档编辑 | 编辑 Markdown 并保住原稿 | 正文可编辑，遇到外部改写阻止覆盖 | S02 S03 |
| 内嵌浏览器 | 复用登录，随时手动接管 | 核对实际账号、未提交内容、弹窗和恢复后的操作次数 | S05 S06 S07 S08 |
| 远程协作 | 跨设备接续同一轮对话 | 静置后选项不丢，解除占用后只发送一次 | HOST S09 |
| 后台计划 | 切换项目时保住草稿和任务归属 | 未提交内容还在，明确停止的任务不再触发 | S10 S11 |
| 桌面更新 | 在应用内升级并恢复现场 | 核对发行包，再完成两次实际升级 | REL S12 |
| 录屏与延时摄影 | 在切换项目后找回起始项目的成片 | 长录制时长正确，侧栏能定位起始目录 | REC LOCATE |
| 研发总览 | 在项目管理集中查看各项目原文 | 同一份汇报的八栏内容、测试和统计与项目一致 | HUB |
| 工作台与项目应用 | 在工作目录恢复文档，按需启用独立应用 | 切换项目和停用应用后能找回原工作 | WORK APP |
| Bot 与交办 | 让项目中的 Bot 持续处理工作 | 重启后任务、执行者与成果均能对应 | BOT MODE |
| 文章发布 | 逐步核对执行、等待、提交和平台结果 | 进度可观察，实际发布需单独授权和验收 | PUB |
| 托管远程 | 在配对设备中继续原项目 | 核对文件、会话和终端恢复 | LINK |
| 电子与结构开发 | 从检查结果返回电路板和模型 | 核对器件位置、图纸版本与实物试装 | CAD STEP |
| 本地设备与数据 | 连接真机，查询授权数据 | 断开设备不影响工作，数据查询只读 | USB DATA |
| 商业消息提案 | 在店铺会话中审核回复 | 先验证人工修改和确认路径，再核对原会话收件 | SHOP |

## 研发动态

### 进展

| 日期 | 进展 | 依据 |
| --- | --- | --- |
| 2026-12-21 | 实地项目与 Hub 详情已在隔离 Electron 中用同一份 v2 样例核对八栏、筛选、证据和改期 | [复验脚本](scripts/studio-home-v2-smoke.mjs) |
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

## 技术架构

- 桌面工作台：Electron 43、React 19、TypeScript 5。工作区统一管理标签、文件和会话归属。
- 本地服务：主进程管理文件、终端与浏览器。渲染端通过受限的 preload 接口访问。
- Agent：默认使用本机 Codex。内置 Claude 和本机 Claude 各自管理登录与调用。
- 远程连接：CCLink 和 CodexHost 独立接入。连接中断后本机工作区仍可使用。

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

## 未来规划

### 2026-12-30 · 项目首页 · 当前

- 从项目文件读取首页
- 并排列出各阶段工作
- 修改日期后重排时间轴

**验收** 修改本文件中某一阶段的日期和一项工作，保存后回到首页。新日期和工作直接可见，其他阶段的内容不变。

[依据](docs/design/workspace-home-2026-12-17/README.md)

### 2027-01-15 · 工作接续

- 列出未完成任务
- 标明负责人和等待原因
- 重启后回到原任务

**验收** 检查主板时退出 Studio。重启后，即使关闭 AI 摘要，也能从首页打开同一项检查，看到上次停在哪一步。

[依据](docs/reviews/core-product-architecture-2026-12-16.md)

### 2027-01-29 · 证据核对

- 打开原始检查报告
- 按器件位号定位板图
- 对照坐标表和资料版本

**验收** 从恢复的任务打开报告，点 U5 定位到板图，核对坐标缺失的原始记录。文件有更新时能认出报告使用的版本。

[依据](docs/features/work-modes-development-plan.md) · [跨重启验收目标](docs/reviews/core-product-architecture-2026-12-16.md)

### 2027-02-26 · Bot 交办

- 授权 Bot 只写报告
- 缺少资料时暂停并提示
- 补齐资料后继续检查

**验收** 交办时漏选坐标表，Bot 提示需要补充的文件。补齐后继续原任务，板图、物料清单和坐标表都保持原样。

[依据](docs/reviews/core-product-architecture-2026-12-16.md)

### 2027-03-19 · 成果验收

- 核对约定的交付范围
- 退回报告并保留批注
- 接收后记录交付版本

**验收** 退回一次报告，核对修订后接收。重新打开项目，能找回交付版本，并确认只交付了约定文件。

[依据](docs/project-memo.md)

## 知识与决策

### 决策

- 研发与调试：用 AI 辅助 AIR 眼镜的结构设计、电路开发与调试。修改镜腿后通过实物试装检查开合与装配，修改电路后通过 PCB 实测核对结果。
- 基础能力：根据跨设备研发中遇到的问题，完善远程项目管理、算力调度、记忆和 Hooks。评估模型时优先关注推理能力。
- 市场宣发：先用 Studio 制作并自动投稿自己的产品视频，核对平台发布结果，复盘传播效果，再将有效做法用于 AIR 眼镜上市。
- 公司空间：逐步纳入市场宣发、财务管理、SEO、GEO 和成本控制，为经营决策提供依据。
- 后续顺序：桌面端稳定后，再推进统一账号、桌面与移动端会话互通、iPad 版本和 App 产品测试台集成。机器人和芯片设计暂缓。
- [单一桌面应用](docs/decisions/0009-single-studio-remote-service-boundary.md) · 本地工作与可选远程服务共用一个应用。
- [远程会话归属](docs/decisions/0045-codexhost-remote-workspace.md) · CodexHost 持有线程和运行状态。
- [交办工程](docs/decisions/0056-affairs-as-markdown-engineering.md) · 交办归入项目，以 Markdown 组织工程。
- [站点登录](docs/decisions/0077-agent-site-login.md) · 已挂载账号的选择优先于普通页面的默认账号。

### 常用资料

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
