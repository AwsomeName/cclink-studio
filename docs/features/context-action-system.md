# 统一上下文操作系统

> 状态：M1-M5 已完成。主里程碑日期：2026-07-22；远程 Terminal 补充：2026-08-29。

## 结论

CCLink Studio 将为主要工作区域建立统一的上下文操作系统。这里的“所有区域支持右键”不是让每个空白像素弹出菜单，而是遵循两个产品规则：

1. 每个可操作对象都有与对象匹配的上下文菜单。
2. 每个主要容器都有用于管理该区域的上下文菜单。

纯装饰元素不强行提供菜单。打开、保存、发送、发布等关键能力仍必须保留可见入口，右键菜单是高效入口，不得成为用户发现核心功能的唯一方式。

本功能不是逐个组件追加 `onContextMenu`。它将统一现有文件树、Workbench Tab、工作空间、Agent Thread、Terminal 和选中文本菜单，使工具栏、快捷键、命令面板和右键菜单复用同一个命令事实源。

## 产品目标

- 用户在对象附近即可找到下一步相关操作，减少跨区域移动。
- 同一命令在工具栏、命令面板、快捷键和右键菜单中具有相同名称、可用条件和执行结果。
- 右键目标在工作空间切换、Tab 切换和异步更新后仍能准确归属，不串工作空间、不串 Profile、不串 Thread。
- 浏览器网页、编辑器、Terminal 等不同渲染表面拥有符合各自技术边界的菜单体验。
- 所有危险操作、远端副作用和凭证相关操作继续遵守权限与人工确认边界。
- 菜单系统可由各功能模块独立贡献命令，不要求持续修改一个全局巨型组件。

## 非目标

- 不在第一阶段实现任意插件注入菜单。
- 不把右键菜单做成第二个命令面板，也不在一级菜单堆放全部命令。
- 不通过网页脚本注入或 CDP 模拟浏览器右键。
- 不允许右键入口绕过发帖、评论、发送、付款、删除远端数据等最终人工确认。
- 不在基础设施迁移阶段顺便新增大量业务动作。
- 不为纯装饰、不可操作的背景元素制造无意义菜单。

## M1 前基线（已迁移）

M1 开始前存在多套相互独立的菜单实现：

- 文件树菜单：`components/common/ContextMenu.tsx`。
- Workbench Tab 菜单：`components/common/TabContextMenu.tsx`。
- 工作空间条菜单：当前代码路径仍为
  `components/project-strip/ProjectStrip.tsx`，属于待迁移兼容命名。
- Agent Thread 菜单：`components/agent-panel/AgentPanel.tsx` 内部状态。
- 会话选中文本菜单：`components/common/ConversationCopyMenu.tsx`。
- Markdown 编辑器选区菜单：`components/workbench/MarkdownEditor.tsx` 内部状态。

这些实现分别维护定位、关闭、焦点和动作逻辑。现有 `command-store.ts` 可以支持命令面板，但命令只拥有无上下文的 `action()`，还不能表达目标、可见条件、禁用原因、选中状态、危险等级或二级菜单。继续按组件追加菜单会重新形成多套状态所有者和行为分叉。

## 架构原则

### 1. 对象优先，不以像素为单位

右键必须先解析出稳定的 `ContextTarget`，再构建菜单。目标可以是 Workspace、File、Tab、BrowserPage、TerminalSession、Thread、Message 或 StatusItem，不能只传一个 DOM 节点或坐标。

在列表项上右键时，菜单绑定被点击项，但不擅自执行左键的打开、导航或激活动作。区域空白处只能得到该区域的容器菜单。

### 2. 命令只有一个定义源

每个动作拥有稳定 `commandId`。工具栏、命令面板、快捷键和上下文菜单只引用命令，不复制执行逻辑。

命令定义统一提供：

- 产品名称、图标、分类和快捷键。
- `visible(context)` 可见条件。
- `enabled(context)` 可执行条件和禁用原因。
- `execute(context)` 执行入口。
- `risk` 风险级别和确认策略。
- 可选 `checked(context)` 状态。

### 3. 菜单状态只是瞬时 UI 状态

renderer 的 `ContextMenuService` 是菜单开关、目标、坐标和焦点恢复的唯一所有者。菜单状态不持久化，不进入 WorkspaceState，也不能成为业务事实源。

同一时刻只允许一个菜单。打开新菜单、工作空间切换、窗口失焦、目标被删除或 generation 变化时，旧菜单必须关闭。

### 4. 业务副作用仍由领域模块拥有

菜单项不得直接跨 store 拼装事务。文件删除调用 FS command，Terminal 终止调用 Terminal command，Thread 归档调用 Agent command。每个领域继续拥有自己的运行事实、权限、失败降级和诊断。

### 5. Renderer 与网页使用双适配器

Studio renderer 业务区域（文件树、Tab、编辑器正文、Terminal、会话、领域面板等）使用 React `ContextMenuHost`。Browser `WebContentsView` 内网页由主进程监听 Electron `context-menu` 事件，并使用原生菜单适配器。两者共享命令语义和 action ID，但不强行共享渲染实现。

