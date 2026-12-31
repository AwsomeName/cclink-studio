# 设计与原型

[文档导航](../README.md) · [功能规格](../features/README.md) · [架构决策](../decisions/README.md)

先看目录中的产品逻辑与验收范围，再打开原型。截图、交互样例和设计中的成功状态只说明预期效果。实际支持范围以对应功能规格与测试记录为准。

## 一、未实现的独立产品域

- [AI 芯片工作台](ai-chip-workbench/)与[产品提案](../features/ai-chip-workbench.md)
- [仿生大脑](bionic-brain/)与[研究边界](../features/bionic-brain.md)
- [机器人远程仿真与训练工作台](../features/robotics-remote-simulation-workbench.md)保留讨论稿。

## 二、活跃开发、待确认与待真人验收

- App 开发 v2 **部分实现**。[基线](app-development-2026-12-24/v2/baseline.md)和[实施记录](app-development-2026-12-24/v2/implementation.md)可对照[工作台源码](../../src/renderer/src/features/app-development)。[开发计划](app-development-2026-12-24/v2/development-plan.md)早于源码中的多项增量，待负责会话同步。
- [本地会话委派验收](local-session-delegation-2026-12-27/README.md)对应 [ADR 0099 提案](../decisions/0099-local-session-delegation.md)。[项目督导 Bot](bot-supervisor-v1-2026-12-27/plan.md)分阶段推进。
- [文章发布草稿取消](article-publishing-cancel-2026-12-18/)需分开验证撤销、重开和提交结果。[全局搜索](global-search-2026-12-23/README.md)与[电子工程搜索](electronics-search-2026-12-24/README.md)共用入口。

### 远程、设备与云服务

- [主机管理工作台（顶栏固定入口 + SSH 管理）整体方案](hosts-hub-2026-12-25/README.md) · 2026-12-25 · [目录](hosts-hub-2026-12-25/)
- [CodexHost 远程项目的终端 Tab](codexhost-terminal-2026-12-24/README.md) · 2026-12-24 · [目录](codexhost-terminal-2026-12-24/)
- [在 CodexHost 上从 Git 新建项目](codexhost-git-clone-2026-12-24/README.md) · 2026-12-24 · [目录](codexhost-git-clone-2026-12-24/)
- [CodexHost 访问地址复制](codexhost-copy-address-2026-12-24/README.md) · 2026-12-24 · [目录](codexhost-copy-address-2026-12-24/)
- [在 Studio 查看 CodexHost 项目的 Git 状态](codexhost-workspace-git-2026-12-23/README.md) · 2026-12-23 · [目录](codexhost-workspace-git-2026-12-23/)
- [远程项目切换算力位](codexhost-handoff-2026-12-23/README.md) · 2026-12-23 · [目录](codexhost-handoff-2026-12-23/)
- [远程 Agent 使用本机 Web Tab](remote-web-tab-2026-12-22/README.md) · 2026-12-22 · [目录](remote-web-tab-2026-12-22/)
- [在 Studio 中使用现有 CodexHost Relay v2 链接](codexhost-relay-v2-2026-12-22/README.md) · 2026-12-22 · [目录](codexhost-relay-v2-2026-12-22/)
- [CodexHost 频繁重连与对话恢复方案](codexhost-delivery-2026-12-22/README.md) · 2026-12-22 · [目录](codexhost-delivery-2026-12-22/)
- [在组件管理中安装 CodexHost](codexhost-component-2026-12-22/README.md) · 2026-12-22 · [目录](codexhost-component-2026-12-22/)
- [Studio 云服务管理 · Cloudflare](cloud-services-2026-12-22/README.md) · 2026-12-22 · [目录](cloud-services-2026-12-22/)
- [本地与远程 Agent 读取已挂载的 Terminal](terminal-output-2026-12-21/README.md) · 2026-12-21 · [目录](terminal-output-2026-12-21/)
- [设置分拆提案 · CCLink 与 CodexHost](remote-settings-split-2026-12-21/README.md) · 2026-12-21 · [目录](remote-settings-split-2026-12-21/)
- [远程项目的侧栏与 Git 同步](remote-project-tools-2026-12-21/README.md) · 2026-12-21 · [目录](remote-project-tools-2026-12-21/)
- [远程项目缺少首页文件](remote-project-home-2026-12-21/README.md) · 2026-12-21 · [目录](remote-project-home-2026-12-21/)
- [远程设备与主机 · 整页交互与开发版验收](remote-devices-2026-12-21/README.md) · 2026-12-21 · [目录](remote-devices-2026-12-21/)
- [主机重启后远程仍可用 · 产品逻辑与原型](host-autostart-2026-12-21/README.md) · 2026-12-21 · [目录](host-autostart-2026-12-21/)
- [CCLink 远程设备与主机：产品与代码实现评估报告](cclink-remote-hosts-review-2026-12-21/mockup.html) · 2026-12-21 · [目录](cclink-remote-hosts-review-2026-12-21/)
- [在 Studio 里配对两台电脑](codexhost-studio-pairing-2026-12-19/README.md) · 2026-12-19 · [目录](codexhost-studio-pairing-2026-12-19/)
- [在 Studio 里用 CodexHost 打开 Codex](codexhost-launch-2026-12-19/README.md) · 2026-12-19 · [目录](codexhost-launch-2026-12-19/)
- [在另一台电脑上选项目文件夹](codexhost-folder-picker-2026-12-19/README.md) · 2026-12-19 · [目录](codexhost-folder-picker-2026-12-19/)
- [CodexHost 与本地 Agent 共用会话操作与审批规则](codexhost-approval-2026-12-18/README.md) · 2026-12-18 · [目录](codexhost-approval-2026-12-18/)
- [Studio 接续远端 Codex Desktop 原会话](codexhost-continue-2026-12-17/README.md) · 2026-12-17 · [目录](codexhost-continue-2026-12-17/)
- [远程设备与主机 · 统一管理 CodexHost 电脑](codexhost-machine-identity-2026-12-16/README.md) · 2026-12-16 · [目录](codexhost-machine-identity-2026-12-16/)
- [收件箱原型验收](wechat-inbox/README.md) · [目录](wechat-inbox/)

