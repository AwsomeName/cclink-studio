> 已退役 · 本稿中的旧任务流程仅作历史参考，现行文件能力见 ADR 0110。

# macOS「打开方式」设为 CCLink Studio · 产品逻辑设计

> **状态**：Q1–Q3 已按推荐拍板（2026-12-21）；原型整体待确认，尚未改应用代码\
> **更新日期**：2026-12-21（第二轮：工作区外本机文件规则已收拢至唯一规则源）\
> **交互原型**：[mockup.html](./mockup.html)（单文件，直接在浏览器打开可点击操作）\
> **共用规则源**：[工作区外本机文件统一规则](../local-external-files-2026-12-21/rules.md) · [ADR 0082（proposed）](../../decisions/0082-local-disk-browsing.md)

---

## 一句话结论

**在 macOS 安装包中以 `LSHandlerRank: Alternate` 声明所有一级与可预览二级文件类型（不抢任何默认应用），主进程统一接管 `open-file` 事件并复用现有 `WorkspaceStateService`、`FileService` 与 `fileTabDraft` → `openTab` 链路：已登记本地工作空间（含我的空间、我的公司）内文件直达对应工作空间；工作区外本机文件 100% 遵循[共用规则源](../local-external-files-2026-12-21/rules.md)（ADR 0082 整盘只读 + 首次保存确认 + 随当前工作空间切换与重启恢复），不另造授权或标签体系。**

---

## 现状核实（代码事实）

1. **打包元数据缺失**：[electron-builder.yml](../../../electron-builder.yml) 的 `mac.extendInfo` 未声明 `CFBundleDocumentTypes`（也未配置 `fileAssociations`），Finder「打开方式」不会列出 CCLink Studio。
2. **主进程入口缺失**：[src/main/index.ts](../../../src/main/index.ts) 未监听 macOS `app.on('open-file')`；`second-instance`（第 177 行）只解析终端浏览器 URL，其他情况仅 `showMainWindow()`。
3. **已有可复用底座（禁止另写第二套）**：
   - 文件格式分类与路由：[src/shared/file-types.ts](../../../src/shared/file-types.ts)（`fileFormat`）、[src/shared/gerber-files.ts](../../../src/shared/gerber-files.ts)、[src/shared/kicad-preview.ts](../../../src/shared/kicad-preview.ts) 与 [FileTree.tsx](../../../src/renderer/src/components/sidebar/FileTree.tsx) 的 `fileTabDraft`。
   - Tab 去重与跨窗口聚焦：[tab-store.ts](../../../src/renderer/src/stores/tab-store.ts) 的 `openTab` 与 [activate-or-focus-tab.ts](../../../src/renderer/src/utils/activate-or-focus-tab.ts)。
   - 工作空间登记、固定空间（「我的空间」「我的公司」「项目管理」）与切换恢复：[workspace-state-service.ts](../../../src/main/workspace/workspace-state-service.ts)、[use-workspace-bootstrap.ts](../../../src/renderer/src/bootstrap/use-workspace-bootstrap.ts)。
   - 本机整盘只读与受保护根目录：[ADR 0082](../../decisions/0082-local-disk-browsing.md)（`machine-browse` + 复用 `src/main/fs/machine-access.ts` 的 `protectedRoots`）及 `FileService.findKnownWorkspaceRoot` 最长前缀匹配。

---

## 1. 声明哪些类型与 `Info.plist` 策略

### 1.1 总原则

- **不抢用户默认程序**：所有声明类型统一使用 `LSHandlerRank: Alternate`——只出现在 Finder「打开方式」候选列表，绝不自动接管默认应用；用户主动在 Finder「显示简介 → 全部更改…」中设为默认时完全生效。
- **不污染无关菜单**：只声明 Studio 真正能编辑或内置预览的类型；压缩包和三级降级格式**不声明**。
- **配置位置**：写入 `electron-builder.yml` 的 `mac.extendInfo.CFBundleDocumentTypes`（不写顶层 `fileAssociations`，避免影响 Windows NSIS 测试包，并可精确控制 `CFBundleTypeRole` 与 `LSHandlerRank`）。

