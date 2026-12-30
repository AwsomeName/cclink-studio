# Codex 任务单 · Stage 1a 原生浮层探针

> 可整份发给 Codex。前提：方案文档已提交到本地 `main`，用户已同意开工。

## 目标

在真实 Electron 窗口证明：一个独立的小 `WebContentsView` 能稳定浮在网页上，可拖动，不影响网页的点击、滚动、焦点和缩放。

这是工程探针，不是用户功能。完成后在功能分支提交并**停下等审查**，不做 1b。审查者负责合回 `main`，Codex 不操作 `main`。

## 基线

- 评审基线：本地 `main` 的 `bb38d69dd`。文档提交后 `main` 会前移，以动工时的本地 `main` 为准，并在汇报中写明完整 SHA。
- 不得使用备份分支，不得使用 `pnpm deliver -- --isolate`，不得 `fetch`、`pull` 或 `push`。
- 委派时已建好独立分支和 worktree 的，直接使用，不再新建。否则从本地 `main` 建：

```bash
git worktree add -b codex/voice-bar-1a ../studio-voice-bar-1a main
cd ../studio-voice-bar-1a
git rev-parse HEAD
git diff --name-only bb38d69dd HEAD -- src/main/browser src/main/isolated-view src/main/workbench src/main/runtime
pnpm install --offline --frozen-lockfile
```

最后一条 `git diff` 有输出时，先阅读变化并重新核对挂载点。离线安装失败时停下说明，不改锁文件。

动工前先跑一次下面的“现有测试”，记录基线结果。基线已经失败就先汇报。

## 必读

1. `AGENTS.md`，尤其是“内嵌浏览器 30% 缩放事故记忆”。
2. 本目录 `README.md` 第 4.1、4.2 节。
3. 本目录 `kickoff-review.md` 第 2、6、7 节。
4. `docs/testing/browser-fit-width-30-percent.md` 全文。
5. `docs/architecture.md` 的“架构宪法”。

## 范围

| 操作 | 文件                                                                      | 内容                                                                        |
| ---- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 新增 | `src/main/workbench/native-overlay.ts` 及测试                             | `mountPageView(win, view)` 与 `setOverlay(win, view或null)`，按窗口记录浮层 |
| 修改 | `src/main/browser/browser-manager.ts`                                     | 激活、迁移、迁移回滚、恢复四处前台挂载改用 `mountPageView`                  |
| 修改 | `src/main/browser/document-views.ts`                                      | 前台挂载改用 `mountPageView`                                                |
| 修改 | `src/main/isolated-view/isolated-view-host.ts`                            | 同上。个人应用和自定义能力都继承它，不必分别修改                            |
| 新增 | `src/main/voice-bar/voice-bar-view.ts` 及测试                             | 小视图的创建、位置、拖动、焦点归还和销毁                                    |
| 新增 | `src/main/voice-bar/voice-bar-probe.ts`、`src/preload/voice-bar-probe.ts` | 仅供探针使用的内联页面与最小接口，1b 删除，不得影响默认启动                 |
| 修改 | `src/main/runtime/` 中一处装配、`electron.vite.config.ts` 的 preload 入口 | 接入探针开关                                                                |
| 新增 | `scripts/voice-bar-overlay-smoke.mjs`                                     | 隔离数据目录中的真实 Electron 检查                                          |

### 实现要求

- 探针只在 `!app.isPackaged` 且 `CCLINK_STUDIO_VOICE_BAR_PROBE=1` 时启动。默认启动不创建视图。
- 前台页面挂载后，把当前窗口的浮层重新 `addChildView` 到最上层。没有浮层时，行为与原来完全一致。
- `browser-manager.ts` 中三处带 `0` 的 `addChildView(…, 0)` 和裁剪容器内部挂载属于后台路径，**保持原样**。
- 加源码测试：`src/main` 中不得新增绕过 `mountPageView` 的前台 `contentView.addChildView`。后台路径和浮层自身单独列出。
- 浮条默认 480×44，圆角 8px，透明底，位于窗口内容区底部居中，底距 48px。内容只有握把、“语音探针”和一个计数按钮。不显示 L0–L3 等内部编号。
- 视图开启 `sandbox` 和 `contextIsolation`，关闭 `nodeIntegration`。使用独立内存分区，拒绝权限请求、跳转和新窗口。探针 IPC 必须校验发送者就是该视图。
- 拖动时，主进程用 `screen.getCursorScreenPoint()` 计算位移。达到 10px 才算拖动，位置限制在内容区内。松手、失焦、视图崩溃或窗口关闭都要结束拖动。
- 点按后，把焦点还给点按前的 `webContents`。目标已销毁或窗口已不在前台时不抢焦点。
- 关闭和崩溃后，清理监听器、计时器、子视图和 `webContents`。

