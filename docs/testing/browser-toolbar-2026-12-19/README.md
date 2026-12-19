# 浏览器工具栏验收记录

2026-12-19 · macOS · CCLink Studio · [设计规格](../../design/browser-toolbar-2026-12-19/README.md)

## 验收方式

从仓库根目录运行 `node scripts/browser-page-actions-real-smoke.mjs`。脚本构建当前源码的主进程、preload、renderer，启动独立 Electron。用临时 HOME、userData、下载目录和回环 HTTP 服务，测试页面含慢请求、可编辑表单和长文。检查 userData 归属，保存 PNG 后按实际文件名删除，退出时回收本次临时根目录。未连接日常 Studio、个人网站账号或外部 Agent。

截图来自 Electron。工作台浮层打开时，网页位置展示原生页面的临时快照。独立工具栏图直接截取控件，另附 [WebContentsView 原始视口](./00-native-page.png)。系统对话框和外部应用未拍摄。

## 逐项复验

| 操作                                                          | 实测结果                                                                                                               | 截图                                                                             |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 1. 输入一个迟迟不响应的网址，点刷新位置的 ×                   | 停止后恢复刷新，保留原网页和已提交地址，无失败条                                                                       | [常态](./00-page.png) · [慢加载](./01-stop.png)                                  |
| 2. 输入草稿，不回车，点地址尾端的复制                         | 收到完整已提交网址，包含查询和锚点。草稿不变                                                                           | [复制反馈](./02-copy.png)                                                        |
| 3. 在更多中选择系统浏览器，先取消再确认                       | 确认内容包含完整网址。取消时没有交接，确认时交接原网址，原页保留                                                       | [更多菜单](./03-more.png)                                                        |
| 4. 在页面表单输入内容，保存账号，添加另一账号，再切回         | 两个账号分属不同 Profile。切回后使用原 WebContents，仍能读到未提交的输入                                               | [账号菜单](./04-accounts.png)                                                    |
| 5. 在当前页启动网页任务，暂停、继续、尝试终止、取消、确认终止 | 实际任务依次为运行、暂停、运行，取消确认后仍运行，确认后已终止且控件消失                                               | [运行](./05-task.png) · [接管](./05-paused.png) · [终止确认](./05-terminate.png) |
| 6. 查找「湖」并跳转，打印，再分别截取可见区域和整页           | 匹配 18 处。打印请求要求非静默，网页引擎成功生成 PDF。视口复制为 1664 × 1508，整页保存为 1664 × 3260，下载记录为已完成 | [查找](./06-find.png) · [视口](./06-visible.png) · [整页](./06-full.png)         |

## 空间与回归

- [320 px 更多菜单](./07-narrow.png)中可找回前进、收藏和下载。实测工具栏宽度和滚动宽度均为 320 px，高度 36 px。
- [草稿与任务并存](./07-task-draft.png)时保留保存、暂停和终止。[再叠加查找](./07-task-find.png)时计数进入底栏，查找输入宽 54 px，所有可见按钮均在边界内。
- [并入标签行](./07-compact.png)后缩窄窗口，自动恢复独立本页栏，拉宽后再次合并。历史子菜单可用 Esc 返回。
- 截图前后读取运行时诊断，均为桌面版、适宽、100%。编辑缩放百分比为 177 后按 Esc，适宽设置保留。
- 截图分别通过系统、自定义和每次询问模式写入并核对真实路径。删去自定义目录后回落系统目录，未重建原目录，记录包含回落原因。取消另存未产生新记录。系统选址结果由测试进程注入。
- [后台标签的右键菜单](./08-background.png)中，复制和外部打开返回了后台账号的网址。前台账号网址带有 `#top`，后台账号没有，验证了目标没有串页。
- [双栏操作](./08-split.png)中，右侧账号执行查找、可见区域预览、取消和打印，左侧网址保持不变。左右表单内容不同，预览只包含右页。原生 WebContents 报告 page zoom 为 1，网页 visualViewport.scale 为 1，滚动位置仍为 0。

## 实现与工程验证

- [本页栏和更多菜单](../../../src/renderer/src/components/workbench/BrowserToolbar.tsx)负责入口、折叠、暂停位置与查找。分栏与紧凑切换在 [Workbench](../../../src/renderer/src/components/workbench/Workbench.tsx)，[标签右键](../../../src/renderer/src/features/context-actions/domains/tab-context-actions.ts)复用统一上下文操作。
- [账号菜单](../../../src/renderer/src/components/workbench/BrowserAccountMenu.tsx)根据已绑定网站列出同站账号，由 [账号打开入口](../../../src/renderer/src/features/web-resources/web-resource-tab.ts)核对项目、账号、入口和 Profile。[任务控件](../../../src/renderer/src/components/workbench/BrowserTaskControls.tsx)读取现有任务状态并按任务 ID 操作。
- [BrowserManager](../../../src/main/browser/browser-manager.ts)核对窗口、项目、页面和导航代次，执行停止与打印。[网页操作](../../../src/main/browser/browser-page-actions.ts)负责网址交接和截图，使用一次性预览凭据，最长保留五分钟。[截图预览](../../../src/renderer/src/components/workbench/use-page-screenshot.tsx)只在用户选择输出后复制或保存。
- [可复跑的隔离脚本](../../../scripts/browser-page-actions-real-smoke.mjs)通过，相关 Vitest 16 个文件 214 项通过。覆盖停止与真实导航状态、来源校验、旧版继续任务调用、账号入口复用、截图凭据失效和既有下载行为。`pnpm typecheck`、`pnpm verify:context-actions`、`pnpm lint`、受影响文件 Prettier 检查通过。

## 自动化边界与真人复验

1. 剪贴板写入、外部确认和系统浏览器交接由测试进程截获，未改变系统剪贴板或启动默认浏览器。请在无敏感参数的测试页实际粘贴网址和图片，核对系统弹框取消与确认，并确认外部浏览器使用自身登录环境。
2. 打印边界转为同一 WebContents 的 `printToPDF`，核对 PDF 文件头。请在真实系统打印面板试取消、预览和存储为 PDF，核对只含网页。
3. 两个账号为本地测试账号，任务通过真实 BrowserTaskRuntime 启动。真实网站登录、重启后会话、Agent 写操作中断和网页事务接管仍需使用获授权的测试环境验收。
4. 请核对原生保存面板中的默认位置与取消体验。超限页面与已有调试连接应拒绝整页采集，仍可另选可见区域。
5. 部分轮次控制台记录了本地构建的 CSP 对 `ws://` 的警告，以及退出时辅助窗口重复释放的 `Object has been destroyed` 警告。未阻断测试和临时目录回收。
