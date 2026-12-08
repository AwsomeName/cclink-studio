# Phase 1 真实 Electron 应用验收报告：图片保存 / 右键保存 / ⌘C 复制

## 2026-12-08 修复后复测

真实 Electron 复测在 21:42 结束（北京时间）。两个 P0 下载故障和错误提示截断均通过复测。脚本报告 **8 项 PASS，1 项 PARTIAL**。PARTIAL 对应 macOS 原生菜单的实际选项点击，因而报告保留 `ok: false`。本节使用最新的 [结构化结果](smoke-report.json) 和同目录截图。

| 项目             | 结果    | 复测观察                                                                                                                                                                                                                                                        |
| ---------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.1 消息卡片     | PASS    | 本地 Agent 的 Markdown 图片渲染为未保存卡片。点击之前下载记录为 0，卡片没有远程 img。                                                                                                                                                                           |
| 1.2 保存         | PASS    | PNG 和重名 PNG 各 177 B，第二份为 `-1.png`。WebP 保留 44 B 的 RIFF/WEBP 数据，无后缀地址保存为 247 B 的 JPEG，百度实网图保存为 6617 B 的 PNG。成功 Toast 有两个按钮，点「复制路径」后系统剪贴板与实盘路径一致。                                                 |
| 2 浏览器右键     | PARTIAL | 图片直链和普通网页图片都实际触发了原生菜单；通过该菜单共用的保存 IPC 已写入 Downloads。NSMenu 项及原生对话框仍需操作确认。                                                                                                                                      |
| 3.1 卡片复制     | PASS    | PNG、WebP 的按钮和卡片聚焦 ⌘C 均写入 PNG 位图；⌥⌘C 得到准确路径。未保存卡片复制 URL，会话文本选区复制文本。                                                                                                                                                     |
| 3.2 浏览器快捷键 | PASS    | 仅在隔离应用的主进程启用回环 inspector，核对 userData 后向目标 WebContents 发送键盘事件。PNG、WebP 均写入 PNG 位图，读取到「已复制图片」Toast，未保存和已保存时的 ⌥⌘C 分别得到源 URL 与完整本地路径。事件顺序为 image、url、image、path。普通网页选区复制原文。 |
| 4.1 文件移走     | PASS    | 将测试文件移出 Downloads 后，卡片显示「文件已移动或删除」。点击「重新保存」后恢复已保存态。                                                                                                                                                                     |
| 4.2 错误提示     | PASS    | HTML、伪造 image/jpeg 的 HTML 均得到 not_image；403 显示防盗链原因与「在浏览器打开」。三张卡片保持未保存。无按钮和单按钮提示的文本宽度分别为 324 和 288 px，均等于可见宽度，高度均为 17 px。                                                                    |
| 5 手动下载       | PASS    | 普通网页点击下载得到 55 B 文件，读出的完整正文匹配测试素材。下载气泡与账本只有一条匹配记录，状态 completed、fileMissing=false。                                                                                                                                 |
| 6 卡片右键       | PASS    | 已保存与未保存两态都实际打开了统一菜单，Escape 可关闭，已保存菜单点击「复制路径」得到准确路径。                                                                                                                                                                 |

### 根因与修复证据

- **Bug #1** 初验在 macOS Downloads 中测得硬链接返回 EPERM。`publishImage` 现在以 `copyFile(..., COPYFILE_EXCL)` 独占创建目标，EEXIST 后递增编号，继续使用原有 finally 清理暂存目录。专门的图片保存测试覆盖硬链接不可用、磁盘重名、三个并发保存、403、无效内容、声明或流式超过 50 MB、取消以及清理。
- **Bug #2 为既有缺陷。** 在隔离 Electron 中直接从起始 HEAD `50c8f6b5` 提取并运行旧版 PlaywrightBridge，用真实 Page 认领 WebContents，点击 HTTP 附件链接。旧版原生完成回调提交了预定路径，但该路径不存在。读到完整探针正文的文件位于 `playwright-artifacts-WVjQKy/66916b4c-0918-487b-b1ed-1243a6a4c125`。复测期间工作区 HEAD 前进到 `1d689a30`，两个版本中的旧 bridge 文件对象相同。修复使用 Playwright 的公开连接选项 `noDefaults: true`，保留 Electron 的下载行为，验收脚本自己的 CDP 连接也使用此选项。Session 完成事件核对实际路径和文件存在性，Agent wait/info/save 从同一个 BrowserDownloadStore 获取记录。
- **Agent 下载兼容性** 另一次隔离 Electron 探针使用真实 PlaywrightBridge、BrowserSessionDownloads、BrowserDownloadStore 与 Agent 动作执行入口，提供测试任务 ID，触发 HTTP 附件下载。wait 返回的 ID 可供 info 和 save 使用。保存的 agent.txt 正文逐字匹配（27 B），任务关联和记录各一条，retention=kept、fileMissing=false。Vitest 另覆盖下载尚未结束时调用 save、取消、wait 超时和跨 Tab 访问。
- **Bug #3** 错误 Toast 原先绝对定位并继承时钟列的宽度，正文设置为单行省略。错误提示现在参与状态栏布局，按内容占宽，必要时换行。无按钮错误与带按钮的 403 提示均在实际渲染中校验了文字宽高与可见区域。[HTML 伪图截图](10-degraded-html-fake-image.png) · [403 截图](11-degraded-403-forbidden.png)

### 人工复核与清理

