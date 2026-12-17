# 底栏 Git 弹窗同步逻辑评估与优化方案

> 日期：2026-12-07\
> 范围：产品逻辑评估、交互与状态矩阵、架构边界、验收方案（本次**不修改 `src/` 代码**，仅产出设计与效果图）\
> 效果图：[mockup.html](./mockup.html)（本地单文件深色预览）\
> 相关事实源：[git-sync-settings.md](../../features/git-sync-settings.md)、[git-source-control.md](../../features/git-source-control.md)、[project-sync-product-design.md](../../features/project-sync-product-design.md)、[ADR 0026](../../decisions/0026-project-sync.md)

---

## 1. 结论（先说判断）

当前底栏 Git 弹窗（`GitStatusBarItem.tsx`）仍停留在 G1–G3 阶段的“纯本机静态快照”，而项目设置 › Git 同步（切片 1–3）已经交付了安全的只读 `fetch`、差异核对、受保护的 `fastForwardIfClean` 快进拉取、提交前大改动提醒和本机最近 10 条同步记录。**两处能力已经具备同一主进程底座，但在底栏入口完全脱节。**

**推荐方案（最小纵向闭环）：**

1. **诚实表达远端新鲜度，并把「检查远端」放进弹窗上游行**：废弃含糊的「本机已知同步」；区分「已检查远端 · 时间」与「尚未检查远端（基于本机缓存）」，重启后从本机 `git-sync-history` 回填最近一次成功 `fetch`/`pull` 时间，不新增持久化字段或第二状态所有者。弹窗头部 `↻` 明确只刷新本机状态（不联网），上游行提供显式「检查远端」按钮（调用现有 `checkRemoteUpdates(path, 'manual')`）。
2. **打通仅落后时的安全快进拉取，并把「分叉」从「仅落后」拆出来**：工作区干净且 `behind > 0, ahead === 0` 时，主按钮由禁用文案「不会自动 Pull，请先在 Terminal 中同步历史」升级为可点击的「核对差异并拉取…」，复用现有差异核对 + `fastForwardIfClean` 流程；分叉（`ahead > 0 && behind > 0`）单独识别并明确说明无法快进或推送，不与仅落后混淆。
3. **移除已退场的「Git 备份入口」引导，补齐大改动与同步设置的轻量联动**：无上游时不再提及旧「Git 备份」；工作区删除行数/文件数超过 `prefs.commitWarning` 提醒线时（如截图中的 `349 文件 · +37287 -6678*`），在弹窗内给出非阻断的琥珀色预警（沿用本机偏好，不把底栏染黄）；底部增加「同步设置与记录…」次要入口直达 `项目设置 › Git 同步`。
4. **守住 ADR 0026 与 `NO_SYSTEM_KEYCHAIN` 边界**：已开启「项目同步」的项目继续在底栏显示 `ProjectSyncStatus`（不混用手动 Git 提交/推送弹窗），仅补齐加载瞬间的防闪态边界；所有远端检查仍不自动拉取/提交/推送/rebase，离线或认证失败时保留本机快照且不阻断本地提交与工作台。

### `/grilling` 拷问（必须先摆上台面的风险与边界）

- **最容易翻车的隐藏坑（实测代码确认）——SSH 上游点击「检查远端」会直接失败**：
  阅读 `src/main/git/git-transfer.ts`（L66–71）与 `src/main/git/git-workspace-service.ts`（L338–354）发现：`transfer({ action: 'fetch' })` 使用隔离配置 `transferRunner`（`isolatedConfig: true`），只对 `github.com` HTTPS 注入已保存的 GitHub Token；**一旦仓库上游是 SSH（如 `git@github.com:org/air-app.git`），未传 `sshKeyPath` 会直接抛出 `SSH 拉取需要明确指定本机私钥；不会调用钥匙串或默认代理`**。同时，`reportTransferFailure`（L1215–1218）对 `AUTHENTICATION_FAILED` 返回的文案仍写着「请在下方填写本次认证」——这是日记同步表单遗留文案，在底栏弹窗和项目设置里根本没有「下方」输入框。如果不提前在设计里消化这两点，大量使用 SSH 的代码仓库（包括截图中的 `air-app` 极可能是 SSH）点「检查远端」会立刻得到困惑的报错。
- **不要把「本机 `git fetch`（用户在 Terminal 跑的）」伪装成 Studio 已核验**：
  如果用户只在 Terminal 手动执行了 `git fetch`，Studio 的 `git-sync-history` 里没有记录，弹窗只能诚实显示「基于本机缓存（未通过 Studio 检查）」；宁可少报新鲜度，绝不能猜测远端仍然一致。
- **不要把弹窗变成第二个 Diff/拉取窗口**：
  弹窗宽度只有 `330px`，且 `git-source-control.md` 已定性“小浮层只看事实和入口”。快进拉取必须经过人工核对文件列表与差异，绝不能在弹窗里做“一键无确认 Pull”。
- **不要用自动检查把底栏变成后台噪声源**：
  `git-sync-settings.md` 已确认「已有 Git 仓库自动检查远端更新默认关闭」。本次优化不得改默认值，也不得在打开弹窗或窗口聚焦时暗中 `git fetch`。
- **工程进度 ≠ 产品完成**：
  本次交付只包含产品逻辑文档与静态 HTML 效果图，**没有任何代码改动或真实 Electron 验收**；后续实现后必须用真实 Git 仓库 + 本地裸仓库 + 失败/SSH 场景跑通真人验收才算交付。

