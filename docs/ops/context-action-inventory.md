# 上下文操作区域库存

> 状态：M5 事实源。日期：2026-12-31。

## 结论

CCLink Studio 只有一个 renderer 菜单 Host、一个瞬时菜单 Store 和一个主进程原生菜单适配器。业务模块只能贡献结构化 target、command 和 contribution，不得创建第二套菜单生命周期。

当前维护门禁统计：

- Renderer context-menu owner：38 个组件、Hook 或测试文件（含 1 个仅隔离右键冒泡的控件文件与 1 个测试文件）。
- 主进程原生菜单适配器 owner：1 个文件（`src/main/browser/browser-context-menu.ts`，同时负责 Browser 网页、主/辅窗口普通文本输入控件标准编辑兜底及沙箱子帧/个人视图图片复制）。
- 门禁的 `native=2` 统计两处 `Menu.buildFromTemplate` 所在文件。除原生右键适配器外，macOS 系统菜单栏由 `src/main/runtime/mac-command-menu.ts` 装配，只通过白名单调用现有命令，不提供右键菜单或弹出菜单。
- ContextMenu Store owner：1 个。
- 结构化 `ContextTarget`：33 种，全部有 contribution 覆盖。

`pnpm verify:context-actions` 使用 TypeScript AST 校验 owner 文件；catalog 单元测试校验 command/contribution 唯一性、owner、分组、顺序和 target 覆盖。新增区域必须同时更新本库存和源码门禁。

## 工作台框架

| 区域                    | Target                         | Renderer owner                  | 结论                                                                                                                                                     |
| ----------------------- | ------------------------------ | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project Strip           | `project` / `remote-workspace` | `ProjectStrip.tsx`              | 本地和远程均可固定工作空间，本地另有路径、Finder、诊断等操作                                                                                             |
| Studio 顶栏设置         | `activity`                     | `App.tsx`                       | 设置入口复用统一菜单和键盘触发，执行既有设置命令                                                                                                         |
| Activity Bar            | `activity`                     | `activity-entry.tsx`            | 打开区域、显示或隐藏工作模式入口、Sidebar 布局                                                                                                           |
| Sidebar 容器            | `sidebar`                      | `Sidebar.tsx`                   | 创建、刷新、宽度、隐藏                                                                                                                                   |
| 前端页面与项目应用列表  | `frontend-page`                | `PageRow.tsx`                   | 右键、键盘和行操作按钮共用统一菜单，执行前核对工作区、代次和当前行可用操作                                                                               |
| 本机文件夹标签          | `local-entry`                  | `FolderBrowserTab.tsx`          | 打开、定位、复制路径和选择项目目录，项目内文件可发送或挂载                                                                                               |
| 视频创作素材、版本和 A2 | `local-entry`                  | `video-file-actions.tsx`        | 右键、键盘与图标按钮共用 Finder 命令，定位素材或成片，无成片时打开工程目录                                                                               |
| 文件树                  | `file`                         | `FileTree.tsx`                  | 文件先发送，目录先挂载，可发送到其他会话草稿。复制/粘贴、重命名、删除等副作用由 FS owner 执行，作用域由 workspace 再校验                                 |
| 桌面快捷按钮            | `desktop-entry`                | `DesktopLaunchButton.tsx`       | 连接、切回、重连、连接其他 VNC 和断开指定会话                                                                                                            |
| Workbench Tab           | `tab`                          | `TabBar.tsx`                    | 发送到会话、挂载到会话、发送到其他会话草稿（含新建）、从会话移除、重命名、固定/解除固定、复制页面、本地文件绝对/相对路径、批量关闭（保留固定标签）和关闭 |
| 顶栏语音                | `voice-bar`                    | `VoiceBarTopbarEntry.tsx`       | 右键、Shift+F10 和 Menu 键共用静音、打开、归位和关闭命令                                                                                                 |
| Status Bar              | `status-item`                  | `StatusBar.tsx`                 | 复制具体状态、工作台诊断                                                                                                                                 |
| 布局分隔条              | `layout`                       | `ResizeHandle.tsx`              | 重置尺寸、隐藏区域                                                                                                                                       |
| 最近会话                | `thread`                       | `ConversationQuickSwitcher.tsx` | 切换、拖入 Workbench、重命名、停止、诊断和关闭；与会话 Sidebar 共用命令                                                                                  |

远程桌面标签页显示方式控件：`src/renderer/src/features/remote-desktop/desktop-controls.tsx` 的 `onContextMenu` 仅阻止浮层右键事件经 React Portal 冒泡到 `TabBar`，避免误打开标签页菜单。显示方式由既有 `FloatingSurface` 左键菜单承载；该文件不展示右键菜单、不新增 `ContextTarget`、菜单 Host 或 Store，也不注册独立右键命令。