### Agent、会话与权限

- [本地会话委派 · 验收步骤](local-session-delegation-2026-12-27/README.md) · 2026-12-27
- [统一无状态督导 Bot 内核与项目级 Bot（V1）分阶段开发计划](bot-supervisor-v1-2026-12-27/plan.md) · 2026-12-27
- [Claude Agent SDK 隔离按需加载（方案 2B）分阶段改造清单](claude-sdk-isolation-2026-12-26/plan.md) · 2026-12-26
- [本机 agy 加入算力位菜单](agy-session-slot-2026-12-25/README.md) · 2026-12-25 · [目录](agy-session-slot-2026-12-25/)
- [项目会话的未读结果](session-unseen-result-2026-12-24/README.md) · 2026-12-24 · [目录](session-unseen-result-2026-12-24/)
- [项目会话置顶](session-pinning-2026-12-23/README.md) · 2026-12-23 · [目录](session-pinning-2026-12-23/)
- [运行时切换权限](permission-next-turn-2026-12-21/README.md) · 2026-12-21 · [目录](permission-next-turn-2026-12-21/)
- [工作区外本机文件 · 统一产品与工程规则（唯一规则源）](local-external-files-2026-12-21/) · 2026-12-21
- [「本机 Claude 用量卡片」产品逻辑重评估](local-claude-quota-card-2026-12-21/mockup.html) · 2026-12-21 · [目录](local-claude-quota-card-2026-12-21/)
- [本机 Codex 按次下载并离线安装 npm 依赖](codex-npm-install-2026-12-21/README.md) · 2026-12-21 · [目录](codex-npm-install-2026-12-21/)
- [Bot 主页与交办体验重设计](bot-home-2026-12-21/README.md) · 2026-12-21 · [目录](bot-home-2026-12-21/)
- [自动（AI 自评） · 全机访问与风险审批](auto-machine-access-2026-12-21/README.md) · 2026-12-21 · [目录](auto-machine-access-2026-12-21/)
- [本机 Codex 命令审批与诊断](codex-command-approval-2026-12-20/README.md) · 2026-12-20 · [目录](codex-command-approval-2026-12-20/)
- [Studio 设置改版 · 一把密钥，多种用途](studio-connections-2026-12-19/README.md) · 2026-12-19 · [目录](studio-connections-2026-12-19/)
- [会话中改变方向](session-steer-2026-12-18/README.md) · 2026-12-18 · [目录](session-steer-2026-12-18/)
- [同一个会话里换 Agent](session-handoff-2026-12-18/README.md) · 2026-12-18 · [目录](session-handoff-2026-12-18/)
- [在 Studio 使用本机 OpenCode](opencode-2026-12-18/README.md) · 2026-12-18 · [目录](opencode-2026-12-18/)

