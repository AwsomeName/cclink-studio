# 三种工作模式设计图（2026-11-30）

设计示意，数据虚构，不代表已实现。方案记录见[项目备忘](../../project-memo.md)「2026-11-30 · 三种工作模式」。源文件：[mockup.html](./mockup.html)（`?screen=project|short|long`）。

| 图                                                           | 内容                                                                                                                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [1-project-mode.png](./1-project-mode.png)                   | 项目模式：左栏顶部切换条（项目 / 短工作 / 长期任务）；右键资源「对它开始短工作」「为它建长期任务」；项目首页显示两种模式的状态；Owner 留在顶栏                 |
| [2-short-work.png](./2-short-work.png)                       | 短工作模式：左栏顶部是本项目短工作清单（不设单独列表页），下面是当前这件的资源和要求；中间是专用界面；右侧是这件短工作的 Agent                                 |
| [3-long-term-task.png](./3-long-term-task.png)               | 长期任务模式：左栏列出全部长期任务，以及当前这件的触发方式、绑定资源、长期规则、积累的经验；中间是每次运行的结果，可转成短工作或交给 Owner；右侧可调整长期规则 |
| [4-sidebar-overview.png](./4-sidebar-overview.png)           | 侧栏总览：原有导航保留，新增「工作模式」一组；项目首页加两种模式的状态与新建                                                                                   |
| [5-sidebar-in-short-work.png](./5-sidebar-in-short-work.png) | 进入短工作：原导航收成图标条，右侧为模式面板（清单 + 当前这件）；点「文件」等为临时查看                                                                        |
| [6-new-short-work.png](./6-new-short-work.png)               | 新建短工作：中间填表，左侧清单显示「填写中」，项目助手帮忙填                                                                                                   |
| [7-new-long-term-task.png](./7-new-long-term-task.png)       | 新建长期任务：职责、资源（默认只读）、触发（复用定时任务）、发现问题时的处理、长期规则                                                                         |

第 4–7 张源文件：[sidebar.html](./sidebar.html)（`?screen=overview|short|newshort|newlong`）。第 1–3 张的左上角切换条方案已被第 4–5 张的导航分组方案取代。

## 任务文件（第 8–11 张）

方案见 [三种工作模式与任务文件](../../features/work-modes.md)。源文件：[tasks.html](./tasks.html)（`?screen=tree|wkdoc|raw|ltdoc`）。

| 图                                               | 内容                                                            |
| ------------------------------------------------ | --------------------------------------------------------------- |
| [8-short-work-tree.png](./8-short-work-tree.png) | 短工作任务树：和文件夹一样的按钮、筛选、展开子项、右键菜单      |
| [9-wkmd-document.png](./9-wkmd-document.png)     | 打开 `.wkmd`：属性区 + 自由正文 + 只追加的记录                  |
| [10-wkmd-text.png](./10-wkmd-text.png)           | 文本版面：`.wkmd` 原文（YAML 属性 + Markdown）                  |
| [11-ltmd-document.png](./11-ltmd-document.png)   | 长期任务树与 `.ltmd` 文档：触发、规则、经验、运行记录、本机启用 |
