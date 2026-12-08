# 设置里选择默认下载保存目录 — 产品逻辑与架构设计

> 日期：2026-12-08  
> 范围：仅产品逻辑评估、架构设计与交互效果图（**不修改 `src/` 代码**）；配套可交互效果图见 [`mockup.html`](./mockup.html)。  
> 前序上下文：图片保存/复制 Phase 1（commit `9436edf8`，设计见 [`../agent-image-save-copy-2026-12-08/README.md`](../agent-image-save-copy-2026-12-08/README.md)）。

---

## 一、核心结论与对初步方向的评估（先给结论）

**一句话结论**：**同意整体方向**——在 Studio 全局设置中提供「下载保存位置」三选一（系统下载文件夹 / 自定义文件夹 / 每次询问），统一覆盖用户触发的浏览器下载、浏览器右键保存图片与消息图片卡片保存，Agent 下载保持任务临时区不受影响，所有目标解析收敛到 `BrowserDownloadStore`。

但经核实现状代码与 `/grilling` 审查，**必须修正和补齐以下 6 处关键设计，否则会引入安全漏洞、静默数据异常或真实交互缺陷**：

1. **安全红线：禁止通过通用 `settings:set` 传入自定义目录路径**  
   `customDownloadDirectory` **不得进入** `settingsUpdateSchema`。只允许主进程新增专用 IPC `settings:chooseDownloadDirectory`，由主进程弹出系统 `dialog.showOpenDialog`、做目录合法性与真实可写探测后直接写入 `SettingsService`；通用 `settings:set` 仅允许切换模式 `downloadLocationMode`（且当尚无有效自定义目录时，拒绝直接切到 `custom`）。
2. **禁止对自定义目录执行 `mkdir(..., { recursive: true })` 自动重建**  
   现状 `browser-download-store.ts`（L427）和 `save-browser-image.ts`（L93）都会无条件 `mkdir -p`。若用于自定义目录，会**偷偷重建用户已删除的文件夹**，甚至在外接盘未挂载时制造假路径或异常报错。正确做法：**只有系统默认下载目录允许缺失兜底创建；自定义目录缺失/未挂载时严禁重建，而是本次回落到系统下载目录，同时保留原配置不静默覆写**（方便用户重插外接盘后自动恢复）。
3. **「每次询问」模式与现状 `browser-session-downloads.ts` 存在 3 处直接冲突，必须显式改造**  
   现状 `will-download` 强假设同步拿到 `targetPath` 并调用 `item.setSavePath(targetPath)`，完成时强断言 `savedPath === targetPath`（L63），且一开始就由 `BrowserDownloadsMenu` 弹“开始下载” Toast。在 `ask` 模式下必须改为**不调用 `setSavePath`，改用 `item.setSaveDialogOptions({ defaultPath, properties })`**；记录初始态 `savedPath` 为空、状态为 `pending`（等待选择路径），取消时不报错不刷屏，完成后按 `item.getSavePath()` 非空且非 `tempRoot` 且真实落盘核验。
4. **选目录时即做轻量真实写探测，提前暴露 macOS TCC 权限与只读盘**  
   不能只靠 `fs.access(W_OK)`，更不能等到下次真正下载时才在后台失败。用户选择目录时由主进程写入并立即删除一个极短命临时探测文件：一方面**在选目录当下就触发 macOS 桌面/文稿/iCloud/移动宗卷的 TCC 授权弹窗**，另一方面当场拦截只读盘（`EROFS`）或被拒权限（`EPERM`/`EACCES`），并给出带“系统设置 → 隐私与安全性 → 文件与文件夹”指引的真实原因。
5. **Toast 真实渲染在底部 22px 状态栏中（最多 2 个按钮），文案与按钮必须克制**  
   现状 `Toast.tsx` 嵌在 `.status-bar-center` 内（避免遮挡原生 `WebContentsView`），最多支持 2 个 `.toast-action`。因此：
   - 常规保存成功（图片及普通浏览器下载统一）：`已保存：<文件名>（<实际目录名>）` + `[在 Finder 中显示]` `[复制路径]`（普通文件可为 `[在 Finder 中显示]` `[打开]`）；
   - 自定义目录失效回落成功：`自定义目录不可用，已改存至 ~/Downloads：<文件名>` + `[在 Finder 中显示]` `[修改目录]`（点击跳转至设置页「浏览器 → 下载」，既看到失效原因又可一键重选或恢复默认）。
6. **对“菜单里是否保留「保存到当前工作空间」一次性动作”的评估结论**  
   **本轮（Phase 2.1）不建议新增进右键主菜单**，原因有二：其一，现有 `keepDownloadToWorkspace` 写入的是隐藏目录 `.cclink-studio/downloads/`，用户看不到会重演“文件去哪了”；若改为可见目录（如 `assets/images/`）则会污染 Git 工作树且不同项目目录规范不统一。其二，与“保存图片”“图片另存为…”并列会让右键菜单出现三个保存项。建议**先把“设置默认目录 + 每次询问 + 失效回落”做成干净闭环**；若用户后续明确需要一键存入当前工作空间，再作为独立小需求（先拍板工作空间可见子目录名）补充。

---

## 二、现状代码核实（事实基线）

逐文件核对了仓库当前实现，关键事实与现存缺口如下：