---

## 2. 现状问题评估（按严重度排序）

全部基于当前仓库源码核验，验证并补充了用户初步观察的 4 个问题：

| 严重度 | 问题 | 源码证据 | 对用户的真实影响 |
| ------ | ---- | -------- | ---------------- |
| **P0** | **「本机已知同步」无时间基准，且弹窗内无法检查远端；头部 `↻` 容易误认为联网同步** | `git-status-view-model.ts:18` 固定输出 `${upstream} · 本机已知同步`；`GitStatusBarItem.tsx:114-123` 的 `↻` 仅调用 `useGitStore.refresh()`（纯本机 `git status`）；弹窗未接入 `useGitRemoteState` | 用户看到“同步”以为远端没新提交，实际上可能是三天前 `fetch` 的旧缓存；点了右上角 `↻` 仍然不会联网，却误以为已经检查过远端。 |
| **P0** | **仅落后上游时两处流程割裂，且把「分叉」和「仅落后」混成同一条禁用提示** | `GitStatusBarItem.tsx:200-207` 对所有 `behind > 0`（含 `ahead > 0 && behind > 0`）统一禁用并提示「上游有新提交 / 不会自动 Pull，请先在 Terminal 中同步历史」；而 `GitSyncSections.tsx:151-237` 已有 `checkRemoteUpdates` + 差异审阅 + `pullReviewed`（`fastForwardIfClean`） | ① 干净仓库仅落后时，明明 Studio 里已有安全快进拉取，底栏却把人赶去 Terminal；② 真正分叉时，用户只看到“上游有新提交”，不知道本地也有未推送提交且历史已分叉。 |
| **P1** | **SSH 上游或未配置认证时，复用 `transfer('fetch')` 的错误语义与底栏场景不匹配** | `git-transfer.ts:66-71` 拒绝无 `sshKeyPath` 的 SSH fetch；`git-workspace-service.ts:1215-1218` 报错文案残留「请在下方填写本次认证」 | 开发者用 SSH 克隆的仓库点击检查远端会立刻报错；HTTPS 缺 Token 时文案指向不存在的“下方表单”，导致死胡同。 |
| **P1** | **有未提交变更且同时落后上游时，弹窗隐藏了落后风险** | `GitStatusBarItem.tsx:178-188` 当 `changeCount > 0` 时直接返回 `提交…`，仅在 `上游` 行末尾显示极小的 `↓N`，未解释为何不能“提交并推送”或快进拉取 | 用户点进提交窗才发现「提交并推送」被禁用，不知道应先本地提交再同步历史。 |
| **P1** | **`checkedAt` 只驻留 renderer 内存，重启后检查时间归零；且 `useGitFetchSchedule` 未判是否有上游** | `git-remote-updates.ts:24, 145-155`：`checkedAt` 仅存 Zustand 内存，未从 `listSyncEvents` 回填；自动检查未检查 `snapshot.upstream`，且切换间隔下拉框会误触发一次 `workspace-enter` | 重启 Studio 后刚检查过的仓库又变回“未检查”；无上游仓库开启自动检查后会定时报错刷屏同步记录。 |
| **P2** | **未设置上游时仍引导去已规划退场的「Git 备份入口」** | `GitStatusBarItem.tsx:197`：`请先使用 Terminal 或 Git 备份入口关联远程仓库`；`git-sync-settings.md` 决策 #5 已确认旧手动备份退场 | 引导指向正在退场的旧概念，且对 `unborn`（刚 `git init` 无提交）仓库提示不够准确。 |
| **P2** | **超大未提交改动（如截图 `349 文件 · -6678 行`）在底栏弹窗零预警** | `GitCommitView.tsx:52, 180-198` 已按 `prefs.commitWarning`（默认删除 ≥500 行或 ≥20 文件）拦截提交，但 `GitStatusBarItem.tsx` 未消费该偏好 | 用户面对 349 个变更、删 6678 行时，在弹窗看不到任何提醒，直到点进提交表单才发现触发大改动校验。 |
| **P2** | **底栏 Trigger 不显示 `↑/↓`，且项目同步加载前存在短暂渲染 `GitStatusBarItem` 的竞态** | `GitStatusBarItem.tsx:96-105` 不渲染 `ahead`/`behind`；`StatusBar.tsx:193-203` 在 `projectSync.loaded === false` 且 `snapshot` 未读回前会先落入 `else` 分支渲染 `GitStatusBarItem` | ① 即使开启了自动检查并发现远端有更新，不点开弹窗也看不出来；② 开启了项目同步的仓库切换瞬间可能闪一下 `main ● 0`。 |

---

## 3. 推荐方案设计

### 3.1 信息架构（保持轻量，不把弹窗变重）

#### A. 底栏 Trigger（最小增量，平时零噪声）

- **手动 Git 仓库**：保留现有 `⑂ main  ● 349  +37287 -6678*`。
  - 当 `conflictedCount > 0`：追加琥珀/红色小标记 `⚠ 冲突`。
  - 否则仅当 `ahead > 0` 或 `behind > 0` 时，在分支与变更之间或末尾追加紧凑指示：`↑2`、`↓3` 或 `↑2 ↓3`（`0/0` 时**不显示任何箭头**，保持界面克制）。
  - 检查远端进行中（`remote.checking`）：在 Trigger 末尾或图标处显示轻微旋转态，不改变按钮宽度造成底栏抖动。
  - **大改动不染黄底栏**：开发期积累大量未提交改动属常态，避免长期告警疲劳；大改动提醒只放进弹窗内部。
