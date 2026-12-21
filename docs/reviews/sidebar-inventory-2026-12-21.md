# 项目能力盘点 · 文档、入口与执行路径

2026-12-21 · 对照本地工作区（开始时 `234f3f58`，复核至 `5ce80eed`，含工作区改动）。agy 据文档和代码节选交叉审阅，Codex 追查调用链并整理。以下为改版前的静态盘点。当前开发版见[左侧导航](../features/unified-left-navigation.md)。[已确认的产品定义](../features/workspace-capabilities.md) · [上轮产品评审](sidebar-capabilities-2026-12-21.md)

**改版前，用户能把内置工作和自定义比选放在左上角，但还不能把「数据源」排到比选旁边。** 普通项目的工作模式、常规按钮和「更多」已经同处一个网格，只有工作模式支持从菜单管理显隐。项目管理另有清单，个人应用也能提供页面。共同缺口是跨这些来源的一套查找、显隐、排序和恢复操作。

## 1. 普通本地项目逐项核对

以下是无自定义模板、无隐藏偏好时的顺序。依据为 [ActivityBar](../../src/renderer/src/components/activity-bar/ActivityBar.tsx)、[侧栏面板](../../src/renderer/src/components/sidebar/Sidebar.tsx) 和[桌面回归脚本](../../scripts/sidebar-nav-smoke.mjs)。19 项中有两个管理入口。

| 位置与现有名称 | 现在点开做什么 | 建议处理 |
| --- | --- | --- |
| 1–3 首页、文件、进度 | 项目主页、文件面板、项目日志与计划 | 默认可达，参与整理。进度不能代替实时任务状态。 |
| 4–6 刷新、同步、设置 | 重读项目、打开项目同步、打开项目设置 | 保留项目操作，刷新不触发 Git 同步。 |
| 7–8 交办、Bot | 看事项与待决、找负责人和主聊天 | 保留直达。交办按活动标签联动三栏，不复制为短工作。 |
| 9–11 会话、终端、浏览器 | 打开会话列表、新建终端、切换浏览器面板 | 可整理。不能把新建终端误当成恢复终端。 |
| 12–13 应用、后台 | 打开前端列表、管理服务和任务 | 分别可整理。隐藏后台不停止服务，打开应用仍执行原核验。 |
| 14–17 写作、文章发布、视频创作、结构设计 | 进入对应工作列表，部分附带原有工具或记录 | 使用相同整理操作，保留领域入口。自定义工作紧随其后，按模板身份区分。 |
| 18 模式 | 显隐、临时打开、新建工作模式、汇总隐藏项的待确认数 | 将这些操作并入「全部」，保留当前项提示。 |
| 19 更多 | 终端记录、网站与账号、定时调度、数据源 | 分别允许临时打开和固定。账号仍按原范围管理，定时调度的排队和运行数不计作待确认。 |

另有[命令面板](../../src/renderer/src/bootstrap/commands/workspace-commands.ts)里的「打开硬件生产」「打开周期值守」「查看历史网页事务」。[内置工作清单](../../src/renderer/src/features/work-task/work-modes.ts)登记五种短工作，默认过滤板检。建议保留原命令，前两项可从适用项目的「全部」找到，历史网页事务仍按历史记录处理。文件右键、标签、状态栏和首页的跳转继续指向原对象。

## 2. 同一侧栏在不同空间的差异

| 场景 | 代码事实 | 统一时必须保留 |
| --- | --- | --- |
| 我的空间与日记项目 | [个人模板](../../resources/personal-app/template/App.tsx)提供首页、页面顺序、日历和名称，[校验规则](../../src/shared/personal-space.ts)对文件和同步有保留约束。普通日记项目使用固定页面。日记类不列「定时调度」。 | 个人页面定义负责有哪些页面，工作空间布局负责用户把哪些入口放在常用区。区分个人页面和自定义工作模板，即使名称相同也不互相覆盖。「定时整理」保留自己的含义。 |
| 我的公司与公司项目 | 公司经营网格另列项目、推广、客户、账目。活动发布标签也能使「推广」选中。固定公司与非固定公司项目的项目操作有差异。 | 区分业务归属和当前打开的面板。核对从推广和文章发布打开同一记录的选中提示、返回位置及进度来源，不能仅凭名称合并业务。 |
| 项目管理 | [App](../../src/renderer/src/App.tsx)向 ActivityBar 传入 [HubTools](../../src/renderer/src/features/project-hub/ProjectHub.tsx)。首页、项目、文件、搜索、同步及「更多」另列。未连接时仍有数据来源，连接后另有 Git 历史、仓库列表、项目登记表。 | 复用入口编排，保留只读文件、汇总搜索和来源限定。GitHub 来源只读同步，本机来源刷新。隐藏项目卡片与移出常用入口分开。 |
| 普通、电子项目与原自定义空间 | 普通和电子项目共用工作清单。旧自定义空间保留[专用宽度和滚动规则](../../src/renderer/src/components/activity-bar/ActivityBar.css)。 | 不能拿旧原型的 14 项断言当前默认布局。保留旧宽度、页面和服务，遵守 [ADR 0081](../decisions/0081-project-home-and-app-tabs.md)。 |
| 两类远程项目 | 默认前 11 项加「更多」，无应用、后台、本地工作模式和定时调度。[终端判断](../../src/renderer/src/features/workspace-open/project-tools.ts)区分连接、设备版本和 PTY。 | 按当前连接判断。保留远程 Bot 降级提示。看到网站与账号、数据源等工具不代表远端获得本机数据。不得借上个本地项目的路径执行。 |

