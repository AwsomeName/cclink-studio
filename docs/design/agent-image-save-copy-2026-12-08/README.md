# Agent 找到的图片：保存位置 / 右键保存 / Cmd+C 复制 — 产品与架构设计

> 日期：2026-12-08  
> 范围：仅设计与方案评估（不改 `src/`），配套交互效果图见 [`mockup.html`](./mockup.html)，用户原场景截图见 [`user-screenshot.webp`](./user-screenshot.webp)。

---

## 一、核心结论（先给结论，再拷问）

**用户反馈原话**：“结果不错，问题是图片保存到哪里了，也没有右键保存或者 cmd + C 直接复制到路径”

**一句话结论**：用户遇到的不是单个按钮缺失，而是**“找图 → 确认落盘位置 → 拿走图片/路径”整条链路的三处断点**：
1. **状态不透明**：Agent 实际只是返回了在线 URL（并未落盘），但消息里的 `![alt](url)` 被渲染成不可点击、无状态的纯文本条 `图片：...`，配合 Agent 自写的 `[打开图片保存]` 链接，让用户误以为已经保存或点击即保存。
2. **浏览器出口缺失**：点开图片 URL 进入内嵌浏览器 `WebContentsView` 后，右键菜单只有“在新 Tab 打开图片 / 复制图片地址 / 将图片挂到 Agent”，**没有保存图片、另存为、复制图片**，也没有独立图片页的 `Cmd+C` 响应。
3. **跨入口心智分裂**：工作台已有本地图片预览（`FilePreview.tsx`，支持 `Cmd+C` 复制位图）和统一下载存储（`BrowserDownloadStore`），但与 Agent 消息图片、浏览器图片右键彼此割裂，用户拿不到“已落盘的真实路径”，也无法一键复制位图或路径。

**推荐方案总览**：
- **默认保存位置**：默认保存到系统 **`~/Downloads`**（与浏览器标准习惯及现有 `BrowserDownloadStore` 用户下载目录完全一致，**不污染 Git 代码仓库**，且全局/远程会话无需分叉）；同时提供**「保存到当前工作空间」**和**「另存为…」**入口。
- **Agent 找图策略**：**默认不自动落盘**，消息中把 Markdown 图片渲染为结构化**图片资源卡片**，以真实文件/下载事实区分「未保存（仅在线链接）」「已保存（展示可读路径）」「文件已移动」三态；**绝不以 Agent 文案自述冒充已保存**。
- **快捷键语义**：有文本选区时 100% 保留系统文本复制；无选区且焦点在图片卡片/图片 Tab 时，**`Cmd/Ctrl+C` 复制图片位图**（与现有 `FilePreview` / Preview.app 一致），**`Option+Cmd+C`（Win/Linux `Alt+Shift+C`）复制文件路径**，并在卡片和保存成功 Toast 上直接提供一键「复制路径」「在 Finder 中显示」按钮。
- **架构纪律**：**复用现有唯一状态所有者**——`BrowserDownloadStore`（下载记录）、`AgentMessageImageStore`（仅限会话私有附件）、统一上下文操作系统（`ContextMenuStore` + `ContextMenuHost` + `browser-context-menu.ts`）；同时修补一个关键现状隐患：**`will-download` 监听当前仅绑在 `PlaywrightBridge` 上，必须上收到 `BrowserManager` 独立绑定**，确保 Playwright 降级时保存图片依然可用。

---

## 二、现状代码核实（事实基线）

核对仓库当前代码，确认用户截图中的现象由以下真实代码导致：

| 环节 | 现状代码位置 | 真实行为与缺口 |
| --- | --- | --- |
| Agent 回复里的 Markdown 图片 | `src/renderer/src/components/common/ConversationMarkdown.tsx`（L302–307） | `case 'image'` 仅渲染 `<span className="conversation-markdown-image-alt">图片：{token.content}</span>`，直接丢弃 `src`，不可点击、无操作、无落盘状态；L378 的 `normalizeConversationMarkdownFilePath` 也只认 `.md`/`.markdown`，不认本地图片路径。 |
| 会话消息图片资源 | `src/renderer/src/components/common/ConversationMessageRenderer.tsx`、`features/agent-conversations/message-image-preview.tsx` | 仅处理 `message.resources` 中的用户附件图片（存储于 `AgentMessageImageStore`，位于 `userData` 下按会话 SHA-256 哈希分目录的私有文件，权限 `0o700/0o600`），未接入右键菜单与导出。 |
| 浏览器图片右键菜单 | `src/main/browser/browser-context-menu.ts`（L229–248） | 当 `mediaType === 'image' && srcUrl` 时，仅有 `open-image`（在新 Tab 打开图片）、`copy-image-url`（复制图片地址）、`send-image-to-agent`（将图片挂到 Agent）三项；**缺失保存图片、另存为、复制图片**。 |
| 浏览器下载与落盘 | `src/main/browser/browser-download-store.ts`、`BrowserDownloadsMenu.tsx` | 已是统一下载唯一所有者：用户下载默认进 `app.getPath('downloads')`（`retention: 'kept'`）；Agent 下载进 `{userData}/agent-downloads/<taskRunId>/`（`retention: 'temporary'`，7 天过期清理），支持 `keepDownloadToWorkspace`（落 `<workspace>/.cclink-studio/downloads/...`）、`saveDownloadAs`、`revealDownload`、`openDownload`、`discardDownload`。 |
| **隐藏架构缺口** | `src/main/playwright/playwright-bridge.ts`（L1164–1226） | `electronSession.on('will-download')` **目前只在 `PlaywrightBridge.bindElectronDownloadOwner` 中绑定**！若 Playwright 不可用或当前 Tab 尚未被 claim，Electron 下载不会进入 `BrowserDownloadStore`。 |
| 本地图片预览与剪贴板 | `src/renderer/src/components/workbench/FilePreview.tsx`、`src/renderer/src/utils/image-clipboard.ts` | 本地图片 Tab 已有 `ContextTarget { kind: 'image-preview' }` 与 `imagePreview.copyImage`（支持 `Cmd/Ctrl+C` 和右键，非 PNG 自动经 Canvas 转 PNG 写入系统剪贴板），但缺少“复制路径”“在 Finder 中显示”。 |
| Toast 反馈 | `src/renderer/src/components/common/Toast.tsx` | 全局单例，目前仅支持单个 `action` 按钮，成功提示默认 3 秒消失。 |
| 统一上下文操作门禁 | `docs/features/context-action-system.md`、`docs/ops/context-action-inventory.md` | 禁止新增独立右键菜单或第二套菜单 Store；新增 renderer 目标必须扩展 `ContextTarget`、登记库存并更新 `scripts/verify-context-action-boundary.mjs`。 |