### 工程、内容与发布

- 视频工作台 v2（定稿，新建直接进入工作台） · [说明](video-workbench-redesign-2026-12-26-v2/reference.md) · [交互原型](video-workbench-redesign-2026-12-26-v2/index.html) · [功能规格](../features/promotional-video-workbench.md)
- 视频工作台 v1（旧版对照，轻量起步页已撤回） · [说明](video-workbench-redesign-2026-12-26/reference.md) · [交互原型](video-workbench-redesign-2026-12-26/index.html) · [功能规格](../features/promotional-video-workbench.md)
- [宣发投稿 · agy 独立产品提案](editorial-agy-2026-12-24/README.md) · 2026-12-24 · [目录](editorial-agy-2026-12-24/)
- [双渠道投稿、宣发与手机设备管理](dual-channel-2026-12-24/README.md) · 2026-12-24 · [目录](dual-channel-2026-12-24/)
- [从创作到投递与运营](distribution-operations-agy-2026-12-24/README.md) · 2026-12-24 · [目录](distribution-operations-agy-2026-12-24/)
- [Studio 视频创作重设计 · 先看一版，再一起改](video-editing-2026-12-22/README.md) · 2026-12-22 · [目录](video-editing-2026-12-22/)
- [PCB 协作与手册核对](pcb-assist-2026-12-22/product-logic.md) · 2026-12-22 · [目录](pcb-assist-2026-12-22/)
- [查看 PCB · 看着 Agent 把板画出来](pcb-live-view-2026-12-21/product-logic.md) · 2026-12-21 · [目录](pcb-live-view-2026-12-21/)
- [工作模式 · 视频创作与文章发布](media-work-modes-2026-12-20/README.md) · 2026-12-20 · [目录](media-work-modes-2026-12-20/)
- [写稿、投稿与宣发](editorial-promotion-2026-12-20/README.md) · 2026-12-20 · [目录](editorial-promotion-2026-12-20/)
- [取消未开始的文章发布任务](article-publishing-cancel-2026-12-18/README.md) · 2026-12-18 · [目录](article-publishing-cancel-2026-12-18/)
- [镜腿试配 · 弯曲走线与开合干涉](temple-motion-2026-12-16/README.md) · 2026-12-16 · [目录](temple-motion-2026-12-16/)
- [跨铰链软线的拉力与开合寿命](hinge-load-2026-12-16/README.md) · 2026-12-16 · [目录](hinge-load-2026-12-16/)
- [镜腿开合时的跨铰链软线检查](hinge-cable-2026-12-16/README.md) · 2026-12-16 · [目录](hinge-cable-2026-12-16/)
- [AI 眼镜从工程改版到推广与经营](ai-glasses-suite-2026-11-26/README.md) · 2026-11-26 · [目录](ai-glasses-suite-2026-11-26/)
- [视频创作 · 已确认的 Agy 第四版](video-creation-v4/README.md)

### 工作台、搜索与空间

