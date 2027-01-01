> 已退役 · 本稿中的旧任务流程仅作历史参考，现行文件能力见 ADR 0110。

# 三种工作模式设计图（2026-11-30）

> **历史设计**　此目录保留旧后缀和分组入口的设计过程。当前文件格式与操作见[工作模式与任务文件](../../features/work-modes.md)。

> 后缀已定为 `.work.md` / `.longterm.md`；图中显示的 `.wkmd` / `.ltmd` 是旧提议，以[方案](../../features/work-modes.md)为准。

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

## 主栏上下分区（第 12–15 张）

源文件：[main.html](./main.html)（`?screen=part|pcb|pub|video`）。上半部分是可视化，下半部分是进度、详情、记录、原文。第 9、11 张的整页文档视图改为放进下半部分的「详情」「记录」页签。

| 图                                                 | 内容                                                           |
| -------------------------------------------------- | -------------------------------------------------------------- |
| [12-main-structure.png](./12-main-structure.png)   | 零件修改：上为 3D 与对比，下为进度步骤和核验结果               |
| [13-main-circuit.png](./13-main-circuit.png)       | 板子检查：上为板层与选中器件，下为检查进度和器件信息，上下联动 |
| [14-main-publishing.png](./14-main-publishing.png) | 文章发布：上为投稿网页，下为发布执行计划的小步骤               |
| [15-main-video.png](./15-main-video.png)           | 视频制作：上为预览和时间线，下为渲染进度和成片信息             |

## W3 文章发布（第 16–19 张，2026-12-01）

源文件：[w3-publishing.html](./w3-publishing.html)（`?screen=form|running|handoff|draft`）。投稿网页占主区大部分，下面是执行条；产品逻辑见[开发计划 W3](../../features/work-modes-development-plan.md)。

| 图                                                               | 内容                                                                              |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [16-publishing-new.png](./16-publishing-new.png)                 | 新建：方式选文章发布，选已登录账号、平台字段、做到哪一步                          |
| [17-publishing-running.png](./17-publishing-running.png)         | 运行中：真实编辑器占大部分，底部执行条显示 8 个阶段和当前小步骤                   |
| [18-publishing-handoff.png](./18-publishing-handoff.png)         | 需要你处理：网页交给你，执行条变黄说明原因，处理完交还 Agent                      |
| [19-publishing-draft-saved.png](./19-publishing-draft-saved.png) | 草稿已保存：执行条展开显示小步骤与证据，「只保存草稿，结束」或「确认发布这一篇…」 |

## W5 AI 视频（第 20–24 张，2026-12-01，待确认）

源文件：[w5-video.html](./w5-video.html)（`?screen=new|tree|running|confirm|missing`）。视频工程是项目里一个看得见的文件夹，由你选位置；产品逻辑见[开发计划 W5](../../features/work-modes-development-plan.md)。

| 图                                                 | 内容                                                                       |
| -------------------------------------------------- | -------------------------------------------------------------------------- |
| [20-video-new.png](./20-video-new.png)             | 新建视频：选「保存到」文件夹，预览将创建的结构；旧隐藏工程提示移到项目目录 |
| [21-video-folder.png](./21-video-folder.png)       | 文件树里的视频工程文件夹，右键「对它开始短工作」                           |
| [22-video-rendering.png](./22-video-rendering.png) | 运行中：上为预览和场景时间线（本轮改过的镜头标黄），下为渲染进度和分镜改动 |
| [23-video-confirm.png](./23-video-confirm.png)     | 等你确认：自动播放新成片，列出将提交的内容，「确认并提交」「再改改」       |
| [24-video-no-ffmpeg.png](./24-video-no-ffmpeg.png) | 缺 FFmpeg：渲染标红说明原因和处理方法，分镜改动不丢，可只提交分镜          |
