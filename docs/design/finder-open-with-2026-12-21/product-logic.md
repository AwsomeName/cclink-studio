# macOS「打开方式」设为 CCLink Studio · 产品逻辑设计

> **状态**：待确认原型（仅产品逻辑与交互原型，尚未改应用代码）\
> **日期**：2026-12-21\
> **交互原型**：[mockup.html](./mockup.html)（单文件，直接在浏览器打开可点击操作）

---

## 一句话结论

**在 macOS 安装包中以 `LSHandlerRank: Alternate` 声明所有一级与可预览二级文件类型（不抢任何默认应用），主进程统一接管 `open-file` 事件并复用现有 `fileTabDraft` / `WorkspaceStateService` / `FileService` 链路：已登记项目（含我的空间、我的公司）内文件自动落入对应工作空间，项目外文件默认在当前本地工作台以「外部临时标签」就地打开（不打断当前现场，单文件授权、关闭即撤、远程项目不混入）。**

---

## 现状核实（代码事实）

1. **打包元数据缺失**：[electron-builder.yml](../../../electron-builder.yml) 的 `mac.extendInfo` 未声明 `CFBundleDocumentTypes`（也未配置 `fileAssociations`），Finder「打开方式」不会列出 CCLink Studio。
2. **主进程入口缺失**：[src/main/index.ts](../../../src/main/index.ts) 未监听 macOS `app.on('open-file')`；`second-instance`（第 177 行）只解析终端浏览器 URL，其他情况仅 `showMainWindow()`。
3. **已有可复用底座（禁止另写第二套）**：
   - 文件格式分类与路由：[src/shared/file-types.ts](../../../src/shared/file-types.ts)（`fileFormat`）、[src/shared/gerber-files.ts](../../../src/shared/gerber-files.ts)、[src/shared/kicad-preview.ts](../../../src/shared/kicad-preview.ts) 与 [FileTree.tsx](../../../src/renderer/src/components/sidebar/FileTree.tsx) 的 `fileTabDraft`。
   - Tab 去重与跨窗口聚焦：[tab-store.ts](../../../src/renderer/src/stores/tab-store.ts) 的 `openTab` 与 [activate-or-focus-tab.ts](../../../src/renderer/src/utils/activate-or-focus-tab.ts)。
   - 工作空间登记、固定空间（「我的空间」「我的公司」「项目管理」）与切换恢复：[workspace-state-service.ts](../../../src/main/workspace/workspace-state-service.ts)、[use-workspace-bootstrap.ts](../../../src/renderer/src/bootstrap/use-workspace-bootstrap.ts)。
   - 文件访问边界：[file-service.ts](../../../src/main/fs/file-service.ts) 的 `findKnownWorkspaceRoot`（最长前缀匹配）与 `PickerCapability` 单文件能力模型；[tab-workspace.ts](../../../src/shared/tab-workspace.ts) 的 `tabMatchesWorkspace`（当前拒绝在本地项目内挂项目外 `filePath`，`key === null` 未归档允许任意本地路径）。

---

## 1. 声明哪些类型与 `Info.plist` 策略

### 1.1 总原则

- **不抢用户默认程序**：所有声明类型统一使用 `LSHandlerRank: Alternate`。在 macOS LaunchServices 中，`Alternate` 表示“出现在 Finder「打开方式」候选列表，绝不自动接管默认应用”；用户若主动在 Finder「显示简介 → 全部更改…」中将 Studio 设为默认，完全生效。
- **不污染无关菜单**：只声明 Studio 真正能编辑或内置预览的类型；压缩包和三级降级格式**不声明**。
- **配置位置**：写入 `electron-builder.yml` 的 `mac.extendInfo.CFBundleDocumentTypes`（不写顶层 `fileAssociations`，避免顺带修改 Windows NSIS 测试包注册表，并能精确控制 macOS `CFBundleTypeRole` 与 `LSHandlerRank`）。

### 1.2 建议声明清单（对齐 `docs/features/file-type-support.md` 与当前代码实装）