| 环节 | 现状代码位置 | 核实到的真实行为与约束 |
| --- | --- | --- |
| 普通浏览器下载路径解析 | `src/main/browser/browser-download-store.ts`（L422–442） | `resolveInitialPathNow` 硬编码：`trigger === 'agent'` 走 `{userData}/agent-downloads/<taskRunId>/`，否则走 `app.getPath('downloads')`，并无条件执行 `mkdirSync(folderName, { recursive: true })`。 |
| Electron `will-download` 绑定 | `src/main/browser/browser-session-downloads.ts`（L30–79） | 同步调用 `startDownloadNow` 得到 `targetPath` → `item.setSavePath(targetPath)`；`done` 时强校验 `savedPath === targetPath && statSync(savedPath).isFile()`。尚未支持不设 `savePath` 的 `setSaveDialogOptions` 路径。 |
| 图片保存目录与另存为 | `src/main/browser/browser-manager.ts`（L1502–1529）<br>`src/main/browser/save-browser-image.ts`（L91–163） | `browser-manager.ts` 硬编码 `{ downloads: app.getPath('downloads') }`；`save-browser-image.ts` 先流式下载到 `stagingRoot`（`downloads` 或 `tmpdir()`），校验魔数和大小上限（50 MB）后落盘，若 `destination === 'save-as'` 则再弹 `dialog.showSaveDialog`（**注意：当前未传父 `BrowserWindow`**）。filesystem 异常被统一吞成笼统文案 `"图片写入失败，请检查保存位置的权限与可用空间"`（L173）。 |
| 目录名展示标签 | `src/main/browser/browser-download-store.ts`（L459–464） | `serializeRecord` 仅对 `imageDestination` 记录生成 `imageDirectoryLabel`，且硬编码与 `join(homedir(), 'Downloads')` 比较；普通浏览器下载没有目录标签。 |
| 下载通知与 Toast | `src/renderer/src/features/browser/image-download-notifications.ts`（L27–70）<br>`src/renderer/src/components/common/Toast.tsx`（L45–109）<br>`src/renderer/src/components/workbench/BrowserDownloadsMenu.tsx`（L35–42） | 1. `Toast` 渲染在底部状态栏 `.status-bar-center`（高 22px，最多 2 个 action 按钮，error 时允许换行撑高）；<br>2. `image-download-notifications.ts` 目前 `if (!download.imageDestination) return`，普通浏览器下载完成时不弹 Toast，只在开始下载时由 `BrowserDownloadsMenu` 弹 `开始下载：xxx`。 |
| 设置页与导航分区 | `src/renderer/src/components/settings/SettingsPage.tsx`（L80–248, L1288–1381）<br>`src/renderer/src/components/settings/StudioSettingsPanel.tsx` | 独立全局页面（“全局设置，对所有项目生效”），通过 `useAppPageStore.openSettings(section)` 定位分区。左侧 5 大组共 19 个分区，其中「工作台 → 浏览器 (`browser`)」当前仅 4 项设置，空间充裕。 |
| 设置持久化与 IPC | `src/shared/settings-constants.ts`<br>`src/shared/ipc/settings.ts` & `settings-schema.ts`<br>`src/main/settings/settings-service.ts` & `settings-ipc.ts` | `SettingsService` 将 `AppSettings` 原子写入 `{userData}/settings.json`（`0o600`），启动时 `{ ...DEFAULT_SETTINGS }` 合并兼容旧文件。所有 settings IPC 均使用 `defineIpcCall` + Zod schema + `trustedRendererGuard`。 |
| 历史下载与工作空间保留 | `src/main/browser/browser-download-store.ts`（L82–98, L295–316, L455–473） | 持久化在 `{userData}/browser-downloads.json`（保留近 300 条 + 全部临时记录）；每条记录存完整 `savedPath`，运行时通过 `existsSync(path)` 动态计算 `fileMissing`；`keepDownloadToWorkspace` 写入 `<workspacePath>/.cclink-studio/downloads/<taskRunId|manual>/`。 |

---

## 三、产品逻辑设计

### 3.1 设置项定义与作用域

- **名称**：**下载保存位置**
- **作用域**：**Studio 全局设置**，对所有工作空间（本地工作空间、未归档会话、远程工作空间）统一生效。
  - **为什么不按工作空间区分？** 下载/收图属于本机个人文件管理习惯（和系统浏览器一样），按工作空间分别配置会造成“切一个项目下载落到另一个地方”的记忆负担；而且 Studio 支持全局未归档和远程工作空间，无法假定总有本地工作空间。
  - **为什么不以当前工作空间目录作为默认？** 大多数本地工作空间是代码仓库或文档目录，直接把随手下载的网页文件、截图、安装包写进工作空间会立刻污染 `git status` 和目录结构。
- **三选一模式（互斥单选 / 下拉 + 路径条）**：

| 模式值 (`downloadLocationMode`) | 界面文案 | 行为说明 |
| --- | --- | --- |
| **`system`**（默认） | **系统下载文件夹** | 保存到操作系统默认下载目录（如 macOS `~/Downloads`，Windows `C:\Users\<user>\Downloads`），不每次弹框。 |
| **`custom`** | **自定义文件夹** | 保存到用户通过系统目录选择器指定的固定文件夹（如 `~/Desktop/素材收集` 或 `/Volumes/MySSD/素材`），不每次弹框。显示可读路径、实时可用状态、`更改文件夹…`、`在 Finder 中打开`、`恢复默认` 操作。 |
| **`ask`** | **每次下载前询问** | 每次用户触发下载或点击「保存图片」时，均弹出系统保存对话框，由用户本次确认目录与文件名（等同另存为）；对话框初始目录优先取上次选过的有效目录或系统下载目录。 |

### 3.2 设置项放在设置页哪个分区（含对比与理由）

**推荐位置：「工作台 → 浏览器 (`browser`)」分区内，新增「下载」子分组**（位于现有「浏览器」基础设置下方，用清晰子标题 `下载` 分隔）。