1. 在前台图片直链和普通含图网页分别右键，对照菜单核实「在新 Tab 打开图片」的条件以及保存后新增项。实际点击「保存图片」「复制图片」「图片另存为…」，在系统保存框选定名称后核对文件。
2. 从成功 Toast 或卡片点击「在 Finder 中显示」，确认高亮正确文件。跨应用粘贴的视觉效果可在目标应用中复核。System Events 本次返回 -1743，测试模式也会快速关闭原生菜单。
3. 脚本仅按隔离下载记录给出的精确路径清理，本次删除 7 个测试文件，逐一复查剩余数为 0；隔离工作区及 userData 已回收。终端列举整个 Downloads 返回 EPERM，真实目录中隐藏暂存目录的总数未核实，暂存清理另由可枚举目录的测试验证。

### 工程验证

- `pnpm typecheck`、`pnpm lint`、`pnpm verify:context-actions` 均通过。上下文操作门禁计数为 renderer=23、native=1、stores=1。
- 相关 Vitest 11 个文件、165 个用例全部通过。首次 `pnpm test` 中 GitClient、Git diary transfer 和 ACP 取消测试合计 4 项失败；降低并发后，完整 `pnpm test --maxWorkers=2` 通过，5226 项通过、21 项跳过。
- 本轮涉及的代码、脚本和报告均通过 `pnpm exec prettier --check`。仓库级 `pnpm format:check` 仍列出 16 个本轮范围外的文件，与修复前格式检查的名单一致。
- 真实复测命令为 `node scripts/image-save-copy-real-smoke.mjs --export-dir docs/testing/image-save-copy-2026-12-08`。运行期间用户实例 PID 3305 的启动时间保持不变。

### 本轮改动文件

| 位置                       | 文件                                                                                                                                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main/browser/`        | `save-browser-image.ts`、`save-browser-image.test.ts`、`browser-session-downloads.ts`、`browser-session-downloads.test.ts`、`browser-download-store.ts`、`browser-download-store.test.ts`、`browser-manager.ts` |
| `src/main/playwright/`     | `playwright-bridge.ts`、`playwright-bridge.test.ts`、`playwright-actions.ts`                                                                                                                                    |
| `src/renderer/src/assets/` | `main.css`                                                                                                                                                                                                      |
| 验收                       | `scripts/image-save-copy-real-smoke.mjs`、本报告、`smoke-report.json` 和其中列出的 11 张截图                                                                                                                    |

<details>
<summary>agy 初验原文（修复前 FAIL，文中的截图文件名现指向最新复测）</summary>

> 日期：2026-12-08  
> 验收范围：`docs/design/agent-image-save-copy-2026-12-08/README.md` 第八节（验收 1–5）及任务清单全部 6 项  
> 验收环境：隔离 Electron 实例（`bash scripts/dev.sh` + 独立 `CCLINK_STUDIO_TEST_USER_DATA_PATH` + 随机渲染端口，未触碰运行中的 PID 3305），本地 HTTP 素材服务（PNG / WebP / 无扩展名图床 URL / HTML 伪图 / 伪造 `image/jpeg` MIME / 403 / 含 `<img>` 与下载链接的普通网页）+ 实网图片 URL（`https://www.baidu.com/img/flexible/logo/pc/result.png`）+ 真实本地 Agent（Codex）  
> 可复用脚本：[`scripts/image-save-copy-real-smoke.mjs`](../../../scripts/image-save-copy-real-smoke.mjs)  
> 原始结构化证据：[`smoke-report.json`](./smoke-report.json)

---

## 一、核心结论（`/grilling` 审查结论）

**验收结论：FAIL（未通过，不可宣称 Phase 1 用户闭环完成）。**

- **用户现在能做什么**：
  1. 真实本地 Agent（本机 Codex）回复 `![alt](url)` 后，会话中已渲染结构化 `MessageImageCard`（「未保存 · 在线链接 · 来源域名」+ 图标占位 + 不自动下载 + 无远程 `<img>` 裸连）。
  2. 在消息图片卡片右键可打开统一 `ContextMenuHost` 菜单（展示启用/禁用状态及原因），按 `Escape` 立即关闭；未保存卡片聚焦按 `⌘C` 可按设计降级复制图片地址。
  3. 选中 Agent 消息文字或普通网页文字按 `⌘C` 仅复制文字，不被图片快捷键劫持；在独立图片 Tab 中复制 PNG / WebP 位图可向 macOS 剪贴板写入 `«class PNGf»`（`copyOpenImage` 真实主进程调用亦返回 `true`）。
  4. HTML 伪图片、伪造 `image/jpeg` 响应头的 HTML、403 防盗链地址均被拒绝落盘，卡片保持未保存态，403 错误 Toast 附带「在浏览器打开」按钮，无残留文件。
- **用户现在还不能做什么（2 个 P0 阻断缺陷）**：
  1. **无法真正把任何图片保存到 `~/Downloads`（Bug #1，P0）**：无论是消息卡片点「保存图片」，还是浏览器走 `saveImage` 等价路径（含本地 PNG、重名 PNG、WebP、无扩展名图床 JPEG、百度实网图），在下载并校验魔数成功后，**全部在最终落盘阶段因 `fs.link()` 触发 macOS `EPERM` 失败**，报错「图片写入失败，请检查保存位置的权限与可用空间」。因此验收 1（落盘/重名 `-1`/WebP 保留原格式/Toast 复制路径）、已保存卡片态、已保存卡片 `⌘C`/`⌥⌘C`、移走文件后「重新保存」全部被阻断。
  2. **手动浏览器下载虽已只记账 1 条且显示在下载气泡中，但文件未真正落在 `~/Downloads` 而立即显示「文件已被移动或删除」（Bug #2，P0）**：Studio 启动时 `PlaywrightBridge` 调用 `chromium.connectOverCDP` 未传 `acceptDownloads: 'internal-browser-default'`，导致 Playwright 发送 CDP `Browser.setDownloadBehavior(allowAndName, downloadPath=/var/folders/.../playwright-artifacts-...)` 覆盖了 Electron `BrowserSessionDownloads` 的 `item.setSavePath(~/Downloads/...)`；下载完成后 `BrowserSessionDownloads` 仍用预期 `targetPath` 入账，实盘缺失并立即被标为 `fileMissing: true`。