---

## 三、产品逻辑拆解

### A. 图片“在哪”的可见性

核心原则：**落盘状态必须由真实文件系统/下载记录事实驱动，绝不依赖 Agent 文本自述。**

对所有出现在会话或浏览器中的图片，清晰呈现三种真实状态：

| 状态 | 判定依据（事实源） | UI 呈现 | 主操作 |
| --- | --- | --- | --- |
| **未保存（仅在线链接）** | 只有 `http(s)` URL，且在 `BrowserDownloadStore` 中无该 URL 的有效已保存记录 | 灰/琥珀色徽标 `未保存 · 在线链接` + 来源域名（如 `img1.baidu.com`） | 一键 `保存图片`、`在浏览器打开`、`复制地址` |
| **已保存到本地** | 绑定了 `BrowserDownloadStore` 中 `status === 'completed' && !fileMissing` 的记录，或本地路径经主进程 `fs` 校验存在 | 绿色徽标 `已保存` + 可读路径（如 `~/Downloads/银翼杀手-罗伊临终独白.jpg` 或工作区相对路径）+ 体积 | `复制图片`、`复制路径`、`在 Finder 中显示`、点击预览 |
| **原文件已移动或删除** | 曾有关联 `savedPath` / `downloadId`，但主进程核验 `fileMissing === true` | 警示徽标 `文件已移动或删除` + 原路径灰显 | 若有 `sourceUrl` 提供 `重新保存`；否则仅保留提示 |

> **关键细节**：用户在浏览器图片 Tab 右键“保存图片”成功后，因为卡片与浏览器共享 `useBrowserDownloadStore`（按 `sourceUrl` 映射已保存记录），**右侧 Agent 消息里的同一张图片卡片也会立即同步刷新为「已保存 · 路径」状态**——用户回到会话一眼就能看到图落在哪。

### B. 浏览器图片 Tab / 页面图片的右键保存与复制

覆盖两类场景：**普通网页中的 `<img>`** 与 **在 Browser Tab 中直接打开的图片 URL**（Chromium Standalone ImageDocument，即用户截图中的 `img1.baidu.com` 标签页）。

遵循 `docs/features/context-action-system.md` 规范：Browser `WebContentsView` 继续使用主进程原生菜单适配器（`src/main/browser/browser-context-menu.ts`），**不注入 DOM、不使用 CDP**。

图片上下文菜单（`mediaType === 'image' && srcUrl`）分组与排序：

| 分组 | 菜单项 | Action ID | 可见/启用条件 | 执行方式 |
| --- | --- | --- | --- | --- |
| 打开/导航 | 在新 Tab 打开图片 | `open-image` | 当 `pageUrl !== srcUrl` 时显示（**已在独立图片 Tab 内时不重复显示**） | 继承当前 `profileId` 打开新 Tab |
| 保存/落盘 | **保存图片** | `save-image` | `srcUrl` 为有效 `http(s)` URL | 走当前 Tab 所属 Session 发起受控保存至默认位置，记入 `BrowserDownloadStore` |
| 保存/落盘 | **图片另存为…** | `save-image-as` | `srcUrl` 为有效 `http(s)` URL | 弹出系统保存对话框，用户指定目录与文件名，记入 `BrowserDownloadStore` |
| 复制/发送 | **复制图片** | `copy-image` | `hasImageContents === true`（未加载完成时禁用并显示“图片尚未加载完成”） | 主进程调用 `webContents.copyImageAt(x, y)`，直接把已解码图像写入系统剪贴板 |
| 复制/发送 | 复制图片地址 | `copy-image-url` | 始终可用 | `clipboard.writeText(srcUrl)` |
| 复制/发送 | **在 Finder 中显示已保存图片** | `reveal-saved-image` | 仅当 `BrowserDownloadStore` 内存中已存在同 `srcUrl` 且 `!fileMissing` 的已完成记录时显示（O(1) 内存查询，不阻塞菜单打开） | `browserDownloadStore.revealDownload(record.id)` |
| 复制/发送 | **复制已保存路径** | `copy-saved-image-path` | 同上，仅当已有未丢失的本地记录时显示 | `clipboard.writeText(savedPath)` |
| 复制/发送 | 将图片挂到 Agent | `send-image-to-agent` | 始终可用 | 挂载资源到 Composer，不自动发送 |