### 1.2 建议声明清单（对齐 `docs/features/file-type-support.md` 与代码实装）

| 分级 | 类别 | 建议声明的扩展名 | `CFBundleTypeRole` | `LSHandlerRank` | Studio 实际打开路径 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| **S 级** | Markdown | `md`, `markdown` | `Editor` | `Alternate` | 所见即所得编辑器（项目内 `.work.md`/`.longterm.md` 走工作模式） | 末级扩展名已覆盖 `.work.md` / `.longterm.md` |
| **一级** | 文本 / 代码 | `txt`, `json`, `jsonl`, `yaml`, `yml`, `toml`, `xml`, `css`, `js`, `jsx`, `ts`, `tsx`, `py`, `sh`, `sql`, `log` | `Editor` | `Alternate` | 源码文本编辑器 | `.ts` 见下方冲突处理 |
| **一级** | 表格文本 | `csv`, `tsv` | `Editor` | `Alternate` | 源码文本编辑器 | — |
| **一级** | 网页文档 | `html`, `htm` | `Editor` | `Alternate` | 内嵌浏览器预览（支持切源码） | 不抢 Safari/Chrome 默认浏览器 |
| **一级** | 图片素材 | `png`, `jpg`, `jpeg`, `webp`, `gif`, `svg`, `bmp`, `ico`, `avif`, `apng`, `jfif` | `Viewer` | `Alternate` | 图片预览（`file-preview`） | 对齐 `file-types.ts` |
| **一级** | 视频素材 | `mp4`, `mov`, `webm`, `m4v` | `Viewer` | `Alternate` | 内嵌视频播放（>300MB 降级） | — |
| **一级** | 音频素材 | `mp3`, `wav`, `m4a`, `aac`, `flac`, `ogg`, `opus` | `Viewer` | `Alternate` | 内嵌音频播放 | — |
| **一级** | PDF | `pdf` | `Viewer` | `Alternate` | PDF.js 只读预览 | — |
| **一级** | Office 只读 | `docx`, `xlsx`, `xlsm`, `pptx` | `Viewer` | `Alternate` | 只读文档/表格/幻灯片预览 | 未来完成 S 级编辑后再升 `Editor` |
| **二级（已实装）** | KiCad 电路 | `kicad_sch`, `kicad_pcb`（Editor）；`kicad_pro`（Viewer） | `Editor` / `Viewer` | `Alternate` | Studio 内置编辑器（失败降级 `kicad-cli` 预览） | ADR 0054 已实装，不抢 KiCad |
| **二级** | Altium 电路 | `schdoc`, `pcbdoc`, `prjpcb` | `Viewer` | `Alternate` | Altium 只读图形预览与工程导航 | macOS 大小写不敏感 |
| **二级** | 3D 模型 | `glb`, `gltf`, `fbx`, `stl`, `3mf`, `step`, `stp`, `obj`, `mtl` | `Viewer` | `Alternate` | 3D 模型预览（`model`） | — |
| **二级** | 硬件 / Gerber | `gbr`, `ger`, `gtl`, `gbl`, `gto`, `gbo`, `gts`, `gbs`, `gtp`, `gbp`, `gp1`, `gp2`, `gm1`, `gko`, `gml`, `gmb`, `gpb`, `drl`, `xln` | `Viewer` | `Alternate` | Gerber 图层预览（项目外按共用规则降级） | 对齐 `src/shared/gerber-files.ts` |

### 1.3 明确不声明的类型与冲突说明

- **压缩包（二级，不声明）**：`zip`, `tar`, `gz`, `tgz`, `7z`, `rar`（无内置预览，不污染 Finder 菜单）。
- **三级支持（全部不声明）**：`doc`, `xls`, `ppt`, `odt`, `ods`, `odp`, `pages`, `numbers`, `key`, `dmg`, `exe`, `pkg`, `app`, `mkv`, `flv`, `avi`, `wmv`, `mpeg`, `mpeg4`, `mpg`, `rm`, `rmvb`。
- **不声明 `public.data` / `public.item` 泛匹配**：用户仍可通过「打开方式 → 其他… → 启用：所有应用程序」或按住 `⌘⌥` 拖到 Dock 强行打开任意未声明文件。
- **`.ts` 扩展名冲突**：按 TypeScript 声明为 `Editor / Alternate`；实际打开前由共用链路执行前 8KB 二进制嗅探，若是 MPEG-TS 视频流则自动转入降级卡片，不乱码。
- **文件夹（`public.folder`）是否声明**：**Q3a 已定：首版不声明**。