对话输入框复用系统编辑菜单。快捷键、编辑菜单和原生右键菜单的撤销与重做都使用会话撤销栈。

**标准文本控件例外**：主窗口和辅助窗口内的普通 `<input>` / `<textarea>`（如地址栏、查找框、重命名框、表单框与只读文本框）未被专用业务菜单接管时，复用同一个主进程原生菜单适配器提供标准系统编辑菜单（撤销/重做/剪切/复制/粘贴/删除/全选；密码框和切换为明文的凭证框不渲染剪切和复制，保留粘贴；只读文本框仅提供复制与全选）。这样可直接复用 Chromium 原生撤销栈与 DOM `paste` 链路，且不新增第二套菜单 Store 或 Host。

仅 Studio 主辅窗口的隔离 preload 捕获可信文本控件事件。鼠标菜单使用 Electron 的编辑能力，Shift+F10 和 Menu 键按控件位置打开同一菜单。控件失焦、工作空间切换或窗口失焦后旧操作失效。凭证标记不随显示状态变化，内部消息不传输入值或选区内容。

网页菜单不得依赖 DOM 注入、preload 或 CDP。主进程只提取经过 schema 校验的选中文本、链接、图片 URL、编辑状态和坐标等允许字段。

### 6. 契约先于跨进程行为

Browser 原生菜单、系统剪贴板、Finder 显示等跨进程操作必须先定义 shared contract 与有界 schema。renderer 不能获得 Node 权限，主进程不能信任 renderer 传入的路径、URL、workspaceKey、tabId 或 profileId。

### 7. 权限和人工确认不可绕过

菜单动作使用与其他入口相同的权限判定。危险本地操作需要确认；不可逆外部提交必须由用户在最后一步确认。Terminal 粘贴只写入输入，不自动提交命令。

### 8. 模块独立贡献，平台统一编排

各模块通过 `MenuContribution` 注册自己的菜单项，不直接修改全局菜单组件。平台层只负责目标解析、排序、渲染、关闭和调用命令。

Contribution 必须声明目标类型、分组、顺序和 commandId；不得捕获长期失效的 store snapshot。

### 9. 键盘和可访问性与鼠标同等重要

菜单支持方向键、Enter、Escape、Home、End 和 Shift+F10/Menu 键。打开后焦点进入菜单，关闭后恢复到触发对象。所有菜单使用正确的 `menu`、`menuitem`、`menuitemcheckbox` 语义。

### 10. 诊断和失败状态属于功能

菜单执行事件记录 commandId、target kind、workspace、tab/thread/session 引用、结果和脱敏失败原因。不得记录选中文本全文、Cookie、密码、验证码、token 或敏感 URL 参数。

## 领域模型

规范目标类型统一使用 `workspace`。当前实现中的 `kind: 'project'` 是既有兼容字面量，
必须在 ContextTarget schema、contribution、诊断和测试中原子迁移；迁移完成前需要
兼容读取旧诊断数据，但新增 contribution 不得继续扩散旧名称。

目标类型：

```ts
type ContextTarget =
  | { kind: 'workspace'; workspaceKey: string; path?: string }
  | { kind: 'activity'; activityId: string }
  | { kind: 'sidebar'; panelId: string; workspaceKey: string | null }
  | { kind: 'file'; workspaceKey: string; path: string; fileType: 'file' | 'directory' }
  | { kind: 'tab'; workspaceKey: string; tabId: string; tabType: string }
  | {
      kind: 'browser-page'
      workspaceKey: string
      tabId: string
      profileId: string
      context: BrowserContext
    }
  | { kind: 'terminal'; workspaceKey: string; tabId?: string; sessionId: string }
  | { kind: 'thread'; workspaceKey: string; conversationId: string }
  | {
      kind: 'remote-thread'
      workspaceKey: string
      sessionId: string
      endpointId: string
      workspaceId: string
    }
  | { kind: 'message'; workspaceKey: string; conversationId: string; messageId: string }
  | { kind: 'data-source'; workspaceKey: string; dataSourceId: string }
  | { kind: 'status-item'; itemId: string; workspaceKey: string | null }
```

建议的菜单贡献：

```ts
interface MenuContribution {
  id: string
  targetKinds: ContextTarget['kind'][]
  group: string
  order: number
  commandId: string
  when?: (context: CommandContext) => boolean
}
```

`CommandContext` 在执行瞬间重新从事实源解析目标，不能信任菜单打开时捕获的业务状态。无法重新解析时命令返回结构化 `stale-target`，关闭菜单并显示明确提示。

## 组件和所有权

| 组成                       | 所有者            | 职责                                          | 生命周期                |
| -------------------------- | ----------------- | --------------------------------------------- | ----------------------- |
| Command Registry           | renderer 平台层   | 注册命令、解析可见/可用状态、统一执行         | 窗口创建到销毁          |
| Menu Contribution Registry | renderer 平台层   | 按目标组合菜单，不执行领域事务                | 窗口创建到销毁          |
| Context Menu Store         | renderer 平台层   | 当前唯一菜单、目标、坐标、焦点和 generation   | 瞬时，不持久化          |
| React Menu Host            | renderer UI       | 定位、边界避让、键盘和 ARIA                   | 随 App 挂载             |
| Browser Context Adapter    | main Browser 模块 | 接收网页 context-menu、校验参数、显示原生菜单 | Browser View 创建到释放 |
| Domain Commands            | 各能力模块        | 执行业务动作、权限、确认、失败降级和诊断      | 跟随领域 runtime        |

