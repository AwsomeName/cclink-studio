# 功能规格

决策列仅列直接关联项。CodexHost 的 [0045 工作空间边界](../decisions/0045-codexhost-remote-workspace.md)中早期终端限制已由 [0091 交互终端](../decisions/0091-codexhost-terminal.md)局部修订，项目文件面仍只读。

[返回文档导航](../README.md) · [架构边界](../architecture.md) · [设计与原型](../design/README.md) · [回归与验收](../testing/README.md)

按用户要做的事找规格。「已实现」指文中核心路径已有代码，具体平台、版本和真人验收范围见各篇。实施记录保留当时的检查条件，变更约束以架构和后续决策为准。

## 1. 工作空间、导航与全局搜索

| 功能 | 状态 | 相关 ADR |
| --- | --- | --- |
| [公司账目首版产品设计](company-accounts-product-design.md) | 已接入，专项待验 | [0026](../decisions/0026-project-sync.md) |
| [公司工作空间实现方案](company-workspace-development-plan.md) | 部分实现 | [0024](../decisions/0024-personal-company-space-bindings.md) · [0026](../decisions/0026-project-sync.md) |
| [公司工作空间产品设计](company-workspace-product-design.md) | 部分实现 | [0024](../decisions/0024-personal-company-space-bindings.md) · [0026](../decisions/0026-project-sync.md) |
| [随项目运行的本地后端](local-backend-hosting.md) | macOS Node.js，待真人验收 | [0108](../decisions/0108-local-backend-hosting.md)、[0109](../decisions/0109-company-products.md) |
| [可配置快捷键系统](configurable-keybinding-system.md) | 已实现 | — |
| [统一上下文操作系统](context-action-system.md) | 部分实现 | — |
| [CCLink Studio 数据源系统](data-sources.md) | 部分实现 | — |
| [默认工作空间与业务数据归属设计](default-workspace-data-design.md) | 已实现 | [0020](../decisions/0020-default-workspace-data-boundary.md) |
| [默认工作空间与数据迁移实施计划](default-workspace-data-development-plan.md) | 实施记录 | [0020](../decisions/0020-default-workspace-data-boundary.md) |
| [Desktop Release And Updates](desktop-release-and-updates.md) | 已接入，专项待验 | [0021](../decisions/0021-verified-dmg-transactional-install.md) · [0089](../decisions/0089-incremental-desktop-updates.md) |
| [Desktop Update Workspace Flush Fix](desktop-update-workspace-flush-fix.md) | 已接入，专项待验 | [0021](../decisions/0021-verified-dmg-transactional-install.md) · [0089](../decisions/0089-incremental-desktop-updates.md) |
| [Desktop Update Xcode Independence Fix](desktop-update-xcode-independence-fix.md) | 已接入，专项待验 | [0021](../decisions/0021-verified-dmg-transactional-install.md) |
| [可分离 Workbench Tab 与辅助窗口](detachable-workbench-tabs.md) | 已实现 | [0017](../decisions/0017-main-owned-detachable-workbench-tabs.md) |
| [文件资源复制粘贴](file-resource-clipboard.md) | 已实现 | — |
| [Git 状态与提交推送](git-source-control.md) | 已实现 | [0046](../decisions/0046-git-one-click-sync.md) · [0085](../decisions/0085-codexhost-workspace-git.md) |
| [项目设置 · Git 同步](git-sync-settings.md) | 已实现 | [0046](../decisions/0046-git-one-click-sync.md) · [0085](../decisions/0085-codexhost-workspace-git.md) |
| [全局搜索](global-search.md) | 已实现 | — |
| [本地链接目录](local-linked-directories.md) | 已实现 | [0082](../decisions/0082-local-disk-browsing.md) |
| [手动 Git 备份](manual-git-backup.md) | 已接入，专项待验 | — |
| [“我的空间 / 我的公司”实施计划](personal-company-spaces-development-plan.md) | 实施记录 | [0024](../decisions/0024-personal-company-space-bindings.md) · [0026](../decisions/0026-project-sync.md) |
| [“我的空间 / 我的公司”固定入口产品设计](personal-company-spaces-product-design.md) | 已实现 | [0024](../decisions/0024-personal-company-space-bindings.md) · [0026](../decisions/0026-project-sync.md) |
| [我的空间 · 饮食](personal-diet.md) | 已实现 | — |
| [个人记忆](personal-memory.md) | 已实现 | [0088](../decisions/0088-personal-memory.md) |
| [「我的空间 · 主页」产品逻辑](personal-space-home-redesign.md) | 已实现 | [0024](../decisions/0024-personal-company-space-bindings.md) |
| [我的空间 · 科技日报（Argus techdaily 复刻方案）](personal-techdaily.md) | 部分实现 | [0029](../decisions/0029-techdaily-built-in-daily-flow.md) |
| [CCLink Studio「项目首页」产品逻辑](project-home-product-logic.md) | 部分实现 | [0081](../decisions/0081-project-home-and-app-tabs.md) |
| [项目首页重设计（写给自己的项目说明书）](project-home-redesign.md) | 历史对照 | [0081](../decisions/0081-project-home-and-app-tabs.md) |
| [项目日志与进度看板](project-journal.md) | 已实现 | — |
| [项目管理里的研发总览和每日项目文档](project-panorama.md) | 已实现 | — |
| [项目同步产品设计](project-sync-product-design.md) | 已实现 | [0026](../decisions/0026-project-sync.md) |
| [Terminal Tab 模型与权限审计](terminal-tab-model.md) | 已接入，专项待验 | [0091](../decisions/0091-codexhost-terminal.md) |
| [左侧导航与项目能力入口](unified-left-navigation.md) | 已实现 | [0083 提案](../decisions/0083-workspace-capabilities.md) |
| [工作台个性化](workbench-personalization.md) | 已接入，专项待验 | — |
| [项目能力与自定义侧栏](workspace-capabilities.md) | 部分实现 | [0083 提案](../decisions/0083-workspace-capabilities.md) |
| [项目首页 · 项目记忆](workspace-memory.md) | 已实现 | — |
| [工作空间内运营助手](workspace-operations-assistant.md) | 部分实现 | [0014](../decisions/0014-global-web-account-catalog.md) · [0016](../decisions/0016-agent-web-account-execution.md) |
| [工作空间切换与项目隔离开工计划](workspace-switch-isolation-plan.md) | 实施记录 | [0024](../decisions/0024-personal-company-space-bindings.md) · [0094](../decisions/0094-settings-fixed-workspace.md) |
| [CCLink Studio 工作空间系统](workspace-system.md) | 已实现 | [0024](../decisions/0024-personal-company-space-bindings.md) · [0094](../decisions/0094-settings-fixed-workspace.md) |