## 核心内容

| 区域                                                                         | Target                                          | Renderer owner                                                                                   | 结论                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source 编辑器                                                                | `editor`                                        | `SourceTextEditor.tsx`、`markdown-source-pane.tsx`（CodeMirror 鼠标及键盘入口）                  | 输入、选区、链接和图片命令                                                                                                                                                                                                                  |
| Markdown 编辑器                                                              | `editor` / `markdown-selection`                 | `MarkdownEditor.tsx`、`WorkbenchContent.tsx`                                                     | 复用编辑器 surface，不创建独立菜单                                                                                                                                                                                                          |
| Markdown 原图查看器                                                          | `rendered-image`                                | `MarkdownImage.tsx`、`MarkdownEditor.tsx`                                                        | 查看器将右键事件交给编辑器，按当前 Tab 和图片来源复用「复制图片」「复制图片来源」命令                                                                                                                                                       |
| 通用图片                                                                     | `rendered-image`                                | `use-register-context-actions.ts`                                                                | 文档级监听只处理已加载且未由专用菜单接管的图片，复用编辑器的两条图片命令                                                                                                                                                                    |
| App 开发                                                                     | `app-development`                               | `app-development-context-surface.ts`                                                             | 目录节点、样稿与控件、用例和问题单单次引用，目录定位与写操作复用既有入口                                                                                                                                                                    |
| Altium 图纸预览                                                              | `altium-drawing`                                | `AltiumPreview.tsx`                                                                              | 复制图片、元件信息，元件选区单次引用，图纸发送或挂载到会话                                                                                                                                                                                  |
| 网页截图                                                                     | `image-preview`                                 | `use-page-screenshot.tsx`                                                                        | 右键和复制按钮均取原始截图，预览缩放不改变复制尺寸                                                                                                                                                                                          |
| 隔离预览                                                                     | native image                                    | `src/main/browser/browser-context-menu.ts`                                                       | 沙箱文档子帧与独立个人视图复用网页的图片复制命令，不向页面提供剪贴板接口                                                                                                                                                                    |
| Agent 消息图片                                                               | `message-image`                                 | `MessageImageCard.tsx`                                                                           | 保存、另存为、打开、复制位图/地址/已保存路径、Finder 定位                                                                                                                                                                                   |
| 图片预览                                                                     | `image-preview`                                 | `ImagePreviewView.tsx`                                                                           | 复制位图、复制路径和 Finder 定位；右键、快捷键和工具栏复用同一命令                                                                                                                                                                          |
| Terminal                                                                     | `terminal`                                      | `WorkbenchContent.tsx`                                                                           | 复制、粘贴、查找、清屏、选区发送、标签发送或挂载和生命周期                                                                                                                                                                                  |
| Agent Thread                                                                 | `thread`                                        | `local-session-sidebar.tsx` / `session-sidebar-primitives.tsx` / `ConversationQuickSwitcher.tsx` | 切换、在 Workbench 打开、重命名、停止、诊断和关闭                                                                                                                                                                                           |
| CCLink 会话                                                                  | `remote-thread`                                 | `ConversationQuickSwitcher.tsx`                                                                  | 打开、在中间 Tab 打开、归档                                                                                                                                                                                                                 |
| 项目会话列表                                                                 | `thread` / `remote-thread` / `codexhost-thread` | `project-sessions-dock.tsx`                                                                      | 行与「更多操作」按钮通过 `sessionRowActions` 复用对应会话菜单和命令权限                                                                                                                                                                     |
| CodexHost 会话                                                               | `codexhost-thread`                              | `codexhost-session-list.tsx` 复用 `local-session-sidebar.tsx` 的行菜单                           | 打开、重命名、停止指定轮次、归档和恢复                                                                                                                                                                                                      |
| Agent Message                                                                | `message`                                       | `ConversationMessageRenderer.tsx`                                                                | 复制、Markdown、引用到 Composer                                                                                                                                                                                                             |
| Agent 文本选区                                                               | `conversation-selection`                        | `use-conversation-selection-menu.ts`                                                             | 发送到会话、复制、朗读                                                                                                                                                                                                                      |
| 工作台页面选区                                                               | `page-selection`                                | `use-conversation-selection-menu.ts`                                                             | 已有菜单优先，发送到会话、复制                                                                                                                                                                                                              |
| Browser 页面                                                                 | bounded native context                          | `src/main/browser/browser-context-menu.ts`                                                       | Electron 原生菜单，文字选区发送到会话。图片可保存、另存为、复制位图或地址，并可定位已保存文件、复制路径                                                                                                                                     |
| 普通文本输入控件（对话输入框、地址栏、查找框、重命名框、表单框、只读文本框） | native standard edit                            | `src/main/browser/browser-context-menu.ts`、`use-register-context-actions.ts`                    | 主/辅窗口未接管的 `<input>` / `<textarea>` 由统一原生适配器提供标准系统编辑菜单（密码及明文凭证框不提供剪切/复制，保留粘贴；只读文本框仅提供复制/全选），复用到 DOM `paste` 与撤销栈；Source 源码框、xterm、Markdown 编辑器保留各自专业菜单 |