**保存成功反馈（Toast + 下载气泡双轨）**：
- 保存完成后，`BrowserDownloadStore` 广播 `browserDownload:changed`。
- Renderer 弹出轻量 Toast（停留 6 秒，可关闭）：  
  `已保存：银翼杀手-罗伊临终独白.jpg（~/Downloads）` + 操作按钮 **`[在 Finder 中显示]`** **`[复制路径]`**。
- 同时，浏览器工具栏现有的 `BrowserDownloadsMenu`（下载气泡）同步显示该记录，随时可回查、打开、定位、保留到工作空间或另存为。

### C. Agent 消息里的图片资源卡片（预览、保存、复制图片、复制路径、在 Finder 中显示）

把 `ConversationMarkdown.tsx` 中原本无交互的 `<span>图片：xxx</span>` 升级为结构化的 **`MessageImageCard`**，并遵守上下文操作宪法——**核心能力直接可见，右键菜单作为高效补充且复用同一组 `commandId`**：

1. **卡片视觉与内联操作**：
   - **左侧缩略图区**（56×56 圆角缩略图）：
     - 本地已保存图片：受控展示缩略图，点击在工作台 `FilePreview` 标签页打开大图预览；
     - 仅在线链接：默认展示干净的图片图标占位（**不让高权限 renderer 直接裸连任意第三方 `<img>` 导致 Referer/Cookie 泄露或追踪像素**；Phase 2 可提供主进程受控缩略图缓存），点击“在浏览器打开”查看原图。
   - **中间信息区**：
     - 第一行：图片名称/alt（如 `《银翼杀手》罗伊临终独白，中英字幕拼接图`）
     - 第二行：**真实状态徽标 + 路径/来源**
       - 未保存：`未保存 · 仅在线链接 · img1.baidu.com`
       - 已保存：`已保存 · ~/Downloads/银翼杀手-罗伊临终独白.jpg · 184 KB`（悬停 tooltip 显示完整绝对路径）
   - **右侧可见按钮区**（高频动作一眼可点）：
     - 未保存态：`保存图片`（主按钮）、`打开`、`复制地址`
     - 已保存态：`复制图片`、`复制路径`、`Finder`（`在 Finder 中显示`）
2. **统一右键菜单（`ContextTarget { kind: 'message-image' }`）**：
   - 注册到全局 `CommandRegistry` 与 `MenuContributionRegistry`，走唯一 `ContextMenuHost`：
     - 打开/导航：`在工作台预览`（已保存）或 `在浏览器新 Tab 打开`（在线链接）、`在 Finder 中显示`（未保存时禁用，原因：“图片尚未保存到本地”）
     - 保存：`保存图片`（未保存时启用）、`保存到当前工作空间`（仅本地工作空间可用时显示）、`另存为…`
     - 复制/发送：`复制图片`（`⌘C`）、`复制文件路径`（`⌥⌘C`，未保存时禁用，原因：“请先保存图片”）、`复制图片地址`（有 `sourceUrl` 时显示）、`引用到输入框`
   - 点击卡片选中后支持键盘 `Shift+F10` / `Menu` 键打开同一菜单，方向键与 `Escape` 完整可用。

### D. `Cmd+C` 语义设计（位图 vs 路径，何时触发）

**硬性第一铁律：绝不劫持文本选区！**只要当前窗口或网页存在非空文本选区（`window.getSelection()` / 网页 `selectionText`），`Cmd/Ctrl+C` 必须 100% 复制选中的文字。

在**无文本选区**时，各焦点区域的快捷键语义严格统一如下：

| 当前焦点区域 | `Cmd/Ctrl + C` | `Option+Cmd+C`（Win/Linux `Alt+Shift+C`） | 反馈 Toast |
| --- | --- | --- | --- |
| 任意区域有文本选区 | **复制选中文本**（系统默认） | 不拦截 | — |
| **Browser 独立图片 Tab**（如 `img1.baidu.com`） | **复制图片位图**（主进程 `before-input-event` 识别独立图片文档并复制图像） | 若有已保存记录 → **复制本地路径**；否则 → **复制图片地址** | `已复制图片（按 ⌘S 保存到本地）` / `已复制路径` |
| **工作台本地图片预览 Tab**（`FilePreview.tsx`） | **复制图片位图**（沿用现有 `imagePreview.copyImage`） | **复制本地文件路径** | `图片已复制` / `已复制文件路径` |
| **Agent 消息图片卡片**（点击选中获焦，**已保存**） | **复制图片位图**（自动转 PNG 写剪贴板，可直接粘贴到微信/飞书/文档） | **复制本地文件路径**（可直接粘贴到终端/代码/Markdown） | `已复制图片（按 ⌥⌘C 复制路径）` / `已复制文件路径` |
| **Agent 消息图片卡片**（点击选中获焦，**未保存**） | 若用户已打开同 URL 浏览器页或已保存则复制位图；否则不静默失败，明确提示**“图片尚未保存，已复制图片地址（点击「保存图片」后可复制位图和路径）”**（或在确认拉取后复制位图，见开放问题） | **复制图片地址** | 明确告知实际写入剪贴板的内容 |