建议代码边界：

```text
src/renderer/src/features/context-actions/
  context-target.ts
  command-registry.ts
  menu-contribution-registry.ts
  context-menu-store.ts
  ContextMenuHost.tsx
  menu-position.ts

src/shared/ipc/context-actions.ts
src/shared/ipc/context-actions-schema.ts

src/main/browser/browser-context-menu.ts

src/renderer/src/features/<domain>/context-actions.ts
```

不建立一个包含所有业务动作的 `GlobalContextMenu.tsx`。每个领域的 contribution 和 command 留在自己的功能目录。

## 菜单组合规则

- 一级菜单原则上不超过 12 个可执行项；超出后按领域进入二级菜单。
- 分组顺序统一为：打开/导航、创建/编辑、复制/发送、管理、危险操作。
- 常用动作显示快捷键；没有快捷键时不留空占位。
- 禁用项在目标存在但当前状态不允许时显示，并提供禁用原因。
- 与目标无关的动作不显示，避免长菜单中充满灰色选项。
- 危险操作置于最后一组，使用危险样式和省略号表示仍有确认步骤。
- 菜单自动避开窗口四边，跟随 UI zoom 正确换算坐标。
- 列表滚动、区域 resize、工作空间切换和 Browser View 重建时关闭菜单。

## 区域能力矩阵

| 区域/目标            | 第一阶段操作                                                           | 后续增强                     | 危险或权限边界                         |
| -------------------- | ---------------------------------------------------------------------- | ---------------------------- | -------------------------------------- |
| 工作空间条 Workspace | 切换、关闭、复制路径、Finder 显示、工作空间诊断                        | 关闭其他、关闭右侧、Git 备份 | 有运行任务时关闭只关闭视图，不终止任务 |
| Activity Bar         | 打开面板、显示/隐藏侧栏                                                | 隐藏入口、恢复默认顺序       | 不允许隐藏唯一恢复入口                 |
| Sidebar 容器         | 刷新、新建当前领域对象                                                 | 折叠全部、复制工作空间信息   | 刷新失败只降级当前面板                 |
| 文件/目录            | 打开方式、新建、重命名、复制/粘贴、复制路径、发送或挂载、Finder 显示 | 多选、剪切                   | 删除统一移到废纸篓并确认               |
| Workbench Tab        | 发送到当前/其他会话、挂载、移除、重命名、固定、复制、关闭其他/右侧、关闭 | 恢复关闭项                   | 关闭草稿继续使用现有保存确认           |
| 编辑器正文           | 剪切、复制、粘贴、全选、发送选区给 Agent                               | 格式、链接和图片动作         | 不覆盖系统输入法与密码字段行为         |
| Browser 页面         | 后退、前进、刷新、复制选区/链接、在新 Tab 打开、发送给 Agent           | 保存图片、查看页面诊断       | 不使用 CDP；下载和外部协议继续校验     |
| Browser 侧栏 Tab     | 激活、刷新、复制 URL、复制 Tab、关闭                                   | Profile 信息、页面诊断       | Profile 变更必须走现有绑定规则         |
| Terminal             | 复制、粘贴、查找、清屏、发送选区给 Agent                               | 重启、查看审计记录           | 终止需确认；粘贴不能自动执行           |
| 图片预览             | 复制图片；右键、Cmd/Ctrl+C 和工具栏复用同一命令                        | 缩放、旋转、另存为           | 非 PNG 在本地转换后写入系统剪贴板      |
| Agent Thread         | 打开、重命名、停止、归档、恢复、复制诊断                               | 在 Workbench 打开、复制引用  | 删除需确认；停止绑定当前 runId         |
| Agent Message        | 复制、复制 Markdown、引用到输入框                                      | 从这里重试、发送到新 Thread  | 重试不能重复已完成的外部副作用         |
| 数据源               | 测试、刷新、编辑、复制安全标识                                         | 复制配置、导出结果           | 凭证值不进入菜单或剪贴板               |
| 运营/生产            | 打开配置、生成草稿、查看状态、复制诊断                                 | 模板与批量准备               | 目标动作需有界授权；特殊卡点转人工     |
| Android              | 截图、复制设备信息、刷新设备                                           | 重连、打开日志               | Shell/设备写操作继续走权限策略         |
| 设置项               | 重置当前项、复制设置键                                                 | 恢复默认分组                 | 密钥只能复制配置状态，不能复制原值     |
| 状态栏项             | 查看详情、复制对应状态、打开诊断                                       | 快速恢复动作                 | 只针对被右键的状态项构建菜单           |
| 布局分隔条/空白      | 隐藏区域、重置尺寸                                                     | 保存布局预设                 | 不为纯装饰背景显示空菜单               |

## 浏览器特殊方案