| 分级 | 类别 | 建议声明的扩展名 | `CFBundleTypeRole` | `LSHandlerRank` | Studio 实际打开路径 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| **S 级** | Markdown | `md`, `markdown` | `Editor` | `Alternate` | 所见即所得编辑器（`.work.md`/`.longterm.md` 命中项目内走工作模式） | 末级扩展名已覆盖 `.work.md` / `.longterm.md` |
| **一级** | 文本 / 代码 | `txt`, `json`, `jsonl`, `yaml`, `yml`, `toml`, `xml`, `css`, `js`, `jsx`, `ts`, `tsx`, `py`, `sh`, `sql`, `log` | `Editor` | `Alternate` | 源码文本编辑器 | 见下方 `.ts` 冲突说明 |
| **一级** | 表格文本 | `csv`, `tsv` | `Editor` | `Alternate` | 源码文本编辑器 | — |
| **一级** | 网页文档 | `html`, `htm` | `Editor` | `Alternate` | 内嵌浏览器预览（支持切换源码编辑） | 不抢 Safari/Chrome 默认浏览器 |
| **一级** | 图片素材 | `png`, `jpg`, `jpeg`, `webp`, `gif`, `svg`, `bmp`, `ico`, `avif`, `apng`, `jfif` | `Viewer` | `Alternate` | 图片预览（`file-preview`） | 补齐 `file-types.ts` 已支持的 `avif`/`apng`/`jfif` |
| **一级** | 视频素材 | `mp4`, `mov`, `webm`, `m4v` | `Viewer` | `Alternate` | 内嵌视频播放（>300MB 降级提示） | — |
| **一级** | 音频素材 | `mp3`, `wav`, `m4a`, `aac`, `flac`, `ogg`, `opus` | `Viewer` | `Alternate` | 内嵌音频播放（`flac` 按当前解码能力降级） | — |
| **一级** | PDF | `pdf` | `Viewer` | `Alternate` | PDF.js 只读预览 | — |
| **一级** | Office 只读 | `docx`, `xlsx`, `xlsm`, `pptx` | `Viewer` | `Alternate` | 只读文档/表格/幻灯片预览 | 当前为只读；未来完成 S 级编辑后再升为 `Editor` |
| **二级（已实装）** | KiCad 电路 | `kicad_sch`, `kicad_pcb`（Editor）；`kicad_pro`（Viewer） | `Editor` / `Viewer` | `Alternate` | Studio 内置原理图/PCB 编辑器（失败降级 `kicad-cli` 预览） | ADR 0054 已实装，不抢 KiCad 官方应用 |
| **二级** | Altium 电路 | `schdoc`, `pcbdoc`, `prjpcb` | `Viewer` | `Alternate` | Altium 只读图形预览与工程导航 | macOS 扩展名匹配大小写不敏感 |
| **二级** | 3D 模型 | `glb`, `gltf`, `fbx`, `stl`, `3mf`, `step`, `stp`, `obj`, `mtl` | `Viewer` | `Alternate` | 3D 模型预览（`model` / `file-preview`） | — |
| **二级** | 硬件 / Gerber | `gbr`, `ger`, `gtl`, `gbl`, `gto`, `gbo`, `gts`, `gbs`, `gtp`, `gbp`, `gp1`, `gp2`, `gm1`, `gko`, `gml`, `gmb`, `gpb`, `drl`, `xln` | `Viewer` | `Alternate` | Gerber 图层预览（`hardware-gerber`） | 对齐 `src/shared/gerber-files.ts` |

### 1.3 明确**不声明**的类型与冲突处理

- **压缩包（二级，不声明）**：`zip`, `tar`, `gz`, `tgz`, `7z`, `rar`。原因：Studio 不内置压缩包预览，`.zip` 仅在项目文件树内支持右键解压；若出现在 Finder「打开方式」中，用户双击只能看到降级页，属于误导。
- **三级支持（全部不声明）**：`doc`, `xls`, `ppt`, `odt`, `ods`, `odp`, `pages`, `numbers`, `key`, `dmg`, `exe`, `pkg`, `app`, `mkv`, `flv`, `avi`, `wmv`, `mpeg`, `mpeg4`, `mpg`, `rm`, `rmvb`。
- **不声明 `public.data` / `public.item` 泛兜底**：避免 Studio 出现在所有二进制文件、应用包和系统文件的右键菜单里。用户若确实想强制打开任意未声明文件，仍可通过 Finder「打开方式 → 其他… → 启用：所有应用程序」或按住 `⌘⌥` 拖到 Dock 图标触发。
- **`.ts` 扩展名冲突说明**：`file-type-support.md` 中 `.ts` 同时出现在一级（TypeScript）和三级（MPEG-TS 冷门视频）；当前代码 `src/shared/file-types.ts` 将 `.ts` 归为文本代码。本方案声明 `.ts` 为 `Editor / Alternate`（代码文本），并在打开前增加**二进制嗅探**（详见第 4 节）：若文件头含 NUL 字节或 MPEG-TS 同步字节/非有效 UTF-8，自动转入三级降级提示而非塞进文本编辑器。
- **文件夹（`public.folder`）是否声明**：作为**开放决策 #2** 请用户拍板（声明后可在 Finder 对文件夹右键「打开方式 → CCLink Studio」或直接拖文件夹到 Dock 作为项目/文件夹标签打开）。

