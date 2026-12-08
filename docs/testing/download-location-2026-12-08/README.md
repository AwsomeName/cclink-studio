# 「设置里选择默认下载保存位置」独立真机验收记录

> 验收日期：2026-12-08  
> 验收方式：独立隔离构建（`electron-vite build --outDir <tmp>/build`）+ 隔离 `userData` + 真实 `~/Downloads`（未动运行中的 Studio、未改 `src/`、未执行 `scripts/restart.sh`）。  
> 设计基线：[`../../design/download-location-setting-2026-12-08/README.md`](../../design/download-location-setting-2026-12-08/README.md) & [`mockup.html`](../../design/download-location-setting-2026-12-08/mockup.html)  
> 原始证据：[`acceptance-report.json`](./acceptance-report.json)、[`regression-image-save-copy/smoke-report.json`](./regression-image-save-copy/smoke-report.json) 及本目录 9 张实机截图。

---

## 一、核心结论（`/grilling` 审查口径）

- **用户现在能做什么**：在真实 Electron 中，已可在 `Studio 设置 → 工作台 → 浏览器 → 下载` 查看/搜索下载位置设置、从浏览器下载气泡「保存位置」直达设置页；安全边界（禁止 renderer 通过 `settings:set` 伪造路径、专用选择 IPC 拒绝路径参数、危险目录 `/` `/System` `/Volumes` `userData` 及其符号链接与只读目录拦截）全部生效；自定义模式下普通下载、来源图片 Tab 保存与真实点击消息图片卡片保存全部落盘自定义目录且 Toast 显示实际目录名，Agent 下载稳定隔离在 `{userData}/agent-downloads/<taskRunId>/`；删除自定义目录后不会重建该目录、本次自动回落至真实 `~/Downloads`、保留原配置、弹警告 Toast 与「修改目录」跳转失效告警、恢复目录后自动回归自定义目录；历史记录跨模式切换后 `savedPath` 不变且 `fileMissing` 准确。
- **还不能 / 尚待确认与需修复**：
  1. **原生系统面板交互未真机闭环（需真人）**：macOS 原生 `NSOpenPanel`（选目录）、`NSSavePanel`（每次询问下普通下载与图片保存的弹窗显示/窗口归属/改名/取消）、macOS TCC 受保护目录（桌面/文稿）授权拒绝对话框、以及真实 Finder 高亮视觉效果，因无 macOS Accessibility 权限无法自动化，必须由真人确认。
  2. **发现 1 个中级交互 Bug + 2 个低级视觉 Bug**（见第四节）：其中 `BUG-1`（已有自定义目录时从默认切回「自定义文件夹」仍强弹目录选择框，无法直接复用记住的目录）明确违背设计 3.5.3，建议修复后再合并。
  3. **第 7 项回归**：默认模式图片保存/重名/WebP/无扩展名/实网 URL、403/伪图/缺文件降级、独立图片 Tab ⌘C/⌥⌘C、消息卡片右键菜单与手动下载仅记 1 条全部 **PASS**；仅 `image-save-copy-real-smoke.mjs` 第 `3.1` 项中的 `clipWebpBtn`（点击 WebP 卡片「复制图片」按钮后仅固定 `sleep(600)`）连续两次读到剪贴板哨兵，但紧随其后执行同一 `messageImage.copy` 命令且等待 Toast 的 `clipWebpCardCmdC` 两次均成功写入 PNG 位图（`«class PNGf», 291`），且本次 `git diff` 未触碰任何剪贴板/复制代码（属原脚本固定延时耗时问题，非本功能回归，仍如实记录供复核）。

---

## 二、Codex 自测脚本 `scripts/download-location-real-smoke.mjs` 独立审计

逐行审计 [`scripts/download-location-real-smoke.mjs`](../../../scripts/download-location-real-smoke.mjs)（258 行）后，发现其 **存在明显覆盖缺口与断言放松**，不可替代独立验收：