Browser `WebContentsView` 位于 renderer 视图之外，普通 React 浮层可能被网页覆盖。浏览器网页菜单采用主进程原生菜单：

1. `BrowserManager` 为每个 View 注册 `webContents.on('context-menu')`。
2. 主进程把 Electron 参数归一化为有界 `BrowserContext`。
3. 先通知 renderer 关闭 React 菜单，再根据 link、image、selection、editable 和导航状态生成原生菜单。
4. 菜单动作直接调用当前 `tabId` 对应的 BrowserManager/WebContents 能力，不经过 Playwright 或 CDP。
   ADR 0013 允许 isolated world 在用户右键纯文本 HTTP(S) URL 时只建立对应文本选区，使原生
   `context-menu` 参数可以按与真实链接相同的有界 contract 处理；它不改写 DOM 或回传正文。
5. 需要 renderer 参与的“发送给 Agent”等动作通过 shared 事件携带 workspace/tab/profile 关联。
6. View 销毁、Tab 重建或 Profile 变化时释放监听器并使旧 action token 失效。

只允许以下网页上下文字段进入命令上下文：

- 截断并清洗后的选中文本。
- 通过 URL parser 校验的 link URL、src URL 和 page URL。
- `isEditable`、`mediaType`、`editFlags` 等布尔或枚举状态。
- 当前 workspaceKey、tabId 和 profileId。

不传递 Cookie、DOM、HTML 全文、认证 header 或任意网页脚本句柄。

## 状态与生命周期

菜单状态结构至少包含：

- `menuId`：每次打开生成的新 ID。
- `target`：结构化目标，不保存业务对象实例。
- `anchor`：窗口坐标或触发元素引用。
- `workspaceGeneration`：打开时的工作空间 generation。
- `focusReturn`：关闭后恢复焦点的元素。

生命周期：

1. 右键或 Shift+F10 解析目标。
2. 关闭当前菜单并生成新 menuId。
3. 从 contribution registry 组合可见项。
4. 打开菜单并聚焦首个可用项。
5. 执行前重新解析目标和命令状态。
6. 命令完成、取消或失败后关闭菜单并恢复焦点。
7. 工作空间切换、窗口 blur、目标删除或 generation 变化时立即失效。

菜单构建不得触发网络请求或慢 IPC。需要异步信息时先显示已有状态和明确的加载/不可用项，不能阻塞右键打开。

## 权限与确认

命令风险统一分为：

| 风险                 | 示例                                   | 行为                            |
| -------------------- | -------------------------------------- | ------------------------------- |
| read                 | 复制路径、刷新、查看诊断               | 直接执行                        |
| local-write          | 重命名、本地保存、清屏                 | 使用领域既有策略                |
| destructive          | 移到废纸篓、终止 Terminal、删除 Thread | 显式确认                        |
| external-side-effect | 发帖、评论、发送消息、付款             | AI 可准备，最后提交必须真人确认 |
| credential           | Profile、数据源密钥、登录状态          | 不显示原值，不进入剪贴板和诊断  |

菜单只是入口，不能重新定义领域风险。相同 commandId 从任意入口调用都得到相同确认策略。

## 诊断

记录以下脱敏事件：

- `context-menu-opened`：target kind、workspace、可用项数量。
- `context-command-started`：commandId、target 引用、触发来源。
- `context-command-completed`：耗时和结果。
- `context-command-rejected`：stale target、permission、unavailable 或 invalid input。
- `context-menu-closed`：execute、escape、outside、blur、workspace-switch 或 target-invalidated。

默认不记录鼠标精确轨迹、选中文本全文、完整 URL 查询参数或剪贴板内容。

## 里程碑

### M1：统一命令与菜单基础设施

状态：已完成。

#### 目标

- 建立单一 Command Registry、Menu Contribution Registry 和 ContextMenuHost。
- 迁移现有菜单，不改变已有业务行为。
- 清除多个菜单可以同时打开、定位算法重复和组件直接修改业务 store 的基础问题。

#### 方案

- 扩展 Command 类型，加入 context、visible、enabled、disabledReason、checked 和 risk。
- 建立 ContextTarget、ContextMenuStore、统一位置计算和焦点管理。
- 为 File、Tab、Workspace、Thread、Conversation selection 和 Markdown selection 编写 contribution。
- 旧菜单组件在迁移完成后删除，不保留兼容双写。
- 命令面板继续调用同一 Command Registry；无目标命令使用当前工作台上下文。

#### 验收标准

- 同一时间最多显示一个菜单。
- 现有文件、Tab、工作空间、Thread 和选区菜单行为无回归。
- 同一命令从菜单和命令面板执行结果一致。
- 工作空间切换和窗口失焦会关闭菜单，旧目标不能执行。
- 菜单定位、排序、可见性、禁用原因和键盘导航有单元测试。
- 不新增 preload 权限，不新增业务副作用。
- `pnpm verify` 和受影响 UI smoke 通过。

#### 完成证据