---

## 2. 文件落到哪个工作区（Finder 入口落点规则）

路径归属统一由主进程先 `realpath` + NFC 规范化，在「已登记普通本地项目 + 我的空间 + 我的公司」内执行最长前缀匹配（远程项目不参与）。

| 命中情况 | Finder 入口行为 |
| --- | --- |
| **A. 文件在当前已激活本地工作空间内** | 不切换工作区；直接在当前工作台打开/聚焦普通项目内标签（若停留在设置页则回到工作台）。 |
| **B. 文件在另一个已登记本地工作空间内**（普通项目 / 「我的空间」 / 「我的公司」，含当前处于远程项目时） | 入口参数 `switchToMatchedWorkspace = true`：自动保存原工作空间现场（后台 Agent / 远程连接 / Terminal 不中断）→ 复用统一 `workspace-transition` 切到目标工作空间 → 打开/聚焦该文件 Tab；顶部弹 Toast「已切换到「目标项目」并打开 xxx」，带 **「返回原项目」** 一键切回按钮。 |
| **C. 文件不在任何已登记本地工作空间内**（无论当前在本地项目、未归档还是远程项目） | **完全遵循[工作区外本机文件统一规则](../local-external-files-2026-12-21/rules.md)**：不切换当前工作空间，在当前工作台打开 `localExternal: true` 外部文件标签（远程工作台带 `本机` 标识并严格隔离，不走 `RemoteProvider`）；读取走 ADR 0082 `machine-browse`，首次保存弹含完整路径确认框（可勾选本次打开免问），随当前工作空间切换与重启恢复，不扩大 Agent 权限。 |

### 多文件同时打开（批量归属规则）
- **同属一个已登记项目**：只切换一次，按传入顺序全部打开，聚焦第一个文件。
- **跨多个工作空间混合多选**：最多只触发一次工作空间切换——若批次含当前本地工作空间文件则锚定当前工作空间，否则锚定首个命中已登记项目；批次内其余非锚定工作空间的文件在当前工作台按 `localExternal: true` 打开（若属其他已登记项目，顶部提示条提供「切换到「项目 X」」）。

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
  │   ├─ 命中已登记工作空间 B ──► 直接将本次启动工作空间覆盖为 B（跳过恢复上次项目 A，零闪烁）
  │   ├─ 全为工作区外文件 + 有上次工作空间 ──► 正常恢复上次工作空间（及其已有本机外部标签），再打开新文件标签
  │   └─ 全为工作区外文件 + 首次使用(firstUse) ──► 不被引导页挡住，先在未归档打开文件，保留非阻塞初始化入口（绝不擅自建「我的空间」目录）
  │
  ▼
渲染进程完成工作台 hydrate → 发送握手信号 workbench-ready-for-external-open
  │
  ▼