> **为什么不在 `Cmd+C` 时同时写入 `image/png` + `text/plain`（路径）？**  
> 这是一个经典桌面剪贴板陷阱：微信、飞书、Notion、Slack 和多数富文本编辑器在剪贴板同时包含 `text/plain` 与 `image/png` 时，会**优先按纯文本粘贴**，导致用户想贴图却贴出一串 `/Users/apple/Downloads/xxx.jpg`。因此**位图与路径必须分通道触发**：`Cmd+C` 固定复制图片位图（与现有 `FilePreview` 和 macOS Preview.app 对齐），`Option+Cmd+C`（与 macOS Finder 拷贝路径快捷键对齐）+ 卡片一键按钮固定复制路径，零惊喜、零误贴。

---

## 四、默认保存位置、命名规则与重名处理

### 1. 默认保存位置对比与推荐

| 方案 | 路径示例 | 优点 | 风险 / 缺点 | 结论 |
| --- | --- | --- | --- | --- |
| **A. 系统下载目录（推荐默认）** | `~/Downloads/<文件名>` | 1. 与所有浏览器及 Studio 现有 `BrowserDownloadStore` 用户下载行为 100% 一致；<br>2. **绝不污染当前 Git 代码仓库**（用户常在开发工作区顺手找参考图/截图，见用户截图）；<br>3. 全局会话与远程工作空间行为一致，无需分叉；<br>4. Finder / 聊天软件选图最顺手。 | 若图片本身就是当前文档/项目的素材，需要点“保存到工作空间”或拖入项目。 | **推荐作为默认落盘位置** |
| **B. 当前工作空间目录** | `<workspacePath>/assets/images/` 或 `.cclink-studio/downloads/` | 与项目同目录，方便 Markdown 相对路径引用。 | 1. 可见目录直接污染 Git `status` 且与既有项目目录规范冲突；<br>2. 隐藏目录 `.cclink-studio/` 在 macOS Finder 默认不可见，用户仍找不到；<br>3. 无本地工作空间（全局/远程会话）必须回退。 | **作为显式操作入口**（`保存到当前工作空间`）及 Phase 2 可选偏好，不作默认 |
| **C. 会话附件目录** | `{userData}/.../<sha256>/<sha256>.jpg` | 已有 `AgentMessageImageStore`。 | `0o700/0o600` 私有存储、SHA-256 哈希命名、对用户完全不可读；混淆内部私有数据与用户文件。 | **明确否决**（仅保留为聊天记录私有附件存储） |

### 2. 命名规则（针对真实图床 URL 优化）

很多国内图床 URL 没有可读文件名和扩展名——例如用户截图中的真实 URL：  
`https://img1.baidu.com/it/u=3404750680,3323511159&fm=253&fmt=auto&app=138&f=JPEG`

命名按以下优先级生成，确保文件名人类可读、扩展名真实有效：
1. **确定真实扩展名（绝不轻信 URL 后缀）**：根据响应体魔数（Magic Bytes）+ `Content-Type` 映射扩展名（`image/jpeg` → `.jpg`，`image/png` → `.png`，`image/webp` → `.webp`，`image/gif` → `.gif`，`image/avif` → `.avif`）。
2. **确定文件主名（Stem）**：
   - 优先取 `Content-Disposition` 或 URL 路径段中**有意义的文件名**（排除空名、纯哈希/纯数字、`it`/`u=...`/`image`/`download` 等无意义段）；
   - 否则优先取 **Agent 消息中图片 `alt` / 标题**（如 `银翼杀手-罗伊临终独白`），截断至 48 字符，使用现有 `sanitizeFilename` 清洗 `/ \ : * ? " < > |` 及控制字符；
   - 仍为空时退回时间戳命名：`image-20261208-211345.jpg`。
3. **重名处理**：
   - 复用 `BrowserDownloadStore` 现有策略：**绝不静默覆盖**，自动递增序号：`银翼杀手-罗伊临终独白.jpg` → `银翼杀手-罗伊临终独白-1.jpg` → `-2.jpg`。
   - 落盘写入使用独占创建/临时文件原子重命名，防止并发下载覆盖。
   - 仅在用户主动使用「另存为…」并在系统保存框中明确选择覆盖时，遵循操作系统标准覆盖确认。

---

## 五、Agent 侧策略：自动下载 vs 用户触发保存

**结论：默认不自动落盘用户目录；仅在用户明确要求“下载/保存”时才落盘；任何情况下，UI 状态只认真实文件事实，绝不信 Agent 口头自述。**