## 2. 本地 Agent、算力位、权限与凭证

| 功能 | 状态 | 相关 ADR |
| --- | --- | --- |
| [上下文压缩失败与恢复](agent-compaction-recovery.md) | 已实现 | — |
| [Agent 与工作台统一诊断日志](agent-diagnostic-log.md) | 部分实现 | — |
| [Agent 后续消息操作产品设计](agent-follow-up-actions.md) | 已实现 | [0069](../decisions/0069-codexhost-turn-steer.md) · [0070](../decisions/0070-shared-conversation-actions.md) |
| [会话待发送消息队列](agent-message-queue.md) | 已实现 | [0069](../decisions/0069-codexhost-turn-steer.md) · [0070](../decisions/0070-shared-conversation-actions.md) |
| [Agent Panel 产品模型与推进计划](agent-panel-product-model.md) | 已实现 | [0057](../decisions/0057-conversations-stored-one-file-each.md) · [0070](../decisions/0070-shared-conversation-actions.md) |
| [Agent 对话系统](agent-system.md) | 已实现 | [0022](../decisions/0022-codex-default-local-runtime.md) · [0028](../decisions/0028-retire-codex-acp-runtime.md) · [0050](../decisions/0050-two-claude-lanes-and-local-agent-credentials.md) · [0061](../decisions/0061-auto-mode-ai-self-review.md) · [0062](../decisions/0062-agent-full-access.md) · [0067 本机 OpenCode 已接入，Apple 芯片 Mac 已验证两个固定版本，独立签名远程目录仍为提案](../decisions/0067-local-opencode.md) · [0080](../decisions/0080-permission-next-turn.md) · [0092](../decisions/0092-local-agy-session-slot.md) |
| [导入会话中的 Studio 缺失内容](codex-conversation-recovery.md) | 已实现 | [0022](../decisions/0022-codex-default-local-runtime.md) · [0057](../decisions/0057-conversations-stored-one-file-each.md) |
| [组件管理配置页](component-management-settings.md) | 已实现 | [0007](../decisions/0007-managed-claude-runtime.md) · [0008](../decisions/0008-managed-runtime-resources.md) · [0093](../decisions/0093-isolated-managed-claude-sdk-worker.md) |
| [本地对话分支](conversation-branch.md) | 已实现 | [0057](../decisions/0057-conversations-stored-one-file-each.md) |
| [会话中的文档与终端命令](conversation-command-run.md) | 已实现 | [0076](../decisions/0076-codex-interactive-command-approval.md) |
| [导入会话（Codex 和 Claude）](conversation-import.md) | 已实现 | [0057](../decisions/0057-conversations-stored-one-file-each.md) |
| [第三方工具盘点与安装入口评估](external-tools-inventory.md) | 已实现 | — |
| [本地凭证管理开发计划](local-credentials-development-plan.md) | 已接入，专项待验 | [0003](../decisions/0003-plaintext-local-credentials.md) · [0050](../decisions/0050-two-claude-lanes-and-local-agent-credentials.md) · [0098](../decisions/0098-system-credential-non-binding-and-optional-os-auth.md) |
| [本地凭证管理](local-credentials.md) | 已接入，专项待验 | [0003](../decisions/0003-plaintext-local-credentials.md) · [0050](../decisions/0050-two-claude-lanes-and-local-agent-credentials.md) · [0098](../decisions/0098-system-credential-non-binding-and-optional-os-auth.md) |
| [模型输入输出用量统计](model-usage.md) | 已实现 | — |
| [“我的空间”全机访问：开发要求与验收](personal-space-full-access-development.md) | 已接入，专项待验 | [0060](../decisions/0060-personal-space-full-machine-access.md) |
| [“我的空间”全机访问：开发方案与进度（交接用）](personal-space-full-access-progress.md) | 历史对照 | [0060](../decisions/0060-personal-space-full-machine-access.md) |
| [最近会话统一切换器](recent-session-switcher.md) | 已实现 | [0057](../decisions/0057-conversations-stored-one-file-each.md) · [0070](../decisions/0070-shared-conversation-actions.md) |
| [会话列表在右栏原位显示](right-agent-conversation-navigation.md) | 已实现 | [0057](../decisions/0057-conversations-stored-one-file-each.md) · [0070](../decisions/0070-shared-conversation-actions.md) |
| [运行组件与能力插件边界](runtime-components-and-capability-plugins.md) | 固定组件已实现，通用插件暂停 | [0007](../decisions/0007-managed-claude-runtime.md) · [0008](../decisions/0008-managed-runtime-resources.md) · [0093](../decisions/0093-isolated-managed-claude-sdk-worker.md) |
| [本地与远程 Agent Panel 统一方案](unified-agent-panel.md) | 已接入，专项待验 | [0057](../decisions/0057-conversations-stored-one-file-each.md) · [0070](../decisions/0070-shared-conversation-actions.md) |