- **额外发现的 UI 体验问题（Bug #3，P2）**：无操作按钮的错误 Toast（如写入失败、HTML 伪图失败）在底部 `StatusBar` 中被压缩截断至仅约 7 个汉字（如 `图片写入失败，...`、`链接返回的内容...`），用户不悬停无法读到完整失败原因。

---

## 二、逐条验收结果表（明确区分验证方式）

| 序号    | 验收项                                                                                                                                                          | 结论                                                          | 验证方式                                                               | 关键证据与说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 截图                                                                                                                                           |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **1.1** | 消息图片卡片未保存态、图标占位、不自动下载（含真实本地 Agent 产出）                                                                                             | **PASS**                                                      | 真实 UI 渲染验证（真实 Codex 回复 + `useAgentStore` 流式注入全量素材） | 真实 Codex 回复 `![真实Agent测试图](...)` 成功渲染 `MessageImageCard`；状态 `未保存 · 在线链接`，域名 `127.0.0.1`，占位 `🖼`，`imgCount === 0`，按钮 `保存图片 / 在浏览器打开 / 复制地址`；渲染后 `BrowserDownloadStore` 记录数为 `0`（无自动下载）。                                                                                                                                                                                                                                                                                                                                                                                                                                | [`01-cards-unsaved.png`](./01-cards-unsaved.png)                                                                                               |
| **1.2** | 卡片一键保存（PNG / 重名 `-1` / WebP 保留 `.webp` / 无扩展名图床命名 / 实网百度图）→ `~/Downloads` + 成功 Toast（含 Finder/复制路径）+ 卡片翻已保存 + `pbpaste` | **FAIL**                                                      | 真实 UI 点击验证                                                       | **命中 Bug #1（P0）**：全部 5 张有效图片（PNG 177B / 重名 PNG 177B / WebP 44B / 无扩展名 JPEG 247B / 百度实网 PNG 6617B）均在主进程完成拉取与魔数识别（`detectedMime` 正确），但全部在 `publishImage` 的 `link(staged, path)` 报 `EPERM`，返回 `errorCode: 'filesystem'`，文件未落盘，卡片未翻已保存，成功 Toast 与 `复制路径` 无法触发。                                                                                                                                                                                                                                                                                                                                            | [`02-card-save-png-result.png`](./02-card-save-png-result.png)                                                                                 |
| **2**   | 浏览器独立图片 Tab & 普通网页 `<img>` 原生右键菜单（菜单项校验 + 不重复出现「在新 Tab 打开图片」+ 保存/复制）                                                   | **FAIL / 部分未能自动验证**                                   | 真实 UI 右键触发 + 等价 IPC 调用（**非**原生菜单项 UI 点击）           | 1）真实右键独立 PNG 图片 Tab 与普通网页 `<img>` 均触发主进程 `nativeContextMenuOpened`（证明 `context-menu` → `openContextMenu` → `showBrowserContextMenu` 链路跑通）；<br>2）等价调用原生菜单「保存图片」同一主进程入口 `browser.saveImage({ sourceTabId, destination: 'downloads' })` 同样命中 **Bug #1**（`errorCode: 'filesystem'`）；<br>3）**未能自动验证项**：测试模式下 `browser-context-menu.ts:319-323` 会在 50ms 自动关闭原生菜单，且本机 `osascript` 访问 `System Events` 返回 `-1743` 未授权，故原生 NSMenu 文本项列表、不出现「在新 Tab 打开图片」、「图片另存为…」系统保存框均需**真人目视与点击确认**。                                                              | [`04-browser-direct-image-tab.png`](./04-browser-direct-image-tab.png)、[`05-browser-normal-page.png`](./05-browser-normal-page.png)           |
| **3.1** | 消息卡片「复制图片」按钮、聚焦 `⌘C` 位图（含 WebP）、`⌥⌘C` 路径、会话文本选区 `⌘C`                                                                              | **FAIL（部分子项通过，已保存子项被阻断）**                    | 真实 UI 键盘/点击验证                                                  | **通过的子项**：<br>- 未保存卡片聚焦按 `⌘C` → 降级复制图片地址（`pbpaste` 为精确 URL）；<br>- 会话正文拖选文本按 `⌘C` → `pbpaste` 为 `这里是一段可拖选的会话正文文本_AGENT_SELECT_TEST。`，剪贴板不含 `«class PNGf»`。<br>**被 Bug #1/#2 阻断的子项**：因无成功落盘的已保存卡片，已保存态「复制图片」按钮（PNG/WebP 转 PNG 位图）、已保存卡片聚焦 `⌘C` 位图、`⌥⌘C` 本地路径均无法进入已保存分支完成真实 UI 验收。                                                                                                                                                                                                                                                                    | [`07-card-saved-state.png`](./07-card-saved-state.png)                                                                                         |
| **3.2** | 独立图片 Tab（PNG/WebP）`⌘C` 位图、`⌥⌘C` 地址/路径、普通网页选区 `⌘C`                                                                                           | **FAIL / 部分未能自动验证**                                   | 真实 UI 键盘验证 + 等价主进程调用                                      | **通过的子项**：<br>- 独立 PNG Tab 与独立 WebP Tab 按 `Meta+c` 后 `osascript -e 'clipboard info'` 均含 `«class PNGf»`；<br>- 真实主进程 `browser.copyOpenImage`（调用 `copyDocumentImage` → `wc.copyImageAt`）返回 `true`；<br>- 普通网页选中 `#selectable-text` 按 `Meta+c` → `pbpaste` 为 `CCLink Studio 图片验收可选中文本 20261208`，剪贴板不含 `«class PNGf»`。<br>**未触发/需真人确认项**：经独立诊断脚本证实，Playwright CDP `keyboard.press`（包括 `Meta+f`）会绕过 Electron `WebContents` 的 `before-input-event`，因此 `onImageCopied` 事件、`已复制图片` Toast 以及独立图片 Tab 的 `⌥⌘C`（复制地址/路径）未通过 CDP 触发，需**真人在前台窗口按真实键盘验证**。            | [`04-browser-direct-image-tab.png`](./04-browser-direct-image-tab.png)、[`05-browser-normal-page.png`](./05-browser-normal-page.png)           |
| **4.1** | 降级：已保存文件移走后卡片显示「文件已移动或删除」并可「重新保存」                                                                                              | **FAIL（缺失态展示通过，重新保存失败）**                      | 真实 UI 验证                                                           | 当 `BrowserDownloadStore` 记录 `fileMissing: true` 时，卡片实时翻转为 `⚠ 文件已移动或删除` 且主按钮变为 `重新保存`（见截图 `07-card-saved-state.png`）；但点击「重新保存」因 **Bug #1** 失败，且由于无真实已保存文件，无法完成“落盘→手动移走→`focus` 刷新检测缺失→重新保存成功”的完整闭环。                                                                                                                                                                                                                                                                                                                                                                                          | [`07-card-saved-state.png`](./07-card-saved-state.png)                                                                                         |
| **4.2** | 降级：HTML 伪图片、伪造 MIME、403 地址保存失败、提示清楚、`~/Downloads` 无残留                                                                                  | **PASS**                                                      | 真实 UI 点击验证                                                       | - `/fake-image.jpg`（`text/html`）→ `errorCode: 'not_image'`，提示「链接返回的内容不是有效图片，可能是网页、登录页或已过期」；<br>- `/spoofed-mime.jpg`（伪造 `image/jpeg` 头 + HTML 正文）→ 魔数校验拦截，`errorCode: 'not_image'`；<br>- `/forbidden.jpg`（403）→ `errorCode: 'referer_or_auth_blocked'`，提示「该网站限制直接保存，请在浏览器打开图片后右键保存」并附「在浏览器打开」按钮；<br>- 三张卡片均维持 `online`（未保存）态，均无目标文件落盘（注：因当前终端 shell 对 `~/Downloads` 的 `readdir` 受 macOS TCC `EPERM` 限制，仅核实了候选文件名不存在及 `savedPath === null`；临时目录 `.cclink-image-*` 残留需在有 Downloads 列表权限的环境或修复 Bug #1 后二次确认）。 | [`10-degraded-html-fake-image.png`](./10-degraded-html-fake-image.png)、[`11-degraded-403-forbidden.png`](./11-degraded-403-forbidden.png)     |
| **5**   | Playwright 解耦：手动下载出现在 `BrowserDownloadStore` / 下载气泡，且不重复记账两条                                                                             | **FAIL（不重复记账通过，实盘落盘失败）**                      | 真实 UI 点击验证                                                       | **通过部分**：在未被 PlaywrightBridge claim 的普通网页 Tab 点击 `<a download>` 后，`BrowserDownloadStore` **恰好记账 1 条**（未重复记账两条），且下载气泡 `.browser-downloads-popover` 正常展示全部记录。<br>**失败部分（命中 Bug #2，P0）**：该记录虽标为 `status: 'completed'`（55/55 bytes），但实际文件被 Playwright CDP `Browser.setDownloadBehavior` 重定向到了 `/var/folders/.../playwright-artifacts-.../<guid>`，`/Users/apple/Downloads/cclink-smoke-manual-download.txt` 不存在，下载气泡立即显示「文件已被移动或删除」。                                                                                                                                                 | [`06-downloads-popover.png`](./06-downloads-popover.png)                                                                                       |
| **6**   | 消息图片卡片统一右键菜单打开与 `Escape` 关闭                                                                                                                    | **PASS（未保存态完全通过；已保存态启用项被 Bug #1/#2 阻断）** | 真实 UI 点击与键盘验证                                                 | 右键消息图片卡片弹出统一 `[role="menu"]`（包含 `保存图片`、`图片另存为…`、`在浏览器打开`、`复制图片`、`复制路径（请先保存图片，禁用）`、`复制图片地址`、`在 Finder 中显示（请先保存图片，禁用）`），按 `Escape` 菜单立即隐藏。已保存态菜单项启用及点击「复制路径」需在 Bug #1 修复后复测。                                                                                                                                                                                                                                                                                                                                                                                           | [`03-card-context-menu-unsaved.png`](./03-card-context-menu-unsaved.png)、[`08-card-context-menu-saved.png`](./08-card-context-menu-saved.png) |