1. **「每次询问」模式到底走了什么路径？（重点核查）**
   - **图片保存（L182–209）**：在隔离主进程 **直接 stub（覆写）了 `dialog.showSaveDialog`**。这证明了 Studio 自己的 `saveBrowserImage` → `resolveUserTarget` → `BrowserManager.choosePath` → 写盘/入账/`rememberDirectory`/取消清账链路是真实的，但 **没有验证真实 macOS `NSSavePanel` 弹出与父窗口 Sheet 行为**；同时 **完全没有测试**“图片保存先校验 403/HTML 伪图再弹框（失败时不弹框）”。
   - **普通浏览器下载（L210–248）**：**没有 stub `dialog`**（因为 Chromium `will-download` 原生保存框不经 Electron JS `dialog` API），而是在 `wc.session.once('will-download', ...)` 注册了**第二个监听器**，在 Studio 的 `BrowserSessionDownloads` 监听之后同步执行：断言 `item.getSavePath() === ''` 且 `item.getSaveDialogOptions().defaultPath === join(ask, 'manual.txt')`，随后在同一个 `will-download` 同步回调里直接调 `item.setSavePath(chosen)` 或 `item.cancel()`。
   - **诚实评估**：它确实驱动了真实的 Electron `DownloadItem` 完成落盘、改名入账和取消清账，**不是假 mock**；但它同步拦截了 `DownloadItem`，**完全跳过了 Chromium 原生 `NSSavePanel` 弹出、弹窗停留期间流式缓冲与 `item.on('updated')`/`confirmDownloadPath` 交互**，因此普通下载弹原生保存框必须列为 **需真人**。
2. **其他漏测与放松点**：
   - **覆盖了 `app.setPath('downloads', system)`（L63）**：用临时目录冒充系统下载目录，导致无法验证真实 `~/Downloads` 写入与 `directoryLabel()` 的 `~/Downloads` 显示逻辑（`download-location.ts:20` 硬编码比对 `os.homedir()/Downloads`）。
   - **安全项完全空白**：未在实机测试 `settings:set` 传 `customDownloadDirectory` 被拒、未测专用选择 IPC 拒绝路径参数、未测 `/` `/System` `userData` 危险目录拦截。
   - **UI 与交互大量跳过**：无截图；未测设置搜索「下载」；未测下载气泡「保存位置」入口与跳转；未测真实 `MessageImageCard` UI 点击（只调了 `browser.saveImage` IPC）；未测 Toast 文案内容；未测自定义目录切回系统默认再切回自定义（因此漏掉了 `BUG-1`）；未测删除自定义目录后恢复目录自动回归；未测 Agent 下载隔离；未测历史记录在 Finder 中显示仍有效。

---

## 三、逐项验收结果表（1–7 项）