## 3. Bot、项目交办、工作模式与定时任务

| 功能 | 状态 | 相关 ADR |
| --- | --- | --- |
| [Bot 与项目交办](ai-employees.md) | 项目交办已实现，督导分阶段实施 | [0048](../decisions/0048-bot-instance-bound-to-project.md) · [0079](../decisions/0079-handoff-workbench.md) · [0097](../decisions/0097-project-affairs.md) |
| [Bot 面板问题清单（2026-12-08）](bot-panel-gaps-2026-12-08.md) | 历史对照 | [0048](../decisions/0048-bot-instance-bound-to-project.md) · [0079](../decisions/0079-handoff-workbench.md) · [0097](../decisions/0097-project-affairs.md) |
| [HTML 自定义能力与旧工作只读兼容](custom-work-modes.md) | 本地项目，真实模型待验收 | [0103](../decisions/0103-html-custom-capabilities.md) |
| [Owner 第一刀「负责人上岗」开发计划](owner-slice-1-development-plan.md) | 历史对照 | [0038](../decisions/0038-owner-as-long-lived-responsible.md) · [0039](../decisions/0039-owner-runtime-in-main-process.md) · [0040](../decisions/0040-owner-memory.md) · [0041](../decisions/0041-owner-permissions-orca-aligned.md) |
| [Studio 通知与提醒](reminders.md) | 已实现 | — |
| [定时任务通过 Git 随工作空间共享](scheduled-task-git-sharing.md) | 已接入，专项待验 | [0026](../decisions/0026-project-sync.md) |
| [工作空间定时任务](scheduled-tasks.md) | 已接入，专项待验 | [0023](../decisions/0023-automatic-task-agent-selection.md) |
| [三种工作模式开发计划](work-modes-development-plan.md) | 实施记录 | [0035](../decisions/0035-work-modes-and-task-files.md) |
| [工作模式与任务文件（.work.md / .longterm.md）](work-modes.md) | 已实现 | [0035](../decisions/0035-work-modes-and-task-files.md) |
| [工作 Tab 的历史边界](work-tab.md) | 历史对照 | [0035](../decisions/0035-work-modes-and-task-files.md) |