- [Studio 设置固定空间与声明式配置分阶段开发计划](settings-workspace-2026-12-26/plan.md) · 2026-12-26
- [底栏版本入口](status-bar-version-2026-12-25/README.md) · 2026-12-25 · [目录](status-bar-version-2026-12-25/)
- [Studio 左侧栏真实截图参考记录（reference.md）](sidebar-navigation-fold-2026-12-25/index.html) · 2026-12-25 · [目录](sidebar-navigation-fold-2026-12-25/)
- [会话在侧栏和中间保持一致](unified-session-view-2026-12-24/README.md) · 2026-12-24 · [目录](unified-session-view-2026-12-24/)
- [Studio 设置 · 23 页交互原型](settings-navigation-2026-12-24/README.md) · 2026-12-24 · [目录](settings-navigation-2026-12-24/)
- [设置分组](settings-groups-2026-12-24/index.html) · 2026-12-24 · [目录](settings-groups-2026-12-24/)
- [全局搜索中的电子工程资源](electronics-search-2026-12-24/README.md) · 2026-12-24 · [目录](electronics-search-2026-12-24/)
- [会话里粘贴长文本](conversation-long-paste-2026-12-24/README.md) · 2026-12-24 · [目录](conversation-long-paste-2026-12-24/)
- [App 开发 · 产品基线](app-development-2026-12-24/README.md) · 2026-12-24 · [目录](app-development-2026-12-24/)
- [普通定时任务的联网搜索](scheduled-task-search-2026-12-23/README.md) · 2026-12-23 · [目录](scheduled-task-search-2026-12-23/)
- [项目栏混合排序](project-strip-order-2026-12-23/README.md) · 2026-12-23 · [目录](project-strip-order-2026-12-23/)
- [我的空间 · 记忆](personal-memory-2026-12-23/README.md) · 2026-12-23 · [目录](personal-memory-2026-12-23/)
- [Studio 全局搜索交互原型](global-search-2026-12-23/README.md) · 2026-12-23 · [目录](global-search-2026-12-23/)
- [在 Studio 粘贴 Finder 文件](finder-paste-2026-12-23/README.md) · 2026-12-23 · [目录](finder-paste-2026-12-23/)
- [发声标签页与项目小喇叭](audible-tabs-2026-12-31/README.md) · 2026-12-31 · [目录](audible-tabs-2026-12-31/)
- [切换项目后，Agent 继续在原项目开网页](background-project-browser-2026-12-23/README.md) · 2026-12-23 · [目录](background-project-browser-2026-12-23/)
- [联网搜索服务与搜索策略](web-search-providers-2026-12-22/README.md) · 2026-12-22 · [目录](web-search-providers-2026-12-22/)
- [更新时停止指定任务并重启](update-active-tasks-2026-12-22/README.md) · 2026-12-22 · [目录](update-active-tasks-2026-12-22/)
- [重开 Studio 设置时回到上次位置](settings-resume-2026-12-22/README.md) · 2026-12-22 · [目录](settings-resume-2026-12-22/)
- [项目会话侧栏第四版](project-sessions-agy-2026-12-22/README.md) · 2026-12-22 · [目录](project-sessions-agy-2026-12-22/)
- [项目管理 · 看图提问](project-hub-images-2026-12-22/README.md) · 2026-12-22 · [目录](project-hub-images-2026-12-22/)
- [工作台个性化与桌面替身](desktop-alias-2026-12-22/README.md) · 2026-12-22 · [目录](desktop-alias-2026-12-22/)
- [左上角「全部」与自定义能力](workspace-capabilities-2026-12-21/README.md) · 2026-12-21 · [目录](workspace-capabilities-2026-12-21/)
- [切页栏「＋」打开文件夹、浏览本机文件](tab-open-folder-2026-12-21/README.md) · 2026-12-21 · [目录](tab-open-folder-2026-12-21/)
- [STUDIO_HOME.md v2 · 统一项目主页](studio-home-v2-2026-12-21/README.md) · 2026-12-21 · [目录](studio-home-v2-2026-12-21/)
- [左栏快捷入口高度（原型已确认）](sidebar-shortcuts-height-2026-12-21/README.md) · 2026-12-21 · [目录](sidebar-shortcuts-height-2026-12-21/)
- [项目首页、应用与后台分开](project-home-apps-services-2026-12-21/README.md) · 2026-12-21 · [目录](project-home-apps-services-2026-12-21/)
- [我的空间 · 计划侧栏](personal-plans-2026-12-21/README.md) · 2026-12-21 · [目录](personal-plans-2026-12-21/)
- [我的空间 · 同步页改版](my-space-sync-2026-12-21/README.md) · 2026-12-21 · [目录](my-space-sync-2026-12-21/)
- [交办保留左栏顶部，按工作模式联动三栏](handoff-work-mode-2026-12-21/README.md) · 2026-12-21 · [目录](handoff-work-mode-2026-12-21/)
- [用标准 Git 远端管理自动同步](git-origin-sync-2026-12-21/product-logic.md) · 2026-12-21 · [目录](git-origin-sync-2026-12-21/)
- [macOS「打开方式」设为 CCLink Studio · 产品逻辑设计](finder-open-with-2026-12-21/product-logic.md) · 2026-12-21 · [目录](finder-open-with-2026-12-21/)
- [项目应用与服务托管](workspace-hosting-2026-12-20/README.md) · 2026-12-20 · [目录](workspace-hosting-2026-12-20/)
- [工作台右上角与会话标题栏](studio-topbar-2026-12-20/README.md) · 2026-12-20 · [目录](studio-topbar-2026-12-20/)
- [本地项目首页工具栏](project-home-toolbar-2026-12-20/README.md) · 2026-12-20 · [目录](project-home-toolbar-2026-12-20/)
- [项目记忆增量检查与标签页 CPU 归属](memory-and-tab-cpu-2026-12-20/README.md) · 2026-12-20 · [目录](memory-and-tab-cpu-2026-12-20/)
- [Markdown 默认打开可编辑正文](markdown-default-body-2026-12-20/README.md) · 2026-12-20 · [目录](markdown-default-body-2026-12-20/)
- [Studio 快捷键方案 · macOS](keyboard-shortcuts-macos-2026-12-20/README.md) · 2026-12-20 · [目录](keyboard-shortcuts-macos-2026-12-20/)
- [自定义工作模式 · 产品评估](custom-work-modes-2026-12-20/README.md) · 2026-12-20 · [目录](custom-work-modes-2026-12-20/)
- [同站标签默认共享登录](browser-shared-login-2026-12-20/README.md) · 2026-12-20 · [目录](browser-shared-login-2026-12-20/)
- [关闭项目与清理后台工作](background-work-cleanup-2026-12-20/README.md) · 2026-12-20 · [目录](background-work-cleanup-2026-12-20/)
- [项目对话窗口统一重构方案](unified-project-chat-2026-12-19/README.md) · 2026-12-19 · [目录](unified-project-chat-2026-12-19/)
- [Studio 文件打开与预览统一方案](unified-file-preview-2026-12-19/README.md) · 2026-12-19 · [目录](unified-file-preview-2026-12-19/)
- [空间定制 Agent：入口与能力改版（待确认）](space-agent-2026-12-19/README.md) · 2026-12-19 · [目录](space-agent-2026-12-19/)
- [从 Studio 打开原版管理后台 · 实施计划](project-entry-2026-12-19/index.html) · 2026-12-19 · [目录](project-entry-2026-12-19/)
- [项目应用 · 统一新建、打开与停用](project-app-2026-12-19/README.md) · 2026-12-19 · [目录](project-app-2026-12-19/)
- [浏览器工具栏 · 六项操作设计](browser-toolbar-2026-12-19/README.md) · 2026-12-19 · [目录](browser-toolbar-2026-12-19/)
- [两台 Mac 共用一个 CCLink 账号](mac-sync-2026-12-18/README.md) · 2026-12-18 · [目录](mac-sync-2026-12-18/)
- [一套提醒，两个入口，Markdown 保存约定](mac-notifications-2026-12-18/README.md) · 2026-12-18 · [目录](mac-notifications-2026-12-18/)
- [图片原画质发送与输入框确认](image-clarity-2026-12-18/README.md) · 2026-12-18 · [目录](image-clarity-2026-12-18/)
- [自定义空间 · 技术评估](custom-workspace-2026-12-18/README.md) · 2026-12-18 · [目录](custom-workspace-2026-12-18/)
- [自定义空间连接后台服务 · demo-admin 试点](custom-space-api-2026-12-18/README.md) · 2026-12-18 · [目录](custom-space-api-2026-12-18/)
- [各项目自己的首页 · 设计提案](workspace-home-2026-12-17/README.md) · 2026-12-17 · [目录](workspace-home-2026-12-17/)
- [Studio 录屏与延时摄影](studio-recording-2026-12-17/README.md) · 2026-12-17 · [目录](studio-recording-2026-12-17/)
- [打开与新建项目](project-open-2026-12-17/README.md) · 2026-12-17 · [目录](project-open-2026-12-17/)
- [Studio 商业消息渠道评估](business-channels-2026-12-17/README.md) · 2026-12-17 · [目录](business-channels-2026-12-17/)
- [项目管理 · 研发总览、产品与研发项目](project-management-2026-12-16/README.md) · 2026-12-16 · [目录](project-management-2026-12-16/)
- [项目记忆](workspace-memory/)