---

## 2. 文件落到哪个工作区（核心决策）

### 2.1 路径归属匹配规则（统一走主进程事实源）

1. 主进程对传入路径先执行 `realpath`，解析符号链接并统一 NFC 规范化。
2. 候选本地工作空间集合 = **已登记的普通本地项目 + 固定入口「我的空间」 + 固定入口「我的公司」（如已绑定）**。
   - **「项目管理」（Hub）** 为汇总只读入口，不作为普通外部文件默认归属目标（除非文件物理路径确实在其目录内）。
   - **远程项目（CCLink / CodexHost）** 不属于本机文件系统，**永不参与路径匹配**。
3. 当多个本地工作空间存在嵌套时，执行**最长前缀匹配**（复用 `FileService.findKnownWorkspaceRoot` 现有规则，命中路径最深的已登记工作空间）。

### 2.2 四种落点场景

| 场景 | 行为 | 是否切换工作区 | 是否打断当前现场 | 用户反馈 |
| --- | --- | --- | --- | --- |
| **A. 文件在当前已激活本地工作空间内**（含当前即「我的空间」/「我的公司」） | 直接在当前工作台打开/聚焦该文件 Tab；若停留在设置页则回到工作台 | **否** | 否 | 无额外打扰 |
| **B. 文件在另一个已登记本地工作空间内**（普通项目 / 「我的空间」 / 「我的公司」） | 自动保存当前工作空间现场 → 复用统一 `workspace-transition` 切换到目标工作空间 → 打开/聚焦该文件 Tab | **是** | **不丢现场**：原草稿/Tab/布局自动保存，原后台 Agent/Terminal 照常运行 | 顶部轻提示 Toast：`已切换到「项目 B」并打开 README.md`，附 **「返回项目 A」** 一键切回按钮（6 秒自动消失） |
| **C. 文件不在任何已登记工作空间内（当前为本地工作空间或未归档）** | **推荐方案 1**：留在当前工作空间，打开一个带 `外部` 标识的**临时文件标签**（左侧文件树保持不变） | **否** | **零打断**：不切走当前项目和手头 Tab | Tab 显示 `外部` 徽标；内容区顶部显示可关闭提示条（路径 + 单文件临时授权说明 + **「将所在文件夹作为项目打开」**） |
| **D. 文件不在任何已登记工作空间内（当前为 CCLink / CodexHost 远程项目）** | 绝不把本机文件混入远程项目 Tab 栏；自动切换到**未归档（`workspacePath: null`）** 打开该本机外部文件 | **是（切到未归档）** | 远程连接与后台会话保持不断开 | 顶部 Toast：`已在「未归档」打开本机文件`，附 **「返回远程项目」** 一键按钮 |

### 2.3 项目外文件的方案取舍（为何推荐方案 1）

| 维度 | 方案 1：当前本地工作台临时标签（推荐） | 方案 2：一律切到「未归档」打开 | 方案 3：自动将父目录建成项目 / 每次弹窗询问 |
| --- | --- | --- | --- |
| **用户心智与打断感** | **最佳**：正在项目 A 工作时顺手用 Studio 看桌面 PDF / 改一份临时 `.md`，看完关闭即回归，不打断项目 A 现场 | 每次打开桌面文件都会切走左侧文件树和项目 A 的全部 Tab，需点返回才能回去 | 自动建项目会污染 `~/Downloads`/`~/Desktop`（生成 `.cclink-studio/`）；每次弹窗违背双击秒开预期（**否决**） |
| **与现有能力复用** | 与同日设计的切页栏「＋ → 打开文件…」（[tab-open-folder-2026-12-21](../tab-open-folder-2026-12-21/README.md)）**共用同一套外部文件临时标签与单文件能力授权**，遵守 AGENTS.md「同类产品逻辑必须共用一套实现」 | 零修改 `tabMatchesWorkspace(tab, null)`，实现最简单 | 另增流程与交互分支 |
| **安全与持久化边界** | 需为外部临时标签增加主进程背书标记（`externalFile: true`）：**不持久化进项目 `.cclink-studio/`**、**不向父目录写入任何隐藏文件**、**Agent 不可见**、关闭 Tab 即撤销单文件读写授权 | 天然不写入任何项目快照，同样不向父目录写隐藏文件、关闭即撤销授权 | 极易越权或污染系统目录 |