### 为什么不默认自动下载？
1. **避免垃圾文件轰炸**：Agent 找图时经常浏览 3–5 张候选图并截图确认清晰度（用户截图里 Agent 就执行了多轮导航与核验），自动全存到 `~/Downloads` 或工作区会迅速污染目录。
2. **最小权限与不可信内容边界**：网页资源属于不可信输入；未经用户明确要求，不应自动把外部二进制写入项目工作区。
3. **语义诚实**：Agent 找到图片后直接输出 Markdown 图片 `![描述](url)`，由 Studio 渲染成交互式 `MessageImageCard`（清晰显示「未保存 · 在线链接」+ 一键「保存图片」按钮），既不误导用户，也免去了 Agent 编造 `[打开图片保存]` 这类容易产生歧义的文案。

### 何时由 Agent 落盘？
- 当用户**明确下达下载/保存指令**（例如“帮我找图并保存到桌面/保存到当前项目”）：
  - Agent 调用现有浏览器下载链路（或 Phase 2 的受控 `browser_save_image` 工具），文件进入 `BrowserDownloadStore` 受控流转（临时区 `{userData}/agent-downloads/<taskRunId>/` 或用户指定且通过权限校验的工作区路径），工具返回主进程签发的真实 `downloadId` 与落盘路径。
  - UI 通过 `BrowserDownloadStore` / `fs` 核验该路径真实存在后，才将该卡片渲染为绿色「已保存」状态。
- **防自述造假红线**：哪怕 Agent 在纯文本里写“我已经帮你保存到 `/Users/.../blade.jpg`”，如果主进程 `BrowserDownloadStore` 与工作区文件核验查不到真实文件，卡片**绝不显示「已保存」**，而是显示「未保存」或「未找到该本地文件」。

---

## 六、架构设计：状态所有者、IPC、权限面、失败降级与诊断

### 1. 状态所有者矩阵（严守“状态只有一个所有者”）

| 状态域 | 唯一所有者 | Renderer 投影 | 说明 |
| --- | --- | --- | --- |
| 浏览器下载与图片保存记录 | 主进程 `BrowserDownloadStore`（`browser-downloads.json`） | `useBrowserDownloadStore`（只读投影） | 浏览器右键保存、消息卡片保存、工具栏下载气泡**全部复用同一份记录**，不另起 `ImageDownloadStore`。 |
| Electron Session 下载捕获 | 主进程 `BrowserManager`（**须从 `PlaywrightBridge` 上收/补齐**） | 无 | 确保即使 Playwright 不可用/未 claim，用户手动保存图片也能触发 `will-download` 并入账 `BrowserDownloadStore`。 |
| 会话私有图片附件 | 主进程 `AgentMessageImageStore` | `MessageImagePreview` | 只存聊天历史私有附件，不充当用户导出目录；支持从中“另存为…”导出。 |
| 菜单瞬时 UI 状态 | Renderer `ContextMenuStore` + `ContextMenuHost`；Main `browser-context-menu.ts` | 单一全局菜单 Host | 新增 `ContextTarget { kind: 'message-image' }`，严禁组件自写 `onContextMenu` 浮层。 |
| 本地工作区文件与预览 | 主进程 `FileService` | `FilePreview` / `useFsStore` | 已保存图片在工作区内的路径校验、预览与 Finder 定位复用现有契约。 |

### 2. IPC 契约设计（契约先于实现，统一白名单）

**复用现有 IPC（不重复造轮子）**：
- `browserDownload:list / get / keepToWorkspace / saveAs / reveal / open / discard / cancel` + 事件 `browserDownload:changed`
- `fs:revealPath`、`fs:openPath`
- `agent:readMessageImage`

**最小新增/扩展契约**（全部通过 `defineIpcCall` + Zod schema + `trustedRendererGuard`）：

1. **扩展 `BrowserContext` schema**（`src/shared/ipc/browser.ts` & `browser-schema.ts`）：
   - 增加 `x: number`、`y: number`（点击坐标，非负有界整数，供 `webContents.copyImageAt(x, y)` 使用）与 `hasImageContents: boolean`（来自 Electron `ContextMenuParams`）。不新增 Cookie、DOM 或网页正文透传。
2. **新增 `browserDownload:saveImage`**：
   - 入参：`{ sourceUrl: string, suggestedTitle?: string, workspaceKey: string | null, destination: 'downloads' | 'workspace' | 'save-as', sourceTabId?: string, refererUrl?: string }`
   - 校验：
     - `sourceUrl` 仅允许 `http:` / `https:`；
     - `destination === 'save-as'` 时由**主进程直接弹出 `dialog.showSaveDialog`**，绝不接受 renderer 传入的任意目标绝对路径；
     - `destination === 'workspace'` 时由主进程校验 `workspaceKey` 对应的真实本地工作空间路径并防符号链接逃逸；
     - 拉取时优先复用 `sourceTabId` 所属 Browser Session（继承当前 Profile Cookie/UA 与 Referer），无来源 Tab 时使用默认持久浏览器 Session；
     - 流式校验响应头 + 魔数 + 大小上限（默认 50 MB），落盘写入并登记进 `BrowserDownloadStore`，广播 `browserDownload:changed`。
   - 返回：`{ success: true, download: BrowserDownloadRecord } | { success: false, cancelled?: boolean, errorCode: ImageSaveErrorCode, errorMessage: string }`
