# Codex 任务单 · Stage 1b 控制栏外壳与三态入口

> 前提：Stage 1a 代码已在 `main`。**1a 尚未经用户实机签收**，用户决定延后，与 1b 合并验收。任何文档和汇报都不得写成已签收。

## 目标

用户在正式界面打开一个可见、可拖、可归位、可静音、可关闭的语音控制栏。顶栏、底栏、设置页、快捷键、右键菜单和控制栏共用同一个三态。

本批**没有**识别、播报、会话下发和实时对话。界面不得暗示这些已经可用。

## 基线

- 使用委派时建好的 worktree 和分支，先记录 `git rev-parse HEAD`。不再新建 worktree。
- `pnpm install --offline --frozen-lockfile`，不改锁文件和依赖。
- 动工前先跑一次“必跑检查”里的现有测试，记录基线。
- 不得 `fetch`、`pull`、`push`，不查询 CI，不运行 `pnpm deliver`、完整 `pnpm verify` 和 `verify:mac`。`main` 由审查者合回。

## 必读

1. `AGENTS.md`，`docs/architecture.md` 的“架构宪法”。
2. 本目录 `README.md` 第 3、4.1、4.2、8 节。第 8 节类型是全期设计，本批只实现用到的字段。
3. 本目录 `kickoff-review.md` 第 5–7 节，`implementation.md` 的 Stage 1，`prototype.html`。
4. `docs/features/context-action-system.md`、`docs/architecture/ipc-contract-convergence.md`、`docs/testing/browser-fit-width-30-percent.md`。

## 用户行为

| 操作                 | 结果                                                                 |
| -------------------- | -------------------------------------------------------------------- |
| 点顶栏或底栏「语音」 | 在关闭与上次的打开状态之间切换。不离开当前的设置、记忆或微信页       |
| `⌘⌥V`                | 同上。只在 macOS 预置，Studio 在前台时有效                           |
| `⌘⌥⇧V`               | 打开控制栏。本批不开麦，显示“语音识别尚未开放”                       |
| 右键顶栏「语音」     | 静音或恢复自动播报、打开控制栏、归位居中、关闭语音                   |
| 设置 → 语音          | 关闭／静音待命／自动播报三选一，尺寸 44／52                          |
| 控制栏的静音键       | 在静音待命与自动播报之间切换                                         |
| 控制栏的关闭键       | 关闭语音                                                             |
| 按住握把移动 ≥10px   | 自由拖动。不进顶栏，四周留 8px，松手保存                             |
| 双击握把             | 归位居中。单击握把和麦克风本批只显示“语音识别尚未开放”，不请求麦克风 |
| 重启、换账号         | 恢复三态和该账号的坐标                                               |

文案规则：

- 不显示 L0–L3、“1 档”、“2 档”等内部编号，不用 Emoji。
- 状态只写“语音”“静音待命”，说明写“待命”。“自动播报”只作为设置和菜单中的状态名；在设置说明中写明“播报尚未开放，将在后续版本提供”。
- 不显示不可用的「实时对话」、延迟指标、供应商和设备锁定。

## 状态与架构

- 三态的唯一所有者是现有 `SettingsService` 的 `voiceBarMode: 'off' | 'quiet' | 'announce'`，默认 `off`。`voiceBarLastOnMode` 默认 `announce`，在同一次写入中更新。各入口都调用同一个命令，不在组件、`VoiceBarService` 或 localStorage 另存。
- `voiceBarSize: 'compact' | 'relaxed'`，默认 `compact`。
- 新增 `VoiceBarService`（主进程），拥有位置、暂时隐藏和界面提示。它只投影设置，不另存三态。登记到 `bootstrap-runtime.ts`，`start` 与 `stop` 对称。初始化失败只让语音不可用。
- 坐标存 `{userData}/voice-bar-state.json`，权限 0600，原子写入，按账号分区。分区键由主进程计算：未登录为 `local`，已登录为 `u-` 加用户 ID 的 sha256 前 16 位。页面不能传入。文件损坏时使用默认位置并保留原文件备份，不影响启动。本批只写 `schemaVersion` 和 `position`，读取时保留不认识的字段。
- 坐标按窗口内容区比例保存。窗口变小时只钳位显示，不覆盖保存值。
- 控制栏改用正式页面 `src/renderer/voice-bar.html` 和独立 preload，只有取快照、发命令、订阅三个接口。原 `index.html` 的开发与打包加载不变，打包后控制栏也必须能加载。
- 跨进程接口用 `defineIpcCall` 加 Zod，主进程校验发送者。布局上报只接受主工作台。
- 沿用 1a 的 `native-overlay.ts`、隔离与焦点逻辑。用正式视图替换探针，**删除**探针页面、探针 preload、环境变量和 smoke 中的探针开关。

## 位置与层叠