> **关键设计约束（方案 1 落地红线）**：
> - **权限**：主进程收到 macOS `open-file` 后，仅为该**单个文件**签发绑定到 Tab 生命周期的 `external-file` 能力（可读写该单个文件以便 S 级 Markdown/代码直接 `⌘S` 保存；**不授权父目录其他文件，也不扩大 Agent 权限**）。若 Markdown 引用同级 `.assets/` 本地图片，仅对同级 `<文件名>.assets/` 授予只读预览或引导「将所在文件夹作为项目打开」（待确认）。
> - **重启行为**：外部临时标签遵循“零持久越界授权”，应用退出时不写入项目快照；若标签有未保存修改（`dirty: true`），退出前照常触发保存确认，保存或放弃后关闭，下次启动不自动复活外部路径。
> - **方案 1 vs 方案 2** 列为 **开放决策 #1** 请用户最终拍板。

### 2.4 批量同时打开多个文件时的归属规则

- **全部属于同一已登记工作空间**：只切换一次，按系统传入顺序全部打开，聚焦第一个文件（或最后一个——推荐按顺序打开并聚焦**第一个**，同时在 Tab 栏可见其余标签）。
- **混合多个不同工作空间（如同时选中项目 A 文件与桌面文件）**：**最多只触发一次工作空间切换**，避免切换风暴：
  1. 若包含当前已激活本地工作空间的文件 → 锚定留在当前工作空间；
  2. 否则 → 锚定切换到列表中第一个命中已登记工作空间的项目；
  3. 本批次中其余不属于锚定工作空间的文件，统一以**外部临时标签**在当前工作台打开，顶部提示条注明「此文件属于项目 X，[切换到项目 X 查看完整项目]」。

---

## 3. 启动时机与窗口调度

### 3.1 冷启动（Studio 未运行）

```text
Finder 双击 / 右键打开方式 / 拖到 Dock
  │
  ▼  (可能在 app.whenReady() 之前触发！)
主进程同步注册 app.on('open-file', e => { e.preventDefault(); enqueue(path) })
  │
  ├─ 80ms 批次合并窗口（合并一次多选产生的连续 open-file 事件）
  │
  ▼
app.whenReady() → bootstrapRuntime() → 加载固定空间与已登记项目索引
  │
  ├─ 判定批次锚定目标工作空间：
  │   ├─ 命中已登记工作空间 B ──► 直接将本次启动工作空间覆盖为 B（跳过恢复上次项目 A，避免闪烁与双倍恢复！）
  │   ├─ 全为项目外文件 + 有上次本地项目 ──► 正常恢复上次本地项目，再挂外部临时标签
  │   └─ 全为项目外文件 + 首次使用(firstUse) ──► 不被引导页挡住，先在未归档打开文件，保留非阻塞初始化入口（绝不擅自建「我的空间」目录）
  │
  ▼
渲染进程完成工作台 hydrate → 发送握手信号 workbench-ready-for-external-open
  │
  ▼
主进程排空队列 + 签发单文件能力（如项目外） → 推送批次 → 渲染进程统一走 fileTabDraft + openTab
```

### 3.2 热运行与窗口状态

| 当前状态 | 处理行为 |
| --- | --- |
| **正常运行且窗口可见** | 80ms 批次合并 → 主进程校验路径并推送 → 按落点规则打开/聚焦 → `showMainWindow()` 置顶 |
| **窗口最小化（⌘M）或隐藏（⌘H）** | 先 `window.restore()` / `window.show()`，再 `app.focus({ steal: true })` + `window.focus()` |
| **窗口在其他 macOS 桌面空间 / 全屏空间** | `app.focus({ steal: true })` + `window.show()` 由系统自动切换到 Studio 所在空间并聚焦；不额外弹出第二主窗口 |
| **目标文件已打开在分离独立窗口（Detached Window）** | 复用 `activateOrFocusTab`：直接前置聚焦那个独立窗口，不重复打开，也不强行合并回主窗口 |
| **macOS 窗口已销毁但进程仍存活** | 路径暂存队列 → 触发 `rebuildRuntime` 重建主窗口 → 握手就绪后消费队列 |
| **Windows / Linux `second-instance`** | 预留同一条入队管道：非终端 URL、非 `--` 参数的本机路径走同一个 `enqueueExternalOpenPaths()`（本轮产品验证范围限 macOS） |