- 已建立唯一 `ContextMenuStore`、`ContextMenuHost`、结构化 `ContextTarget` 和 Menu Contribution Registry。
- Command Registry 已支持 context、visible、enabled/禁用原因、checked、risk 和统一异步执行结果。
- File、Tab、Workspace、Thread、Conversation selection、Markdown selection 六套现有菜单已迁移；旧菜单组件与旧 Store 已删除，不保留双写。
- Tab 浏览器截图遮罩、Tab/Thread 内联重命名、草稿关闭确认、Thread 归档/恢复和 Markdown 带行号发送行为保留。
- 工作空间切换、窗口失焦、外部点击和 Escape 会关闭菜单；执行前再次验证 workspace 与目标是否仍有效。
- 单元测试覆盖中央执行、stale target、贡献过滤/排序、单菜单所有权、边界定位、禁用项键盘跳转和浏览器预览生命周期。
- 2026-07-22 本地门禁：`pnpm verify` 通过（146 files / 885 tests），`pnpm smoke:standalone` 通过（local 9/9、UI 6/6、workflow 5/5、restore 4/4）。

### M2：工作台框架全覆盖

> 状态：已完成。

#### 目标

- 覆盖 Workspace Strip、Activity Bar、Sidebar、文件树、Workbench Tab、Status Bar 和布局区域。
- 让工作台导航和管理对象拥有一致的右键入口。

#### 方案

- 为每个框架区域增加显式 target resolver。
- 文件删除从 Markdown 特例收敛为受保护的通用移到废纸篓命令。
- Tab 增加关闭其他、关闭右侧；工作空间增加 Finder 显示、复制路径和工作空间诊断。
- Status Bar 按具体 itemId 构建菜单，不使用整条状态栏的万能菜单。
- 布局分隔条只提供隐藏和重置，不显示业务命令。

#### 验收标准

- 每个可操作框架对象都能通过鼠标和 Shift+F10 打开正确菜单。
- 右键非活跃工作空间/Tab 不会先切换工作空间或激活 Tab。
- 关闭其他/右侧遵守草稿保存、Terminal 和 Thread 既有生命周期。
- 文件操作严格限制在当前 workspace，非法路径被 schema 拒绝。
- 窄窗口、UI zoom 和屏幕四边不裁切菜单。
- Workspace/Tab/文件树自动化测试和 standalone smoke 通过。

#### 完成证据

- `ContextTarget` 已增加 Activity、Sidebar、StatusItem 和 Layout；Workspace、File、Tab 继续使用稳定对象标识，不以 DOM 节点作为业务目标。
- Workspace 菜单已提供切换、复制路径、Finder 显示、工作台诊断和关闭；右键非活跃工作空间不会先触发工作空间切换。
- Activity Bar、Sidebar 容器、Status Bar 具体状态项和左右布局分隔条已接入统一 Host；鼠标右键、Menu 键和 Shift+F10 共用同一目标解析与命令。
- 文件菜单已增加 Finder 显示，并将 Markdown 特例删除收敛为通用“移到废纸篓”；主进程使用 `workspacePath + targetPath` 契约再次校验作用域，拒绝越界路径和工作区根目录。
- 文件菜单与文件树快捷键复用 `fileTree.copyEntry` / `fileTree.pasteEntry`；文件剪贴板由 `fs-store` 单独拥有，主进程复制契约分别校验源和目标工作区，同名自动生成副本且不覆盖。
- Tab 已增加关闭其他、关闭右侧，按顺序复用现有草稿保存、Terminal 视图关闭和 Conversation 视图生命周期；用户取消一次确认后停止后续关闭。
- 任意 React 上下文菜单打开时都会暂时卸载 Browser View，避免 Electron `WebContentsView` 遮挡框架菜单；Tab 菜单仍保留页面截图预览。
- 「发送到会话」在正文光标处插胶囊，标注「仅本条消息」。「挂载到会话」加入顶部图钉栏，标注「每条消息都带」。「发送到其他会话…」切换到本项目的目标会话或新会话，只把胶囊放入目标草稿，保留原草稿。三项都不自动提交消息。关闭网页会自动移除同一工作空间内指向该页的挂载，切换工作空间不会清空挂载。
  已挂载的 Tab 图标带圆点，提示写明会话名。同一网页或终端按标签去重。正文引用的网页优先，只有挂载时以最后挂载且仍打开的网页为目标，
  资源条标出“操作此页”。设置、首页、远程桌面等没有对应资源的 Tab 不显示入口。远程项目只支持终端和选区，文件等不支持的资源显示禁用原因。
  已排队消息的目标网页关闭后，按[消息队列规则](agent-message-queue.md)暂停处理。重启恢复的后台网页首次加载前可继续挂载，明确新建网页时无需先加载旧页。
- 单元测试覆盖工作区路径保护、通用废纸篓、Finder 显示、Tab 批量关闭、键盘触发和框架布局命令。
- 2026-07-22 全新 detached worktree 门禁：`pnpm install --frozen-lockfile`、`pnpm verify` 通过（148 files / 893 tests），`pnpm smoke:standalone` 通过（local 9/9、UI 6/6、workflow 6/6、restore 4/4）。

### M3：核心内容工作面

> 状态：已完成。

#### 目标

- 覆盖 Browser 网页、编辑器正文、Terminal、Agent Thread 和消息。
- 在不破坏网页登录、文本输入和任务归属的前提下提供高频操作。