## 领域模块

| 区域     | Target                                            | Renderer owner                  | 结论                                                    |
| -------- | ------------------------------------------------- | ------------------------------- | ------------------------------------------------------- |
| 数据源   | `data-source` / `data-collection` / `saved-query` | `DataSourcesPanel.tsx`          | 先挂载后发送、只读查询、稳定标识和连接状态              |
| 数据记录 | `data-record`                                     | `DataSourceQueryTab.tsx`        | 复制记录，查询结果和记录仅发送到本条草稿                |
| 硬件生产 | `production`                                      | `HardwareProductionSection.tsx` | 扫描、检查、本地报告；不下单                            |
| Android  | `android`                                         | `AndroidDisplay.tsx`            | 挂载到会话、抓当前真机帧发送到会话、连接/断开与能力降级 |
| 设置项   | `setting`                                         | `SettingsRow.tsx`               | 安全重置和非敏感 key；凭证行不绑定                      |

## 其他绑定组件

- `DataSourcesPanel.tsx`、`DataSourceQueryTab.tsx`、`HardwareProductionSection.tsx`、`AndroidDisplay.tsx` 和 `SettingsRow.tsx` 是领域 target adapter。
- `ConversationMessageRenderer.tsx` 只解析消息 target；业务动作仍由 Agent 领域 command 拥有。
- `pasted-text-cards.tsx` 的长文本预览只阻止右键事件冒泡，不注册独立菜单。
  `pasted-text-cards.test.tsx` 用父层监听器验证预览中的右键不会触发底层消息操作。
- 本地 Claude 代码块工具栏通过消息 target 的 `codeBlock` 定位调用
  `terminal.runConversationCodeBlock`，执行 owner 为 `features/terminal/conversation-terminal-command.ts`，
  实际权限与进程仍由主进程 Terminal 拥有；命令由既有 Agent bootstrap 注册，
  不放入菜单 contribution 目录，也不增加独立菜单。
- `ResizeHandle.tsx` 只解析布局 target；不拥有 Sidebar 或 Agent 状态。

## 明确不提供菜单

- Logo、标题、分隔装饰、空白填充和纯状态图标。
- 密码、Token、API Key 等凭证输入行不提供设置项菜单，只提供不含剪切、复制的原生编辑菜单（允许粘贴）。可显示明文的密钥、含令牌的登录链接、验证码和配对码输入控件标记 `data-studio-credential`。主辅窗口共用 `src/preload/native-edit.ts` 识别可信手势与失焦，复用 `src/shared/native-edit-target.ts` 判断控件类型。preload 不生成菜单，不计入 renderer owner。
- 普通只读非表单文本不做无条件右键兜底，避免右键标题/标签时误弹菜单。
- 没有稳定对象身份且不能产生有意义操作的页面空白。
- 发布、发送、付款、下单和不可逆远端提交的最终确认按钮。

## 维护规则

本地朗读由 `features/local-tts/tts-commands.ts` 贡献 `tts.read`、`tts.readSelection`、
`tts.settings`。MD 工具栏、消息按钮、统一选区菜单和命令面板复用这些命令；
网页选区继续由 `browser-context-menu.ts` 的原生适配器绑定当次目标，执行主进程朗读服务。
不增加右键触发 owner，不建立第二菜单。

1. 新增 target 时先扩展 `ContextTarget` 和本库存，再由领域 `context-actions.ts` 注册。
2. 不得新增 renderer 原生 `Menu`、第二个 `ContextMenuHost` 或第二个菜单 Store。
3. Browser 网页菜单只能走现有主进程原生适配器。
4. 禁用项必须给出原因；菜单构建不得等待网络或慢 IPC。
5. 失败诊断只记录类别、command/contribution ID、target kind 和脱敏消息，不记录 target payload、凭证或网页正文。
6. 新增 owner 文件必须更新 `scripts/verify-context-action-boundary.mjs`，否则 `pnpm verify` 失败。
