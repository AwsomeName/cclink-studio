# CCLink Studio 文档索引

[中文首页](../README.md) · [English](../README_EN.md#core-capabilities-in-detail) · [按功能查找](features/README.md) · [按问题查回归记录](testing/README.md)

Studio 是本地优先的桌面工作台。本地能力免费、免登录。CCLink 托管远程服务按需连接，自有 CodexHost 单独配对。查阅功能时先区分代码支持、平台条件和真人验收范围。

[随项目运行的本地后端](features/local-backend-hosting.md)

[项目托管](design/auto-hosting-2026-12-29/product-logic.md) · [Cloudflare 操作与核验](features/cloud-services.md) · [一期工程验证记录](design/auto-hosting-2026-12-29/engineering-checks.md)

## 第一次参与开发

1. 阅读[项目协作规则](../AGENTS.md)和[架构宪法](architecture.md#架构宪法)，确定状态归属、失败降级和授权边界。
2. 按[开发指南](development.md)准备环境，核对[命令入口](../package.json)。从下表找到要改的功能和相关决策。
3. 先写出用户可重复的操作，再查[设计与原型](design/README.md)、[测试证据](testing/README.md)和未验项。工程门禁与真实应用验收分别记录。

## 架构与工程基线

| 要核对的问题 | 入口 |
| --- | --- |
| 谁能写入状态，跨进程如何传递？ | [架构与状态所有者](architecture.md#状态与诊断基线) · [Agent 内核](architecture/core-agent-compatibility.md) · [IPC 契约](architecture/ipc-contract-convergence.md) · [官方集成边界](official-integration-contract.md) |
| 怎么判断能否执行？ | [三档统一授权](architecture.md#授权与状态边界) · [完全访问](decisions/0062-agent-full-access.md) · [自动审核](decisions/0061-auto-mode-ai-self-review.md) · [下一轮切档](decisions/0080-permission-next-turn.md) · [上下文操作](features/context-action-system.md) |
| 如何回归和发布？ | [S0–S4 关闭基线](stabilization.md) · [跨机稳定性计划](product-stability-v0.3.27.md) · [本地冒烟](ops/local-smoke-check.md) · [签名](code-signing.md) · [发布手册](ops/oss-release-runbook.md) · [桌面更新](features/desktop-release-and-updates.md#u0-u5-更新门禁与失败恢复矩阵) |

## 七个产品域

| 要做的事 | 功能与实现范围 |
| --- | --- |
| **1 工作空间、左栏与搜索** | [我的空间、我的公司](features/personal-company-spaces-product-design.md)、[项目管理](design/project-management-2026-12-16/README.md)及[每日项目汇总、归档与重写](features/project-panorama.md)、[主机](design/hosts-hub-2026-12-25/README.md)和 [Studio 设置](decisions/0094-settings-fixed-workspace.md)构成五个固定空间。共用[工作空间切换](features/workspace-system.md)、[左栏导航](features/unified-left-navigation.md)和[全局搜索](features/global-search.md)。另查[项目记忆](features/workspace-memory.md)、[日志](features/project-journal.md)与[Git 同步](features/git-sync-settings.md)。 |
| **2 本地 Agent、权限与凭证** | [默认 Codex、双通道 Claude、OpenCode 和本机 agy](features/agent-system.md)共用主进程授权。自动、完全访问、严格三档，切档下一轮生效。Bot 代批属于审批机制。另查[运行组件](features/runtime-components-and-capability-plugins.md#第一部分现行受管固定-runtime-组件)、[本地凭证](features/local-credentials.md)和[本地会话委派验收](design/local-session-delegation-2026-12-27/README.md)。 |
| **3 Bot、交办与周期工作** | [文件能力与历史记录](features/work-modes.md)沿用普通会话权限。[项目交办](decisions/0097-project-affairs.md)可独立讨论和执行。[督导 Bot](features/ai-employees.md)分阶段实施，[三栏联动](decisions/0079-handoff-workbench.md)与[任务文件](features/work-modes.md)按各自归属恢复。另查[定时任务](features/scheduled-tasks.md#调度生命周期与验收门禁)、[跨机共享](features/scheduled-task-git-sharing.md#v2-可移植存储与冲突恢复规则)和[提醒](features/reminders.md)。 |
| **4 文档、浏览器与发布** | [正文与源码](features/document-editor.md#支持格式与双模式架构)共用[保存保护](features/document-autosave.md)。[浏览器](features/browser-automation.md)按需接入 44 项工具。[网站账号](features/ai-web-affairs-agent.md#全局账号与网页事务状态边界)全局复用，事务按项目隔离。[文章发布](features/article-platform-publishing.md)从宣发或推广选稿，历史草稿锁保留。按稿核验[步骤状态](features/article-publishing-observable-execution-protocol.md#主进程状态所有权与分步核验闭环)、[中断恢复](features/article-publishing-restart-recovery.md#中断恢复状态转换与幂等守卫)与[平台结果](testing/article-publishing-stability-2026-09-28.md)。 |
| **5 电子电路、结构与视频** | [KiCad 原理图](features/kicad-schematic-editor.md)和[电路板](features/kicad-board-editor.md)支持编辑，[Altium](features/altium-readonly-preview.md)只读定位。[STEP 结构设计](features/step-product-design.md#当前落地范围与待实物验证项)与[几何修改](features/eyewear-step-ai-editing.md#开发落点与回归验收记录)须另验实物装配。[宣发视频](features/promotional-video-workbench.md#实施进度与真人验收边界)的外部生成与成片仍待专项验收。 |
| **6 远程、云服务与设备** | [主机双栏文件互传](features/host-file-transfer.md)使用系统 SSH，真实双机待验收。[远程项目的前端页面](features/unified-left-navigation.md#远程项目的前端页面)支持打开 HTML 和网址、通过远端会话修改登记并回读核对。本机 CodexHost 点目录读取及模拟远端 Electron 检查通过，跨机待验收。[远程 HTML 自定义能力](features/remote-custom-capabilities-development-plan.md)的双模式会话已通过模拟回归，真机待验收。[CodexHost](features/codexhost-integration.md)文件面只读，支持的直连主机可用[交互终端](decisions/0091-codexhost-terminal.md)。[CCLink](decisions/0009-single-studio-remote-service-boundary.md)需登录配对，在线能力按设备验收。另查[Kaggle GPU 离线任务](features/kaggle-gpu.md)、[Modal GPU 短任务](features/modal-gpu.md)、[noVNC](features/remote-mac-workspace-discussion.md)、[Cloudflare](features/cloud-services.md)、[Android 真机](features/agent-device.md)和[微信只读收件箱](features/wechat-inbox.md)。 |
| **7 孵化与独立提案** | [App 开发 v2 基线](design/app-development-2026-12-24/v2/baseline.md)部分实现，[开发计划](design/app-development-2026-12-24/v2/development-plan.md)早于最新代码，待负责会话同步。[AI 芯片工作台](features/ai-chip-workbench.md#演进背景与拆分说明)、[仿生大脑](features/bionic-brain.md)和[机器人远程仿真](features/robotics-remote-simulation-workbench.md)均为未实现提案。其他候选见[项目备忘录](project-memo.md)。 |

<details>
<summary>按具体问题直达规则和验收条件</summary>

- 工作空间与经营 · [HTML 自定义能力与历史工作](features/custom-work-modes.md) · [自定义能力作首页](features/custom-work-modes.md#设为项目首页) · [ADR 0103](decisions/0103-html-custom-capabilities.md) · [布局恢复](features/workspace-system.md#工作空间级三栏布局记忆与切换守卫) · [导航变更](features/unified-left-navigation.md#历史演进与现行入口对照) · [Git 失败处理](features/git-source-control.md#失败矩阵与退出门禁) · [只读查询](features/data-sources.md#只读查询执行面与凭证隔离实现) · [账目去重](features/company-accounts-product-design.md#对账去重与私有仓同步取舍) · [真实月份验收](features/company-accounts-product-design.md#实施边界与真实账目退出条件)
- Agent 与任务 · [ACP 与 agy](features/agent-system.md#受控-acp-与本机-agy-边界) · [暂停的插件扩展](features/runtime-components-and-capability-plugins.md#第二部分已暂停的通用能力插件扩展) · [任务共享隐私](features/scheduled-task-git-sharing.md#8-安全与隐私不变量)
- 网页操作 · [账号迁移](features/ai-web-affairs-agent.md#v2-至-v3-全局账号迁移与隔离不变式) · [浏览器工具映射](features/ai-work-browser.md#v01-已落地基线与工具集映射) · [图片调研](features/image-research.md#v0-工程落点与待真人验收边界)
- 文章发布 · [第 188 天分站证据](testing/article-publishing-stability-2026-09-28.md#air-第188天) · [分稿索引](testing/article-publishing-stability-2026-09-28.md#分稿验收索引) · [适配分工](features/article-platform-publishing.md#实施演进与当前架构边界) · [平台验收](features/article-platform-publishing.md#多平台适配层与真人验收边界) · [执行约束](features/article-publishing-observable-execution-protocol.md#不可违反的边界) · [CSDN 恢复矩阵](testing/article-publishing-runtime-convergence.md#真实-csdn-验收矩阵)
- 结构与视频 · [区外实验提案](features/ai-3d-edit-plan.md) · [单截面实测](features/eyewear-step-ai-editing-development-plan.md) · [单件修改](features/part-design-tab.md#s1-已实现范围与后续边界) · [口播](features/video-creation-project-design.md#首步口播闭环与分期状态) · [机位稿实验](features/video-creation-project-design.md#机位稿前置实验与未交付边界)
- 提案边界 · [芯片架构](architecture/ai-chip-workbench.md#结论与边界) · [仿生大脑架构](architecture/bionic-brain.md)

</details>

### 本地项目的「桌面」标签

在本地项目点「＋」左侧的「桌面」，授权后搜索并选择 Mac 显示器或应用窗口。预览只显示画面。「切到原窗口」前置所属应用，多窗口时可能需手选。「切换来源」可直接换源、展开完整列表或改连远程 VNC。切项目或停止会释放采集，回来后点「继续预览」才重开。详见[权限和生命周期](architecture.md#本地桌面标签与屏幕录制)。

开发验证用 `pnpm build` 后运行 `node scripts/local-capture-smoke.mjs`。没有录屏权限时标记跳过。签名安装包仍需真人检查首次授权、重新检测、前置应用和录屏指示消失。

## 七个专项索引

| 目录 | 什么时候查 |
| --- | --- |
| [功能规格](features/README.md) | 查某个入口能做什么、受哪些限制。 |
| [架构决策](decisions/README.md) | 查已接受、被取代或未采纳的决策，含[后台开页](decisions/0087-background-project-browser.md)、[可选网页认证](decisions/0098-system-credential-non-binding-and-optional-os-auth.md)和[会话委派提案](decisions/0099-local-session-delegation.md)。 |
| [设计与原型](design/README.md) | 找活跃方案、待确认交互、原型和历史对照。 |
| [运维与发版](ops/README.md) | 执行操作手册，核对全局库存和跨模块退出条件。 |
| [回归与验收](testing/README.md) | 复现事故，查功能矩阵、真机证据和未验项。 |
| [评审](reviews/README.md) | 核对权限和项目隔离整改，回看审查依据。 |
| [调研](research/README.md) | 查协议实测、资源对比和预注册实验。 |

- [项目每日汇报线](decisions/0107-project-daily-reporting-pipeline.md) · [交互原型](design/project-daily-reporting-2026-12-30/index.html)