---

## 三、发现的缺陷详情（供实现侧修复）

### Bug #1（P0 阻断）：`saveBrowserImage` 在 macOS `~/Downloads` 使用 `fs.link()` 触发 `EPERM`，导致全部一键保存失败

- **复现步骤**：
  1. 在 macOS 启动隔离 Electron Studio（`bash scripts/dev.sh`），在会话中显示任意有效图片 `MessageImageCard`（PNG / WebP / JPEG / 实网 URL）。
  2. 点击卡片「保存图片」（或经主进程调用 `browserDownload:saveImage` `destination: 'downloads'`）。
- **实际结果**：
  - 主进程日志 `[BrowserImage] save` 显示已完整拉取并识别 `detectedMime`（如 `image/png` `177B`、`image/webp` `44B`、`image/jpeg` `247B`、百度实网图 `6617B`），但最终全部返回 `errorCode: 'filesystem'`，前端弹出红色 Toast：「图片写入失败，请检查保存位置的权限与可用空间」，`~/Downloads` 中无文件落地。
- **证据与根因定位**：
  - 根因文件：[`src/main/browser/save-browser-image.ts`](../../../src/main/browser/save-browser-image.ts#L28-L46)（`publishImage`）。
  - 代码在 `~/Downloads/.cclink-image-XXXXXX/image` 暂存写入成功后，仅通过 `await link(staged, path)` 尝试独占发布，且 `catch` 只忽略 `EEXIST`。
  - 在 macOS TCC 保护的 `~/Downloads`（`drwx------+`）中实测探针证明：
    - `mkdtempSync` + `writeFileSync`：**成功**；
    - `linkSync(staged, target)`：**失败，抛出 `EPERM: operation not permitted, link ...`**；
    - `copyFileSync(staged, target, COPYFILE_EXCL)`：**成功**（且重名时正确抛出 `EEXIST`）；
    - `openSync(target, 'wx')` 与 `renameSync`：**成功**。
  - 同时，非 hardlink 文件系统（如外接 exFAT/FAT32/部分 SMB 卷）下 `link()` 也会抛出 `EPERM`/`ENOTSUP`/`EXDEV`。
- **修复建议方向**：在 `publishImage` 中，当 `link(staged, path)` 抛出 `EPERM` / `EXDEV` / `ENOTSUP` / `EACCES`（或直接使用 `copyFile(staged, path, constants.COPYFILE_EXCL)` + 失败清理）时降级为独占创建拷贝，同时继续把 `EEXIST` 作为重名递增信号。

---

### Bug #2（P0 阻断）：`PlaywrightBridge` 的 `connectOverCDP` 劫持 Chromium 下载目录，导致 `BrowserSessionDownloads` 手动下载立即变 `fileMissing: true` 且文件丢失

- **复现步骤**：
  1. 正常启动 CCLink Studio（主进程自动通过 `PlaywrightBridge` 执行 `chromium.connectOverCDP`）。
  2. 在内嵌浏览器打开含 `<a download="cclink-smoke-manual-download.txt">` 的页面并点击下载。
  3. 观察 `BrowserDownloadStore` 与浏览器工具栏下载气泡。
- **实际结果**：
  - `BrowserSessionDownloads` 确实只记账 1 条记录且回调 `done('completed')`，`savedPath` 记为 `/Users/apple/Downloads/cclink-smoke-manual-download.txt`。
  - 但实际文件被 Chromium 写到了 `/var/folders/.../playwright-artifacts-<rand>/<guid>`，`~/Downloads/cclink-smoke-manual-download.txt` 根本不存在；下载气泡立刻显示「文件已被移动或删除」（截图 [`06-downloads-popover.png`](./06-downloads-popover.png)），且 Playwright 断开后临时目录会被清理，用户下载文件永久丢失。
- **证据与根因定位**：
  - 根因文件 1：[`src/main/playwright/playwright-bridge.ts`](../../../src/main/playwright/playwright-bridge.ts#L252-L255) 调用 `chromium.connectOverCDP(...)` 时未阻止 Playwright 接管浏览器默认下载行为（`playwright-core` 在 `_connectOverCDPImpl` / `CRBrowserContext.initialize` 默认向 Chromium 发送 `Browser.setDownloadBehavior({ behavior: 'allowAndName', downloadPath: artifactsDir, eventsEnabled: true })`）。
  - 根因文件 2：[`src/main/browser/browser-session-downloads.ts`](../../../src/main/browser/browser-session-downloads.ts#L61-L70) 调用 `item.setSavePath(targetPath)` 后，在 `done` 事件中盲信 `targetPath` 并传给 `this.store.completeDownload(downloadId, targetPath)`，未核对 `item.getSavePath()` 或文件是否实际落地在目标路径。
  - 注：此前 `playwright-bridge.ts` 解耦前的兜底分支曾做过 `download.saveAs(targetPath)`，但本次解耦移除该路径后，CDP 层的 `Browser.setDownloadBehavior` 覆盖 Electron `item.setSavePath` 的冲突完全暴露。

---

### Bug #3（P2 / UI 体验）：底部 `StatusBar` 中错误 Toast 宽度被严重截断，无法直接读清失败原因

- **现象与证据**：
  - 见 [`02-card-save-png-result.png`](./02-card-save-png-result.png)（截断为 `❌ 图片写入失败，...`）、[`10-degraded-html-fake-image.png`](./10-degraded-html-fake-image.png)（截断为 `链接返回的内容...`）、[`11-degraded-403-forbidden.png`](./11-degraded-403-forbidden.png)（截断为 `该网站限制直接保...` + `[在浏览器打开]`）。
- **根因定位**：
  - [`src/renderer/src/assets/main.css`](../../../src/renderer/src/assets/main.css#L10936-L10942) 仅对 `.status-bar-center:has(> .toast-with-action)` 和双按钮 Toast 给了 `min-width`，无按钮的 `.toast-error` 仍受限于时钟槽位宽度（仅够显示约 7 个汉字）；带 1 个按钮的 403 Toast 在 `min(260px, 40cqi)` 下依然把核心引导语截断。

---

## 四、无法自动验证、需真人确认的清单

即使修复上述 Bug #1 与 Bug #2 后，以下项目仍无法仅靠当前无 System Events 权限的 CDP 自动化替代，必须由真人在真实前景窗口中执行确认：

1. **浏览器原生右键菜单项核对与真实点击**：
   - 独立图片 Tab 右键确认精确出现：`保存图片` / `图片另存为…` / `复制图片` / `复制图片地址` / `将图片挂到 Agent`，且**不出现**「在新 Tab 打开图片」；已保存同 URL 后再次右键确认出现 `在 Finder 中显示已保存图片` / `复制已保存路径`。
   - 普通网页中 `<img>` 右键确认出现「在新 Tab 打开图片」及保存/复制项。
   - 原因：隔离测试模式下 `browser-context-menu.ts:319-323` 会在 50ms 自动关闭原生菜单，且本机 `osascript` 访问 `System Events` 报 `-1743` 未授权。
2. **「图片另存为…」系统原生保存对话框**：点击后弹出 macOS 保存框、自定义目录与文件名、确认落盘与下载气泡记录。
3. **「在 Finder 中显示」真实定位**：点击保存成功 Toast 或已保存卡片的「在 Finder 中显示」，确认 macOS Finder 弹出并精准高亮目标文件。
4. **独立图片 Tab 前台真实键盘 `⌘C` 与 `⌥⌘C`**：在独立图片 Tab 前台聚焦状态下，真人按 `⌘C` 确认弹出 `已复制图片` Toast 且可粘贴到微信/备忘录（含 `.webp` 原图无黑图）；按 `⌥⌘C` 确认未保存时复制 URL、已保存时复制本地路径并弹出对应 Toast（因 CDP `keyboard.press` 绕过 Electron `before-input-event`）。
5. **macOS `~/Downloads` 目录内 `.cclink-image-*` 临时目录残留核查**：当前自动化终端对 `~/Downloads` `readdir` 返回 TCC `EPERM`，修复 Bug #1 后请在 Finder / 具授权终端按 `ls -la ~/Downloads/.cclink-image-*` 确认零残留。

---

## 五、测试清理核验记录

- **隔离进程清理**：本次验收通过 `bash scripts/dev.sh` 启动的独立 Electron 子进程组已通过 `SIGTERM`/`SIGKILL` 全部回收；经 `ps` 确认用户原有 Studio 实例（PID `3305`）完好运行、未受任何影响。
- **`~/Downloads` 清理**：
  - 因 Bug #1 与 Bug #2，本轮验收脚本在 `~/Downloads` 实际落盘的测试文件数为 `0`；
  - 额外运行的只读/权限探针所创建的临时探测文件（`cclink-link-probe-*`、`cclink-copyexcl-probe-*`、`cclink-openwx-probe-*`、`cclink-exists-probe-*`）均已在各自 `finally` 块中按精确路径立即删除；
  - 最终逐一核查全部候选测试文件名，`REMAINING_TEST_DOWNLOADS: []`。
- **临时目录清理**：`/var/folders/.../studio-image-save-copy-*`、`/var/folders/.../studio-diag-*`、`~/.cclink-studio-image-save-copy-smoke-*`、`~/.cclink-diag-*` 均已回收（`NO_TEMP_DIRS`）。
- **代码边界核查**：未修改 `src/` 下任何产品代码，未 commit、未切换分支、未 push。

---

## 六、修复后复测命令

修复 Bug #1 与 Bug #2 后，直接重跑本脚本即可完成全量自动回归：

```bash
node scripts/image-save-copy-real-smoke.mjs --export-dir docs/testing/image-save-copy-2026-12-08
```

</details>


---

## agy 独立复验（2026-12-08 21:55）

> 复验角色：独立验收者（不采信前序报告，零改动 `src/`，不覆盖上方 Codex 记录）。  
> 独立复验产物目录：[`agy-reverify/`](./agy-reverify/)（含独立复跑的 [`smoke-report.json`](./agy-reverify/smoke-report.json)、11 张复跑截图，以及 `noDefaults: true` 真实 Agent 回归记录 [`agent-nodefaults-regression.json`](./agy-reverify/agent-nodefaults-regression.json) 与 2 张回归截图）。

### 一、先给结论（`/grilling` 审查）

- **自动化可覆盖部分全部通过（Phase 1 验收 8 项 PASS + 1 项 PARTIAL，叠加 `noDefaults: true` 真实 Agent 浏览器与下载回归 PASS）**；上轮报出的 **Bug #1、Bug #2、Bug #3 均已在真实 Electron 中独立复验确认修复**。
- **尚未构成“全量产品完成声明”的唯一缺口**：原生 macOS 浏览器右键 NSMenu（菜单项显隐、点击「图片另存为…」系统保存框）以及「在 Finder 中显示」高亮定位、跨应用粘贴视觉效果仍需**真人前台点击确认**（见下方第四节）。
- **残余边界提醒**：
  1. `noDefaults: true` 关闭了 Playwright 默认的 `Emulation.setFocusEmulationEnabled(true)`。本次回归在隔离实例默认窗口态下实测 `focus`/`input`/`:focus`/`hasFocus` 与 9 个真实 Agent 浏览器工具全部通过；若未来有网页脚本在 **Studio 退居 macOS 后台** 时强依赖 `document.hasFocus() === true`，存在轻微行为差异风险（常规 DOM `fill`/`click`/`extract`/`screenshot`/下载不受影响）。
  2. 错误 Toast 已完整可读（Bug #3 修复确认），但双按钮**成功** Toast 在长文件名下仍会轻微省略文件名尾部（如 `已保存：cclink-smoke-blue-panel....`，见 [`agy-reverify/02-card-save-png-result.png`](./agy-reverify/02-card-save-png-result.png)，悬停有完整 `title`，非阻断项）。

### 二、对 Codex 修改 `scripts/image-save-copy-real-smoke.mjs` 的代码审计

逐行核对 [`scripts/image-save-copy-real-smoke.mjs`](../../../scripts/image-save-copy-real-smoke.mjs) 及 `src/` 改动：

- **未放松任何断言、未使用 mock 冒充真实路径**。
- **实际收紧了断言**：
  - 1.1 新增强制要求 `realAgentResult.succeeded && realAgentResult.renderedCard`；
  - 1.2 将「点击成功 Toast 复制路径」移至 PNG 保存后立即执行，并新增 PNG / WebP / JPEG 魔数与「在 Finder 中显示」按钮校验；
  - 3.2 新增要求 `toastDirectPngCmdC === '已复制图片'` 及保存后 `⌥⌘C` 匹配本地路径；
  - 4.2 新增 `toast-message` 几何布局可见性与零截断校验（`scrollWidth <= clientWidth && scrollHeight <= clientHeight`）；
  - 5 新增读取落盘文件内容逐字节比对。
- **关于新增的 `pressBrowserCopy`（主进程 `wc.sendInputEvent`）**：
  - 仅在本次拉起的隔离 `dev.sh` 进程启用随机回环 `V8_INSPECTOR_PORT=0`，执行前校验 `app.getPath('userData') === userData`，向真实目标 `WebContents` 发送 `wc.sendInputEvent({ keyCode: 'C', modifiers })`（与 `browser-manager.ts:421` `dispatchFindShortcutForSmoke` 同路径），完整触发 Electron `before-input-event` → `copyDocumentImage` → `imageCopied` IPC → Toast。
  - 本次独立复跑确认 `report.browserInputFallback` 为 `undefined`（未回退到 CDP），且 `copiedEvents` 实际触发顺序为 `image → url → image → path`。

### 三、独立复跑逐项结果表（全部基于本次新跑证据）

| 序号 | 验收项 | 结论 | 验证方式 | 本次独立复跑证据 | 截图 |
| --- | --- | --- | --- | --- | --- |
| **1.1** | 消息图片卡片未保存态、图标占位、不自动下载（真实本地 Agent 产出） | **PASS** | 真实 UI 渲染验证 | 真实本地 Codex 回复 `![真实Agent测试图](...)` 渲染成功；未保存态 `未保存 · 在线链接`、`127.0.0.1`、`🖼`、`imgCount=0`、点击前下载记录 `0`。 | [`agy-reverify/01-cards-unsaved.png`](./agy-reverify/01-cards-unsaved.png) |
| **1.2** | 卡片一键保存（PNG / 重名 `-1` / WebP 保留 `.webp` / 无后缀图床 / 实网百度图）+ Toast 双按钮 + 复制路径 | **PASS** | 真实 UI 点击验证 | 5 张图全部真实落盘 `~/Downloads`：`cclink-smoke-blue-panel.png`（177B PNG）、`cclink-smoke-blue-panel-1.png`（177B PNG）、`cclink-smoke-webp-banner.webp`（44B `RIFF...WEBP`）、`银翼杀手雨中独白.jpg`（247B JPEG）、`result.png`（6617B 百度实网 PNG）；成功 Toast 含「在 Finder 中显示」「复制路径」，点击「复制路径」后 `pbpaste` 精确等于 `/Users/apple/Downloads/cclink-smoke-blue-panel.png`。 | [`agy-reverify/02-card-save-png-result.png`](./agy-reverify/02-card-save-png-result.png) |
| **2** | 浏览器独立图片 Tab & 普通网页 `<img>` 右键 | **PARTIAL** | 真实 UI 右键触发 + 等价保存 IPC（非原生 NSMenu 点击） | 独立 PNG Tab 与普通网页 `<img>` 真实右键均触发 `nativeContextMenuOpened`；共用主进程 `browser.saveImage` 成功落盘 `cclink-smoke-direct-tab.png`（177B）；原生 NSMenu 视觉项与「图片另存为…」对话框受限于 50ms 测试关闭与 `System Events -1743`，待真人确认。 | [`agy-reverify/04-browser-direct-image-tab.png`](./agy-reverify/04-browser-direct-image-tab.png)、[`agy-reverify/05-browser-normal-page.png`](./agy-reverify/05-browser-normal-page.png) |
| **3.1** | 已保存卡片「复制图片」、聚焦 `⌘C` 位图（PNG/WebP）、`⌥⌘C` 路径、未保存卡片 `⌘C` 与会话文本选区 `⌘C` | **PASS** | 真实 UI 点击/键盘验证 | `savedViaWillDownloadFallback: false`；PNG/WebP 按钮及聚焦 `⌘C` 剪贴板均含 `«class PNGf»`（WebP 弹出 `已复制图片（按 ⌥⌘C 复制路径）`）；`⌥⌘C` 得精确路径；未保存卡片 `⌘C` 得源 URL；会话文本选区 `⌘C` 仅复制文本且不含 `«class PNGf»`。 | [`agy-reverify/07-card-saved-state.png`](./agy-reverify/07-card-saved-state.png) |
| **3.2** | 独立图片 Tab（PNG/WebP）`⌘C`（含 Toast）/ `⌥⌘C` 与普通网页文本选区 `⌘C` | **PASS** | 真实 Electron `sendInputEvent` 键盘验证 | PNG/WebP Tab `⌘C` 剪贴板均含 `«class PNGf»` 且弹出 `已复制图片` Toast；未保存 `⌥⌘C` 复制源 URL，已保存 `⌥⌘C` 复制 `/Users/apple/Downloads/cclink-smoke-direct-tab.png`；事件序 `image / url / image / path`；普通网页选中文字 `⌘C` 仅复制原文。 | [`agy-reverify/04-browser-direct-image-tab.png`](./agy-reverify/04-browser-direct-image-tab.png)、[`agy-reverify/05-browser-normal-page.png`](./agy-reverify/05-browser-normal-page.png) |
| **4.1** | 降级：已保存文件移走 →「文件已移动或删除」→「重新保存」 | **PASS** | 真实 UI 点击验证 | 移走 `cclink-smoke-blue-panel.png` 并触发 `focus` 后，卡片翻为 `⚠ 文件已移动或删除` + `重新保存`；点击「重新保存」后重新落盘并翻回 `已保存`（弹成功 Toast）。 | [`agy-reverify/09-degraded-file-missing.png`](./agy-reverify/09-degraded-file-missing.png) |
| **4.2** | 降级：HTML 伪图、伪造 MIME、403 拒绝落盘与错误 Toast 完整显示 | **PASS** | 真实 UI 点击验证 | `/fake-image.jpg`、`/spoofed-mime.jpg` 均报 `not_image`，`/forbidden.jpg` 报 `referer_or_auth_blocked` +「在浏览器打开」按钮；3 条错误 Toast `visible=true`（文本宽 324/324/288px 均无截断，截图目视确认完整可读）；三张卡片保持 `online`，无目标文件落地。 | [`agy-reverify/10-degraded-html-fake-image.png`](./agy-reverify/10-degraded-html-fake-image.png)、[`agy-reverify/11-degraded-403-forbidden.png`](./agy-reverify/11-degraded-403-forbidden.png) |
| **5** | Playwright 解耦：手动下载落盘 `~/Downloads` 且只记一条 | **PASS** | 真实 UI 点击验证 | 点击 `<a download>` 后真实写入 `/Users/apple/Downloads/cclink-smoke-manual-download.txt`，读出正文逐字节匹配（55B），`BrowserDownloadStore` 恰好 **1 条**记录（`status: completed`, `fileMissing: false`），下载气泡 7 条记录全部显示「已完成」。 | [`agy-reverify/06-downloads-popover.png`](./agy-reverify/06-downloads-popover.png) |
| **6** | 消息图片卡片统一右键菜单（未保存/已保存、Escape 关闭、执行动作） | **PASS** | 真实 UI 点击/键盘验证 | 未保存态「复制路径」「在 Finder 中显示」禁用并显示原因；已保存态 7 项全部启用；两态均由 `Escape` 立即关闭；已保存态点击「复制路径」后 `pbpaste` 得精确路径。 | [`agy-reverify/03-card-context-menu-unsaved.png`](./agy-reverify/03-card-context-menu-unsaved.png)、[`agy-reverify/08-card-context-menu-saved.png`](./agy-reverify/08-card-context-menu-saved.png) |
| **R1** | `noDefaults: true` 重点回归：真实 Agent 浏览器自动化 + Agent 下载工具（wait/info/save） | **PASS** | 真实本地 Agent（Codex）端到端 MCP 调用验证 | 隔离实例下由真实 Codex 连续完成 9 个 MCP 工具：`browser_navigate` → `browser_fill` → `browser_click` → `browser_extract` → `browser_screenshot` → `browser_click` → `browser_wait_for_download` → `browser_download_info` → `browser_save_download`（全部 `completed`，零错误）。页面结果 `ACCEPTED:NODEFAULTS_OK_2026\|focusEvents=1\|inputEvents=1\|hasFocus=true`（`matchesFocusPseudoOnFocus: [true]`）；下载文件真实保存至工作区 `saved-by-agent.txt` 且正文逐字节匹配，账本仅 1 条（`trigger: agent`, `retention: kept`, `fileMissing: false`），未污染 `~/Downloads`。 | [`agy-reverify/12-agent-regression-studio.png`](./agy-reverify/12-agent-regression-studio.png)、[`agy-reverify/13-agent-regression-webpage.png`](./agy-reverify/13-agent-regression-webpage.png) |

### 四、仍需真人前台确认的清单

1. **浏览器原生右键 NSMenu 视觉与点击核验**：独立图片 Tab 右键确认精确出现 `保存图片 / 图片另存为… / 复制图片 / 复制图片地址 / 将图片挂到 Agent` 且**不出现**「在新 Tab 打开图片」，保存后再次右键确认新增 `在 Finder 中显示已保存图片 / 复制已保存路径`；普通网页 `<img>` 右键确认出现「在新 Tab 打开图片」及保存/复制项。
2. **「图片另存为…」原生 macOS 保存对话框**：选择自定义目录/文件名落盘，确认文件与下载气泡同步。
3. **「在 Finder 中显示」真实定位**：点击 Toast 与已保存卡片按钮，确认 macOS Finder 弹出并高亮准确文件。
4. **跨应用粘贴真实视觉复核**：从已保存 WebP 卡片与独立 WebP 图片 Tab 按真实物理键盘 `⌘C` 后，粘贴到微信/飞书/备忘录确认显示清晰位图（无黑图/空贴）。
5. **隐藏暂存目录核查**：在具备 `~/Downloads` 列表权限的终端或 Finder 中确认无 `.cclink-image-*` 残留（本终端 shell 对 `~/Downloads` `readdir` 仍受 macOS TCC `EPERM` 限制）。

### 五、本次独立复验清理核验

- **用户实例 PID `3305`**：经 `ps` 确认完好存活、未受影响；未执行 `scripts/restart.sh`，未修改 `src/`，未 commit / 切分支 / push。
- **`~/Downloads` 精确删除（共 7 个本轮测试文件）**：
  - `/Users/apple/Downloads/cclink-smoke-blue-panel.png`
  - `/Users/apple/Downloads/cclink-smoke-blue-panel-1.png`
  - `/Users/apple/Downloads/cclink-smoke-direct-tab.png`
  - `/Users/apple/Downloads/cclink-smoke-manual-download.txt`
  - `/Users/apple/Downloads/cclink-smoke-webp-banner.webp`
  - `/Users/apple/Downloads/result.png`
  - `/Users/apple/Downloads/银翼杀手雨中独白.jpg`
  - 复核结果：`REMAINING_TEST_DOWNLOADS: []`。
- **临时目录与子进程**：两次隔离运行产生的 `/var/folders/.../studio-image-save-copy-*`、`/var/folders/.../studio-nodefaults-reg-*`、`~/.cclink-studio-image-save-copy-smoke-*`、`~/.cclink-studio-nodefaults-reg-*` 及子进程组已全部回收（`NO_TEMP_DIRS`）。