- **已开启「项目同步」的项目**：继续严格按 ADR 0026 渲染 `ProjectSyncStatus`（`↻ 已同步 · 14:20` / `↻ 有待同步的改动` / `⚠ 同步暂停 · 查看原因`），**不渲染 `GitStatusBarItem`**。在 `projectSync.loaded === false` 期间（已知该项目路径在本地存在时）等待 `loadProjectSync` 完成再决定渲染哪一个，消除切换闪态。

#### B. 弹窗结构（沿用 330px 卡片，4 层清晰分工）

```text
┌────────────────────────────────────────────────────────┐
│ Git  [手动 Git]                             [↻] (刷新本机)│  ← ① 头部：明确模式 + 仅刷本机
├────────────────────────────────────────────────────────┤
│ 变更                             349 · +37287 -6678* › │  ← ② 变更入口（点击开变更/Diff）
│ ⚠ 删除 6,678 行，超过提醒线（500 行），提交前需核对      │     (仅超 prefs.commitWarning 时出现)
├────────────────────────────────────────────────────────┤
│ 仓库                                           air-app │  ← ③ 仓库事实
│ 分支                                              main │
│ 上游                      origin/main · 与远端一致  [查] │     上游状态 + 显式「检查远端」
│                           检查于 14:20 · 自动检查已关闭  │     副行：诚实的新鲜度与偏好摘要
├────────────────────────────────────────────────────────┤
│ (如有阻塞/分叉/失败，此处显示结构化提示条与脱敏错误)       │  ← ④ 状态提示（按需出现）
│ [                    主操作按钮                       ] │     唯一主动作
│ 同步设置与记录…                          复制同步诊断    │     次要链接行（固定轻量）
└────────────────────────────────────────────────────────┘
```

关键设计点：

1. **彻底区分“刷新本机”与“检查远端”**：
   - 头部 `↻` 按钮：tooltip 写明「刷新本机 Git 状态（不联网）」，调用 `useGitStore.refresh()`。
   - `上游` 行右侧迷你按钮「检查远端」（或图标+短字 `检查`，宽度紧凑、禁用态清楚）：显式联网执行只读 `git fetch`，调用现有 `checkRemoteUpdates(workspacePath, 'manual')`。无上游或 `detached` 或 `unborn` 时隐藏或禁用并说明原因。
2. **「本机已知同步」拆成两句大白话**：
   - 有 Studio 检查记录（本次会话 `remote.checkedAt` 或本机 `git-sync-history` 最近一条同分支成功 `fetch`/`pull`）：显示 **`与远端一致`**，副行写 **`检查于 刚刚 / 5 分钟前 / 14:20`**（超过 24 小时显示日期+时间）。
   - 从未通过 Studio 检查（或记录已不在最近 10 条中）：显示 **`本机缓存一致`**，副行写 **`尚未检查远端 · 点击右侧检查`**（绝不冒充已联网核对）。
   - 若本机开启了自动检查（`prefs.fetchInterval !== 'off'`），副行末尾简短标明 `· 每 15 分钟自动检查` / `· 每小时自动检查` / `· 进入时检查`，让用户一眼知道为何刚刚检查过。
3. **仅落后时打通安全快进流**：
   - 工作区干净且 `behind > 0, ahead === 0`：主按钮为 **`核对差异并拉取…`**（蓝色主按钮）。点击关闭弹窗，跳转到「项目设置 › Git 同步 › 远端更新」并自动展开核对区；若当前会话尚未有对应的 `remote.check`（例如落后状态来自重启前或外部 fetch），先自动执行一次只读 `fetch` 填充最新差异列表再展示「确认快进拉取」按钮（仍然必须由人审阅后点击确认）。
   - 有未提交变更且 `behind > 0, ahead === 0`：主按钮仍是 **`提交…`**（允许先保存本地工作），但弹窗内增加明确说明条：「远端有 N 个新提交；快进拉取前需先提交或处理本地变更」，并提供次要链接 **`查看远端差异…`**（只读预览，不会修改工作区）。
4. **大改动提醒复用本机偏好**：
   - 直接复用 `bigChangeWarning` 的同一规则源 `commitWarningLimits(prefs.commitWarning)`（默认删除 ≥ 500 行或 ≥ 20 个文件）。
   - 弹窗内不阻断点击 `提交…`（真正勾选「我已核对」仍在 `GitCommitView`），只做前置可见提醒，并附注 `*` 表示含未跟踪或二进制文件、行数统计不完整。

---

## 4. 完整状态矩阵

> 约定：除「8. 已开启项目同步」外，其余 9 类均针对**本身是 Git 仓库（手动 Git）**的本地工作空间。所有状态下底部固定提供次要入口 `同步设置与记录…`（跳转 `项目设置 › Git 同步`）与 `复制同步诊断`（复用 `collectGitSyncDiagnostic`）。