## 4. 文档、浏览器、网站账号与文章发布

| 功能 | 状态 | 相关 ADR |
| --- | --- | --- |
| [AI 网页事务代理人](ai-web-affairs-agent.md) | 历史事务可用，新建入口已下架 | [0014](../decisions/0014-global-web-account-catalog.md) · [0016](../decisions/0016-agent-web-account-execution.md) |
| [AI 工作浏览器路线](ai-work-browser.md) | 部分实现 | [0065](../decisions/0065-unified-browser-entry.md) · [0074](../decisions/0074-browser-site-login.md) · [0087](../decisions/0087-background-project-browser.md) |
| [Markdown 文章平台发布](article-platform-publishing.md) | 短工作限两站草稿，直接发布七站按稿验收 | [0016](../decisions/0016-agent-web-account-execution.md) · [0095](../decisions/0095-official-article-publishing-adapter-pack.md) |
| [文章发布逐步可观测执行协议](article-publishing-observable-execution-protocol.md) | 部分实现 | [0016](../decisions/0016-agent-web-account-execution.md) · [0095](../decisions/0095-official-article-publishing-adapter-pack.md) |
| [文章发布中断恢复规则](article-publishing-restart-recovery.md) | 部分实现 | [0016](../decisions/0016-agent-web-account-execution.md) · [0095](../decisions/0095-official-article-publishing-adapter-pack.md) |
| [内嵌浏览器与按需自动化](browser-automation.md) | 已接入，专项待验 | [0065](../decisions/0065-unified-browser-entry.md) · [0074](../decisions/0074-browser-site-login.md) · [0087](../decisions/0087-background-project-browser.md) |
| [Studio 浏览器按需接管改造计划](browser-on-demand-automation-plan.md) | 已接入，专项待验 | [0065](../decisions/0065-unified-browser-entry.md) · [0074](../decisions/0074-browser-site-login.md) · [0087](../decisions/0087-background-project-browser.md) |
| [浏览器新窗口接管为工作台 Tab：产品与开发方案](browser-popup-tabs-development-plan.md) | 已接入，专项待验 | [0017](../decisions/0017-main-owned-detachable-workbench-tabs.md) · [0087](../decisions/0087-background-project-browser.md) |
| [文档自动保存与 Tab 状态评估](document-autosave.md) | 已实现 | — |
| [CCLink Studio 文档编辑器](document-editor.md) | 已实现 | — |
| [文件类型支持分档与开发计划](file-type-support.md) | 已接入，专项待验 | — |
| [图片调研](image-research.md) | 仅存量草稿和历史任务，新建已下架 | [0014](../decisions/0014-global-web-account-catalog.md) · [0016](../decisions/0016-agent-web-account-execution.md) |
| [本地朗读](local-tts.md) | 已接入，专项待验 | — |
| [Markdown 自动配图](markdown-auto-illustration.md) | 已实现 | — |
| [Markdown 编辑器产品与架构审查及稳定化方案](markdown-editor-review-and-stabilization-plan.md) | 实施记录 | — |
| [Markdown S 级所见即所得编辑器](markdown-wysiwyg.md) | 已实现 | — |
| [平台自动化 — 路径选型与合规边界](platform-automation.md) | 部分实现 | — |
| [Studio 联网搜索](web-search.md) | 已接入，专项待验 | — |

## 5. EDA、结构设计与视频创作

| 功能 | 状态 | 相关 ADR |
| --- | --- | --- |
| [AI 自由建模（cad_run_script）](ai-free-modeling.md) | 已实现 | — |
| [Altium 原理图与 PCB 只读预览](altium-readonly-preview.md) | 已实现 | — |
| [CAD 转换插件与 STEP 预览](cad-conversion-plugins.md) | 部分实现 | — |
| [眼镜 STEP AI 简单修改](eyewear-step-ai-editing.md) | 已接入，专项待验 | — |
| [FPC 外形 AI 改版助手](fpc-shape-change-assistant.md) | 部分实现 | — |
| [硬件工作区与生产助手](hardware-workspace.md) | 部分实现 | — |
| [KiCad 电路板编辑器（MVP-3 摆放与从原理图更新 + MVP-4 布线与铺铜）](kicad-board-editor.md) | 已实现 | [0054](../decisions/0054-kicad-as-engine-studio-owns-windows.md) |
| [KiCad 原理图编辑器](kicad-schematic-editor.md) | 已实现 | [0054](../decisions/0054-kicad-as-engine-studio-owns-windows.md) |
| [KiCad 查看与生产文件导出](kicad-view-export.md) | 已实现 | [0054](../decisions/0054-kicad-as-engine-studio-owns-windows.md) |
| [零件设计 Tab](part-design-tab.md) | 部分实现 | [0035](../decisions/0035-work-modes-and-task-files.md) |
| [宣发视频工作台](promotional-video-workbench.md) | 部分实现 | — |
| [结构设计｜以 STEP 为核心的眼镜外壳调试](step-product-design.md) | 部分实现 | [0035](../decisions/0035-work-modes-and-task-files.md) |
| [视频创作：流程与自包含工程设计](video-creation-project-design.md) | 部分实现 | — |