主进程排空队列 → 推送批次 → 渲染进程统一走 fileTabDraft + openTab
```

### 3.2 热运行与窗口状态

| 当前状态 | 处理行为 |
| --- | --- |
| **正常运行且窗口可见** | 80ms 合并批次 → 主进程校验路径并推送 → 按落点规则打开/聚焦 → `showMainWindow()` 置顶 |
| **最小化（⌘M）或隐藏（⌘H）** | 先 `window.restore()` / `window.show()`，再 `app.focus({ steal: true })` + `window.focus()` |
| **在其他 macOS 桌面空间 / 全屏空间** | `app.focus({ steal: true })` + `window.show()` 由系统切换至 Studio 所在空间并聚焦，不新建第二主窗口 |
| **目标文件已在分离独立窗口打开** | 复用 `activateOrFocusTab` 直接前置聚焦该独立窗口，不重复打开、不拉回主窗口 |
| **macOS 窗口已销毁但进程仍存活** | 路径留队列 → 触发 `rebuildRuntime` 重建主窗口 → 握手就绪后消费 |
| **Windows / Linux `second-instance`** | 预留同一入队管道：非终端 URL、非 `--` 参数的本机路径走同一条 `enqueueExternalOpenPaths()`（本轮验证限 macOS） |

---

## 4. 打开路径、降级与边界

以下机制均与「＋ → 打开文件/文件夹」共用同一套实现，详细规则见[共用规则源](../local-external-files-2026-12-21/rules.md#7-同文件去重与跨窗口聚焦)：

- **统一打开路径**：100% 复用 `fileTabDraft(node, workspacePath)` → `openTab(...)`；`.work.md`/`.longterm.md` 在工作区外降级为普通 Markdown，Gerber 降级为提示卡片，无扩展名/未知扩展名/`.ts` 执行前 8KB 二进制嗅探防乱码。
- **三级不支持类型强制打开 + 防自循环死锁**：复用 `FilePreview`「暂无内置预览器」卡片，主安全按钮为「在 Finder 中显示」，次按钮为「用系统默认应用打开」。主进程对 3 秒内由「用系统默认应用打开」回流到 `open-file` 的同一路径立即拦截，提示用户通过 Finder 更改默认应用。
- **失败与禁区边界**：
  - **不存在 / 断链符号链接**：`lstat`/`realpath` 失败即中止，不建空 Tab、不切换工作区，弹错误 Toast；
  - **Studio 自身数据目录（`userData` / `protectedRoots`）**：先解 `realpath` 拦截，绝不列出/打开，只提供「在 Finder 中显示」；
  - **macOS TCC 无权限**：提示「macOS 未允许 CCLink Studio 读取此文件」+「打开系统设置」+「重试」；
  - **iCloud 占位文件（`.icloud`）**：提示先在 Finder 下载到本地 +「在 Finder 中显示」；
  - **`.app`/`.pkg`/`.bundle`/`.framework`**：按 macOS Bundle 识别拦截，绝不当作项目文件夹打开；
  - **拖到 Dock 图标**：与 Finder 右键「打开方式」触发同一个 `app.on('open-file')` 事件，行为完全一致；
  - **同文件去重**：按 `realpath` 去重，保留 `dirty` 未保存修改，支持聚焦分离独立窗口。

---

## 5. 设置入口（可选）

macOS 不允许静默篡改其他应用的默认文件关联，本设计严格承诺**不读取、不写入其他应用的关联数据库**。推荐仅在现有 **`设置 → 编辑器`** 底部放置一张轻量只读指引卡片 **「macOS 文件打开方式」**（Q3b 已定：加）：说明已以 `Alternate` 注册不抢默认，给出 2 步 `⌘I` 设为默认指引，并标注仅正式打包安装版生效。

---

## 6. 用户端到端验收动作（打包安装版）

> **前提**：`pnpm dev` 运行开发态 Electron 宿主，系统不会登记 `CFBundleDocumentTypes`。以下验收必须在**正式打包 DMG 拖入 `/Applications/CCLink Studio.app` 的安装版**中由真人执行。

1. **不抢默认验证**：安装后在 Finder 直接双击 `.md`、`.txt`、`.png`、`.pdf`、`.docx`，确认仍由原默认应用打开。
2. **Finder 右键菜单验证**：对 `.md`、`.ts`、`.png`、`.pdf`、`.docx`、`.glb`、`.kicad_sch`、`.SchDoc` 右键 →「打开方式」，列表中出现 `CCLink Studio`；对 `.dmg`、`.zip`、`.pages` 右键 →「打开方式」，**不出现** `CCLink Studio`。
3. **冷启动打开项目内文件**：`⌘Q` 完全退出 Studio（退出前在项目 A）；Finder 对已登记项目 B 的 `README.md` 右键「打开方式 → CCLink Studio」→ 启动后**直接进入项目 B**（未闪现项目 A），聚焦所见即所得编辑器。
4. **冷启动多文件同时打开**：`⌘Q` 退出；Finder 同时选中项目 B 内 `.md`、`.png`、`.pdf` 三文件右键用 Studio 打开 → 一次启动打开 3 个对应类型 Tab。
5. **热运行切到「我的空间」或另一项目**：在项目 A 留未保存草稿 `●`；Finder 用 Studio 打开「我的空间」的 `.md` → 切到「我的空间」并弹 Toast「返回项目 A」，点返回后项目 A 未保存内容完好。
6. **打开工作区外文件 + 首次保存确认 + 重启恢复**：在项目 A 下从 Finder 打开 `~/Downloads/demo.md` → 留在项目 A 工作台打开带 `外部` 徽标标签（不切走项目 A，不向 `~/Downloads` 写 `.cclink-studio`）；编辑后按 `⌘S` 弹出含完整路径的保存确认框，勾选「本次打开期间不再询问」确认写入，二次 `⌘S` 无弹窗直存；退出重开 Studio 后该外部标签直接恢复，再次修改保存重新弹确认框。
7. **禁区与权限边界**：尝试通过 Finder 强行打开 `~/Library/Application Support/CCLink Studio/` 内文件或指向它的符号链接 → 拦截并只提供「在 Finder 中显示」；打开无 TCC 权限目录文件显示明确原因与「打开系统设置」。
8. **同文件去重（含脏编辑、文件夹标签交叉与独立窗口）**：修改已打开 `README.md` 不保存（`●`），切到其他 Tab 后再从 Finder 打开同一文件 → 只聚焦原 Tab、不覆盖修改；从文件夹标签与 Finder 先后打开同一项目外文件复用同一 Tab；文件在分离独立窗口时直接聚焦该独立窗口。
9. **最小化、跨桌面空间与 Dock 拖拽**：最小化或切到另一桌面空间后从 Finder 打开文件，自动还原并聚焦；直接拖文件到 Dock 图标行为完全一致。
10. **强制打开不支持类型 & 防自循环**：Finder 对 `.pages` 或 `.dmg` 选「其他… → 启用所有应用 → CCLink Studio」（或 `⌘⌥` 拖到 Dock）→ 展示降级卡片不乱码；若设为默认后点「用系统默认应用打开」，拦截自循环并提示。
11. **远程项目隔离（Q1 已定 A）**：切到 CCLink / CodexHost 远程项目，从 Finder 打开本机桌面 PDF → 留在远程工作台打开带 `本机` 标识标签（未上传远端、不走 `RemoteProvider`、远程会话不断开）；从 Finder 打开已登记本地项目 B 的文件 → 切到项目 B 并带「返回远程项目」。
12. **未登录/离线可用**：退出 CCLink 账号并断网，重复步骤 3、6、8，全部本地能力不受影响。

---

## 决策清单状态（原 D1–D4 合并更新）

- ~~原 D1（项目外文件落点：当前工作台 vs 未归档）~~ → **已收敛合并**至共用规则（留在当前工作台随工作空间切换与恢复）；远程项目与存储位置细项收敛进共用文档 **Q1 / Q2**。
- ~~原 D3（项目外 Markdown `.assets` 授权）~~ → **已自然消失**（ADR 0082 整盘只读直接覆盖）。
- **原 D2 → 合并为 Q3a**：是否同时声明文件夹（`public.folder`，`Viewer / Alternate`）？**★ A. 首版先不声明**；B. 一起声明（已登记项目直接切换，未登记文件夹直接开「文件夹标签」）。
- **原 D4 → 合并为 Q3b**：是否在「设置 → 编辑器」底部加只读「macOS 打开方式」指引卡片？**★ A. 加**；B. 不加。

> 2026-12-21 用户决定 Q1–Q3 全部按推荐。完整清单（共 3 项：Q1 / Q2 / Q3）统一维护在 [共用规则源 · 已确认的入口选项](../local-external-files-2026-12-21/rules.md#10-用户已确认的入口选项)。