---

## 4. 打开路径复用与不支持类型降级

### 4.1 强制复用同一条路径

所有外部打开请求到达渲染进程后，**必须**进入与文件树双击完全相同的 `fileTabDraft(node, workspacePath)` → `useTabStore.getState().openTab(...)`：

- **两处必要业务差异（通过参数表达，不另写第二套路由）**：
  1. **`.work.md` / `.longterm.md`**：仅当文件位于已登记本地工作空间内时按 `work-task` 打开；若作为项目外临时文件打开，按普通 Markdown 编辑器打开（因为工作模式绑定依赖本地工作空间根）。
  2. **Gerber 文件**：项目内走 `hardware-gerber`；项目外因缺少工作空间根，提示「将所在文件夹作为项目打开以浏览完整 Gerber 图层」，或只读预览单文件。
- **未知扩展名 / 无扩展名文件保护（含 `.ts` 二进制误判保护）**：主进程读取前对前 8KB 执行**二进制嗅探**（含 NUL 字节或无效 UTF-8 占比超阈值）；若为二进制，强制标记为 `unsupported` 进入 `FilePreview` 降级卡片（提示「检测到二进制内容，已阻止以文本打开」），绝不塞进文本编辑器造成乱码或假死。

### 4.2 三级不支持类型被强制指定用 Studio 打开

当用户通过 Finder「打开方式 → 其他… → 启用所有应用程序」或 `⌘⌥` 拖到 Dock 强行将 `.pages` / `.dmg` / `.mkv` / `.zip` 等交给 Studio 时：

1. **打开方式**：正常打开一个 `file-preview` 标签（复用 [FilePreview.tsx](../../../src/renderer/src/components/workbench/FilePreview.tsx) 现有 `暂无内置预览器` 卡片与 [preview-results.ts](../../../src/main/fs/preview-results.ts) 的分类原因文案）。
2. **卡片内容**：文件名、完整路径、文件大小、清晰的不支持原因与格式建议（例如 iWork 建议导出为 docx/xlsx/pptx；`.dmg`/`.pkg` 明确提示不做内置解析）。
3. **操作按钮与「防自循环死锁」保护（关键边界）**：
   - 主按钮：**「在 Finder 中显示」**（`shell.showItemInFolder`，最安全，方便用户立刻右键选择其他应用）。
   - 次按钮：**「用系统默认应用打开」**（`shell.openPath`）。
   - **自循环拦截**：如果用户曾把 CCLink Studio 设为该类型的默认应用，点击「用系统默认应用打开」会导致 macOS 立刻再发 `open-file` 回到 Studio。主进程记录最近 3 秒内由 `openExternal` 发出的路径；若在窗口期内立刻回流到 `open-file`，立即拦截并提示：
     > 「CCLink Studio 当前是此类型的默认打开方式，无法转交其他应用。请点击“在 Finder 中显示”后右键选择其他应用，或在“显示简介”中修改默认应用。」

---

## 5. 失败与边界清单