- 默认位置：取中间实际可见区域水平居中，底距 16px。居中 Agent 时放在输入框实际上沿之上 12px，不写死 126px。覆盖工作台、居中 Agent、设置、记忆和微信页。
- 侧栏、右侧面板、窗口、界面缩放变化后重新计算。复用 `createBoundsStabilizer`，不轮询。
- 宽度不超过 `min(640, 中间区域宽 − 24)`。不足 360px 时只保留握把、麦克风、状态和关闭。
- 矩形换算乘主页面 `getZoomFactor()`，控制栏使用同一缩放。
- 顶栏高度取实际值，拖动和归位都不得盖住顶栏。
- DOM 菜单、弹窗或浮层与控制栏**矩形相交时**临时隐藏，不相交时不隐藏，关闭后恢复。从 `native-slot.ts` 抽出共用的相交判断，原调用方行为不变。隐藏不等于关闭，不改三态。
- 控制栏自身不登记为 floating surface，否则会触发网页隐藏。
- 「截取当前标签」不含控制栏。给窗口合成函数加排除参数，其他截图和窗口录屏保持原样。
- 不改网页的 bounds、缩放、可见性和适宽算法。
- 独立窗口不显示控制栏。

## 入口与门禁

- 顶栏入口放在 `ProjectBotTopbarEntry` 与 `.app-topbar-agent-actions` 之间，加入顶栏捕获处理的排除列表。窄窗口沿用现有规则隐藏文字。
- 底栏入口放在 `TtsStatusPlayer` 旁。名称、提示要与现有的听写状态区分。
- 右键与键盘菜单都接入统一上下文菜单，不另建菜单。同步更新 `docs/ops/context-action-inventory.md`。新增右键事件来源时，可在 `scripts/verify-context-action-boundary.mjs` 登记该文件，不得放宽规则。
- 命令登记在 `command-store`：`voiceBar.toggle`、`voiceBar.talk`、`voiceBar.setMode`、`voiceBar.resetPosition`，写明 `risk`。
- 图标进现有 `Icons.tsx`，用 `currentColor`。颜色用现有主题变量，深浅主题都要清楚。
- 按钮有 `aria-label`，三态用 `aria-pressed` 或 `aria-checked` 表达。`Esc` 不关闭控制栏，只把焦点还给原页面。

## 禁止

- 不改识别、朗读、会话、审批、CodexHost 和 CCLink 的代码。不请求麦克风，不联网。
- 不加实时对话、凭证、同意、别名和下发闸门的占位代码。
- 不修改 `package-boundary.test.mjs`、浏览器适宽算法和其他门禁规则。
- 不用隐藏网页、裁剪网页或截图代替网页。
- 不改命令总表和 ADR，不处理其他任务的失败。

## 测试

- `native-overlay`：1a 的置顶和源码门禁继续通过。
- `voice-bar-service`：9px 不算拖动，10px 算；双击归位；窗口缩小只钳位；顶栏避让；缩放 0.8／1／1.25；失焦、崩溃、关窗时结束拖动；崩溃重建一次，再失败就停止且不影响工作台。
- 状态文件：权限 0600、损坏恢复、未知字段保留、换账号换位置、不回退读取其他分区。
- 三态：六个入口改后读到同一个值。关闭再打开恢复上次状态。写入失败时界面回到真实状态。重启恢复。
- 设置：缺少新键的旧声明式文件能加载，未知值被拒绝。设置搜索能找到。
- 布局：侧栏与面板开关、居中 Agent、设置／记忆／微信页、窄区域、相交与不相交。
- 顶栏：在设置、记忆、微信页点「语音」不离开当前页。菜单支持键盘。
- 更新 `scripts/voice-bar-overlay-smoke.mjs`：从正式设置打开控制栏，核对层叠、网页 bounds 与缩放、拖动保存与归位、重启恢复、相交隐藏、截图排除，以及关闭后没有残留 `webContents`。保留 `--manual`，供用户合并验收 1a 与 1b。脚本不得含调试端口字样。

## 必跑检查

```bash
pnpm exec vitest run --maxWorkers=4 src/main/browser src/main/isolated-view src/main/custom-capability src/main/personal-app src/main/workbench src/main/runtime src/main/voice-bar src/main/settings src/main/ipc/ipc-contract.test.ts
pnpm exec vitest run --maxWorkers=4 src/renderer/src/features/voice-bar src/renderer/src/features/voice-input src/renderer/src/features/context-actions src/renderer/src/components/status-bar src/renderer/src/components/settings src/shared
pnpm typecheck
pnpm lint
pnpm format:check
pnpm verify:package-boundary
pnpm verify:credential-boundary
pnpm verify:context-actions
pnpm build
node scripts/voice-bar-overlay-smoke.mjs
git diff --check
```

高负载下的超时须单独重跑证实，不得修改超时。`smoke:browser-host-slot` 在 `main` 上原本就失败，不处理。`verify:oss-boundary` 只需证明没有新增失败。

## 止损与交付

- 同一阻塞连续失败两次，或 60 分钟没有进展，就停止并汇报最小复现。
- 出现网页缩放、点击、滚动或焦点回归就停止，不靠调延时或阈值掩盖。
- 只在当前分支提交，工作区保持干净。不进入 1c。
- 汇报第一句说明用户现在能做什么、还不能做什么。然后列出提交 SHA、改动文件、每条命令的真实结果、与任务单的差异、未验证项。
- 真实鼠标点击、拖动和焦点不得声称已验证。