#### 方案

- 实现 Browser 原生 Context Adapter 和 shared BrowserContext schema。
- 编辑器根据 editable/selection/image/link 状态贡献命令，保留系统输入行为。
- Terminal 接入复制、粘贴、查找、清屏、发送选区、重启和终止命令。
- Agent Thread 与 Message 菜单复用 conversation run controller 和诊断链。
- “发送给 Agent”只挂载资源或引用到 Composer，不自动发送消息。

#### 验收标准

- Browser 网页右键不启用 CDP、不注入脚本，登录 Profile 保持不变。
- 链接、图片、选区、输入框和普通页面得到不同且正确的菜单。
- Browser action 始终绑定当前 workspace/tab/profile，不漂移到其他工作空间。
- Terminal 粘贴不自动执行；终止操作有确认并留下审计记录。
- Agent 停止动作只影响打开菜单时重新验证后的当前 runId。
- 工作空间切换期间打开的 Browser/Terminal/Agent 菜单立即失效。
- Browser、Terminal、Agent 回归测试和真人跨工作空间验收通过。

#### 当前证据

- Browser 网页使用主进程原生菜单；Electron `context-menu` 参数先归一化为严格、有界的 `BrowserContext`，菜单打开和执行均绑定 workspace、tab、profile 与一次性 action token，不依赖 CDP 或页面脚本注入。
- Browser 的新 Tab 操作显式继承当前 Profile；网页文字选区插入正文，链接、图片和页面保留原生菜单的挂载行为，均不自动发送消息。
- Source/Markdown 编辑器已接入剪切、复制、粘贴、全选、行内选区引用以及链接/图片源复制，并保留编辑器自身输入与选区语义。
- Terminal 已接入复制、粘贴、查找、清屏、发送选区、重启和终止；粘贴只写入 PTY 输入且不附加回车。运行态重启/终止在确认后再次校验当前 workspace、tab 与 session；终态工具栏“重新启动”不重复终止或确认，直接创建新 session，并记录生命周期审计。
- 在 macOS 的当前 Terminal 选中输出，按 ⌘L 或右键选择「发送到会话」。本地会话新增「Terminal 选区」引用，只附上选中的文本，最多 8000 个字符。已有的整页只读引用独立保留。终端查找框和 Agent 输入框不会触发此快捷键。
- 远程终端共用 ⌘L 和「发送到会话」。添加前复核工作空间、终端和选区，保留原稿和图片，不执行命令、不自动发送。每段最多 8000 个字符。三种宿主均在输入框光标处插入可删除的选区胶囊，保留选取时的原文。远程消息最多引用 8 个终端。CCLink 的正文与附录合计不超过 8 KiB。
- 工作台可读页面和对话消息选中文字后，按 ⌘L 或右键「发送到会话」，在正文光标处插入本轮选区。页面已有菜单时保留原菜单。编辑器保留文件与行号，设置页、记忆页中选中的对话文字也可用此快捷键。命令 ID 和自定义键位保持不变，输入框和弹窗保留本地按键。
- 文件、图纸、网页和终端标签先列发送，目录和数据源先列挂载，两个入口同级。选区、查询结果只有单次引用。产品节点使用现有单条消息引用，旧交办引用在主进程已停用，不增加新协议。
- 整终端标签与正文 @ 一样在发送时申请读取授权。顶部图钉沿用常驻授权。常驻挂载的终端在标签上显示会话，右键可指定会话移除。整终端和选区各自独立移除。
- 在远程会话输入框输入 @ 或点击资源按钮，选择同一远程项目的终端。CCLink 由支持读取终端的设备按需提供输出。CodexHost 每次发送新一轮消息时，Studio 从已挂载的终端附带近期输出，最多 8 个终端，每个最多 200 行、8192 个 UTF-16 代码单元。输出经过与本地相同的敏感字段遮盖，仍可能包含私人信息，会随消息进入远端历史。当前轮运行期间不会持续上传。排队消息仅使用入队时选定且发送时仍挂载的终端，不能把新挂载附到旧消息。移除后停止附带，已发送的消息不会撤回。
- CodexHost 验收时打开两个会话，终端依次输出两个不同的测试标记。先框选第一条并按 ⌘L，核对光标处出现选区胶囊、原文保留且没有发送。移除选区后，在第一个会话通过终端标签页右键「发送到会话」，核对整终端胶囊出现在正文。输出第二条后发问，核对能读到第二条且发送后胶囊消失。再通过顶部图钉按钮重复挂载，核对只有一个常驻终端标签。切到第二个会话应看不到挂载。返回第一个会话并移除挂载，输出第三条后发问，核对新消息不再包含该标记。
- Agent Thread 已接入打开、重命名、停止当前 run、复制诊断和归档/恢复；停止命令执行前重新核对 `runId`。消息已接入复制、复制 Markdown 和引用到 Composer，引用不会触发发送。
- 2026-07-22 全新 detached worktree 自动门禁：`pnpm install --frozen-lockfile`、`pnpm verify` 通过（151 files / 902 tests），`pnpm smoke:standalone` 通过（local 9/9、UI 6/6、workflow 7/7、restore 4/4）。
- `docs/ops/context-action-m3-acceptance.md` 的 H1-H4 已由真人逐项确认：Browser Profile 与登录态保持，Terminal 粘贴及终止确认正确，Agent 引用与 run 停止不产生旁路副作用，工作空间切换时旧菜单失效且各工作空间运行现场不串。
- M3 关闭提交 `ca634cb` 已在全新 detached worktree 完成锁定安装和最新整体基线复验：`pnpm verify` 通过（153 files / 926 tests），`pnpm smoke:standalone` 通过（26/26）。