3. **新增 `browserDownload:copyImage`（按 `downloadId` 复制已保存图片位图）** 或复用 `fs:readFile` + 现有 renderer `copyBase64ImageToClipboard`：
   - 推荐：主进程提供受控 `browserDownload:readImageForClipboard(downloadId)`（限定仅已完成、未丢失且 ≤ 20 MB 的图片下载记录，校验魔数后返回 `{ base64, mimeType }`），renderer 直接复用已有的 `copyBase64ImageToClipboard` 完成 WebP/AVIF/JPEG → PNG 转换并写入剪贴板。这样**免于在主进程引入额外图像转码原生依赖**，同时复用已验证的 `image-clipboard.ts`！
4. **复用 `browserDownload:changed` 驱动 Toast**：
   - 主进程原生菜单点“保存图片”完成后更新 `BrowserDownloadStore` 并推送 `browserDownload:changed`，renderer 识别本次新完成的 `trigger === 'user'` 记录即弹出带 `[在 Finder 中显示]` `[复制路径]` 的 Toast，**无需新增独立事件通道**。

### 3. 权限面与安全边界

- **本地能力免登录**：全程纯本地能力，无需 CCLink 账号，远程功能离线/缺失时 100% 正常工作。
- **NO_SYSTEM_KEYCHAIN**：完全不触碰任何系统钥匙串。
- **不可信内容与 SVG 隔离**：
  - 禁止将外部 `http(s)` SVG 直接渲染进拥有 preload 的 renderer DOM，也禁止对 SVG 做自动 Canvas 光栅化执行潜在脚本；SVG 文件仅允许保存到磁盘并在卡片显示图标占位。
  - 远程图片 URL 仅支持 `http:` / `https:`，严格拒绝 `file:`、`javascript:`、`vbscript:` 等协议，防路径穿越和本地文件读取。
- **Finder 显示与路径访问边界**：只允许对 `BrowserDownloadStore` 登记过的有效 `downloadId` 或经过 `workspacePath` 作用域校验的本地路径调用 `shell.showItemInFolder`。

### 4. 失败降级矩阵

| 失败场景 | 检测方式 | 降级行为与用户提示 |
| --- | --- | --- |
| **防盗链 403 / 需要登录态** | HTTP `401/403` 或返回防盗链占位页 | 浏览器内右键优先用当前 `WebContents` Session（带 Cookie+Referer）及 `copyImageAt`；消息卡片保存若 403，返回 `referer_or_auth_blocked`，提示“该网站限制直接保存，请先在浏览器打开图片后右键保存”，附一键「在浏览器打开」。 |
| **非图片 MIME（返回 HTML/JSON）** | 检查 `Content-Type` + 前 16 字节文件魔数（PNG/JPEG/GIF/WebP/AVIF/BMP） | **拒绝保存为 `.jpg`**，立即清理临时文件，标记失败并提示“链接返回的是网页而非图片（可能需要登录或链接已过期）”。 |
| **WebP / AVIF 复制到系统剪贴板** | MIME 为 `image/webp` / `image/avif` | 浏览器内由 `copyImageAt` 经 Chromium 自动转位图；本地/卡片复制复用 `image-clipboard.ts`（`createImageBitmap` + Canvas 转 PNG）。若遇到浏览器不支持解码的格式，提示“暂不支持直接复制位图，已保存文件请从 Finder 拖入”。 |
| **图片过大 / 网络超时 / 取消** | 超过 50 MB（保存）或 20 MB（复制位图）/ 30s 无响应 | 中断传输、清理未完成文件，返回结构化错误码与清晰提示；支持从下载气泡取消进行中的下载。 |
| **保存后原文件被用户移动或删除** | `BrowserDownloadStore` 返回 `fileMissing: true` 或 `fs` 校验不存在 | 卡片与下载气泡诚实显示“文件已移动或删除”，禁用“在 Finder 中显示”，若保留有 `sourceUrl` 则提供“重新保存”。 |
| **Playwright 不可用或降级** | `will-download` 由 `BrowserManager` 独立绑定 | 普通浏览器的保存图片、另存为、复制图片和消息卡片保存 **100% 不受 Playwright 状态影响**。 |

### 5. 可观测性与诊断

- 复用 `BrowserDownloadStore` 持久化记录与统一上下文操作诊断（`context-command-started / completed / rejected`）。
- 结构化日志字段：`action`、`downloadId`、`sourceKind`（`browser-native` / `message-card` / `image-preview`）、脱敏 URL（仅 `origin + pathname`，**强制剥离 query string 中的签名/token**）、`detectedMime`、`byteLength`、`errorCode`、`elapsedMs`。
- 严禁在诊断日志中记录 Cookie、Authorization Header、完整带参 URL 或图片 base64 正文。

---

## 七、分阶段交付范围

### Phase 1：最小纵向闭环（第一刀 — 用户立刻可端到端验收）