## 3. 已经共用什么，在哪里分叉

| 操作 | 现行调用链 | 后续应沿用或补齐 |
| --- | --- | --- |
| 激活与切换 | [固定空间](../../src/renderer/src/features/workspace-open/fixed-spaces-store.ts)和[项目管理导航](../../src/renderer/src/features/project-hub/navigation.ts)都调用 `openFixedSpace`。[Hub 上下文](../../src/renderer/src/features/project-hub/hub-context.tsx)的 `mode` 来自同一 UI Store 的 `hubPanel`。 | 三个固定入口已共用激活。继续用 `currentSidebarPanel` 区分面板，不能为目录再建一套激活、会话或恢复流程。 |
| 打开与返回 | 常规面板走 `handleClick`，浏览器、项目命令有专用动作。[模式网格](../../src/renderer/src/components/activity-bar/project-mode-grid.tsx)把内置模式交给面板，自定义模式调用 [resume](../../src/renderer/src/features/work-task/custom/mode-library.tsx)，核对项目、请求代次、标签和上次工作。 | 同一项从常用区、目录或快捷入口进入时复用相同业务动作。检查重复点按、临时打开当前项、居中 Agent、切走后迟到的结果。 |
| 显隐与恢复 | 菜单和[右键](../../src/renderer/src/features/context-actions/domains/shell-context-actions.ts)共用 [UI Store](../../src/renderer/src/stores/ui-store.ts) 的 `setWorkModeHidden`。`hiddenWorkModes` 经校验进入工作空间 `layout`，只能表达隐藏。 | 扩展原布局和[上下文操作](../features/context-action-system.md)，保留原项目选择。切换时写回原空间。暂不可用的条目保留偏好，旧配置与新配置不能各自决定显隐。 |
| 工作与模板 | 模板、版本、对话和上次工作索引按本机项目路径保存。项目内 `.work.md` 保存当轮输入、规则和结果。 | 布局不保存模板正文。换机缺模板时从工作文件核对已有成果，另测新建和继续编辑能否使用。不能用同名模板覆盖旧工作。 |
| 状态提示 | [工作计数](../../src/renderer/src/features/work-task/work-modes.ts)按任务状态统计。交办读 `useProjectBlockers`，调度读运行状态，发布进度归 WebAffair。 | 只按来源显示并跳回原对象。避免自定义分类重复计数。读失败、被停用、缺权限、确实无待办分开表达。 |

## 4. 文档校正与验证范围

- [文档索引](../README.md)原先指向 12 月 13 日稿。[12 月 21 日网格稿](../design/work-modes-grid-b-2026-12-21/README.md)的 14 项是当轮样本。当前尺寸与 19 项顺序见[左侧导航](../features/unified-left-navigation.md)。旧截图与验收记录保留当时含义。
- [工作模式](../features/work-modes.md)保留任务文件设计和历史决定。[自定义工作模式](../features/custom-work-modes.md)记录当前可做的结构化评审和比选。自由生成交互仍是独立提案。交办遵循 [ADR 0079](../decisions/0079-handoff-workbench.md)。
- [侧栏测试辅助函数](../../scripts/sidebar-entry-lib.mjs)按名称猜「模式」或「更多」，[组件测试](../../src/renderer/src/components/activity-bar/ActivityBar.test.tsx)、[工作台](../../scripts/ui-smoke.mjs)、[自定义工作](../../scripts/custom-work-smoke.mjs)和[自定义空间](../../scripts/custom-workspace-smoke.mjs)脚本直接依赖旧菜单。实施时一起更新查找路径，保留对原业务结果的断言。
- 实机回归还需覆盖 160、250、400px 下的导航和键盘操作、隐藏待确认工作、跨项目重启、从远程直达三个固定入口并返回、缺模板和断线恢复。已有[切换验收记录](../features/workspace-switch-isolation-plan.md)只支持其中已测的旧行为。