| 边界场景 | 预期行为 |
| --- | --- |
| **文件不存在 / 传递间隙已删除 / 断链符号链接** | 主进程 `lstat`/`realpath` 校验失败即中止；不创建空 Tab、不切换工作区；弹明确错误 Toast（冷启动时仍正常完成工作台恢复后弹 Toast） |
| **无权限 / macOS TCC 受保护目录**（桌面、文稿、下载未授权时） | 不显示空白编辑器；展示行内错误/Toast「macOS 未允许 CCLink Studio 读取此文件」，提供 **「打开系统设置」**（隐私与安全性 → 文件与文件夹）与 **「在 Finder 中显示」** |
| **iCloud 未下载占位文件**（`.icloud` / dataless） | 提示「文件仅保存在 iCloud 云端，请先在 Finder 下载到本地后再打开」+「在 Finder 中显示」 |
| **同一文件已在某个 Tab 打开** | 按 `realpath` 去重匹配：直接聚焦已有 Tab（含分离独立窗口）；**若 Tab 有未保存修改（`dirty: true`），只聚焦，绝不重载磁盘覆盖编辑**；HTML 同时存在预览与源码 Tab 时优先聚焦浏览器预览 Tab |
| **远程项目（CCLink / CodexHost）** | 完全不参与本机路径归属匹配；当前激活远程项目时打开本机外部文件，不混入远程 Tab 栏（落入「未归档」并提供返回按钮），远程连接与后台会话不受影响 |
| **拖文件到 Dock 图标** | 与 Finder 右键「打开方式」触发同一个 `app.on('open-file')` 事件，行为 100% 一致 |
| **macOS 应用包（`.app` / `.pkg` / `.bundle` / `.framework`）** | 虽在文件系统上表现为目录，主进程必须按 Bundle 后缀识别并拦截，**绝不当作项目文件夹打开**，走不支持提示 |
| **Studio 内部数据目录 / `.cclink-studio/` 隐藏状态文件** | 不允许作为工作空间根激活；误打开内部状态文件时按只读或拦截提示，防止破坏持久化快照 |
| **超大文件** | 复用现有媒体 300MB、Office 10MB、Altium 32MB、KiCad 64MB 等既有保护上限，外部打开不绕过任何限额 |

---

## 6. 设置入口（可选）

- **合规与平台边界**：macOS 不鼓励应用静默篡改系统默认打开方式，且本设计明确要求**不得读取或写入用户其他应用的关联配置**。
- **推荐做法（轻量、零越权）**：
  - 不新增独立顶层设置分类；在现有 **`设置 → 编辑器`** 底部增加一张只读说明卡片 **「macOS 文件打开方式」**：
    - 说明当前已向系统注册为候选打开方式（`Alternate`，不会抢占默认应用）；
    - 提供 2 步系统设置指引（Finder 选中文件 → `⌘I` 显示简介 → 打开方式选 CCLink Studio →「全部更改…」）；
    - 标注仅在正式打包安装版生效。
  - 是否额外提供「项目外文件打开位置」偏好项，视**开放决策 #1** 和 **#3** 拍板决定。

---

## 7. 用户端到端验收动作（打包安装版）

> **前提**：`pnpm dev` 运行的是开发态 Electron 宿主，macOS 不会将 `CFBundleDocumentTypes` 登记到 CCLink Studio。以下全部验收必须在**正式打包生成的 DMG 并拖入 `/Applications/CCLink Studio.app` 的安装版**中由真人执行（覆盖旧版后如 Finder 菜单未及时刷新，可先重启 Finder 或退出重开）。

1. **不抢默认验证**：安装完成后，在 Finder 直接双击 `.md`、`.txt`、`.png`、`.pdf`、`.docx`，确认仍由你机器上原有的默认应用打开。
2. **Finder 右键「打开方式」验证**：
   - 对 `.md`、`.ts`、`.png`、`.pdf`、`.docx`、`.glb`、`.kicad_sch`、`.SchDoc` 右键 →「打开方式」，确认列表中出现 `CCLink Studio`。
   - 对 `.dmg`、`.zip`、`.pages` 右键 →「打开方式」，确认列表中**不出现** `CCLink Studio`。
3. **冷启动打开项目内文件**：按 `⌘Q` 完全退出 Studio（记录退出前停留在项目 A）；在 Finder 找到已登记项目 B 内的 `README.md`，右键「打开方式 → CCLink Studio」。确认 Studio 启动后**直接进入项目 B**（未先闪现项目 A），自动打开并聚焦 `README.md` 的所见即所得视图，左侧文件树为项目 B。
4. **冷启动多文件同时打开**：按 `⌘Q` 退出 Studio；在 Finder 同时选中项目 B 内的 `.md`、`.png`、`.pdf` 三个文件，右键「打开方式 → CCLink Studio」。确认一次启动后三个 Tab 全部打开，各自呈现编辑器、图片预览、PDF 预览。
5. **热运行打开「我的空间」或另一项目文件**：在 Studio 当前项目 A 中编辑某文件留有未保存圆点 `●`；从 Finder 用 Studio 打开「我的空间」内的一篇 `.md`。确认平滑切换到「我的空间」并打开该文件，顶部出现 Toast「返回项目 A」；点击返回后，项目 A 原未保存内容完好无损。
6. **打开项目外文件（按最终拍板方案验证）**：在 Studio 当前项目 A 下，从 Finder 打开 `~/Downloads/demo.pdf`（不在任何项目内）。确认按拍板方案正常显示 PDF 预览且带有「将所在文件夹作为项目打开」入口，且 `~/Downloads` 内**未生成** `.cclink-studio` 目录。
7. **外部文件编辑保存与撤销**：从 Finder 打开项目外 `~/Desktop/temp.md`，修改后按 `⌘S` 保存，验证磁盘文件已更新；关闭该 Tab 并重启 Studio，确认该临时标签不再残留。
8. **同文件去重聚焦（含脏状态与独立窗口）**：
   - 修改已打开的 `README.md` 且不保存（留 `●`），切到另一个 Tab；再从 Finder 用 Studio 打开该 `README.md`。确认只聚焦回原 Tab、无重复 Tab、未保存修改未被覆盖。
   - 将某文件 Tab 拖出为独立窗口，再从 Finder 打开同一文件，确认直接聚焦该独立窗口。