| 编号 | 验收项 | 结论 | 关键证据与实机观察 |
| --- | --- | --- | --- |
| **1** | **设置页**（子区块、三态与效果图对齐、搜索“下载”、气泡「保存位置」跳转） | **PASS（带 1 中级交互 Bug + 2 低级视觉 Bug）** | 1. `Studio 设置 → 工作台 → 浏览器` 下存在独立「下载」子区块，默认选中「系统下载文件夹（`~/Downloads`）」+「已就绪」徽章（[`02-settings-default.png`](./02-settings-default.png)）；<br>2. 选定自定义目录后展示「已验证可写」+ 路径 +「更改文件夹…」「在 Finder 中打开」「恢复默认」（[`03-settings-custom-ok.png`](./03-settings-custom-ok.png)）；目录缺失后呈黄色降级态 + `role="alert"` +「重新选择文件夹…」+「在 Finder 中打开」置灰禁用（[`08-settings-custom-missing.png`](./08-settings-custom-missing.png)）；每次询问态显示「对话框初始位置」（[`09-settings-ask.png`](./09-settings-ask.png)）；<br>3. 设置搜索输入「下载」命中「下载保存位置」并跳转 `browser` 分区（[`01-settings-search-download.png`](./01-settings-search-download.png)）；诊断页摘要正常显示 `下载保存位置：系统下载文件夹`；<br>4. 浏览器工具栏下载气泡顶栏存在「保存位置」按钮（tooltip 为当前目录 `~/.cclink-dl-verify-.../素材验收目录`），点击直达设置页（[`04-downloads-popover.png`](./04-downloads-popover.png)）；目录失效时气泡同步显示「目录不可用」。<br>*注：交互/视觉瑕疵见第四节 BUG-1/2/3。* |
| **2** | **安全边界**（`settings:set` 拒路径、选择 IPC 不接路径、危险目录拦截） | **PASS** | 1. Renderer 调 `settings.set({ customDownloadDirectory: '/tmp' })` 与 `{ lastDownloadDirectory: '/tmp' }` 均被拒（`{ success: false, error: "设置参数无效" }`）；空自定义目录时 `settings.set({ downloadLocationMode: 'custom' })` 被拒（`"请选择下载文件夹"`）；<br>2. `chooseDownloadDirectory('/tmp/injected')` 经 preload 丢弃参数不写入；直接向主进程 `ipcMain` 三个通道传参 `'/etc/evil'` 均被 Zod `z.tuple([])` 同步抛出 `too_big` 拒绝；<br>3. 选择 `/`, `/System`, `/Volumes`, `userData`, 指向 `userData` 的符号链接均返回 `forbidden_path` 且 `userData` 内无探测文件残留；普通文件返回 `not_directory`；`chmod 0500` 只读目录返回 `permission_denied` 并附带 macOS `系统设置 → 隐私与安全性 → 文件与文件夹` 授权提示。 |
| **3** | **自定义模式**（普通下载、右键保存图片等价、消息卡片保存均落自定义目录 + Toast 目录名；Agent 仍在临时区） | **PASS** | 1. 浏览器手动下载 `dlv-93367-manual.txt` 落盘 `素材验收目录`，内容一致，Toast 显示 `已下载：dlv-93367-manual.txt（素材验收目录）` + `[在 Finder 中显示]` `[打开]`（[`05-custom-manual-toast.png`](./05-custom-manual-toast.png)）；<br>2. 浏览器直开图片 Tab 等价调用 `browser.saveImage({ sourceTabId, sourceUrl, destination: 'downloads' })`（*注：原生右键菜单点击需真人*）落盘 `素材验收目录`，PNG 字节一致，Toast 显示 `已保存：dlv-93367-bimg.png（素材验收目录）` + `[在 Finder 中显示]` `[复制路径]`；<br>3. 真实点击渲染在 Agent 面板的 `MessageImageCard`「保存图片」按钮，文件落盘 `素材验收目录`，卡片翻转为绿色「已保存」并展示新路径，Toast 显示 `（素材验收目录）`（[`06-custom-card-saved.png`](./06-custom-card-saved.png)）；<br>4. 经真实 `browser.startTask` 启动 Agent 任务后触发下载，文件落盘 `{userData}/agent-downloads/<taskRunId>/`（`trigger: 'agent'`, `retention: 'temporary'`），自定义目录无该文件，且无用户 Toast 弹出。 |
| **4** | **失效回落**（删目录后不重建、落 `~/Downloads`、保留配置、Toast + 修改目录跳告警、恢复目录自动回归） | **PASS** | 1. 删除 `素材验收目录` 后触发消息卡片保存与浏览器手动下载：`existsSync(customDir)` 始终为 `false`（**未重建**）；两个文件均落盘真实 `~/Downloads` 且字节完整；<br>2. `settings.getAll()` 中 `downloadLocationMode === 'custom'` 且 `customDownloadDirectory` 保持原路径不变；<br>3. 底部状态栏弹出琥珀色 `toast-warning`：`目录不存在，已改存至 ~/Downloads：dlv-93367-fb.txt` + `[在 Finder 中显示]` `[修改目录]`（[`07-fallback-toast.png`](./07-fallback-toast.png)）；<br>4. 点击 Toast 的 `[修改目录]` 直接跳转至 `Studio 设置 → 浏览器` 并展示黄色 `.download-location-detail.degraded` 失效告警（[`08-settings-custom-missing.png`](./08-settings-custom-missing.png)），下载气泡同步显示「目录不可用」；<br>5. `mkdir` 恢复原目录后不改任何设置：`getDownloadLocationStatus().issue` 自动清除，再次点击卡片保存直接落盘回 `素材验收目录`，`fallbackReason: null`，Toast 恢复显示 `（素材验收目录）`。 |
| **5** | **每次询问**（普通下载弹框、改名入账、取消无残影；图片先校验后弹框；记忆上次目录） | **需真人（自动可测路径 PASS，原生系统保存面板需真人）** | **自动实机已证部分**：<br>1. 图片保存先校验后弹框：403（`referer_or_auth_blocked`）与 HTML 伪图（`not_image`）均在失败时终止，`dialog.showSaveDialog` 调用次数为 **0**；<br>2. 图片卡片保存（主进程隔离注入 `dialog.showSaveDialog`）：首次默认目录为 `~/Downloads`，传了父窗口 `hasParent: true` 与 `['createDirectory', 'showOverwriteConfirmation']`，改名保存到 `询问目录一/renamed-ask-card.png` 后真实落盘、Toast 显示 `（询问目录一）`、`lastDownloadDirectory` 更新为 `询问目录一`；取消另一张图时初始目录已记忆为 `询问目录一`，静默无错误 Toast、卡片维持「未保存」、`listDownloads()` 无残影；<br>3. 普通下载 `DownloadItem`（二级 `will-download` 监听观察 + 供决策）：Studio 未调 `setSavePath`（`presetSavePath === ''`）、`setSaveDialogOptions().defaultPath` 已记忆为 `询问目录一`；改名到 `询问目录二/renamed-manual-ask.txt` 后按真实路径与新文件名入账并更新 `lastDownloadDirectory` 为 `询问目录二`；下一次下载初始目录记忆为 `询问目录二`，取消后无错误 Toast 且无残影；<br>4. Agent 下载在 `ask` 模式下依然预设 `agent-downloads` 路径直接完成，绝不弹框。<br>**需真人部分**：原生 macOS `NSSavePanel` 弹出、窗口归属、手工改名/取消及弹窗停留期间缓冲交互。 |
| **6** | **历史记录**（切换模式后旧 `savedPath` 不变、Finder 显示有效、`fileMissing` 准确） | **PASS（Finder 视觉高亮需真人）** | 经 `system → custom → ask → system` 全程切换后：<br>1. 最初在默认模式保存至 `~/Downloads/dlv-93367-hist.png` 的记录 `savedPath` 完全未变、`fileMissing: false`，调 `browser.revealDownload(id)` 走真实 `shell.showItemInFolder` 无异常返回（*注：隔离脚本内直接对 `electron.shell.showItemInFolder` 赋值未生效导致 spy 计数为 false，属脚本问题；真实 IPC 调用返回成功*）；<br>2. 第 4 项被删的自定义目录记录 `dlv-93367-custom.png` 保持原 `savedPath`，`fileMissing: true`，调 `revealDownload(id)` 明确拒绝报错；<br>3. 恢复目录后保存的记录与询问模式改名记录均 `fileMissing: false` 且 `savedPath` 准确。 |
| **7** | **回归**（默认模式重跑 `image-save-copy-real-smoke.mjs` 关键项） | **PASS（附 1 项原脚本 WebP 按钮固定延时耗时说明）** | 导出报告见 [`regression-image-save-copy/smoke-report.json`](./regression-image-save-copy/smoke-report.json)：<br>- 1.1（含真实本地 Agent 产出卡片与不自动下载）：**PASS**<br>- 1.2（卡片保存 PNG / 重名 `-1` / WebP / 无扩展名 JPEG / 百度实网 PNG → `~/Downloads` + Toast + 复制路径）：**PASS**<br>- 3.2（独立图片 Tab PNG/WebP ⌘C 位图、⌥⌘C 地址/路径、普通网页文本 ⌘C）：**PASS**<br>- 4.1 / 4.2（文件移走重存、HTML 伪图 / 伪造 MIME / 403 拒绝且无残留）：**PASS**<br>- 5（手动下载仅记 1 条，不重复记账）：**PASS**<br>- 6（卡片统一右键菜单 + Escape + 执行）：**PASS**<br>- 2（浏览器原生右键触发 + 等价保存 IPC）：**PARTIAL**（同 Phase 1，原生菜单项需真人）<br>- 3.1（卡片复制）：PNG 按钮、PNG ⌘C、PNG ⌥⌘C、WebP ⌘C（`«class PNGf», 291`）、未保存 ⌘C、正文选区 ⌘C 均通过；仅 `clipWebpBtn`（固定 `sleep(600)` 后读剪贴板）连续两次仍读到 17 字节哨兵，而紧随其后触发同一 `messageImage.copy` 命令并等待 Toast 的 `clipWebpCardCmdC` 两次均成功，且本次 `git diff` 未修改任何复制/剪贴板文件，判定非本功能回归。 |