| 候选位置 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- |
| **A. 工作台 → 浏览器 (`browser`)** | 1. 与 Chrome / Edge / Safari / Firefox 用户心智完全一致；<br>2. 现有 `browser` 分区只有 4 行设置，结构最均衡；<br>3. 底层完全归属 `BrowserDownloadStore` / `BrowserManager`；<br>4. 配合设置搜索关键词（「下载」「保存」「目录」「图片」）与下载气泡顶部快捷跳转按钮，从任何入口都能 1 步到达。 | 仅在 Agent 消息卡片保存图片、未用过内嵌浏览器的用户，可能需要靠搜索或下载气泡/Toast 跳转发现。 | **推荐** |
| B. 通用 → 编辑器 (`editor`) | 页面内标题含“与文件”三字。 | 左侧导航标签叫「编辑器」，全是 Markdown 字体/字号/换行/自动保存，与网页下载、图片保存心智割裂。 | 否决 |
| C. 新增一级分区「下载与文件」 | 名字直白。 | 设置侧栏已有 19 个一级入口，为 1 组设置新增第 20 个一级导航会导致菜单过度碎片化。 | 暂不新增（未来若扩展清理策略/导出规则再独立） |

**可发现性补强（低成本高回报）**：
1. 在 `SETTINGS_SEARCH_INDEX` 中新增一条独立索引指向 `browser` 分区：标题 `下载保存位置`，关键词涵盖 `download`、`save`、`folder`、`directory`、`image`、`下载`、`保存`、`目录`、`文件夹`、`图片`、`另存为`。
2. 在 `BrowserDownloadsMenu`（浏览器下载气泡）标题行右侧加一个小按钮/链接 **`保存位置`**（或齿轮图标，tooltip 显示当前模式与目录，如 `当前：~/Desktop/素材收集`），点击调用 `useAppPageStore.getState().openSettings('browser')` 直达该设置项。

### 3.3 对「保存到当前工作空间」一次性动作的评估

**结论：本轮不加入右键主菜单；现有 `BrowserDownloadsMenu` 对 Agent 临时下载的「保留到工作空间」保持不变。**

评估依据：
1. **目录可见性与 Git 污染两难未解**：现有 `BrowserDownloadStore.keepDownloadToWorkspace` 落盘到 `<workspacePath>/.cclink-studio/downloads/<taskRunId|manual>/`——它是点号隐藏目录，用户存完在 Finder 和默认文件树里都看不见；若改成可见目录（如 `assets/images/`），又会直接污染开发仓库的 `git status` 且与各项目自身目录约定冲突。
2. **菜单复杂度**：浏览器图片右键和消息图片卡片目前已有「保存图片」和「图片另存为…」。新增第三项「保存到当前工作空间」在无本地工作空间（未归档/远程）时又需禁用解释，并增加 `SaveImageRequest.destination`、`message-image-context-actions.ts` 与 `context-action-inventory.md` 变更面。
3. **当前已足够顺手**：如果用户偶尔需要把文件存进当前工作空间，点一次「图片另存为…」（或在「每次询问」模式下直接点「保存图片」）即可选定工作空间内自己认可的真实目录（例如 `docs/images/`），既精准又不污染无关目录。
4. **后续演进路径**：若真实验收后用户反馈确实高频需要一键存工作空间，可在下一小迭代引入“工作空间内素材目录”约定后再开放该动作（见开放问题 Q4）。

### 3.4 三种模式下各入口的完整行为矩阵

> 约定：`{sysDir}` = `app.getPath('downloads')`；`{customDir}` = 用户通过系统选择器确认的自定义目录。重名处理始终为**不静默覆盖，自动递增 `-1`/`-2`**（仅「另存为」系统对话框用户显式确认覆盖时按 OS 标准覆盖）。

| 入口 | 模式 1：系统下载文件夹（`system`，默认） | 模式 2：自定义文件夹（`custom`，有效） | 模式 2 异常：自定义文件夹失效（被删/未挂载/无权限） | 模式 3：每次下载前询问（`ask`） |
| --- | --- | --- | --- | --- |
| **1. 浏览器普通下载**<br>（网页点击下载链接 / `Content-Disposition: attachment`） | 静默落盘至 `{sysDir}`，自动防重名；下载中气泡显进度；完成后状态栏弹 Toast：`已下载：<文件名>（~/Downloads）` + `[在 Finder 中显示]` `[打开]`。 | 静默落盘至 `{customDir}`，自动防重名；完成后状态栏弹 Toast：`已下载：<文件名>（<目录名>）` + `[在 Finder 中显示]` `[打开]`。 | **本次自动回落至 `{sysDir}`**（不覆盖用户设置）；完成后弹回落 Toast：`自定义目录<原因>，已改存至 ~/Downloads：<文件名>` + `[在 Finder 中显示]` `[修改目录]`。 | 不设 `savePath`，通过 `item.setSaveDialogOptions` 弹系统保存框（初始目录优先系统默认/上次可用目录，文件名已清洗）；用户点保存后写入所选路径并记录真实 `savedPath`；用户点取消则静默标记 `cancelled`，不弹错误 Toast。 |
| **2. 浏览器右键「保存图片」**<br>（网页 `<img>` 或独立图片 Tab） | 拉取并校验真实图片魔数与大小（≤50 MB）后落盘至 `{sysDir}`；Toast：`已保存：<文件名>（~/Downloads）` + `[在 Finder 中显示]` `[复制路径]`。 | 校验后落盘至 `{customDir}`；Toast：`已保存：<文件名>（<目录名>）` + `[在 Finder 中显示]` `[复制路径]`。 | **本次自动回落至 `{sysDir}`**；弹回落 Toast：`自定义目录<原因>，已改存至 ~/Downloads：<文件名>` + `[在 Finder 中显示]` `[修改目录]`。 | 先流式拉取到系统临时区完成 401/403、50 MB 与魔数校验（此时状态栏轻提示 `正在获取图片…`），拿到真实扩展名与可读文件名后弹出系统保存框（父窗口归属当前宿主窗口）；保存后按真实路径入账并弹成功 Toast（显示实际所选目录名）；取消则静默结束。 |
| **3. 浏览器右键 / 消息卡片「图片另存为…」** | 始终弹出系统保存框，**初始目录为 `{sysDir}`**，按用户所选路径落盘；Toast 显示实际所选目录名。 | 始终弹出系统保存框，**初始目录为 `{customDir}`**，按用户所选路径落盘；Toast 显示实际所选目录名。 | 始终弹出系统保存框，**初始目录回退为 `{sysDir}`**（不阻塞另存为）；不报自定义目录失败，按用户所选路径落盘。 | 始终弹出系统保存框，初始目录为 `{sysDir}`（或上次另存为目录）；按用户所选路径落盘。菜单项保持稳定不隐藏，避免菜单跳动。 |
| **4. Agent 消息图片卡片「保存图片」**<br>（含已丢失后的「重新保存」） | 与入口 2 完全一致：落盘 `{sysDir}`，卡片实时翻转为绿色「已保存」并展示真实路径，状态栏弹 Toast。 | 与入口 2 完全一致：落盘 `{customDir}`，卡片显示 `{customDir}/<文件名>`，Toast 显示实际目录名。 | 与入口 2 完全一致：本次回落 `{sysDir}`，卡片显示 `{sysDir}/<文件名>`，弹回落 Toast + `[修改目录]`。 | 与入口 2 完全一致：先校验获取真实文件名，再弹系统保存框；用户确认后卡片刷新为实际所选路径；取消则卡片维持「未保存」。 |
| **5. Agent 发起的浏览器下载**<br>（活动 `BrowserTask` 触发） | **不受此设置影响**。仍落盘至 `{userData}/agent-downloads/<taskRunId>/`（`retention: 'temporary'`，7 天过期清理），由用户决定是否「保留到工作空间」「另存为」或「丢弃」。 | **不受此设置影响**（同左）。 | **不受此设置影响**（同左）。 | **不受此设置影响**（同左，**绝不弹系统保存框阻断 Agent 任务**）。 |