## 三、受代码、脚本或决策引用的历史设计

- [Studio 与「我的空间」独立应用的边界设计](personal-space-app-2026-12-15/README.md) · 2026-12-15 · [目录](personal-space-app-2026-12-15/)
- [左侧栏与产品入口整体评估](navigation-review-2026-12-14/README.md) · 2026-12-14 · [目录](navigation-review-2026-12-14/)
- [我的空间首页](my-space-home-2026-12-13/mockup.html) · 2026-12-13 · [目录](my-space-home-2026-12-13/)
- [饮食记录](my-space-diet-2026-12-13/) · 2026-12-13
- [在 Studio 里设计电路：KiCad 作后台引擎（产品逻辑）](kicad-native-design-2026-12-12/product-logic.md) · 2026-12-12 · [目录](kicad-native-design-2026-12-12/)
- [任务：按《产品设计原则与边界》定稿重做效果图](affair-board-redesign-2026-12-12/) · 2026-12-12
- [CCLink Studio「添加主机 → CodexHost 配对」全流程重设计](codexhost-pairing-flow-2026-12-09/README.md) · 2026-12-09 · [目录](codexhost-pairing-flow-2026-12-09/)
- [CCLink Studio 设置导航与远程主机配对入口 UX 评审方案](remote-host-entry-2026-12-08/README.md) · 2026-12-08 · [目录](remote-host-entry-2026-12-08/)
- [Bot 实例绑定项目空间：收敛方案与缺口治理（v2，2026-12-08）](bot-project-boundary-2026-12-08/README.md) · 2026-12-08 · [目录](bot-project-boundary-2026-12-08/)
- [Agent 找到的图片：保存位置 / 右键保存 / Cmd+C 复制 — 产品与架构设计](agent-image-save-copy-2026-12-08/README.md) · 2026-12-08 · [目录](agent-image-save-copy-2026-12-08/)
- [原理图清晰阅读与智能整理（.SchDoc / .kicad_sch）产品逻辑设计](schematic-viewer-2026-12-07/product-logic.md) · 2026-12-07 · [目录](schematic-viewer-2026-12-07/)
- [运行时额度状态栏 · 评估与重设计方案（v3：图标化、迫切度选窗与快捷刷新）](runtime-quota-statusbar-v3-2026-12-07/README.md) · 2026-12-07 · [目录](runtime-quota-statusbar-v3-2026-12-07/)
- [会话 Agent 委派本机 agy · 方案](agy-delegation-2026-12-07/README.md) · 2026-12-07
- [Agent 文件移动 / 重命名 / 建目录工具：产品逻辑与架构设计](agent-file-move-tool-2026-12-07/product-logic.md) · 2026-12-07
- [语音输入 · 产品体验逻辑设计](voice-input-2026-12-06/README.md) · 2026-12-06 · [目录](voice-input-2026-12-06/)
- [运行时额度查看入口（页面 + 逻辑）· 设计](runtime-quota-2026-12-06/README.md) · 2026-12-06 · [目录](runtime-quota-2026-12-06/)
- [Git同步设置](git-sync-settings-2026-12-06/) · 2026-12-06
- [在 Studio 里和 CodexHost 上的 Agent 对话 · 产品逻辑设计](codexhost-conversation-2026-12-06/README.md) · 2026-12-06 · [目录](codexhost-conversation-2026-12-06/)
- [Bot 专属对话：和基础会话部分统一（设计稿）](bot-affair-chat-2026-12-06/README.md) · 2026-12-06 · [目录](bot-affair-chat-2026-12-06/)
- [左边 Bot、右边会话列表，交办归项目（2026-12-05，第三版，待确认效果图）](owner-topbar-nav-2026-12-05/README.md) · 2026-12-05 · [目录](owner-topbar-nav-2026-12-05/)
- [顶栏左侧「项目导览」按钮交互设计（2026-12-05）](left-project-nav-2026-12-05/README.md) · 2026-12-05 · [目录](left-project-nav-2026-12-05/)
- [AI 员工界面：按即时通讯来做（2026-12-04）](owner-im-2026-12-04/README.md) · 2026-12-04 · [目录](owner-im-2026-12-04/)
- [算力位看板（第一版，只读）· 设计](compute-slots-board-2026-12-04/README.md) · 2026-12-04 · [目录](compute-slots-board-2026-12-04/)
- [工作模式展开与工具去重（2026-12-03）](work-entry-2026-12-03/README.md) · 2026-12-03 · [目录](work-entry-2026-12-03/)
- [Owner 第一刀 · 效果图（Claude 与 agy 各一份）](owner-first-slice-2026-12-03/README.md) · 2026-12-03 · [目录](owner-first-slice-2026-12-03/)
- [项目日志](project-journal-2026-12-02/mockup.html) · 2026-12-02 · [目录](project-journal-2026-12-02/)
- [Owner 接入工作台 · 左栏归侧栏，右栏归 Agent 面板](owner-in-workbench-2026-12-01/README.md) · 2026-12-01 · [目录](owner-in-workbench-2026-12-01/)
- [三种工作模式设计图（2026-11-30）](work-modes-2026-11-30/README.md) · 2026-11-30 · [目录](work-modes-2026-11-30/)
- [项目同步方式选择](project-sync-choice-2026-11-30/) · 2026-11-30
- [我的空间心理记录](my-space-mind-2026-11-30/mockup.html) · 2026-11-30 · [目录](my-space-mind-2026-11-30/)
- [Agent 关联当前页面 · 产品逻辑](agent-current-page-2026-11-30/product-logic.md) · 2026-11-30 · [目录](agent-current-page-2026-11-30/)
- [我的空间事务](my-space-affairs-2026-11-27/mockup.html) · 2026-11-27 · [目录](my-space-affairs-2026-11-27/)
- [我的空间 · 科技日报：方案评估与效果稿](techdaily-2026-11-25/README.md) · 2026-11-25 · [目录](techdaily-2026-11-25/)
- [财务与健康](my-space-finance-health-2026-11-25/mockup.html) · 2026-11-25 · [目录](my-space-finance-health-2026-11-25/)
- [Markdown表格操作](markdown-table-feishu-2026-11-25/mockup.html) · 2026-11-25
- [图片尺寸与多模态输入](markdown-image-size-multimodal-2026-11-25/mockup.html) · 2026-11-25
- [项目同步效果稿](project-sync-2026-11-24/README.md) · 2026-11-24 · [目录](project-sync-2026-11-24/)
- [关闭项目](project-close-2026-11-24/mockup.html) · 2026-11-24 · [目录](project-close-2026-11-24/)
- [新建GitHub仓库](github-new-repo-2026-11-24/mockup.html) · 2026-11-24 · [目录](github-new-repo-2026-11-24/)
- [日记日视图](diary-day-view-2026-11-24/mockup.html) · 2026-11-24 · [目录](diary-day-view-2026-11-24/)
- [公司首页效果稿：帮我想清楚一个问题](company-home-decision-2026-11-22/README.md) · 2026-11-22 · [目录](company-home-decision-2026-11-22/)
- [Studio 产品设计修订：有类型的项目，与独立的工作版面](workbench-modes-2026-11-18/product-design.md) · 2026-11-18 · [目录](workbench-modes-2026-11-18/)
- [我的空间 · 产品功能与逻辑（第二版）](personal-diary-space-2026-11-17/product-logic.md) · 2026-11-17 · [目录](personal-diary-space-2026-11-17/)
- [Owner 0.1 · 事务工作模式](owner-0.1/README.md) · [目录](owner-0.1/)