| # | 状态（触发条件） | 底栏 Trigger | 上游行文案（主行 + 副行） | 提示 / 告警条 | 主按钮（及点击行为） | 次要入口 |
| - | ---------------- | ------------ | ------------------------ | ------------- | -------------------- | -------- |
| **1a** | **无上游 · 工作区干净**<br>`!upstream && !detached && !unborn && changeCount === 0` | `⑂ main  ● 0` | 主：`未设置上游`<br>副：`本地提交可用；推送和检查远端需先关联上游` | 无（或提示：`在 Terminal 执行 git push -u origin main 关联上游`） | **禁用**：`未设置上游`（tooltip：不再提「Git 备份」，改为引导在 Terminal 关联上游） | 同步设置与记录…（若为旧手动备份建仓，该页会显示「改为自动同步」）· 复制同步诊断 |
| **1b** | **无上游 · 有未提交变更（含 `unborn` 首次提交）**<br>`!upstream && !detached && changeCount > 0` | `⑂ main  ● 5  +120 -10` | 主：`未设置上游`<br>副：`unborn` 时写 `尚无首次提交`；否则写 `提交后可在 Terminal 推送并关联上游` | 若超 `commitWarning` 线：显示琥珀色大改动预警 | **可点**：`提交…` → 打开 `GitOperationDialog('commit')`（仅提交可用，推送禁用） | 变更行 → Diff · 同步设置与记录… · 复制同步诊断 |
| **2a** | **已同步 · 有检查时间**<br>`upstream && ahead === 0 && behind === 0 && lastCheckedAt` | `⑂ main  ● 0`（或带变更数） | 主：`origin/main · 与远端一致`<br>副：`检查于 刚刚 / 14:20`（+ 自动检查频率） | 若有变更且超 `commitWarning` 线：琥珀色大改动预警（如截图 `air-app` 场景） | `changeCount > 0`：**可点** `提交…`<br>`changeCount === 0`：**禁用** `已是最新，无需提交或推送` | 上游行 `检查远端` · 同步设置与记录… · 复制同步诊断 |
| **2b** | **已同步 · 无 Studio 检查记录**<br>`upstream && ahead === 0 && behind === 0 && !lastCheckedAt` | `⑂ main  ● 0`（或带变更数） | 主：`origin/main · 本机缓存一致`<br>副：`尚未检查远端 · 结论基于本机跟踪分支` | 同上（大改动时显示预警） | `changeCount > 0`：**可点** `提交…`<br>`changeCount === 0`：**可点（次级强调）** `检查远端更新`（或禁用主按钮 + 高亮上游行 `检查远端`，见下方注释） | 上游行 `检查远端` · 同步设置与记录… · 复制同步诊断 |
| **3a** | **仅领先 · 工作区干净**<br>`upstream && ahead > 0 && behind === 0 && changeCount === 0` | `⑂ main  ↑2  ● 0` | 主：`origin/main · 领先 2 个提交（↑2）`<br>副：`检查于 14:20` 或 `基于本机缓存` | 无 | **可点**：`推送 2 个提交…` → 打开 `GitOperationDialog('commit')`（聚焦推送区） | 上游行 `检查远端`（推送前可选先确认远端有无新提交）· 同步设置与记录… |
| **3b** | **仅领先 · 有未提交变更**<br>`upstream && ahead > 0 && behind === 0 && changeCount > 0` | `⑂ main  ↑2  ● 12  +88 -14` | 主：`origin/main · 领先 2 个提交（↑2）`<br>副：`检查于 14:20` 或 `基于本机缓存` | 若超 `commitWarning`：琥珀色大改动预警 | **可点**：`提交或推送…` → 打开 `GitOperationDialog('commit')` | 变更行 → Diff · 上游行 `检查远端` · 同步设置与记录… |
| **4a** | **仅落后 · 工作区干净**<br>`upstream && ahead === 0 && behind > 0 && changeCount === 0` | `⑂ main  ↓3  ● 0` | 主：`origin/main · 落后 3 个提交（↓3）`<br>副：`检查于 14:20 · 可核对差异后快进拉取` | 若 `check.diffTruncated`：提示「差异超过 128 KB 预览上限，请在 Terminal 完整审阅后拉取」 | **可点**：`核对差异并拉取…` → 跳至远端更新核对区（先看文件与差异，再点「确认快进拉取」）；若 `diffTruncated` 则禁用并提示去 Terminal | 上游行 `重新检查` · 同步设置与记录… · 复制同步诊断 |
| **4b** | **仅落后 · 有未提交变更**<br>`upstream && ahead === 0 && behind > 0 && changeCount > 0` | `⑂ main  ↓3  ● 8  +42 -5` | 主：`origin/main · 落后 3 个提交（↓3）`<br>副：`检查于 14:20` | **信息/警告条**：「远端有 3 个新提交；请先提交或处理本地变更后再快进拉取，Studio 不会覆盖本地文件。」（若同时超 `commitWarning` 合并提示删除量） | **可点**：`提交…` → 打开 `GitOperationDialog('commit')`（仅本地提交可用，推送禁用） | `查看远端差异…`（只读预览）· 上游行 `检查远端` · 同步设置与记录… |
| **5a** | **分叉 · 工作区干净**<br>`upstream && ahead > 0 && behind > 0 && changeCount === 0` | `⑂ main  ↑2 ↓3  ● 0` | 主：`origin/main · 已分叉（↑2 ↓3）`<br>副：`检查于 14:20` 或 `基于本机缓存` | **琥珀色警告条**：「本地领先 2 个提交、远端领先 3 个提交，无法直接快进拉取或推送。请在 Terminal 合并或变基后再同步。」 | **禁用**：`历史已分叉，请在 Terminal 处理` | 上游行 `检查远端` · `查看远端差异…`（只读）· 同步设置与记录… · 复制同步诊断 |
| **5b** | **分叉 · 有未提交变更**<br>`upstream && ahead > 0 && behind > 0 && changeCount > 0` | `⑂ main  ↑2 ↓3  ● 6  +30 -4` | 主：`origin/main · 已分叉（↑2 ↓3）`<br>副：`检查于 14:20` 或 `基于本机缓存` | **琥珀色警告条**：「分支已分叉（↑2 ↓3），暂不能直接推送或快进拉取；可先提交本地变更，再在 Terminal 处理分支历史。」 | **可点**：`提交…` → 打开 `GitOperationDialog('commit')`（仅本地提交可用） | 变更行 → Diff · 上游行 `检查远端` · 同步设置与记录… |
| **6** | **有冲突**<br>`conflictedCount > 0` | `⑂ main  ⚠ 冲突 2  ● 5` | 主：保持显示真实上游与 `↑/↓`（不抹除）<br>副：`存在未解决的合并冲突` | **红色错误条**：「存在 2 个冲突文件，请先在 Terminal 解决冲突后再提交、推送或拉取。」 | **禁用**：`存在 2 个冲突，无法提交` | 点击 `变更` 行可查看冲突文件清单（只读分组）· 同步设置与记录… · 复制同步诊断 |
| **7** | **detached HEAD**<br>`detached === true` | `⑂ detached@a1b2c3d  ● 0` | 主：`无上游（游离 HEAD）`<br>副：`当前不在任何分支上，不支持快捷同步` | **琥珀色提示条**：「当前处于 detached HEAD，请先在 Terminal 切回分支（如 `git switch main`）后再提交或同步。」 | **禁用**：`detached HEAD，请使用 Terminal` | 变更行（仍可只读看 Diff）· 同步设置与记录… · 复制同步诊断 |
| **8** | **已开启「项目同步」**<br>非代码项目且 `project-sync` 有 `remoteUrl`（ADR 0026） | **`↻ 已同步 · 14:20`** / `↻ 有待同步的改动` / `⚠ 同步暂停 · 查看原因`<br>（**不显示 `GitStatusBarItem`**） | 不进入手动 Git 弹窗；由 `ProjectSyncStatus` 独立承载，仓库显示 `github.com/owner/repo（私有）` | 暂停原因（冲突 / 大量删除 / 变公开 / 离线 / 认证失效）在 `ProjectSyncStatus` 直接标红并引导查看 | 点击底栏同步项直达 `项目设置 › Git 同步`（那里提供「立即同步」、冲突处理、同步记录） | 见决策点 3：保持直跳不加弹窗（推荐），并修复加载瞬间闪出 `GitStatusBarItem` 的竞态 |
| **9** | **检查失败或离线**<br>最近一次手动 `fetch` 失败（断网 / 超时 / GitHub 认证失效 / SSH 缺私钥 / `ALREADY_RUNNING`） | 保持上一次本机快照（如 `⑂ main  ● 3`），**不清空或变白** | 主：**保留上一次本机已知关系**（如 `origin/main · 本机缓存一致`）<br>副：`上次检查失败 · 14:22` | **红色错误条（脱敏、按原因分流）**：<br>• 离线/超时：`无法连接远端，本机提交与查看变更不受影响。`<br>• GitHub 未配置/Token 失效：`GitHub 认证失败，请检查账号和 Token。` + 链接 `去设置 GitHub`<br>• SSH 上游：`SSH 上游暂不支持一键检查（不调用系统钥匙串），请在 Terminal 执行 git fetch。`<br>• 并发占用：`此仓库已有 Git 操作正在执行，请稍后重试。` | **仍按本机快照决定**（有变更仍可点 `提交…`，绝不因离线锁死本地提交！） | 上游行 `重试检查` · 同步设置与记录… · 复制同步诊断 |
| **10** | **检查中 / 操作进行中**<br>`remote.checking` / `remote.pulling` / `operation === 'commit' \| 'push'` | Trigger 图标微动画，文案不变 | 检查中：副行显示 `正在向 origin/main 检查更新…`；拉取中：`正在快进拉取…` | 无错误条；保留上次快照数据不闪白 | 写操作期间**禁用**：`正在提交…` / `正在推送…` / `正在拉取…`；仅 `checking`（只读 fetch）期间禁用「检查远端」按钮及推送/拉取入口，避免并发撞主进程 `activeOperations` 锁 | 同步设置与记录…（只读） |