## 6. 远程协作、云服务与设备

| 功能 | 状态 | 相关 ADR |
| --- | --- | --- |
| [Android 真机与 agent-device](agent-device.md) | 已实现 | [0044](../decisions/0044-adb-platform-tools-one-click.md) |
| [项目云服务 · Cloudflare](cloud-services.md) | 已实现 | — |
| [给已配对的 CodexHost 主机添加连接地址](codexhost-automatic-routes.md) | 已接入，专项待验 | [0045](../decisions/0045-codexhost-remote-workspace.md) · [0063 提案](../decisions/0063-codexhost-shared-desktop.md) |
| [CodexHost 远程项目与对话](codexhost-integration.md) | 已接入，专项待验 | [0045](../decisions/0045-codexhost-remote-workspace.md) · [0058](../decisions/0058-codexhost-remote-threads-as-session-list.md) · [0069](../decisions/0069-codexhost-turn-steer.md) · [0085](../decisions/0085-codexhost-workspace-git.md) · [0090 提案](../decisions/0090-codexhost-first-clone.md) · [0091](../decisions/0091-codexhost-terminal.md) |
| [实验性 cclink-agent 后端](experimental-cclink-agent-backend.md) | 实验，默认关闭 | [0018](../decisions/0018-experimental-cclink-agent-http-backend.md) · [0019](../decisions/0019-freeze-cclink-agent-runtime-unification.md) |
| [本地优先身份](local-first-identity.md) | 已实现 | [0009](../decisions/0009-single-studio-remote-service-boundary.md) |
| [远程 Mac 工作空间与桌面接入讨论记录](remote-mac-workspace-discussion.md) | noVNC 已接入，保留选型记录 | — |
| [个人微信只读收件箱](wechat-inbox.md) | 已接入，专项待验 | — |

## 7. 孵化与独立提案

| 功能 | 状态 | 相关 ADR |
| --- | --- | --- |
| [App 开发 v2](../design/app-development-2026-12-24/v2/baseline.md) | 部分实现。源码已有多个增量，[开发计划](../design/app-development-2026-12-24/v2/development-plan.md)早于最新代码，待负责会话同步。 | — |
| [AI 芯片工作台产品设计](ai-chip-workbench.md) | 提案，未实现 | — |
| [仿生大脑产品设计](bionic-brain.md) | 提案，未实现 | — |
| [公司推广与客户：产品愿景](company-marketing-product-vision.md) | 提案，未实现 | [0025](../decisions/0025-company-decision-records.md) |
| [全局资源统筹讨论记录](global-resources-discussion.md) | 提案，未实现 | [0036](../decisions/0036-global-resource-catalog-and-ai-exposure.md) |
| [机器人远程仿真与训练工作台讨论稿](robotics-remote-simulation-workbench.md) | 提案，未实现 | — |
| [CCLink Studio Slide Markdown — 轻量幻灯片格式方案](slide-markdown.md) | 提案，未实现 | — |
| [网站与账号重新设计（第一阶段：产品逻辑）](web-accounts-redesign.md) | 提案，未实现 | [0014](../decisions/0014-global-web-account-catalog.md) · [0016](../decisions/0016-agent-web-account-execution.md) |

[界面参考](assets/)保留原始截图和 HTML 样例。[Cloudflare 工作流示例](cloudflare-worker.yml.example)由云服务测试直接读取。

## 实验依据与未决提案

- [STEP 区外核验](ai-3d-edit-plan.md) · 待确认，保留几何实验与候选阈值。
- [眼镜框架产品假设](eyewear-frame-product-plan.md) · 材料、工艺及工厂交付要求待验证。
- [FreeCAD 单截面验收](eyewear-step-ai-editing-development-plan.md) · 历史实测，不能外推至通用编辑。
- [机位稿首版方案](camera-layout-development-plan.md) · 已实测本机渲染，上传与付费提交未验。