9. **最小化与跨桌面空间**：最小化 Studio（或切到另一 macOS 桌面空间），在 Finder 用 Studio 打开一个文件，确认自动还原/切回桌面并前置聚焦窗口。
10. **拖到 Dock 图标**：将 `.png` 与 `.md` 分别拖到 Dock 里的 CCLink Studio 图标，确认行为与 Finder 右键「打开方式」完全一致。
11. **强制打开不支持类型与防自循环**：在 Finder 对 `.pages` 或 `.dmg` 右键「打开方式 → 其他… → 启用：所有应用程序 → CCLink Studio」（或 `⌘⌥` 拖到 Dock），确认显示降级卡片（不乱码）、有原因说明及「在 Finder 中显示」按钮；若人为将某不支持类型默认设为 Studio 后点击「用系统默认应用打开」，确认拦截自循环并给出指引。
12. **远程项目隔离与免登录离线验证**：
    - 切到 CCLink / CodexHost 远程项目后，从 Finder 打开本机桌面文件，确认远程项目不被污染（本机文件不进入远程 Tab 栏），远程连接保持，点击返回可切回远程项目。
    - 退出 CCLink 账号并断网，重复步骤 3、6、8，确认全部本地能力不受影响。

---

## 待你拍板的开放决策

| 编号 | 决策问题 | 选项（推荐标 ★） | 主要取舍 |
| --- | --- | --- | --- |
| **D1** | **项目外文件（不在任何已登记项目/我的空间/我的公司内）的默认落点？** | **★ A. 留在当前本地工作台作为「外部临时标签」打开**（远程项目激活时切到「未归档」），与「＋ → 打开文件…」共用同一机制<br>**B. 一律自动切到「未归档」工作空间打开**（Toast 提供「返回原项目」） | A 零打断当前项目工作流，需给外部 Tab 增加受控标记（不落盘进项目快照）；B 零改动现有工作区-Tab 归属规则，但会暂时切走当前项目视图 |
| **D2** | **是否同时声明文件夹（`public.folder`，`Viewer / Alternate`）？** | **★ A. 首版先不声明文件夹**，聚焦文件打开方式，避免 Finder 文件夹右键菜单过早变长<br>**B. 一起声明 `public.folder`**，支持对文件夹右键「打开方式 → CCLink Studio」或拖文件夹到 Dock（已登记项目直接切换，未登记则作为项目打开或开文件夹标签） | 若选 B，需同时明确未登记文件夹是直接「作为项目打开」还是开「文件夹浏览标签」（与 `tab-open-folder-2026-12-21` 联动） |
| **D3** | **项目外 Markdown 若引用了同级 `<文件名>.assets/` 图片，如何处理权限？** | **★ A. 仅授权该单文件 + 同级 `<文件名>.assets/` 只读预览**（仅限 `.md`），写入仍限单文件，Agent 仍不可见<br>**B. 严格只授权该单文件**，引用图片位置提示「将所在文件夹作为项目打开以加载本地图片」 | A 让用户在 Finder 直接打开带配图的 Markdown 体验完整；B 授权面最窄、实现最简单 |
| **D4** | **是否需要在「设置 → 编辑器」增加「macOS 打开方式」只读指引卡片？** | **★ A. 增加轻量只读说明卡片**（说明不抢默认 + 如何用 `⌘I` 设为默认，不越权改系统关联）<br>**B. 不在设置页增加入口**，完全依赖 macOS Finder 原生交互 | A 降低用户“怎么设为默认”的困惑，成本极低；B 设置页更精简 |