> 注（状态 2b）：工作区干净且尚未检查远端时，主按钮直接显示为可点击的次级主按钮 **`检查远端更新`**，比放一个灰色的「没有待提交或推送内容」更能回答用户“到底同步没同步”的疑问；点击后就地转为状态 10 → 状态 2a 或 4a。

---

## 5. 架构边界与工程约束（对齐架构宪法）

### 5.1 状态所有者（唯一事实源，不新增第二所有者）

| 状态 | 唯一所有者 | 持久化与边界 |
| ---- | ---------- | ------------ |
| 本机仓库事实（分支、HEAD、upstream、ahead/behind、变更、增删行数、revision） | 本机 Git，经主进程 `GitWorkspaceService.getSnapshot` 有界读取 | 不持久化；renderer `useGitStore` 仅作可丢弃内存投影 |
| 远端检查与安全快进执行（`fetch` / `pull` / `fastForwardIfClean`）与并发互斥锁 `activeOperations` | 主进程 `GitWorkspaceService.transfer` | 复用现有 `action: 'fetch'` 与 `action: 'pull'`，**不新增 Git 写路径** |
| 同步偏好（`fetchInterval`、`commitWarning` 等） | 主进程 `GitWorkspaceService.getSyncPrefs / setSyncPrefs` | 本机工作台状态 section `git-sync-prefs`（不进 Git、不跨电脑），zod 校验 |
| 最近同步记录与重启后的“上次检查时间” | 主进程 `GitWorkspaceService.syncEvents`（`GitSyncEventLog`） | 进程内 50 条环形缓冲 + 每项目本机 section `git-sync-history` 最近 10 条 |
| 本次会话远端检查结果（`check` diff 预览、`checking`、`pulling`、`error`） | renderer `git-remote-updates.ts`（`useGitRemoteState`） | 仅内存投影；弹窗与项目设置页共用同一 store，不复制第二份 fetch 状态 |
| 弹窗开关与临时焦点 | `GitStatusBarItem` 本地组件 state | 关闭即丢弃 |
| 项目同步绑定与状态 | 主进程 `WorkspaceStateService` section `project-sync` + `GitWorkspaceService` | 与手动 Git 严格互斥（ADR 0026） |

