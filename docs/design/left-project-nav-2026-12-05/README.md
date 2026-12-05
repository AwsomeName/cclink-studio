# 顶栏左侧「项目导览」按钮交互设计（2026-12-05）

本目录为 CCLink Studio 顶栏左侧「项目导览」改动的交互设计稿与说明。双击打开单文件原型 [mockup.html](mockup.html) 可直接交互体验（零外部依赖，离线可用）。右上角会话按钮由其他会话负责，本稿仅作现状占位。

## 一、产品逻辑（已定案）

### 1. 「项目导览」按钮（替换现左上角 `IconPanelLeft` 整列开关）

按钮为**纯图标**，文案仅出现在 tooltip、`aria-label` 与设计标注中；界面上任何可见文字不得出现「项目导航」四字（受 smoke 断言约束）。

- 左栏收着 → 展开，落项目导览；
- 展开且正在看项目导览 → 收起；
- 展开且正在看子面板（文件、浏览器、终端、交办等）或 Bot 列表 → 切到项目导览（不收起）。

**「正在看导览」判定：**

```ts
appPage === 'workbench' &&
  sidebarVisible &&
  leftView === 'project' &&
  (activePanel === 'workspace-home' || activePanel === 'company-workspace')
```

项目设置页内容在中区打开，左栏仍保留导览列表，因此仍算「正在看导览」。

### 2. 配套规则（评审定稿）

1. **「Bot」按钮同构**：Bot 列表显示中（且在工作台）→ 收起左栏；否则 → 展开并切到 Bot 列表。
2. **`Cmd+B` 保持纯显隐**：任何视图一键收起，再按展开恢复上次视图（含上次所在的子面板或 Bot 列表）。
3. **删除旧返回链接**：删除普通子面板顶部 `‹ 项目导航` 和 Bot 列表顶部 `‹ 回项目导航`；日记项目（如「我的空间」）inline 文件树顶部的 `‹ 收起文件` 保留。
4. **文件面板不新增标题栏**：`FileTree` 已有「文件」工具栏，只调整顶距避免贴顶。
5. **项目标签区分“当前”与“其他”**：
   - 点**当前**项目标签 → 展开并落项目导览（已在导览则不变）；
   - 点**其他**项目标签 → 切项目，恢复目标项目自己的布局（`sidebarVisible` / `activePanel`；`leftView` 属临时视图，切项目归回 `'project'`）。
6. **Studio 设置页（`appPage === 'settings'`）防误收起**：在设置页点「项目导览」或「Bot」→ 只切回工作台并展开对应视图，不收起。
7. **按钮三态**：
   - **在导览**：高亮（`aria-pressed="true"`），图标 `IconPanelLeft`，tooltip「收起项目导览」；
   - **收着**（或在 Studio 设置页）：常态（`aria-pressed="false"`），图标 `IconPanelLeft`，tooltip「展开项目导览」；
   - **在子面板或 Bot 列表**：常态（`aria-pressed="false"`），新图标「左栏框 + 左向小箭头」，tooltip「返回项目导览」。

### 3. 最终语义表

| 入口           | 收着             | 导览     | 子面板   | Bot 列表 |
| -------------- | ---------------- | -------- | -------- | -------- |
| 项目导览按钮   | 展开到导览       | 收起     | 切到导览 | 切到导览 |
| Bot 按钮       | 展开到 Bot       | 切到 Bot | 切到 Bot | 收起     |
| Cmd+B          | 展开恢复上次视图 | 收起     | 收起     | 收起     |
| 点当前项目标签 | 展开到导览       | 不变     | 切到导览 | 切到导览 |
| 点其他项目标签 | 切项目恢复其布局 | 同左     | 同左     | 同左     |

## 二、改动范围（待确认设计稿后实施）

1. **`src/renderer/src/stores/ui-store.ts`**
   - 新增/收敛左栏导览开关动作（如 `toggleProjectNav`、`showProjectNavHome` 等）并保留 `toggleSidebar` 专供 `Cmd+B` 纯显隐。
   - 调整 `toggleBotList` 为同构开关：Bot 列表可见时收起左栏（`sidebarVisible: false`），否则展开并切到 `leftView: 'bots'`。
   - 明确项目切换只通过 `hydrateFromWorkspaceState` 恢复目标项目布局并重置临时 `leftView: 'project'`，不覆写目标项目保存的 `activePanel` / `sidebarVisible`。
2. **`src/renderer/src/App.tsx`**
   - 顶栏左上角按钮替换为三态纯图标「项目导览」按钮，挂 `data-project-nav-button` 属性、三态图标（`IconPanelLeft` / 新建「左栏框 + 左向小箭头」图标）、`aria-pressed` 与对应 tooltip/`aria-label`。
   - 处理 `appPage === 'settings'` 点击「项目导览」/「Bot」只切回工作台并展开、不收起的逻辑（注意规避 `.app-topbar` 的 `onClickCapture` 时序坑，见下方残余风险）。
   - 删除非日记子面板顶部的 `‹ 项目导航` 按钮；保留日记项目 `inlineDiaryFiles` 的 `‹ 收起文件` 按钮。