### 3.5 交互细节与“每次询问”一致性设计

1. **「每次询问」模式下，普通下载 vs 图片保存如何保持体验一致？**
   - **共同点**：都弹出原生系统保存对话框（带 `createDirectory`、`showOverwriteConfirmation`），都能在对话中直接改名和切换目录，点「取消」都静默结束不弹红色报错，点「保存」后都写入同一 `BrowserDownloadStore` 且状态栏 Toast 展示用户实际选择的目录名。
   - **合理差异（诚实且技术必要）**：
     - 普通浏览器下载走 Chromium `will-download` + `item.setSaveDialogOptions`，对话框在收到响应头后**立即弹出**（文件名来自响应头/URL），选完后继续流式写入；
     - 图片保存（`saveBrowserImage`）先拉取并校验真实魔数再弹框，避免国内无后缀图床（如百度 `fmt=auto`）猜错扩展名，也避免 403/HTML 假图白弹一次保存框。为防止弱网下点击后感觉“没反应”，拉取超过 300ms 时状态栏轻提示 `正在准备图片…`，并在下载气泡显示进度/可取消。
2. **目录名在 Toast 与界面中的显示规则**
   - 统一由主进程计算 `directoryLabel`（取代仅图片专用的 `imageDirectoryLabel`，同时保留 `imageDirectoryLabel` 别名兼容）：
     - 若 `dirname(savedPath)` 等于 `app.getPath('downloads')` → macOS/Linux 显示 `~/Downloads`，Windows 显示 `Downloads`；
     - 否则若位于用户主目录下 →
       - **Toast（空间紧凑）**：优先显示末级文件夹名（如 `素材收集`），若末级为通用名（如 `Desktop`/`Documents`）则显示 `~/Desktop`；`title` tooltip 展示完整绝对路径；
       - **设置页 / 下载气泡 / 图片卡片（空间充足）**：展示以 `~/` 缩写后的相对路径（如 `~/Desktop/素材收集`）或完整路径（如 `/Volumes/MySSD/素材`），悬停显示完整路径。
3. **切换到「自定义文件夹」的顺滑交互**
   - 当 `customDownloadDirectory` 为空时，用户点击选择「自定义文件夹」选项，**自动直接弹出一次系统目录选择框**；若用户在框中点「取消」，模式自动保持原值（不会落入“选了自定义但路径为空”的半残状态）。
   - 当已有 `customDownloadDirectory` 时，在「系统下载文件夹」「自定义文件夹」「每次下载前询问」之间来回切换，**保留记住的 `customDownloadDirectory`**，切回「自定义文件夹」即可直接复用（同时主进程即时重新探测一次可用性）。

---

## 四、架构设计：状态所有者、IPC、权限面、失败降级与诊断

### 4.1 状态所有者矩阵（严守“状态只有一个所有者”）

| 状态域 | 唯一状态所有者 | Renderer 投影 | 协作方式 |
| --- | --- | --- | --- |
| 下载位置偏好（`downloadLocationMode`、`customDownloadDirectory`） | 主进程 **`SettingsService`**（`{userData}/settings.json`） | `useSettingsStore`（只读投影） | 禁止在其他 Service/Store 复制一份持久化配置。`BrowserDownloadStore` 启动时仅注入只读 getter 读取 `SettingsService.getAll()`。 |
| 目标目录解析、探测与下载记录 | 主进程 **`BrowserDownloadStore`**（`{userData}/browser-downloads.json`） | `useBrowserDownloadStore`（只读投影） | `BrowserSessionDownloads` 与 `BrowserManager.saveImage` **全部收敛到 `BrowserDownloadStore` 统一解析目标计划**，彻底消除两处写死的 `app.getPath('downloads')`。 |
| 目录有效性状态快照（是否存在/可写/错误原因） | 主进程按需探测（复用同一纯模块 `download-location.ts`） | 设置页瞬态 UI 状态 | 不落盘、不缓存过期结论；每次打开设置页/选目录/发起下载时实时校验事实。 |