**“上次检查时间”回填机制（不改 schema、不新增持久化）**：\
当 `useGitRemoteState(path).checkedAt` 为空（例如刚重启 Studio 或刚切换工作空间）时，调用已有的 `window.cclinkStudio.git.listSyncEvents(path)`，取最新一条满足 `mode === 'git-managed' && (action === 'fetch' || action === 'pull') && outcome === 'succeeded' && (!event.branch || event.branch === snapshot.branch)` 的 `event.at` 作为 `lastCheckedAt` 展示。一旦有新一次手动或自动 `fetch` 成功，`checkedAt` 立即更新。

### 5.2 触发时机与节流规则

| 事件 | 触发动作 | 是否联网 | 备注 |
| ---- | -------- | -------- | ---- |
| 切换工作空间 / 窗口 `focus` / 打开底栏弹窗 / 点弹窗头部 `↻` | `useGitStore.refresh()`（`getSnapshot`） | **否** | 保持与现有 `git-source-control.md` §5.3 一致，绝不在打开弹窗时暗中联网 |
| 用户点击「检查远端」或状态 2b 主按钮「检查远端更新」 | `checkRemoteUpdates(path, 'manual')` | **是（只读 fetch）** | 显示加载态、错误回显在弹窗内并记入 `git-sync-history` |
| 自动检查远端（`prefs.fetchInterval`） | `useGitFetchSchedule` → `checkRemoteUpdates(path, trigger)` | **仅当用户显式开启** | **默认关闭（`off`）**；仅在 `document.visibilityState === 'visible'`、当前为手动 Git 仓库、**且 `Boolean(snapshot.upstream)` 且 `!snapshot.detached`** 时才运行；失败安静不弹窗，只记入 `git-sync-history`。同时修复当前 `useGitFetchSchedule` 在用户修改偏好下拉项时把设置变更误当成 `workspace-enter` 立刻触发的问题（参照 `useProjectSyncSchedule` 的 `enteredPath` 守卫）。 |
| 提交 / 推送 / 拉取成功后 | 主进程返回最新 `snapshot` 或刷新 `useGitStore.refresh()` | 随操作本身 | 推送成功后不自动伪造 `checkedAt`（仅 `fetch`/`pull` 更新远端检查时间），但 `ahead` 按真实快照归零 |

### 5.3 失败降级（本地优先、免登录可用）

- **离线 / DNS / 超时**：`fetch` 失败后保留上一次 `snapshot`（绝不清空变更数、分支或本地历史），弹窗内显示脱敏错误与「重试检查」，用户仍可正常查看变更 Diff、执行本地 `commit` 及使用全部本地工作台能力。
- **未登录 CCLink 账号 / CCLink 云服务不可达**：完全无关，本机 Git 与 GitHub HTTPS 均免 CCLink 登录可用。
- **GitHub Token 未配置或过期**：`fetch` 返回 `AUTHENTICATION_FAILED` 时，弹窗提供直达 `设置 › API Key 与连接 › GitHub` 的跳转按钮，**禁止再出现日记表单遗留的「请在下方填写本次认证」**；遵守 `NO_SYSTEM_KEYCHAIN`，不读取系统钥匙串。
- **SSH 上游（`git@...` / `ssh://...`）**：沿用 `transferRepository` 现行 `NO_SYSTEM_KEYCHAIN` 隔离策略（不调用默认 SSH Agent / 钥匙串），如实说明「SSH 上游暂不支持在弹窗内一键检查，请在 Terminal 执行 `git fetch`」，避免无意义重试（详见决策点 2）。
- **差异超限（>128 KB） / 并发互斥（`ALREADY_RUNNING`） / 仓库不可用 / Git 缺失**：全部结构化提示，无未捕获异常、不卡死按钮状态。

### 5.4 人工确认点