1. **下载监听解耦 Playwright**：在 `BrowserManager` 层为每个 Browser Session 对称绑定/释放 `will-download` 到 `BrowserDownloadStore`，避免 Playwright 未 claim 时漏记下载。
2. **Browser 网页与独立图片 Tab 右键补齐**：
   - `browser-context-menu.ts` 新增：`保存图片`（默认存 `~/Downloads`，智能命名防重名）、`图片另存为…`、`复制图片`（`webContents.copyImageAt(x, y)`）、以及已保存时的 `在 Finder 中显示已保存图片` / `复制已保存路径`；
   - 当前页已是独立图片 URL 时隐藏冗余的“在新 Tab 打开图片”。
3. **Browser 独立图片 Tab `Cmd+C`**：无文本选区时按 `Cmd/Ctrl+C` 复制当前图片位图并弹出 Toast；按 `Option+Cmd+C` 复制已保存路径或图片地址。
4. **Toast 支持双操作按钮**：扩展 `Toast.tsx` 支持 `actions?: ToastAction[]`（最多 2 个），图片保存成功后弹出：`已保存：<文件名>（~/Downloads）` + `[在 Finder 中显示]` `[复制路径]`。
5. **Agent 消息图片升级为 `MessageImageCard`**：
   - 替换 `ConversationMarkdown.tsx` 中的纯文本 `<span>图片：...</span>`，解析 `![alt](src)`（支持 `http(s)` URL 与本地图片路径），并与 `BrowserDownloadStore` 实时对账；
   - 展示清晰落盘状态（未保存 / 已保存 + 路径 / 文件已移动）与可见按钮；
   - 接入统一上下文操作系统（新 `ContextTarget { kind: 'message-image' }`，更新 `context-action-inventory.md` 与 `verify-context-action-boundary.mjs`），支持卡片右键菜单、聚焦后 `Cmd+C` 复制位图、`⌥⌘C` 复制路径。
6. **工作台 `FilePreview` 图片预览对齐**：补充 `复制路径`（`⌥⌘C`）与 `在 Finder 中显示`，使浏览器、消息卡片、本地预览三处体验一致。

### Phase 2：后续增强（不阻塞第一刀上线）

1. **消息卡片安全缩略图**：本地已保存图片生成受控缩略图；远程图片按需经主进程受控 Session 缓存缩略图（带防盗链 Referer + 严格魔数校验 + 禁用 SVG 执行）。
2. **“保存到当前工作空间”与默认目录设置**：在右键菜单和设置项中允许用户切换默认保存目录（`~/Downloads` vs 工作区目录 vs 每次询问）。
3. **Agent 受控抓图工具（`browser_save_image`）**：用户明确指令“帮我下载/保存这张图”时，Agent 通过结构化工具落盘并附带真实 `downloadId`，消除纯文本路径描述。
4. **用户消息附件图片右键菜单**：为已有 `MessageImagePreview` 接入同一 `message-image` 上下文菜单（复制图片 / 另存为…）。
5. **多图批量保存**：单条回复包含多张配图时提供“全部保存”。

---

## 八、用户可执行的端到端验收步骤（Phase 1 完成标准）

> 以下步骤全部在真实启动的 Electron CCLink Studio 中由真人执行验证；仅单元测试通过不得宣称产品完成。

1. **验收 1 — 复现用户原场景（消息卡片可见性 + 一键保存 + 路径复制）**：
   - 在任意本地工作空间右侧 Agent 会话中输入：“帮我找《银翼杀手》罗伊雨中泪独白的带中文字幕截图”。
   - **预期**：Agent 回复中出现结构化图片资源卡片（不再是不可点击的灰色纯文本条），清晰显示「未保存 · 仅在线链接 · 来源域名」和 `保存图片` 按钮。
   - 点击卡片上的 `保存图片`。
   - **预期**：1）文件落盘至 `~/Downloads/<可读文件名>.<真实后缀>`；2）屏幕下方弹出 Toast 含 `[在 Finder 中显示]` 与 `[复制路径]`；3）卡片状态实时翻转为绿色「已保存」并显示路径；4）点击 `在 Finder 中显示` 可在 Finder 中精准高亮该文件；5）点击 `复制路径` 后在终端粘贴可得到真实存在的完整文件路径。
2. **验收 2 — 浏览器图片 Tab 右键保存、另存为与复制图片**：
   - 点击图片卡片的「在浏览器打开」，在左侧 Browser Tab 打开 `img1.baidu.com` 等图片直链。
   - 在图片上右键。
   - **预期**：原生菜单出现 `保存图片`、`图片另存为…`、`复制图片`、`复制图片地址`、`将图片挂到 Agent`，且不重复出现无意义的“在新 Tab 打开图片”。
   - 点击 `复制图片`，切到系统微信/飞书/备忘录或 Markdown 编辑器按 `Cmd+V`。
   - **预期**：成功粘贴出清晰图片（即使是 `.webp` 原图也正常粘贴为位图，无黑图/空粘贴）。
   - 点击 `图片另存为…` 选择桌面自定义文件名保存，核实桌面出现真实文件且浏览器下载气泡有记录。
