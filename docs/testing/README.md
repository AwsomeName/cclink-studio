# 功能测试与验收证据

[文档导航](../README.md) · [日常操作与发布手册](../ops/README.md)

本目录维护功能回归矩阵、事故复测和模块真机证据。日常发版、全局库存与跨模块阶段退出归 ops。阅读记录时先核对版本、设备、账号与未验项。新一轮需重新记录实际操作、失败路径和证据。

## 浏览器不可回归项

| 复测入口 | 检查重点 |
| --- | --- |
| [44 项按需自动化库存](browser-on-demand-automation.md) | 按工具逐项核对页面绑定、接管与降级 |
| [30% 缩放锁死](browser-fit-width-30-percent.md) | 新开、页内导航、拉宽面板、手动恢复和重启，核对实际页面比例 |
| [标签栏被原生层遮挡](browser-tab-bar-native-view-occlusion.md) | 检查真实视图边界和点击落点 |
| [Playwright 与 CDP 断线恢复](browser-playwright-cdp-recovery.md) | 断线后核对正确页面与自动化连接，不能借用另一标签 |

## 浏览器、登录与下载

- [AI 工作浏览器 v0.1 测试手册](ai-work-browser-v0.1.md)
- [智谱 BigModel 登录的第二层身份验证失败](browser-bigmodel-login.md)
- [内嵌浏览器适宽锁死 30%：事故与回归门禁](browser-fit-width-30-percent.md)
- [HTTP Basic 认证：记住账号密码](browser-http-auth-remember.md)
- [内嵌浏览器 HTTP Basic Auth 登录被取消：缺陷记录与修复方案](browser-http-basic-auth.md)
- [本地地址导航回归](browser-local-address.md)
- [浏览器按需接管验收清单](browser-on-demand-automation.md)
- [按需接管第 0、1 阶段验证记录](browser-on-demand-stage-0-1.md)
- [按需接管第 2 阶段验证记录](browser-on-demand-stage-2.md)
- [按需接管第 3 阶段验证记录](browser-on-demand-stage-3.md)
- [按需接管第 4 阶段验证记录](browser-on-demand-stage-4.md)
- [按需接管第 5 阶段验证记录](browser-on-demand-stage-5.md)
- [按需接管第 6 阶段工作台验证与切换评估](browser-on-demand-stage-6.md)
- [Browser Playwright/CDP 断线后无法恢复：最小修复方案](browser-playwright-cdp-recovery.md)
- [普通浏览器原地保存账号验收](browser-session-mode-separation.md)
- [内嵌浏览器覆盖 Tab 栏与远程项目状态误判事故](browser-tab-bar-native-view-occlusion.md)
- [浏览器工具栏验收记录](browser-toolbar-2026-12-19/README.md)
- [浏览器工具栏与新建入口验收](browser-toolbar-new-entry.md)
- [「设置里选择默认下载保存位置」独立真机验收记录](download-location-2026-12-08/README.md)
- [一次性网站账号迁移](manual-web-account-transfer.md)

## 文章发布与网页事务

- [第196天六平台发布现场记录（2026-09-28，6/6已发布并公开核验）](article-day196-2026-09-28.md)
- [文章发布中断恢复测试清单](article-publishing-runtime-convergence.md)
- [六平台固定版本稳定性验收](article-publishing-stability-2026-09-28.md)
- [WebAffairService 分批拆分验收](web-affair-service-refactor.md)

## 会话、运行时与权限

- [Agent 后续消息操作验收](agent-follow-up-actions.md)
- [Agent 大图片输入验收](agent-image-input.md)
- [会话消息队列验收记录](agent-message-queue.md)
- [API Key 与连接验收](api-key-connections.md)
- [Studio 自主任务自动选择 Agent](automatic-task-agent-selection.md)
- [Studio 与本机 Claude 登录隔离](claude-auth-isolation.md)
- [默认本地 Codex 验收](codex-default-local-agent.md)
- [Codex 启动诊断与首次失败后重选 Agent](codex-diagnostics-and-runtime-retry.md)
- [本地已关闭会话删除验收](local-session-delete.md)
- [验收单条超大回复的保存与恢复](oversized-conversation-message.md)
- [Owner 对话 · 真人验收](owner-chat/README.md)
- [Owner 第一刀「负责人上岗」验收](owner-slice-1.md)
- [Owner v2 · Ibex 真人验收](owner-workbench-sidebar.md)
- [远程 Agent 统一权限验收](remote-agent-permissions.md)
- [远程会话重启恢复回归](remote-conversation-restore.md)
- [远程会话列表、停止与删除验收](remote-session-controls.md)

## 项目、空间、公司与周期任务

- [公司账目首版验收](company-accounts-v1-acceptance.md)
- [公司首页 · 经营决策卡真人验收](company-decision-card.md)
- [公司经营默认空间入口验收](company-default-workspace-entry.md)
- [公司首页 v1 验收（直接销售与售后）](company-home-v1.md)
- [公司工作空间第一批验收](company-workspace-first-loop.md)
- [默认工作空间与业务数据验收](default-workspace-data-acceptance.md)
- [默认工作空间第一批实现与验收](default-workspace-first-batch.md)
- [双固定入口与旧公司资料接回验收](personal-company-spaces.md)
- [我的空间：日记、计划、定时整理与 Git 验收](personal-diary.md)
- [项目同步验收](project-sync.md)
- [定时任务默认 Codex 回归](scheduled-task-codex.md)
- [科技日报验收](techdaily.md)
- [项目类型、资料接回与工作版面：真实应用验收](typed-workspaces-2026-11-19.md) · 历史证据，2026-11-19，v0.2.1，不代表当前固定空间验收
- [专业版面、配置与长任务专项验收](typed-workspaces-followup-2026-11-19.md) · 历史证据，2026-11-19，v0.2.1，不代表当前固定空间验收
- [项目类型分支与 main 组合回归](typed-workspaces-main-integration-2026-11-19.md) · 历史证据，2026-11-19，f0510b39 与 9c70c44e 组合，不代表当前固定空间验收
- [工作空间级布局记忆：验证与验收](workspace-layout-memory.md)

## 文档、搜索与工作台

- [Altium 只读预览真实文件验收](altium-readonly-preview.md)
- [全局搜索 V4 实机验收](global-search-v4/README.md)
- [Phase 1 真实 Electron 应用验收报告：图片保存 / 右键保存 / ⌘C 复制](image-save-copy-2026-12-08/README.md)
- [本地朗读验收](local-tts.md)
- [Markdown A1-A9 真实应用验收（2026-11-25）](markdown-a1-a9-acceptance-2026-11-25.md)
- [Markdown 稳定性回归矩阵](markdown-stability-matrix.md)
- [Markdown 表格飞书式编辑 真实应用验收（2026-11-26）](markdown-table-feishu-acceptance-2026-11-26.md)
- [底栏布局与日期时间验收](status-bar-clock.md)
- [联网搜索（DeepSeek）首版验收](web-search-v1.md)
- [网站账号与网页事务启动失败诊断](web-service-startup-diagnostics.md)
- [Windows x64 测试安装包](windows-test-package.md)

- [定时任务每日日志模板兜底验收](scheduled-task-fallback-2026-09-22.md) · 历史证据，2026-09-22 内容拒绝回归

- [项目网页恢复与标签固定（2026-09-22）](tab-persistence-and-pinning-2026-09-22.md) · 历史证据，2026-09-22 真实页面恢复
