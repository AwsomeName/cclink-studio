# Activity Bar 文字横排实施与验收记录

> 历史测量，140px 等数值仅适用当时版本。当前布局见[统一导航](../../features/unified-left-navigation.md)。

> 日期：2026-10-15；拖拽预算回归及 140px 收窄补充：2026-10-16。验证平台：macOS arm64、Electron 43.1.1、DPR 2。
>
> 状态：最小实现、相关工程门禁与真实 Electron 自动化已通过；用户本人使用签收未执行。本轮未打包或发布。
>
> 对照[现行入口](../../features/unified-left-navigation.md#历史演进与现行入口对照)与[布局回归](../../testing/workspace-layout-memory.md)。

## 用户现在可以做什么

源码版 Studio 使用 140px 文字横排导航（根据用户反馈由首版 154px 收窄）：完整名称、18px 图标和 32px 行高，保留 15 个能力与底部设置。
选中、悬停和焦点可区分；短窗口可滚动及用 Tab 到达底部入口。公司账目不会再误选“文件”，全部合法入口的菜单打开均可执行。

900px CSS 视口、左右栏目标为 250/350px 时，实际导航/Sidebar/Workbench/Agent 为 140/212/320/220px。
缩小窗口只压缩呈现，放大后恢复目标；拖拽实时预览，正常松手有最终有效位移才保存，往返、受限、取消或缩窗不保存。
工作空间分别记忆当前面板、栏宽与显隐，切换和重启后恢复。

这些能力已通过真实 Electron 自动化，不能改写成用户本人已签收；已安装版本也不会因源码修改自动更新。

## 工程准备度

下表为 2026-10-15 基线；2026-10-16 修正的受影响复验见下文。

| 检查                                      | 结果                  | 范围                                                                                                      |
| ----------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------- |
| 定向 Vitest                               | 10 个文件、145 项通过 | ActivityBar、宽度预算、UI store、菜单、Workspace layout/state、ResizeHandle、拖拽生命周期、定时服务与 IPC |
| `pnpm typecheck:web`                      | 通过                  | renderer 严格类型检查                                                                                     |
| 受影响源码 ESLint、Prettier               | 通过                  | 本轮修改的 renderer 源码与相关测试                                                                        |
| `pnpm verify:context-actions`             | 通过                  | 既有菜单与命令边界，没有新增 owner                                                                        |
| `pnpm smoke:ui --activity-bar-only`       | 3/3 通过              | 真实 Electron 的文字同行、短窗口、主题、既有视频/硬件能力与原生 Browser 边界                              |
| `node scripts/workspace-layout-smoke.mjs` | 15/15 通过            | 全入口点击/菜单、真实窗口、布局恢复、完整手势、Browser page/visual scale 及计数集成                       |
| smoke 脚本语法、`git diff --check`        | 通过                  | 无新增生产接口、存储格式或发布改动                                                                        |

本轮没有运行全仓 `pnpm verify`，没有签名、打包或发布。上述结果只说明对应门禁通过；其他并行修改不在本轮验收范围。

## U1–U8 的真实 Electron 执行结果

执行者均为本会话自动化，时间为 2026-10-15 晚间（Asia/Shanghai）；没有调用真实 Agent、外部模型或公开发布。
主进程通过 `BrowserWindow.setContentSize()` 调整实际窗口，不以 `page.setViewportSize()` 代替真实窗口。
正常及 125% 应用 zoom 下分别记录窗口 DIP、CSS 视口及 DPR；900 × 560 CSS 的 125% 用例实际 content bounds 为 1125 × 700 DIP、DPR 2.5。
常规大窗口受当前显示器高度限制，1400 × 900 请求得到约 1400 × 870 CSS 实际视口，按实测值验收。

| 编号 | 实际动作与核验结果                                                                                                                                            | 证据                                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| U1   | 所有完整名称、13px 字号及文字矩形未裁剪；154px 实际导航宽度正确；浅深色通过                                                                                   | [正常导航](navigation-dark.png)、[窗口/zoom 数值](window-zoom-125.json)                                             |
| U2   | 每个入口左键打开；悬停和聚焦另一项不改变唯一选中；菜单重复打开保持幂等                                                                                        | [15 项验收结果](results.json)                                                                                       |
| U3   | 公司、账目保留正确 Tab；账目 `activePanel` 正确；文件重复点击收起/展开；设置打开且隐藏 Sidebar                                                                | [15 项验收结果](results.json)                                                                                       |
| U4   | 900 × 560 及 800px 短窗口仍能滚动和键盘到达硬件；自然 Tab 顺序到达固定设置，设置不越界                                                                        | [短窗口](short-window-light.png)、[125% 窗口](zoom-125.png)                                                         |
| U5   | 实际四区尺寸符合预算；预览不落盘；拖回起点/受限/失焦/窗口 resize 不保存；最终变化正常提交                                                                     | [压缩后的四区尺寸](compressed-three-columns.json)、[截图](compressed-three-columns.png)                             |
| U6   | A 保存文件上下文，B 保存公司账目上下文及不同宽度/显隐；A → B → A、重启恢复、跨工作空间取消均通过                                                              | [15 项验收结果](results.json)、[重启 Browser 诊断](browser-restart.json)                                            |
| U7   | 全部 15 项以及设置的鼠标、右键和 Shift+F10 菜单打开成功；设置菜单关闭后恢复焦点；无合法 ID 拒绝，浅深主题通过                                                 | [15 项验收结果](results.json)                                                                                       |
| U8   | 新 Tab、面板变宽、页内/完整导航、历史返回、page zoom 30%、visual scale 30%、跨空间激活和重启恢复均通过；125% 主窗口缩放下 DIP 与 CSS 换算及原生 viewport 一致 | [visual scale 恢复](browser-visual-scale.json)、[125% Browser](browser-zoom-125.json)、[重启](browser-restart.json) |

截图来自真实 Electron 主窗口 renderer；原生 Browser 网页像素不会被合入这些 renderer 截图。
Browser 通过实际可见 View ID、原生/renderer bounds、网页实际 viewport、page zoom 与 visual scale 的独立诊断核验，不能用截图里的中央空白推断网页运行状态。

## 精简计数验证

- 真实链路：现有 `ScheduledTaskService` 构造注入一个受控执行器，使用真实 WorkspaceState、任务保存/运行、队列、IPC、TrustedRendererGuard、原 preload 及 ActivityBar。
  一个任务实际写入临时 Markdown，观察到 4 次服务变更事件，真实 badge 经 `0 → 1 → 0` 自动更新，并以可访问状态呈现“排队或运行中”；没有手动发送 changed、没有调用 Agent。
- 展示边界：组件测试验证 0/1/99/100 的文字、隐藏及无障碍文案；真实 Electron 用明示的临时行副本检查 99/99+ 不重叠。
  这些行副本只证明几何，不冒充实际排队 100 个任务；未新增生产调度机制、执行器 setter 或测试 IPC。
- 证据：[真实非零画面](runtime-one.png)、[计数结果](counter-result.json)。测试窗口、服务与临时工作空间均已清理。

## 实施中关闭的边界问题

真实取消用例发现“窗口尺寸已变、resize 事件尚未处理、pointerup 先提交”的竞态。
最终实现同时保留 resize 取消，并在提交前复核手势起点的 CSS 视口宽高与 DPR；预算已变化时丢弃预览。
该反例已纳入真实 Electron smoke；没有通过延时、关闭功能或更改 Browser 规则规避。

开发过程中失败的测试装配、未恢复活动 Tab 和动画未收敛时的瞬时测量均已修正。
本目录保存基线与后续回归通过证据，不把失败运行当作通过证据。

## 2026-10-16：拖拽期间切换栏位

真实评审发现：900px 窗口、左栏隐藏时，Agent 目标 700px、实际 422px，拖至 402px 后按 `⌘B` 展开左栏，
原实现会在松手时把失效预算下的 402px 保存为目标。只检查视口宽高及 DPR 不足以保证手势有效。

App 现在捕获 `sidebarVisible`、`agentPanelMode` 及两栏目标宽度，同步订阅这些预算输入，变化时复用现有取消入口；
提交前再读取当前 store 复核。取消清除预览并释放手势，保留栏位切换；未新增状态所有者、持久化格式或 Browser 规则。

- 用户能力复验：真实 Electron 中保持鼠标按下并按 `⌘B`，Agent 显示变为 220px，手势已取消；松手、flush 后目标仍为 700px，
  放大到 1440px 后实际恢复 700px。[分步数值证据](drag-budget-change.json)。
- 工程验证：6 个相关 Vitest 文件的 92 项通过，renderer 类型检查、App ESLint、源码 Prettier、脚本语法与 diff 检查通过；
  完整 workspace layout smoke **16/16 通过**，包含原有 15 项及新增回归。[本次完整结果](results-budget-change.json)。
- 首轮新增夹具沿用 180px 左栏目标，实际应为 238px，与断言的 220px 不符；已明确设为 250px 后重跑通过。
  本次没有重跑未受影响的入口单测、计数单测及独立 UI smoke，没有打包或发布。临时测试工作空间与进程已清理。

## 2026-10-16：导航收窄至 140px

按用户“偏宽”的反馈，导航从 154px 收窄至 140px。行外侧留白 6→4px、行内边距 10→8px、图文间距 8→6px，
分组标题与图标左缘同步对齐；保留完整名称、13px 字号、18px 图标和 32px 行高。CSS 与现有宽度计算常量同步修改，
没有新增导航模式或宽度偏好，产品及开发方案已同步当前数值。

- 用户能力复验：真实 Electron 在 1400/900/800px 窗口、浅深主题及 100%/125% 应用缩放下，完整名称均可容纳，
  短窗口滚动、Tab 到底部设置仍有效。[正常窗口](width-140/navigation-1400-dark-1.png)、[短窗口](width-140/navigation-900-light-1.png)、
  [125% 窗口几何](width-140/navigation-900-dark-1.25.json)。
- 900px、两栏目标 250/350px 时，实际导航/Sidebar/Workbench/Agent 为 140/212/320/220px；
  Agent 拖拽取消回归变为 436→416→220px，持久目标始终为 700px，放大恢复 700px。
  [四区数值](width-140/compressed-three-columns.json)、[拖拽证据](width-140/drag-budget-change.json)。
- 原计数 Runtime 的 0→1→0 查询及事件链路通过；99/99+ 展示夹具均不重叠。
  [计数证据](width-140/counter/result.json)。Browser 原生 bounds、page zoom 与 visual scale 回归通过，
  [100%](width-140/browser-app-zoom-1.json)、[125%](width-140/browser-app-zoom-1.25.json) 下坐标换算一致。
- 工程验证：相关组件与布局单测 19 项通过，renderer 类型检查、受影响 TypeScript ESLint、源码 Prettier、脚本语法和 diff 检查通过；
  workspace layout smoke **16/16 通过**。[完整结果](width-140/results.json)。首轮一处断言误将两栏展开后的 Agent 预期写为 234px，
  已按实际宽度分配规则修正为 220px 并重跑通过。旧 154px 证据保留为历史基线，不能代替本次结果。

本轮只调整导航横向空间及对应预算、测试和文档；没有打包或发布，其他既有未提交改动不在本次结论范围。
真人复验时按下面步骤检查；700px 取消用例在当前 140px 导航下从 436px 拖至 416px。

## 真人复验与边界

用户本人复验尚未执行。可在退出正在运行的安装版后启动 `pnpm dev`，按以下步骤签收；不应把安装版旧界面当作本轮源码效果。

1. 打开本地工作空间，直接阅读全部名称；依次进入公司账目、角色、账号、发布、视频、硬件和设置；使用右键及 Shift+F10 打开能力。
2. 在浅深色下观察选中、悬停和焦点；缩小窗口，滚动和用 Tab 到达末尾入口，确认底部设置仍可操作。
3. 将左右栏设为 250/350px，缩至约 900px 宽，拖离再回起点松手；放大确认目标未变。再以不同最终位置松手，确认新宽度保存。
4. 将左栏目标设为 250px 后隐藏，Agent 目标设为 700px，窗口缩至 900px；将 Agent 从 436px 拖至 416px，保持按下并按 `⌘B`，
   展开左栏后松手。Agent 暂时显示 220px，放大到 1440px 后应恢复 700px。
5. 给 A、B 设置不同面板和栏宽，切换并重启恢复；拖拽期间缩窗或切工作空间，确认未提交预览没有成为永久偏好。
6. 打开内嵌网页并切换 Tab、拖动栏宽和缩放窗口，确认导航/工具栏可点击、页面不异常缩小；需要时对照本目录的真实 View 诊断。

远程入口只验其正确打开及未登录/离线降级；未验证真实在线远程业务。未进行真实发布、付款、硬件下单或其他外部副作用。