2026-08-29 补充：远程 Terminal 的跨项目拒绝、8 KiB 上限和“不执行、不自动发送”已有定向自动化
覆盖；已登录、已配对且在线的真实 Agent 客户端验收仍待完成，因此这里只声明代码与自动化完成，
不声明远程用户闭环完成。

### M4：领域模块独立贡献

> 状态：已完成。`docs/ops/context-action-m4-acceptance.md` 的 H1-H5 已通过。

#### 目标

- 覆盖数据源、运营、生产、Android 和设置。
- 证明各模块可以独立注册菜单，不修改 ContextMenuHost。

#### 方案

- 每个领域新增自己的 `context-actions.ts`，只导出 commands 和 contributions。
- 数据源命令复用只读查询、凭证隔离和能力状态。
- 运营/生产菜单只提供准备、配置、状态和诊断；外部提交继续进入人工确认。
- Android 菜单复用设备能力状态与现有权限规则。
- 设置菜单只允许重置安全配置和复制非敏感键，不读取密钥原值。

#### 验收标准

- 新增领域菜单不修改全局 Host 和其他领域 command 文件。
- 关闭或缺失某个可选模块时，只隐藏/禁用该模块菜单，不阻断其他区域。
- 数据源和设置菜单无法复制凭证原值。
- 运营/生产菜单不能直接完成远端发布或发送。
- Android 缺少 adb 时菜单显示明确不可用原因，Studio 继续正常运行。
- 各领域单元测试、能力降级测试和受影响 smoke 通过。

#### 当前证据

- `ContextTarget` 已增加数据源、集合、保存查询、记录、运营平台、生产、Android 和设置项；各领域通过自己的 command/contribution 模块注册，没有修改 `ContextMenuHost`。
- 数据源可挂载或发送到会话，查询结果和单条记录只插入本条消息。保留只读查询、稳定标识与记录 JSON 复制，配置端点、凭证和密钥不进入复制命令。
- 运营菜单只准备站点会话、打开本地配置和复制状态；生产菜单只扫描、检查、生成本地报告和复制状态；两者没有发布、发送、下单或支付命令。
- Android 标签提供「挂载到会话」和「抓当前真机帧发送到会话」。正文 @ 仍插入真机胶囊。抓帧和挂载复用现有设备授权与 surface，在 adb 或设备不可用时显示具体原因；设置菜单只允许重置单项安全配置和复制非敏感 setting key，凭证输入行不绑定设置项菜单。
- 单元测试覆盖领域危险命令缺失、领域 owner 调用、Android 缺少 adb、数据源/设置复制边界、设置状态所有者和生产能力降级。
- 2026-07-22 当前 M4 工作树自动门禁：`pnpm verify` 通过（154 files / 932 tests），`pnpm smoke:standalone` 通过（local 9/9、UI 6/6、workflow 8/8、restore 4/4）。workflow 已实际验证运营、生产和设置的鼠标右键与 Shift+F10 路径。
- H1-H5 已由用户统一确认通过：数据源、运营/生产、Android 降级、设置安全边界和跨模块隔离均无阻断问题；M4 功能边界关闭。

### M5：一致性、可访问性与退出验收

> 状态：已完成；`docs/ops/context-action-m5-acceptance.md` 的 H1-H5 已通过。

#### 目标

- 完成所有区域库存、视觉一致性、键盘操作、诊断和长期维护门禁。
- 删除遗留菜单实现，形成可扩展的正式产品基线。

#### 方案

- 建立区域/目标/命令库存，逐项标记已覆盖、明确不需要或延期。
- 统一图标、分组、危险样式、快捷键文案、边界定位和二级菜单。
- 增加命令冲突、重复 commandId、无 owner contribution 和敏感诊断检查。
- 对桌面和窄窗口执行视觉与键盘验收。
- 更新 README、功能文档、架构文档和本地 smoke 清单。

#### 验收标准

- 库存中的所有主要区域都有明确结论，不存在“漏了但不知道”的区域。
- 所有菜单可完全使用键盘完成打开、导航、执行和关闭。
- 没有重复 commandId、孤立 contribution、第二套菜单 store 或遗留全局菜单组件。
- 诊断能区分菜单构建失败、目标失效、权限拒绝和领域执行失败。
- 全新 detached worktree 通过锁定安装、`pnpm verify`、standalone 和受影响 smoke。
- 真人验收覆盖工作空间切换、Browser Profile、Terminal、Agent、危险确认和可选能力降级。
- 远端 CI 通过，工作树干净后才能宣称功能完成。

#### 当前证据