- **无需二次确认**：刷新本机状态、只读 `fetch` 检查远端、打开变更/Diff 窗口、跳转「同步设置与记录」、复制脱敏同步诊断。
- **必须由人审阅确认**：
  1. **提交**：进入 `GitOperationDialog('commit')` 确认文件范围与提交信息；超过 `prefs.commitWarning` 阈值时必须勾选「我已核对这次大改动」。
  2. **推送**：显式点击「推送」或「提交并推送」（拒绝强推、拒绝 behind > 0 推送）。
  3. **快进拉取**：先展示远端变更文件清单与差异文本，满足「工作区干净 + 未分叉 + 差异完整可预览 + head/target 未漂移」四条件后，由人点击「确认快进拉取」。
  4. **分叉 / 冲突 / detached / 无上游关联 / SSH 拉取**：一律暂停在明确指引，交由用户在 Terminal 处理。

### 5.5 诊断与同步记录接入

- 弹窗发起的所有 `fetch` 均携带 `trigger: 'manual'`，经由 `GitWorkspaceService.transfer` 自动写入 `GitSyncEventLog`（本机最近 10 条持久化 + 进程内 50 条环形缓冲 + 框架日志「Git 与项目同步」节），**不新增日志通道**。
- 弹窗底部固定提供两个次要入口：
  - `同步设置与记录…` → `openProjectSyncSettings(workspacePath)`（直达项目设置页，用户可直接看最近 10 条记录、开关自动检查、调整大改动提醒阈值、核对并拉取）。
  - `复制同步诊断` → 复用 `GitSyncSections.tsx` 已有的 `collectGitSyncDiagnostic(workspacePath)` + `sanitizeDiagnosticText` 复制脱敏诊断，不含 Token、URL 凭证或文件正文。

---

## 6. 明确“不做”清单

1. **不做**打开弹窗或切换窗口时自动联网 `git fetch`（自动检查保持默认关闭）。
2. **不做**在 330px 弹窗内一键静默 Pull（任何拉取必须经过差异核对 + `fastForwardIfClean`）。
3. **不做**自动提交、自动推送、自动合并（merge）、自动变基（rebase）、强推（`--force`）或丢弃本地修改（`reset --hard` / `checkout --`）。
4. **不做**分支切换器、分支创建/删除、提交历史图、PR/Issue 面板或冲突编辑器。
5. **不做**把「已有 Git 仓库」接入自动双向项目同步（维持 ADR 0026 边界）。
6. **不做**新增第二份同步状态存储、第二套偏好配置或绕过 `GitWorkspaceService.transfer` 的新 Git 写路径。
7. **不做**调用系统钥匙串（`safeStorage` / `keytar` / macOS Keychain）或隐式读取用户默认 SSH Agent 来绕过 `NO_SYSTEM_KEYCHAIN`。
8. **不做**在状态栏或弹窗里保留/新增旧「手动 Git 备份」互链。

---

## 7. 需用户拍板的 3 个决策点

### 决策 1：点击弹窗的「核对差异并拉取…」后，核对界面落在哪里？

| 选项 | 方案说明 | 优点 | 代价 |
| ---- | -------- | ---- | ---- |
| **A（推荐）** | **跳转并自动聚焦/展开「项目设置 › Git 同步 › 远端更新」核对区**（复用 `GitSyncSections.tsx` 现有 `RemoteUpdates`） | ① 零重复 UI，严格单一定义源；② 核对区旁边就是「最近同步记录」「自动检查偏好」「GitHub 账号」，拉取失败或认证过期时当页可排查；③ 不破坏 `GitOperationDialog` 当前的 compact 提交小窗形态，首版纵向闭环最快交付 | 会把主视图从当前编辑器 Tab 切到项目设置页，拉完需点回原 Tab |
| **B** | 把 `RemoteUpdates` 抽成共享组件，同时挂到 `GitOperationDialog` 作为第 3 个 Tab「远端更新」 | 用户留在当前编辑器上下文中（overlay 弹窗），与「变更」「提交与推送」一致 | 需重构 `GitOperationDialog` 的 compact 模式 Tab 栏；遇到账号/排查日志仍需跳设置页 |

> **推荐理由**：先用 A 跑通端到端闭环，成本最低且故障排查路径最短；若真实验收中觉得“跳去项目设置太打断编码”，再把同一个 `RemoteUpdates` 组件挂进 `GitOperationDialog`（两步完全平滑，不返工）。

### 决策 2：用户在底栏点「检查远端」遇到 SSH 上游（`git@github.com:...`）时怎么办？

| 选项 | 方案说明 | 优点 | 代价 |
| ---- | -------- | ---- | ---- |
| **A（推荐）** | **首版严格沿用 `transfer('fetch')` 的 `NO_SYSTEM_KEYCHAIN` 隔离边界**：识别 SSH 上游后不静默调系统钥匙串/SSH Agent，直接清晰告知「SSH 上游暂不支持一键检查，请在 Terminal 执行 `git fetch`」，并顺手修正主进程对认证失败残留的「请在下方填写本次认证」文案 | 安全边界零扩张、无需新 ADR、不违反现有 `git-fast-forward.ts` / `git-transfer.ts` 隔离约定 | 使用 SSH remote 的代码仓库（如 `git@github.com:...`）暂不能在弹窗内一键 fetch，需走 Terminal 或改用 HTTPS + Studio 保存的 GitHub Token |
| **B** | 在项目设置 › 本机偏好中增加「本机 SSH 私钥路径」（只存路径不存口令，复用 `transfer` 已有 `sshKeyPath` 参数），或让手动 Git 的 `fetch` 与 `push` 一致回退到本机用户 Git/SSH 环境 | 覆盖 SSH 代码仓库的一键检查与快进拉取 | 前者需新增本机私钥路径选择与无口令私钥边界说明；后者会放松 `transferRunner` 的隔离约束，**必须先提 ADR 评审** |