### 4.2 IPC 契约设计（契约先于实现，全量白名单 + Zod + `trustedRendererGuard`）

1. **`AppSettings` 扩展（`src/shared/settings-constants.ts`）**：
   ```ts
   export const DOWNLOAD_LOCATION_MODES = ['system', 'custom', 'ask'] as const
   export type DownloadLocationMode = (typeof DOWNLOAD_LOCATION_MODES)[number]

   // AppSettings 新增：
   downloadLocationMode: DownloadLocationMode // 默认 'system'
   customDownloadDirectory: string            // 默认 ''，只读投影，不可经 settings:set 写入
   ```
2. **复用并收紧现有 `settings:set`（`src/shared/ipc/settings-schema.ts`）**：
   - `settingsUpdateSchema` **仅新增 `downloadLocationMode: z.enum(DOWNLOAD_LOCATION_MODES)`**；
   - **`customDownloadDirectory` 明确不加入 `settingsUpdateSchema`**（因 `.strict()`，renderer 试图通过 `settings:set` 伪造任意路径会直接被 Zod 拒绝）；
   - `SettingsService.set` 额外守卫：若试图将 `downloadLocationMode` 设为 `'custom'` 且当前 `this.store.customDownloadDirectory` 为空，抛出明确错误「请先通过文件夹选择器指定自定义保存目录」。
   - `settings:reset` / `settings:resetKey('downloadLocationMode')`：重置 `downloadLocationMode` 为 `'system'`（`reset` 全量重置时同时清空 `customDownloadDirectory`；单项重置 `downloadLocationMode` 仅切回 `'system'`，保留记忆路径方便切回）。
3. **最小新增 2 个 settings IPC（`src/shared/ipc/settings.ts` & `settings-contract.ts`）**：
   - **`settings:getDownloadLocationStatus`**（入参：`[]`）  
     返回 `DownloadLocationStatus`：
     ```ts
     export type DownloadDirectoryIssueCode =
       | 'unset'
       | 'missing'
       | 'volume_unmounted'
       | 'not_directory'
       | 'permission_denied'
       | 'read_only'
       | 'forbidden_path'
       | 'probe_failed'

     export interface DownloadLocationStatus {
       mode: DownloadLocationMode
       systemDownloadsPath: string
       systemDownloadsLabel: string
       customDirectory: string
       customDirectoryLabel: string
       customHealth:
         | { status: 'ready' }
         | { status: 'degraded'; code: DownloadDirectoryIssueCode; message: string; hint?: string }
     }
     ```
   - **`settings:chooseDownloadDirectory`**（入参：`[]`）  
     行为：
     1. 主进程校验 `trustedRendererGuard`，以 `mainWindow` 为父窗口弹出 `dialog.showOpenDialog(mainWindow, { title: '选择默认下载文件夹', defaultPath: 当前有效自定义目录或系统下载目录, properties: ['openDirectory', 'createDirectory'] })`；
     2. 用户取消 → 返回 `{ success: true, canceled: true, status }`；
     3. 用户选定路径 → 主进程立即校验：非空、绝对路径、无 `\0`、`realpath` 不落入禁止目录、存在且为目录、真实写探测成功（创建并删除短命 `.cclink-write-probe-<uuid>` 文件）；
     4. 校验失败 → **不写入无效路径**，返回 `{ success: false, errorCode, error: 真实原因与处理建议, status }`；
     5. 校验成功 → 主进程通过 `SettingsService` 内部可信方法原子更新 `{ downloadLocationMode: 'custom', customDownloadDirectory: selectedPath }`，返回 `{ success: true, canceled: false, settings, status }`。
   - **可选复用**：点击设置页「在 Finder 中打开」可新增极简有界通道 `settings:revealDownloadDirectory`（不接路径参数，主进程直接对当前已生效的下载目录调用 `shell.openPath`，避免暴露通用任意路径打开能力）。
4. **复用 `BrowserDownloadRecord` 与 `browserDownload:changed` 事件（不新增第二条事件通道）**：
   - `BrowserDownloadRecord` 仅新增 3 个可选只读投影字段（并在 `parseBrowserDownloadChangedPayload` 做有界字段校验）：
     - `directoryLabel?: string`（所有已完成用户下载都填充，紧凑目录名；保留 `imageDirectoryLabel` 向后兼容）
     - `fallbackFromCustom?: { reason: DownloadDirectoryIssueCode; message: string }`（仅当本次因自定义目录失效而回落到系统下载目录时填充，供 Toast 弹出回落提示 + `[修改目录]`）
     - `awaitingSavePath?: boolean`（`ask` 模式下用户尚未确认系统保存对话框期间为 `true`，供 `BrowserDownloadsMenu` 避免过早弹“开始下载” Toast）

### 4.3 权限面与安全边界