## 四、早期方案与版本对照

- [左下角底栏重做：效果图要求](status-bar-left-2026-12-14/mockup.html) · 2026-12-14 · [目录](status-bar-left-2026-12-14/)
- [网站账号改版](web-accounts-redesign-2026-12-13/mockup.html) · 2026-12-13 · [目录](web-accounts-redesign-2026-12-13/)
- [两行顶栏设计说明](tab-two-rows-2026-12-13/README.md) · 2026-12-13 · [目录](tab-two-rows-2026-12-13/)
- [左侧栏整体设计](sidebar-redesign-2026-12-13/README.md) · 2026-12-13 · [目录](sidebar-redesign-2026-12-13/)
- [KiCad 原生编辑：补齐专业能力（产品逻辑，待确认）](kicad-pro-editing-2026-12-13/product-logic.md) · 2026-12-13 · [目录](kicad-pro-editing-2026-12-13/)
- [远程桌面选择显示器：协议验证记录（2026-12-11）](remote-desktop-display-select-2026-12-11/README.md) · 2026-12-11 · [目录](remote-desktop-display-select-2026-12-11/)
- [工作台分栏](workbench-split-2026-12-06/mockup.html) · 2026-12-06 · [目录](workbench-split-2026-12-06/)
- [Owner 来源不够时的决定 · 设计稿](owner-blocked-scope-2026-11-28/README.md) · 2026-11-28 · [目录](owner-blocked-scope-2026-11-28/)
- [Owner 联网取证 · 设计稿](owner-web-evidence-2026-11-27/README.md) · 2026-11-27 · [目录](owner-web-evidence-2026-11-27/)
- [公司首页效果稿：直接销售与售后](company-home-aftersales-2026-11-22/README.md) · 2026-11-22 · [目录](company-home-aftersales-2026-11-22/)
- [我的空间 / 我的公司效果图](personal-company-spaces/README.md) · [目录](personal-company-spaces/)
- [模型用量](model-usage/)
- [眼镜STEP修改](eyewear-step-ai-editing/)
- [公司工作空间效果稿](company-workspace/README.md) · [目录](company-workspace/)
- [账目工作台设计示意](company-accounts/README.md) · [目录](company-accounts/)
- [Studio 直接添加 CCLink 主机](cclink-host-pairing/README.md) · [目录](cclink-host-pairing/)
- [结构设计方案｜在同一副眼镜上改外形、调结构](cad-blender-roundtrip/README.md) · [目录](cad-blender-roundtrip/)
- [Agent 后续消息操作效果图](agent-follow-up-actions/README.md) · [目录](agent-follow-up-actions/)