> **推荐理由**：先按 A 交付清晰、诚实的降级（把困惑报错改成明确指引），同步评估实际日常仓库有多少是 SSH remote；如果高频仓库（如 `air-app`）就是 SSH，再以单独小切片按「显式私钥路径」或 ADR 评估 B。

### 决策 3：底栏 Trigger 是否显示紧凑 `↑N / ↓M`，以及「已开启项目同步」是否维持直跳项目设置？

| 选项 | 方案说明 | 优点 | 代价 |
| ---- | -------- | ---- | ---- |
| **A（推荐）** | ① 手动 Git 的底栏 Trigger 在 `ahead > 0` 或 `behind > 0` 时显示紧凑 `↑2` / `↓3`（0/0 时不显示），大改动预警只放弹窗内；② 已开启项目同步保持 ADR 0026 的 `ProjectSyncStatus` 点击直跳项目设置（不新增第二套浮层） | ① 开启自动检查发现远端更新或本地提交待推时，不点弹窗就能看见；② 保持状态栏清爽、不重复建设项目同步 UI | 状态栏宽度在有 `↑/↓` 时会多占约 24–48px |
| **B** | ① 底栏 Trigger 保持现状不加 `↑/↓`（全放弹窗内）；或 ② 给 `ProjectSyncStatus` 也做一个轻量状态弹窗（显示上次同步时间 + 「立即同步」+「项目设置」） | 若选 ① 状态栏最窄；若选 ② 两类项目交互形态都带弹窗 | 若选 ① 自动检查的结果完全不可见；若选 ② 与 `project-sync-product-design.md` 已确认的“不用弹窗、直跳项目设置”冲突 |

---

## 8. 真人端到端验收步骤（后续实现完成后必须逐条跑通）

> 按 `AGENTS.md` 产品交付纪律：以下为**用户功能进度**验收动作；单测、`pnpm verify` 和本文档/效果图均属于工程准备度或设计稿，不得替代真人验收。

1. **新鲜度与一键检查（状态 2b → 10 → 2a）**：在本地 Git 仓库（配好本地裸仓库或 GitHub HTTPS 上游，自动检查默认关闭）打开 Studio；点底栏分支弹开弹窗，确认上游显示「本机缓存一致 / 尚未检查远端」而非「本机已知同步」；点击「检查远端」，确认出现检查中状态后变为「与远端一致 · 检查于 刚刚」；重启 Studio 后再次点开弹窗，确认仍显示上次检查时间。
2. **大改动提醒（状态 2a 叠加大改动）**：在工作区制造超过 500 行删除（沿用默认 `prefs.commitWarning = '500-20'`），点开底栏弹窗确认出现琥珀色大改动提醒，且底栏 Trigger 本身不变红/黄；点「提交…」进入提交窗确认仍需勾选「我已核对」才能提交。
3. **仅落后安全快进拉取（状态 4a）**：向裸仓库推入 2 个新提交，在 Studio 弹窗点「检查远端」；确认底栏 Trigger 出现 `↓2`，弹窗主按钮变为「核对差异并拉取…」；点击后进入远端更新核对区看到文件清单与差异，点击「确认快进拉取」；拉取完成后确认工作区文件已更新、`↓2` 消失、同步记录新增 `fetch` 与 `pull` 成功记录。
4. **仅落后 + 有未提交改动（状态 4b）**：远端再推 1 个新提交，本机修改一个文件不提交，点「检查远端」；确认弹窗提示不能覆盖本地变更、主按钮为「提交…」、可点「查看远端差异…」只读查看且「确认快进拉取」被禁用。
5. **历史分叉（状态 5a / 5b）**：本机提交 1 次、远端另推 1 次，点「检查远端」；确认底栏显示 `↑1 ↓1`，弹窗明确提示「已分叉（↑1 ↓1）」，工作区干净时主按钮禁用并提示去 Terminal，有本地变更时允许先「提交…」。
6. **无上游与旧入口清理（状态 1a / 1b）**：新建无上游分支，确认弹窗不再出现「Git 备份入口」字样；有变更时可正常本地提交，无变更时清楚提示在 Terminal 关联上游。
7. **冲突与 detached HEAD（状态 6 / 7）**：分别制造合并冲突与 `git checkout --detach`，确认提交/推送/拉取全部禁用并给出明确原因，变更列表仍可只读查看。
8. **失败降级与 SSH 边界（状态 9）**：分别测试① 指向不可达地址（离线/超时）、② 清除 GitHub Token 检查私有 HTTPS 仓库、③ 使用 SSH 上游仓库点击「检查远端」；确认弹窗展示对应脱敏错误（无 Token 泄露、无「请在下方填写」错位文案）、保留上一次本机快照、本机提交与其他本地能力全部正常可用。
9. **已开启项目同步边界（状态 8）**：切换到已开启项目同步的非代码项目，确认底栏只显示 `ProjectSyncStatus`、不闪现 `GitStatusBarItem`，点击进入项目设置同步区正常。
10. **工程门禁（另列）**：`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build` 及受影响真实 Electron smoke 全部通过。