- **本地能力免登录**：全程纯本地文件与设置能力，无 CCLink 登录要求，远程服务离线/缺配置时 100% 正常工作。
- **NO_SYSTEM_KEYCHAIN**：完全不调用系统钥匙串或加密存储；目录路径属于普通非敏感偏好，随 `settings.json`（`0o600`）持久化。
- **禁止 renderer 指定任意路径**：renderer 无法通过任何参数把任意路径写入 `customDownloadDirectory`；所有自定义目录必须经过主进程原生 `dialog.showOpenDialog` 的真人交互选取。
- **高危目录黑名单（主进程强制拒绝，检查 `realpath` 后路径）**：
  - 文件系统根目录（`/`、`C:\`）与驱动器挂载根（`/Volumes` 本身，但允许具体卷内子目录如 `/Volumes/MySSD/素材`）；
  - 系统目录（macOS：`/System`、`/Library`、`/Applications`、`/usr`、`/bin`、`/sbin`、`/etc`、`/private`；Windows：`C:\Windows`、`Program Files`）；
  - Studio 自身私有数据目录（`app.getPath('userData')` 及其任意子目录——避免用户下载混入 `settings.json`、`agent-downloads/`、凭证文件和浏览器 Profile Cookie 存储！）。
- **原生保存框窗口归属与串行化**：
  - `saveBrowserImage` 弹出 `dialog.showSaveDialog` 时传入对应宿主 `BrowserWindow`（`host?.rendererWindow ?? this.mainWindow`）；
  - 对同一 `BrowserWindow` 的图片保存对话框加主进程串行队列，避免连点两张图导致两个 macOS Sheet 互相冲突。
- **Agent 隔离不变式**：`trigger === 'agent'` 永远走 `{userData}/agent-downloads/<taskRunId>/`，不受 `downloadLocationMode` 或 `customDownloadDirectory` 影响，防止 Agent 在 `ask` 模式下卡死在原生弹窗，或未经授权写入用户指定目录。

### 4.4 失败降级矩阵

| 失败场景 | 检测方式（主进程真实事实） | 降级与恢复策略 | 用户看到的真实提示（绝不笼统报“写入失败”） |
| --- | --- | --- | --- |
| **自定义目录已被删除或重命名** | `stat` 报 `ENOENT`（非外接卷根路径） | **严禁 `mkdir -p` 重建**；本次自动回落到系统下载目录；保留 `customDownloadDirectory` 不静默修改；设置页标黄。 | Toast：`自定义目录不存在，已改存至 ~/Downloads：<文件名>` + `[在 Finder 中显示]` `[修改目录]` |
| **外接盘 / 网络卷未挂载** | `stat` 报 `ENOENT`，且路径在 `/Volumes/<vol>/...`（macOS）或驱动器盘符不存在（Windows） | 同上，**绝不在 `/Volumes` 下新建假目录**；本次回落到系统下载目录；盘重插后自动恢复。 | Toast：`自定义目录所在磁盘未挂载，已改存至 ~/Downloads：<文件名>` + `[在 Finder 中显示]` `[修改目录]` |
| **macOS 受保护目录权限被拒（桌面 / 文稿 / iCloud / 移动宗卷）** | 写探测或实际落盘收到 `EPERM` / `EACCES` | 选目录时当场阻断并提示；下载时回落到系统下载目录（若系统下载目录自身也被 TCC 拒绝，则明确失败并给系统设置路径）。 | 选目录/设置页：`无权写入“桌面/素材”。请在 macOS「系统设置 → 隐私与安全性 → 文件与文件夹」中允许 CCLink Studio 访问。`<br>下载回落 Toast：`无权写入自定义目录，已改存至 ~/Downloads` + `[在 Finder 中显示]` `[修改目录]` |
| **目录位于只读磁盘（如挂载 DMG / 只读共享）** | 写探测或落盘收到 `EROFS` | 选目录时当场拒绝；下载时本次回落到系统下载目录。 | `该目录位于只读磁盘，无法保存下载文件` |
| **原路径变成了同名普通文件** | `stat().isDirectory() === false` 或 `ENOTDIR` | 本次回落到系统下载目录，设置页警告。 | `自定义保存路径不是有效文件夹，已改存至 ~/Downloads` |
| **磁盘空间不足** | 落盘写入收到 `ENOSPC` | **不盲目回落到同一块满盘的系统目录**（除非系统下载目录在不同设备且有空间，建议首版直接明确失败，清理临时文件）。 | `保存位置磁盘空间不足，请清理空间或更换其他磁盘的文件夹` |
| **「每次询问」下用户点取消** | `done(state='cancelled')` 或 `showSaveDialog.canceled` | 静默标记 `cancelled`，清理临时文件。 | **不弹红色错误 Toast**，保持安静（卡片维持「未保存」）。 |
| **`settings.json` 损坏或字段非法** | `SettingsService.loadState` 校验 | 安全回落为 `downloadLocationMode = 'system'`，`customDownloadDirectory = ''`，不阻塞启动。 | 启动日志记录告警，用户下载继续正常工作。 |

### 4.5 可观测性与诊断

- **能力与配置健康状态**：遵守架构宪法第 3、8 条，在 `settings:getDownloadLocationStatus` 与设置页「运行状态与诊断」摘要中暴露明确状态：`ready`（系统默认、每次询问、或已验证可写的自定义目录）或 `degraded`（自定义目录失效，附 `code` 与脱敏路径）。
- **结构化日志**（`[BrowserDownload]` / `[BrowserImage]`）：
  - 字段：`downloadId`、`entryPoint`（`browser-download` | `browser-image` | `message-image` | `agent-download`）、`configuredMode`、`effectiveAction`（`system` | `custom` | `ask` | `fallback_to_system`）、`fallbackReason`、`errnoCode`、`elapsedMs`。
  - **脱敏约束**：仅记录 `~/` 缩写目录或目录 basename，绝不输出完整 URL query string、Cookie、token 或用户凭证。

### 4.6 与现有下载记录（`savedPath` / `fileMissing`）的兼容性

1. **历史记录零破坏**：切换保存模式或更换自定义目录，**绝不移动历史文件，也绝不改写 `browser-downloads.json` 中已有记录的 `savedPath`**。
2. **历史操作继续有效**：旧记录的「打开」「在 Finder 中显示」「复制路径」全部继续按各自 `savedPath` 执行；`MessageImageCard` 通过 `messageImageRecord` 按 `sourceUrl` 查到历史记录后，依然准确显示它当年实际保存的路径。
3. **`fileMissing` 语义保持真实**：
   - 若用户手动删掉/移走旧文件，或拔出存有历史文件的外接盘，下次刷新 `listDownloads()` 时 `existsSync(savedPath)` 为 `false`，`fileMissing` 诚实翻为 `true`；
   - 若外接盘重新插回，下次窗口聚焦刷新后 `existsSync(savedPath)` 恢复 `true`，`fileMissing` 自动恢复为 `false`；
   - 若用户对 `fileMissing` 的图片卡片点击「重新保存」，则**按当前最新设置**保存到新目录并生成新记录。
4. **普通用户下载与图片下载记录并存**：`serializeRecord` 对所有 `status === 'completed'` 的用户记录动态计算 `directoryLabel`（旧记录无需离线迁移），同时保留 `imageDirectoryLabel` 确保旧测试与调用方兼容。

---

## 五、最小纵向闭环与用户可执行端到端验收步骤

### 5.1 最小纵向闭环（用户先见到完整真实能力）

实现按单一小闭环交付，不拆分出“只有 Schema 没 UI”的半成品：
1. **契约与纯解析层**：`AppSettings` 新增 2 字段 + `settings-schema` 收紧 + 纯模块 `download-location.ts`（目录黑名单校验、写探测、errno 分类、目录名格式化）。
2. **主进程收敛**：`SettingsService` + `SettingsIPC`（`chooseDownloadDirectory` / `getDownloadLocationStatus` / `revealDownloadDirectory`）；`BrowserDownloadStore` 统一提供下载目标计划；`BrowserSessionDownloads` 与 `BrowserManager.saveImage` / `save-browser-image.ts` 全部接入该计划（含 `ask` 模式与失效回落 + 精确 errno 文案）。
3. **设置页与工作台联动 UI**：`SettingsPage` 浏览器分区新增「下载」区块 + 搜索索引；`BrowserDownloadsMenu` 增加「保存位置」快捷跳转；`image-download-notifications.ts`（扩展为统一用户下载完成/回落 Toast）展示实际目录名与回落 `[修改目录]` 按钮。

### 5.2 用户可执行的端到端验收步骤（产品完成标准）

> 以下步骤全部在真实启动的 Electron CCLink Studio 中由真人验证；仅单测/CI 通过不得宣称产品完成。

1. **验收 1 — 默认态零回归（系统下载文件夹）**：
   - 打开 `Studio 设置 → 工作台 → 浏览器`，确认「下载保存位置」默认为「系统下载文件夹（`~/Downloads`）」。
   - 在内嵌浏览器中下载一个普通文件，并在 Agent 消息图片卡片点「保存图片」。
   - **预期**：两个文件均落盘在 `~/Downloads`，底部状态栏 Toast 显示 `（~/Downloads）` 且按钮可正常在 Finder 中高亮文件。
2. **验收 2 — 切换自定义文件夹并验证全入口一致**：
   - 在设置页切到「自定义文件夹」，通过系统目录选择器选定一个新建目录（如 `~/Desktop/CCLink下载测试`）。
   - 分别执行：① 网页普通文件下载；② 浏览器图片右键「保存图片」；③ Agent 消息图片卡片「保存图片」。
   - **预期**：三个文件全部落盘到 `~/Desktop/CCLink下载测试`；底部 Toast 均显示 `（CCLink下载测试）` 而非 `~/Downloads`；消息卡片路径与浏览器下载气泡均准确显示新路径。
3. **验收 3 — 自定义目录失效回落（删除目录 / 拔出外接盘）**：
   - 在 Finder 中删除 `~/Desktop/CCLink下载测试`（不要在 Studio 里改设置）。
   - 回到 Studio 触发一次图片保存和一次网页文件下载。
   - **预期**：① 被删目录**不会被偷偷重建**；② 两个文件均自动回落保存到 `~/Downloads`；③ 底部状态栏弹出回落 Toast（写明原因与 `~/Downloads`），提供 `[在 Finder 中显示]` 与 `[修改目录]`；④ 点击 `[修改目录]` 直接跳转到 `Studio 设置 → 浏览器`，看到醒目的黄色失效警告，且原路径仍保留。
4. **验收 4 — macOS 受保护目录权限失败真实提示**：
   - 在 macOS 系统设置关闭 CCLink Studio 对「文稿」或「桌面」的文件夹权限后，尝试选择该目录或向已选该目录保存文件。
   - **预期**：明确提示无权写入并指引「系统设置 → 隐私与安全性 → 文件与文件夹」，**不出现笼统的“图片写入失败”**。
5. **验收 5 — 「每次下载前询问」模式与取消处理**：
   - 在设置页切换为「每次下载前询问」。
   - 触发一次普通网页下载，在弹出的系统保存框中选定桌面并改名保存 → **预期**文件落盘在所选位置，Toast 显示实际目录名。
   - 点击消息图片卡片「保存图片」 → **预期**校验完成后弹出带正确扩展名的系统保存框；若点「取消」，静默结束无红色报错，卡片保持「未保存」。
6. **验收 6 — Agent 下载隔离与历史记录兼容**：
   - 保持「每次下载前询问」或「自定义文件夹」设置，让 Agent 执行一次带文件下载的浏览器任务 → **预期**不弹系统保存框，文件仍进入 Agent 临时区（气泡标 `Agent 临时文件`）。
   - 切回最初存在 `~/Downloads` 的历史图片卡片与下载记录 → **预期**仍能正常「在 Finder 中显示」「复制路径」，路径未被新设置污染。
7. **验收 7 — 工程门禁与安全回归**：
   - 运行 `pnpm verify` 全绿（含 IPC contract、schema 与 boundary 测试）；确认未登录 CCLink 账号、Playwright 不可用时上述下载设置与保存能力全部正常工作。

---

## 六、`/grilling` 深度拷问

1. **拷问 1：为什么不能让用户在设置页的 `<input>` 里直接手打或粘贴路径，非要强制走系统选择器？**  
   → 第一，手打路径会产生大量边界错误（拼错斜杠、末尾空格、`~` 未展开、输入不存在的目录）；第二，安全上如果 `settings:set` 允许接收任意字符串路径，renderer 就获得了把下载重定向到任意敏感路径（甚至 `~/.ssh`、启动项）的能力；第三，在 macOS 上通过原生 `NSOpenPanel`（`dialog.showOpenDialog`）选目录是系统认可的用户明确授权路径。因此只允许主进程系统选择器写入，简洁且安全。
2. **拷问 2：「自定义目录失效时本次回落到 `~/Downloads`」会不会反而让用户没注意到文件存错了地方？**  
   → 有这个风险，所以设计了**双保险**：① 本次回落绝不静默，状态栏必须弹出醒目的回落提示 Toast（停留 8 秒、明确写“自定义目录不可用，已改存至 ~/Downloads”并给 `[在 Finder 中显示]` + `[修改目录]`）；② 设置页与下载气泡入口同步显示警告状态。相比“直接报错导致下载彻底失败重下大文件”，**先保住文件不丢 + 明确告知位置 + 一键重选目录**对用户更友好。
3. **拷问 3：外接盘拔出后又重新插上，或者用户在 `custom` 模式下把自定义目录删了，为什么不自动把设置改回 `system`？**  
   → 一旦静默改回 `system`，使用外接 SSD/NAS 存素材的用户每次拔盘后重插都得重新配置，体验极差。保留 `customDownloadDirectory` 仅在当次下载回落，既不丢文件，又能在磁盘重挂后无感恢复。
4. **拷问 4：普通网页下载在 `ask` 模式下，如果用户选了一个已存在的文件并点「替换」，`BrowserDownloadStore` 记录会怎样？**  
   → 遵循 OS 标准确认：用户已在原生保存框点击「替换」，Electron 覆盖写入该路径，`done(completed)` 后 `BrowserDownloadStore` 记录该最终 `savedPath`。若历史记录中有旧条目恰好指向同一 `savedPath`，它仍指向磁盘上存在的最新文件（与现有 `saveDownloadAs` 行为一致）。
5. **拷问 5：如果用户开了两个窗口（主窗口 + 分离浏览器窗口），在分离窗口里下载触发回落 Toast 或保存框，会弹到哪个窗口？**  
   → `will-download` 的 `setSaveDialogOptions` 天然挂到触发下载的 `WebContents` 所在窗口；`saveBrowserImage` 改为向 `host.rendererWindow` 传父窗口，确保 Sheet 弹在用户眼前正在操作的那个窗口上；`browserDownload:changed` 通过现有 `sendToTabOwner` 分发，且主工作台也能同步看到下载记录。
6. **拷问 6：普通浏览器下载（非图片）现在完成时没有 Toast，加上完成 Toast 会不会刷屏？**  
   → 只有 `trigger === 'user'` 的真实手动下载才会触发完成 Toast（Agent 临时下载完全静默不弹 Toast）；并且状态栏 Toast 是全局单例自动替换、只占状态栏中央 22px，**不遮挡网页**，远比“下完了不知道去哪找”好。同时可把 `BrowserDownloadsMenu` 原先的“开始下载” Toast 改为仅在下载耗时较长（如 >500ms 仍未完成且已确认路径）时提示，避免小文件“开始下载 → 0.1 秒后又闪成已下载”的闪烁。
7. **拷问 7：如果系统默认下载目录 `~/Downloads` 本身也被用户删了且在 macOS TCC 中被拒了怎么办？**  
   → 此时已无合理回落目标，必须 **fail-closed**：明确报错「无法写入系统下载文件夹，请检查 macOS 文件与文件夹权限或改为「每次询问」」，绝不静默写进 `/tmp` 或 `userData` 冒充已保存。

---

## 七、待用户拍板的开放问题

| 编号 | 开放问题 | 候选方案 | 推荐默认 |
| --- | --- | --- | --- |
| **Q1** | **设置页放置位置？** | A) **工作台 → 浏览器** 分区下新增「下载」子区块，并在下载气泡顶栏加「保存位置」快捷跳转<br>B) 通用 → 编辑器（与文件）分区<br>C) 新增第 20 个一级导航分区「下载与文件」 | **A（浏览器分区 + 搜索索引 + 气泡快捷入口）** |
| **Q2** | **普通浏览器下载（非图片）完成时，是否也弹底部状态栏 Toast 显示实际保存目录？** | A) **统一弹**（`已下载：xxx.pdf（素材库）` + `[在 Finder 中显示]` `[打开]`），与图片保存和回落提示保持一致<br>B) 常规完成仅在下载气泡亮绿点，**仅发生目录回落或图片保存时**弹状态栏 Toast | **A（统一弹，并抑制 500ms 内完成的“开始下载”闪烁）** |
| **Q3** | **回落 Toast 里的第二个按钮点击后做什么？** | A) **`[修改目录]`**：跳转到 `Studio 设置 → 浏览器`，展示完整失效原因并提供重选/恢复默认<br>B) **`[重新选择]`**：原地直接弹出系统目录选择器，选完立即生效 | **A（跳转设置页看清原因，也可选恢复默认或每次询问）** |
| **Q4** | **右键菜单是否在本轮新增「保存到当前工作空间」一次性动作？** | A) **本轮不加**，保持右键菜单干净（已有「保存图片」与「图片另存为…」），先验收默认目录闭环<br>B) 本轮同步加入（但需先拍板写入的工作空间可见子目录，如 `<workspace>/downloads/` 或 `<workspace>/assets/images/`，不能用隐藏的 `.cclink-studio/`） | **A（本轮不加，避免目录约定分叉与 Git 污染）** |
| **Q5** | **「每次下载前询问」模式下，保存框的初始默认目录是什么？** | A) 记住上一次有效手动选择的目录（若已设置过有效自定义目录也可沿用），失效时回退 `~/Downloads`<br>B) 每次固定从 `~/Downloads` 开始 | **A（记忆上次有效目录，连续保存多张图到同一文件夹更省事）** |