---

## 四、发现的 Bug 与设计偏离清单

| 编号 | 级别 | 问题描述 | 复现步骤 | 根因位置 |
| --- | --- | --- | --- | --- |
| **BUG-1** | **中** | **已有自定义目录时，切回「自定义文件夹」仍强制弹出目录选择框**，无法直接复用记住的 `customDownloadDirectory`（违背设计文档 3.5.3） | 1. 选定有效自定义目录；<br>2. 点击「系统下载文件夹」或「每次下载前询问」；<br>3. 再点击「自定义文件夹」单选卡片 → 每次都重新调用 `dialog.showOpenDialog`，而非直接切回已记住目录并即时探测。 | [`src/renderer/src/components/settings/DownloadLocationSettings.tsx#L163-L169`](../../../src/renderer/src/components/settings/DownloadLocationSettings.tsx#L163-L169)：`if (next === 'custom') return choose()` 未判断 `!customDownloadDirectory`。*(注：修复时同步留意 `settings-ipc.ts:230-237` 在记忆目录已失效时直接拒绝切回 `custom` 的交互衔接。)* |
| **BUG-2** | **低（视觉）** | **设置页「下载保存位置」卡片区宽度未铺满主列**，明显窄于下方「浏览器」设置行（约仅占 55% 宽度，与效果图三列等宽铺满不一致，见 [`02-settings-default.png`](./02-settings-default.png)） | 打开 `Studio 设置 → 工作台 → 浏览器`，对比上方「下载」三选一卡片区与下方「默认缩放 / 紧凑工具栏」行宽。 | [`src/renderer/src/components/settings/download-location-settings.css#L1-L4`](../../../src/renderer/src/components/settings/download-location-settings.css#L1-L4) 与 [`src/renderer/src/assets/main.css#L12548-L12554`](../../../src/renderer/src/assets/main.css#L12548-L12554)：`.settings-row` 的 `justify-content: space-between` 叠加 `.download-location-row { display: grid }` 且缺少 `grid-template-columns: minmax(0, 1fr)` / `justify-content: stretch`，导致网格轨道收缩为内容最小宽度。 |
| **BUG-3** | **低（视觉）** | **自定义目录失效时，已禁用的「在 Finder 中打开」按钮缺少 disabled 视觉样式**，仍显示 `opacity: 1` 与 `cursor: pointer`，外观与可点击按钮无异（见 [`08-settings-custom-missing.png`](./08-settings-custom-missing.png)） | 删除自定义目录后进入 `Studio 设置 → 浏览器`，观察「在 Finder 中打开」按钮外观。 | [`src/renderer/src/components/settings/download-location-settings.css#L55-L63`](../../../src/renderer/src/components/settings/download-location-settings.css#L55-L63)：未定义 `.download-location-actions button:disabled` 样式。 |
| **DEV-1** | **轻微偏离** | 紧凑目录标签对 `~/Desktop`/`~/Documents` 仅显示 `Desktop`/`Documents`（设计 3.5.2 建议通用名保留 `~/Desktop`），且 Toast 无完整路径 tooltip；`directoryLabel` 比对 `os.homedir()/Downloads` 而非 `systemDownloadsDirectory()` | 选 `~/Desktop` 为目录保存文件查看 Toast。 | [`src/main/browser/download-location.ts#L18-L23`](../../../src/main/browser/download-location.ts#L18-L23)、[`src/renderer/src/components/common/Toast.tsx`](../../../src/renderer/src/components/common/Toast.tsx)。 |

---

## 五、需真人确认点

1. **原生 `NSOpenPanel`（选自定义目录）**：在 `Studio 设置 → 工作台 → 浏览器` 点击「选择自定义文件夹…」，确认弹出 macOS 原生选文件夹面板且归属当前窗口、选定后写入生效、点取消保持原状。
2. **「每次下载前询问」原生 `NSSavePanel`**：
   - 普通网页下载：点击网页下载链接，确认真实弹出 macOS 原生保存框、初始目录正确、弹窗停留期间界面不报错不卡死、改名后落盘并 Toast 显示实际目录、点取消静默结束无残影。
   - 图片保存（浏览器右键「保存图片」& 消息图片卡片「保存图片」）：确认真实弹出带正确扩展名的原生保存框（挂在当前窗口上）、保存与取消行为正常。
3. **浏览器原生右键菜单「保存图片」/「图片另存为…」**：在普通网页 `<img>` 与独立图片 Tab 上真实点击原生右键菜单项，确认自定义目录与另存为初始目录均生效。
4. **macOS TCC 权限拒绝对话框**：在 macOS `系统设置 → 隐私与安全性 → 文件与文件夹` 关闭 CCLink Studio 对「桌面」或「文稿」的访问权限后，测试选择该目录及向该目录下载，确认给出明确授权路径指引而非笼统报错。
5. **Finder 真实定位视觉确认**：分别点击默认模式、自定义目录及历史记录的「在 Finder 中显示」，确认 Finder 窗口弹出并高亮对应文件。

---

## 六、隔离与清理核验

- 本轮隔离测试在真实 `~/Downloads` 创建的精确文件已全部按名删除：`dlv-93367-hist.png`、`dlv-93367-fb.png`、`dlv-93367-fb.txt` 以及回归脚本创建的 7 个 `cclink-smoke-*` / `result.png` / `银翼杀手雨中独白.jpg`（`remainingRealDownloads: []`、`remainingTestDownloads: []`）。
- 隔离构建与 `userData` 临时目录（`~/.cclink-dl-verify-*`、`~/.cclink-studio-image-save-copy-smoke-*`、`$TMPDIR/studio-image-save-copy-*`）已全部回收，无残留子进程，`src/` 零改动。