3. **验收 3 — `Cmd+C` 与 `⌥⌘C` 快捷键及文本选区不冲突**：
   - 在独立图片 Browser Tab 中直接按 `Cmd+C`，粘贴到备忘录/聊天框 → **预期**贴出图片位图。
   - 切回普通含文字网页或 Agent 消息，拖选一段文字后按 `Cmd+C` → **预期**只复制选中文字，不被图片快捷键劫持。
   - 点击选中已保存的 Agent 消息图片卡片（不选文字），按 `Cmd+C` → **预期**复制图片位图；按 `Option+Cmd+C` → **预期**复制本地文件路径并弹 Toast。
4. **验收 4 — 失败降级与真实文件状态核验**：
   - 将刚保存的图片在 Finder 中手动移走或删除，回到 Studio 查看消息卡片与下载气泡 → **预期**诚实显示「文件已移动或删除」，不再假装已保存；点击「重新保存」可重新落盘。
   - 构造一个返回 HTML 403 的防盗链 URL 或错误链接点保存 → **预期**拒绝保存为损坏的 `.jpg`，弹出清晰失败原因并引导在浏览器打开。
5. **验收 5 — 上下文操作架构门禁与跨工作空间安全**：
   - 在消息图片卡片右键打开菜单，按 `Escape` / 切换工作空间 → **预期**菜单立即关闭，旧工作空间目标不可执行；`pnpm verify`（含 `verify:context-actions`）全绿。

---

## 九、`/grilling` 审查与待用户拍板的开放问题

### 主动拷问（容易踩坑的边界）
1. **拷问 1：会不会因为“用户想要路径”而把 `Cmd+C` 做成复制文本路径，破坏已有图片预览习惯？**  
   → 仓库里 `FilePreview.tsx` 已经确立了 `imagePreview.copyImage` = `Cmd/Ctrl+C` 复制位图；如果浏览器或消息图片反过来把 `Cmd+C` 改成复制路径，同一 App 内两处图片按 `Cmd+C` 结果相反会造成严重割裂。同时写入 `image + text` 又会让微信/飞书错贴成路径文本。因此必须明确分工：`Cmd+C` = 位图，`⌥⌘C` + 显式按钮 = 路径。
2. **拷问 2：如果用户根本没开 Playwright（例如纯本地免自动化浏览或 Playwright 故障），右键“保存图片”还能用吗？**  
   → **按现状代码不能完全进 `BrowserDownloadStore`！** 因为当前 `will-download` 监听挂在 `PlaywrightBridge` 内。本方案把解耦 `will-download` 放进 Phase 1 第一项，否则就是假闭环。
3. **拷问 3：防盗链图（豆瓣/百度/小红书/知乎）在消息卡片点“保存图片”直接 fetch 必挂怎么办？**  
   → 绝不能在 renderer 用 `fetch()`，也不能在主进程裸连不带 Referer；必须优先借用来源 `tabId` 的 Browser Session + `refererUrl` 发起请求，失败时诚实引导「在浏览器打开后右键保存」。
4. **拷问 4：如果在消息卡片里直接用 `<img src={remoteUrl}>` 预览，会有什么安全隐患？**  
   → 高权限 renderer 直接加载任意第三方 URL 会暴露客户端 IP/UA/追踪像素、遭遇防盗链裂图，更不能放行 SVG。因此 Phase 1 远程未保存图先用干净卡片占位（本地已保存图受控预览），Phase 2 再做主进程受控安全缩略图缓存。

### 待用户拍板的 5 个开放问题

| 编号 | 开放问题 | 候选选项 | 推荐默认值 |
| --- | --- | --- | --- |
| **Q1** | **默认保存目录放哪里？** | A) 系统 `~/Downloads`（不污染 Git 仓库，另有「保存到当前工作空间」入口）<br>B) 有本地工作空间时直接存 `<workspacePath>/assets/images/`<br>C) 每次保存都弹系统“另存为”对话框 | **A（系统 `~/Downloads`）** |
| **Q2** | **Agent 找到图片时，是否默认自动下载落盘？** | A) 默认不自动落盘，卡片诚实标「未保存」+ 一键保存（仅用户明确说“下载/保存”时 Agent 才落盘）<br>B) 自动先下到受控临时区（7天过期清理），用户点“保留”再转正式目录 | **A（默认不自动落盘，按需一键保存）** |
| **Q3** | **选中已保存的图片卡片按 `Cmd+C`，默认复制什么？** | A) 复制**图片位图**，`⌥⌘C` 及卡片按钮复制**文件路径**<br>B) 复制**文件路径**，`⌥⌘C` 复制**图片位图** | **A（`Cmd+C` 复制位图，`⌥⌘C` + 按钮复制路径）** |
| **Q4** | **Agent 消息里“未保存的远程图片”是否自动加载缩略图？** | A) Phase 1 先用信息卡片 + 占位图标（零意外外联、无裂图），保存后或 Phase 2 经主进程受控代理显示缩略图<br>B) Phase 1 即由主进程代理拉取远程缩略图直接显示 | **A（先保闭环与安全，Phase 2 上受控缩略图）** |
| **Q5** | **遇到 `.webp` 格式图片保存时，是否保留原格式？** | A) 保存文件保留 `.webp` 原格式（不损画质），仅复制位图到剪贴板时自动转 PNG<br>B) 保存时自动转存为 `.png` / `.jpg` 方便旧软件直接发送原图 | **A（原样落盘，剪贴板自动转 PNG）** |