3. **`src/renderer/src/features/owner/owner-contacts.tsx`**
   - `BotTopbarButton` 按同构规则更新 `aria-pressed`（需结合 `appPage === 'workbench'`）、tooltip（收起 Bot 列表 / 展开 Bot 列表）与 `onClick`（兼容设置页返回不收起）。
   - 删除 `BotListPanel` 标题栏右侧的 `‹ 回项目导航` 按钮（`data-bot-back`）。
4. **`src/renderer/src/components/project-strip/ProjectStrip.tsx`**
   - `activateProject`、`activateRemoteProject` 与固定空间（我的空间 / 我的公司）点击逻辑拆分：仅在点击**当前已激活**项目时展开并落导览；点击**其他**项目时只切工作空间并恢复目标项目布局，不再无条件调用 `showProjectNav()`。
5. **`FileTree` 顶距调整**
   - 不为文件子面板新增标题栏，在 `FileTree` 样式（`.file-tree-toolbar`）微调顶距，使其在去掉上方返回行后不贴顶栏；同步检查日记 inline 文件下位于 `‹ 收起文件` 下方时的间距协调。
6. **`docs/decisions/0042-bot-name-and-affair-home.md` §3**
   - 更新顶栏左端描述：从「收起左栏」「Bot」修订为三态「项目导览」按钮与同构「Bot」按钮，以及项目标签当前/其他语义。
7. **单测与冒烟脚本**
   - `src/renderer/src/stores/ui-store.test.ts`：覆盖「项目导览」三态切换、「Bot」同构收起、`Cmd+B` 恢复上次视图、切当前/其他项目、`company-workspace` 视为导览等状态迁移。
   - **16 个 smoke 脚本**：将依赖旧左上角按钮或旧返回链接的选择器改用 `data-project-nav-button`，并验证界面不再出现「项目导航」四字。
   - **回归 `diary-file-view-smoke`**：确认日记项目 inline 文件的 `‹ 收起文件` 保留且点击后正常折回导览。

## 三、残余风险与拷问点

1. **`.app-topbar` `onClickCapture` 时序陷阱（高风险实现点）**：当前 `App.tsx` 在 `.app-topbar` 上通过 `onClickCapture` 提前执行 `useAppPageStore.getState().showWorkbench()`。若「项目导览」或「Bot」按钮在冒泡阶段的 `onClick` 中现读 store 里的 `appPage`，此时已变成 `'workbench'`，会导致在设置页点击时误判为“已在工作台且正显示该视图”而把左栏收起。实现时应以渲染态/捕获前快照判断，或让这两个按钮显式走“展开不收起”分支。
2. **「我的公司」进入导览时的 `activePanel` 落点**：规则明确 `company-workspace` 也算正在看导览；在公司空间里从子面板（如文件）点「项目导览」返回时，应确认是统一落回 `workspace-home` 还是按空间类型落回 `company-workspace`，避免公司空间返回后导览选中态异常。
3. **日记 inline 文件与 `FileTree` 顶距叠加**：普通项目删掉返回行后需要加大 `.file-tree-toolbar` 顶距；而日记项目保留了 `‹ 收起文件`，需通过 `.diary-inline-files .file-tree-toolbar` 区分顶距，避免日记文件树顶部出现多余空白。
4. **切到已收起左栏的项目后的可发现性**：用户点击「其他项目」恢复其“左栏收起”布局时，屏幕左侧无列表，只能靠左上角常态 `IconPanelLeft` 或再点一次当前项目标签展开；需在真实窗口走查是否容易误以为“项目切换没反应”。
5. **冒烟脚本耦合**：删除 `‹ 项目导航` 与 `‹ 回项目导航` 影响 16 个 smoke 脚本，实施时需一次性全量排查，避免遗漏依赖文本或 `data-bot-back` 的断言。

## 四、待用户确认的开放问题

1. **新图标区分度**：子面板 / Bot 列表态的「左栏框 + 左向小箭头」在 15px 尺寸下，与 `IconPanelLeft` 的差异是否足够清晰直观？（可在 [mockup.html](mockup.html) 第 5 节对比 15px 原尺寸与放大预览。）
2. **`Cmd+B` 与按钮落点差异**：在子面板按 `Cmd+B` 收起后再按 `Cmd+B` 恢复子面板，但点左上角按钮会展开到导览，两者落点不一致是否完全接受？
3. **老用户习惯迁移**：之前在文件树点左上角 1 下直接收起左栏，改后需点 2 下（先回导览再收起）或改用 `Cmd+B` 一步收起，这个迁移成本是否可接受？
4. **切项目再回导览的节奏**：点其他项目标签恢复目标项目自己的布局，若目标项目上次停在子面板或收起，想看导览需再点一下该标签或左上角按钮，这个节奏是否顺手？