[Markdown 编辑体验评估](markdown-review-2026-12-08.md#核心结论executive-summary)记录当时的输入法、快捷键与保存问题。当前检查见[稳定性矩阵](../testing/markdown-stability-matrix.md)。

## 早期实验、样本与待决细节

下列交互只供追溯，未决选项须单独确认。实际行为以对应规格和代码为准。

- [旧活动栏测量](activity-bar-text-navigation/README.md) · [输入区备选布局](agent-chat-chrome-2026-12-07/product-logic.md) · [表格控件留白选项](markdown-table-gutter-2026-11-26/mockup.html)
- [标签图标方案](tab-icon-identity-2026-11-26/mockup.html) · [关闭与恢复方案](tab-reopen-history-2026-11-30/mockup.html) · [公司首页覆盖度评估](company-dashboard-2026-11-22/README.md)
- [远程桌面概念图](remote-mac-novnc-tab-concept.png) · [跨端预览对照样本](codexhost-remote-project-open-2026-12-09/README.md) · [OpenCode 三种来源及未验项](opencode-providers-2026-12-19/README.md)
- 9 月视频[首步实机与后三页骨架](video-creation-step-one/README.md)。另有同期目标效果图，不能当作实测记录：[稿件](video-workflow-2026-09-29/01-script.png)、[分镜](video-workflow-2026-09-29/02-scenes.png)、[声音](video-workflow-2026-09-29/03-audio.png)、[导出](video-workflow-2026-09-29/04-export.png)。