## 禁止

- 不改网页的 bounds、缩放、可见性、适宽算法或 `browser-visual-page-scale`。
- 不隐藏网页、不裁剪网页、不用截图代替网页，不改用透明子窗口。
- 不加顶栏或底栏入口、设置、快捷键、麦克风、朗读和联网，不处理截图排除。
- 不改命令总表、ADR、依赖和锁文件，不放宽现有测试或门禁。
- 不触碰其他 worktree 和主工作区的改动。
- 不运行完整 `pnpm verify`、`verify:mac` 或 CI，不操作 `main` 的工作树。

## 自动检查

现有测试，动工前后各跑一次：

```bash
pnpm exec vitest run src/main/browser src/main/isolated-view src/main/custom-capability src/main/personal-app src/main/workbench src/main/runtime
```

完工检查：

```bash
pnpm exec vitest run src/main/workbench/native-overlay.test.ts src/main/voice-bar
pnpm typecheck
pnpm lint
pnpm format:check
pnpm verify:package-boundary
node scripts/voice-bar-overlay-smoke.mjs
pnpm smoke:browser-host-slot
git diff --check
```

`voice-bar-overlay-smoke.mjs` 使用本机测试页，核对：

1. 新建 Tab、切换 Tab、预览文档、跨窗口迁移和恢复后，浮层仍是最后一个子视图。
2. 浮层出现、移动和关闭前后，网页的 View bounds 不变，`getZoomFactor()` 与 `visualViewport.scale` 均为 1。
3. 测试页正文同宽但外溢到 2110px 时，自动适宽不会应用约 30%。覆盖新 Tab、页内导航、面板变宽、手动 30% 后恢复 100%，以及重启恢复。
4. 不带探针开关启动时，没有浮层视图。
5. 关闭后没有残留的 `webContents`。

**自动检查不能证明原生点击。** Playwright 和 CDP 会把输入直接发给指定页面，绕过系统的视图命中。点击、滚动和拖动必须由真人用鼠标或触控板确认。

## 真人验收（G1）

> 状态：**未签收**。用户已决定延后，与 1b 合并验收。

由用户操作。Codex 提供启动命令和测试页，不代替签收。

1. 用探针开关启动，打开一个长网页。浮条浮在网页上，网页没有变矮、变灰或变成静态图。
2. 点击浮条旁边和正下方区域外的链接，都能打开。在浮条外滚动网页，正常。
3. 圆角外没有白块或黑块。深色和浅色页面各看一次。
4. 按住握把快速拖一圈，指针离开浮条也不断开。拖到边缘不会出界，松手后停止。
5. 在网页输入框打字，点浮条的计数按钮，再继续打字。文字仍进入原输入框。在右侧对话框重复一次。
6. 切换网页 Tab、打开 Markdown 预览、把网页 Tab 移到独立窗口再移回。主窗口的浮条始终在最上层。
7. 缩放窗口，进入和退出全屏，换到另一块显示器。浮条仍可见、可拖。
8. 按缩放回归文档的步骤，在有浮条时重跑。网页没有变成约 30%。

圆角四个角落的小块透明区域可能拦截点击，记录实际情况，由用户判断是否可接受。

## 止损

- 总探针时间满 60 分钟仍未得到结论，或同一问题连续失败两次，就停止。
- 任一缩放、焦点或网页交互回归无法在上述范围内解决，就停止。
- 停止后保留分支、日志和最小复现，说明是层叠、命中、拖动、焦点还是缩放问题，再由用户决定是否评估透明子窗口。

## 交付

- 只在自己的功能分支提交。审查者核对并用 `pnpm deliver` 合回 `main`，随后回收 worktree，用户在 `main` 上实测。
- 汇报四项：基线与提交 SHA；改动文件；每条命令的结果；等待用户完成的 8 步。
- 第一句写明：“浮层探针已就绪，等待真人实测。语音功能尚不可用。”
- G1 通过后，1b 从最新 `main` 开始，并删除探针文件和开关。