- 已建立并维护区域/目标/owner 库存；当前 29 种 `ContextTarget` 均有明确 contribution 覆盖或产品结论。
- catalog 启动校验会拒绝重复 command/contribution、孤立 contribution、非法排序以及未覆盖 target；单个 contribution 构建失败被隔离并写入诊断，不会拖垮整个 Host。
- 新增 AST 静态门禁，文件计数与系统菜单栏的统计口径见[区域库存](../ops/context-action-inventory.md)；遗留全局菜单文件重新出现会直接失败。
- 键盘支持方向键、Home/End、Tab/Shift+Tab、Enter/Space 和 Escape；初始焦点在可见帧前建立，禁用项暴露明确原因，菜单在紧凑视口内自动避让。
- 工作台状态诊断已纳入最近 50 条脱敏上下文操作失败，可区分构建失败、陈旧目标、权限拒绝和领域执行失败。
- 2026-07-22 焦点时序修正提交 `c2d8262` 已在全新 detached worktree 通过 `pnpm install --frozen-lockfile`、`pnpm verify`（155 files / 937 tests）和 `pnpm smoke:standalone`（local 9/9、UI 6/6、workflow 9/9、restore 4/4）；远端 CI run `29905998042` 的 verify 和 smoke job 均通过。
- 用户接受简化验收，H1-H5 结合 workflow、诊断脱敏、stale-target、contribution 隔离以及 M3 既有人工回归证据全部通过；M5 功能边界关闭，验收记录提交后的干净环境检查与远端 CI 由独立发版会话统一核验。

## 测试策略

### 单元测试

- ContextTarget 解析和 workspace scope。
- Contribution 排序、分组、可见性和禁用原因。
- 命令 ID 唯一性和同命令多入口一致性。
- 菜单位置计算、UI zoom、边界避让和二级菜单。
- stale target、generation 变化和目标删除。
- BrowserContext schema、URL 清洗和敏感字段拒绝。

### 集成测试

- renderer 右键到领域 command 的完整链路。
- Browser WebContentsView 原生菜单到 BrowserManager 的完整链路。
- 工作空间 A 打开菜单后切到工作空间 B，A 的命令无法执行。
- Terminal/Agent 正在运行时菜单动作绑定正确 session/run。
- 可选模块故障时菜单系统和其他模块继续工作。

### 真人验收

- 鼠标、触控板、Shift+F10 和纯键盘使用。
- 窄窗口、全屏、不同缩放比例和多显示器边缘。
- Browser 登录态、链接、图片、文本选区和输入框。
- 文件删除、Terminal 终止、Thread 删除和外部提交确认。
- 工作空间切换与回切后目标、状态和诊断不串。

## 发布与回滚

- 每个里程碑独立分支、独立提交、独立验收，不在一个工作树横跨所有领域。
- M1 只迁移已有行为，失败时可以按领域回退 contribution，不保留新旧菜单双写。
- Browser 原生菜单作为独立能力失败时，只回退网页菜单，不影响 Browser 导航和自动化。
- 某领域 contribution 注册失败时，记录降级原因并跳过该领域，不阻断工作台启动。
- 任何需要违反架构宪法的实现必须先提交 ADR。

## /grilling

必须持续拷问：

1. 是真的复用了命令，还是只把相同代码复制到另一个菜单？
2. 菜单目标是否在执行前重新验证，还是可能操作已经切走的工作空间、Tab 或 Thread？
3. Browser 网页菜单是否偷偷依赖 CDP、脚本注入或高权限 preload？
4. 是否把关键功能藏进右键，导致新用户找不到？
5. 是否因为“方便”而绕过 Terminal、外部发布和删除操作的确认边界？
6. 某个领域失败时，是否只损失自己的菜单，而不是拖垮全局 MenuHost？
7. 菜单项增加后是否仍保持短、相关、可解释，还是变成第二个命令面板？

M5 关闭前不得扩大菜单功能面；后续新增区域必须先更新库存，并通过 catalog 与 owner 静态门禁。

### 标签固定与项目恢复（2026-09-22）

固定状态为 Tab descriptor 的可选布尔字段 `pinned`，由现有 TabModel / WorkspaceState 保存。
项目首页始终排在标签行第一位，只显示首页图标，可悬停查看名称。项目打开或恢复时补齐首页，保留上次选中的文档。首页后面依次为其他固定标签和普通标签。横向滚动只作用于普通标签；窄窗口中放不下的固定项可从“更多固定标签”选择。
用户固定的标签占用 40px，仅显示网站或文件图标；悬停提示和无障碍名称保留完整标题，
未保存状态以角标圆点显示。解除固定后恢复标题和关闭按钮；右键单独关闭和关闭当前标签快捷键仍可用。
批量关闭其他/右侧标签跳过固定标签，拖动只能在同一固定分组内排序。
固定不改变工作空间归属，也不自动保存网站账号。设置等全局临时页保持既有生命周期，不增加重启恢复。
普通网页的账号草稿引用与 Profile 随标签恢复；网站资源服务保留 open 草稿，保存中断回到 open，
只对 cleanup-pending 记录重试清理。用户主动关闭最后一个同草稿标签仍走既有清理入口。
