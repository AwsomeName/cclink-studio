# 标签行两对箭头重设计方案（2026-12-07）

> 配套交互式视觉稿：
> - 第一轮（箭头样式对比）：[mockup.html](./mockup.html)（暗/亮双主题并排、1.5× 细节放大、6 状态全覆盖）
> - 第二轮（整体位置重设计）：[placement-mockup.html](./placement-mockup.html)（现状解剖图 + L1–L4 四套整体布局 + 非网页/未溢出/分屏/窄窗压力测试）
> - 现状参考截图：[current-screenshot.png](./current-screenshot.png)

---

## 一、结论先行

- **推荐方案：方案 A（语义图形分离 + 分组台面隔离）**。
- **核心做法**：
  1. **换掉撞脸图形**：标签滚动用 **14px 加粗紧凑尖角 `‹ ›`**（`strokeWidth=1.6`），浏览器后退/前进改用标准 **16px 带箭杆箭头 `← →`**（`strokeWidth=1.55`），一眼区分“翻标签条”与“网页前进/后退”。
  2. **拉开区域边界**：用 `1px solid var(--border-color)` 替代在暗色标签栏上几乎隐形的 `--border-subtle`，并为 `.tab-browser-controls-slot` 增加轻度台面色差，把“左侧标签区”和“右侧浏览器工具组”划出明确领地。
  3. **修好可见度与交互反馈**：正常态前景色从 `--text-secondary` 提升到 `--text-primary`（标签滚动取 `primary/secondary` 混合色），`disabled` 对比度从 **1.5–1.6:1** 提升至 **2.2–2.7:1**（看得清轮廓、又一眼知不可点），并修复暗/亮两套主题下 `--bg-hover` 在 `--bg-tab` 上几乎不可见的悬停底色问题。
- **为什么不优先做方案 C（下拉菜单）**：改动范围大且涉及 Electron `WebContentsView` 浮层叠加（需接入 `FloatingSurface` 与键盘上下导航）；方案 A 仅需改动图标和少量 CSS，即可彻底消除模糊与混淆，且零交互回归风险。

---

## 二、问题剖析：为什么用户觉得“太模糊”？

对照 [current-screenshot.png](./current-screenshot.png) 与现有源码，用户感受到的“模糊”实际由 **4 个叠加根因** 造成：

| 根因 | 现有代码位置与数值 | 实际渲染后果 |
| --- | --- | --- |
| **1. 两组共用同一枚“细尖角”** | `Icons.tsx:384-408` 的 `IconArrowLeft/Right` 实际画的是无箭杆尖角 `‹ ›`（`strokeWidth="1.3"`）；`TabBar.tsx:541,550` 与 `BrowserToolbar.tsx:444,453` 全部直接复用 | 标签溢出 + 网页标签同时出现时，视觉上连排 `‹ › ‹ ›`，没有任何图形语义区分“滚标签”和“网页后退/前进”。 |
| **2. 标签滚动过细 + `disabled` 隐形** | `TabBar.tsx:541` 使用 `size={13}`（在 16×16 viewBox 下，1.3 线宽缩放后仅 **1.06px**）；`main.css:5882-5887` 前景 `--text-secondary` + `:disabled { opacity: 0.3 }` | 暗色 `#969696` × 0.3 叠在 `#2d2d2d` 上实为 `#4d4d4d`（对比度 **1.6:1**）；亮色 `#616161` × 0.3 叠在 `#ececec` 上实为 `#c2c2c2`（对比度 **1.5:1**）。截图中左侧 `<` 几乎消失。 |
| **3. 两组之间的分隔线隐形** | `main.css:5873` 与 `main.css:5966` 均使用 `border-left: 1px solid var(--border-subtle)` | 暗色 `--border-subtle: #2b2b2b` 叠在 `--bg-tab: #2d2d2d` 上仅差 2 个 RGB 步阶（对比度 **1.03:1**），完全融进背景；间距又仅 `2px + 6px = 8px`，两组直接粘成一团。 |
| **4. 悬停反馈几乎消失（隐性缺陷）** | `main.css:5889-5891` 只设 `background: var(--bg-hover)` 且未提亮文字色；`browser-toolbar.css:38-41` 同样使用 `--bg-hover` | 暗色 `--bg-hover: #2a2d2e` 叠在 `--bg-tab: #2d2d2d` 上、亮色 `#e8e8e8` 叠在 `#ececec` 上，肉眼几乎看不出按钮底色变化。 |

> **额外核实到的代码事实**：`BrowserToolbar.tsx:438-454` 的后退/前进按钮目前**并未绑定 `disabled` 属性**（`canGoBack`/`canGoForward` 仅在主进程 `browser-manager.ts` 与右键菜单中使用，尚未同步到渲染进程 `browserState`）。因此线上浏览器箭头永远处于可用态，而 `browser-toolbar.css:48-51` 的 `:disabled { opacity: 0.5 }` 尚未真正触发。本设计稿已完整覆盖浏览器禁用态，实施前需确认是否顺带接入真实历史状态。

---

## 三、方案对比与取舍

在 [mockup.html](./mockup.html) 中已按真实 36px 行高、亮/暗双主题、全部 6 种状态完整画出以下三套方案与现状对照：

| 维度 | 方案 A（推荐）：语义图形分离 + 分组台面隔离 | 方案 B：左右包裹式标签滚动 + 带杆浏览器箭头 | 方案 C：收进「+N ⌄」全部标签下拉 + 分段胶囊导航 |
| --- | --- | --- | --- |
| **标签溢出控件** | 标签区右侧加粗单尖角 `‹ ›`（14px, stroke 1.6）+ 标签边缘淡出遮罩 | `‹` 放普通标签左缘、`›` 放右缘，仅可滚侧显示（或边界保留） | 移除滚动箭头，改为单枚带隐藏数量的「`+3 ⌄`」下拉按钮（复用 `IconChevronDown`） |
| **浏览器导航** | 带箭杆 `← →`（16px, stroke 1.55）+ 轻台面底色 + `1px --border-color` 竖线 | 带箭杆 `← →`（16px, stroke 1.55）+ 居中 18px 竖分隔线 | 带箭杆 `← → ⟳` 收进紧凑分段胶囊框 |
| **解决“模糊”** | 极好（线宽、字色、hover/disabled 对比度全部重校） | 极好（同方案 A 图形与对比度标准） | 极好（胶囊+带杆箭头辨识度最高） |
| **解决“混淆”** | 很好（尖角 vs 带杆箭头 + 明确竖线 + 台面分区） | 极好（物理拆开两对箭头，截图场景右侧只剩 1 枚 `›`） | 彻底（全标签行只剩浏览器唯一一对箭头） |
| **空间占用** | 持平（约多 4px 呼吸间距） | 省 24px（单侧溢出时） | 省 ~14–20px |
| **高频操作体验** | 保留连续微调点击，鼠标零位移 | 来回滚标签需横跨整条标签栏，鼠标移动距离大 | 15+ 标签直达跳转更快，但失去逐格按钮滚动（仍支持滚轮/触控板横滑） |
| **工程改动与风险** | **最小**（仅 Icons + TabBar/BrowserToolbar 换图标 + CSS，无弹层风险） | **中等**（需调整 `TabBar.tsx` 布局，仔细处理左侧 pinned tabs / `tab-pin-overflow` 衔接） | **较大**（需复用 `FloatingSurface` 做下拉菜单、焦点管理与 `WebContentsView` 叠层验证） |

### 为什么标签滚动选「加粗单尖角 `‹ ›`」而非「双尖角 `« »`」？
在 14px 图标框里，双尖角 `« »` 两条折线间距仅约 3px，在非 Retina 1× 屏幕上反锯齿容易粘连发糊，违背用户“太模糊”的核心诉求；当浏览器后退/前进已经换为标准带箭杆 `← →` 后，单尖角 `‹ ›` 与 `← →` 的几何差异已经足够大，且单笔画在 1× / 2× 屏上都最锐利。

---

## 四、推荐方案（方案 A）精确设计规格

### 4.1 图标规格（`src/renderer/src/components/common/Icons.tsx`，不引入新图标库）

保留原有 `IconArrowLeft` / `IconArrowRight`（或标注语义）以免误伤潜在引用；新增/规范以下 16×16 图标组件：

1. **浏览器后退 / 前进（带箭杆）**：
   - `IconBrowserBack`（`size={16}`）：
     ```tsx
     <path
       d="M13 8H3.5M7.5 3.5L3 8l4.5 4.5"
       stroke="currentColor"
       strokeWidth="1.55"
       strokeLinecap="round"
       strokeLinejoin="round"
     />
     ```
   - `IconBrowserForward`（`size={16}`）：
     ```tsx
     <path
       d="M3 8h9.5M8.5 3.5L13 8l-4.5 4.5"
       stroke="currentColor"
       strokeWidth="1.55"
       strokeLinecap="round"
       strokeLinejoin="round"
     />
     ```
   - 相邻的 `IconRefresh`（`Icons.tsx:410`）建议将 `strokeWidth` 从 `1.2` 微调至 `1.35`（或仅在浏览器工具栏保持一致视觉重量），避免刷新图标比旁边的 `← →` 显得偏细。

2. **标签滚动（紧凑加粗尖角）**：
   - 新增 `IconChevronLeft`（补齐现有 `IconChevronRight`），或专用 `IconTabScrollLeft` / `IconTabScrollRight`（`size={14}`，实际渲染线宽 `1.6 × 14/16 = 1.4px`）：
     ```tsx
     // Left
     <path d="M9.75 3.5L5.25 8l4.5 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
     // Right
     <path d="M6.25 3.5L10.75 8l-4.5 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
     ```

### 4.2 尺寸、间距与颜色 Token（全部基于现有 CSS 变量）

| 区域 | 属性 | 建议值 | 备注 |
| --- | --- | --- | --- |
| **标签行** `.tab-bar` | 高度 | 保持现行 ~36px（`--tabbar-height: 36px`） | 注：`main.css:5819` 写的是未定义的 `--tab-height`，可顺带核对避免意外回退 |
| **标签区淡出** `.tab-strip` | 左右边缘渐隐 | 仅在 `overflow.before` / `overflow.after` 为真时叠加 `18px` 渐变到 `var(--bg-tab)` | 直观提示“左边/右边还有被藏住的标签” |
| **标签滚动组** `.tab-scroll-actions` | 容器内边距 & 间距 | `padding: 0 5px 0 4px; gap: 1px;`；左侧居中 `18px` 高竖线 `color-mix(in srgb, var(--border-color) 75%, transparent)` | 轻度收口标签条，不抢右侧主分隔线风头 |
| **标签滚动按钮** `.tab-scroll-actions button` | 尺寸与圆角 | `width: 24px; height: 26px; border-radius: 4px;` | 比旧版 `22×28` 更方正、点击热区更宽 |
| | 正常前景色 | `color-mix(in srgb, var(--text-primary) 82%, var(--text-secondary))` | 暗 `#c2c2c2` (7.9:1) / 亮 `#2d2d2d` (11.6:1) |
| | Hover | `color: var(--text-active); background: color-mix(in srgb, var(--text-active) 10%, transparent);` | 修复 `--bg-hover` 隐形问题，亮暗两套都清晰 |
| | Disabled | `color: var(--text-secondary); opacity: 0.42;` | 暗/亮对比度均约 **2.2:1**，清晰灰掉但不消失 |
| | Focus-Visible | `outline: 2px solid var(--text-accent); outline-offset: -2px;` | 键盘聚焦清晰可见 |
| **浏览器挂载点** `.tab-browser-controls-slot` | 分隔与背景 | `border-left: 1px solid var(--border-color); padding-left: 4px; background: color-mix(in srgb, var(--bg-workbench) 45%, var(--bg-tab));` | 形成清晰左右区域边界；空时仍 `:empty { display: none; }` |
| **浏览器导航按钮** `.browser-strip-controls` | 尺寸与间距 | `padding: 0 6px 0 4px; gap: 2px;`；按钮 `min-width: 26px; height: 26px; border-radius: 5px;` | 与 `browser-site-chip`（26px 高）严格等高居中 |
| | 正常前景色 | `color: var(--text-primary);`（含后退、前进、刷新） | 暗 `#cccccc` (9.1:1) / 亮 `#1e1e1e` (15.1:1)，明确主次 |
| | Hover | `color: var(--text-active); background: color-mix(in srgb, var(--text-active) 11%, transparent);` | 亮暗双主题可见 |
| | Disabled | `color: var(--text-primary); opacity: 0.4;` | 对比度约 **2.6–2.7:1**，明确弱化且轮廓完整 |
| | Focus-Visible | `outline: 2px solid var(--text-accent); outline-offset: -2px;` | 保留全部 `aria-label` 与 `title` |

### 4.3 覆盖的全部 6 种状态核对

1. **仅一侧可滚动（截图同款）**：左侧 `‹` 为清晰灰态（2.2:1），右侧 `›` 高亮可用 + 标签右缘淡出；竖线右侧浏览器 `←` 可用、`→` 清晰灰态（若接入 `canGoForward`）。
2. **正常（双向可滚 + 浏览器可前进/后退）**：`‹ ›` 与 `← →` 形状、权重、台面底色三级拉开，互不混淆。
3. **Hover & Focus-Visible**：悬停有清晰半透明底色 + 前景提亮到 `--text-active`；键盘 Tab 呈现 2px `--text-accent` 焦点环。
4. **Disabled**：无论标签滚到尽头还是浏览器无历史，均保持 ≥ 2.2:1 对比度（不再“糊成一片看不见”），同时与可用态有 3× 以上对比度落差（不会误以为可点）。
5. **标签未溢出**：`.tab-scroll-actions` 与边缘淡出不渲染；`.tab-browser-controls-slot` 仍保留 `1px solid var(--border-color)` 竖线与轻台面，平滑衔接空白标签条。
6. **当前标签不是网页**：`.tab-browser-controls-slot` 为空自动隐藏，标签滚动组右侧直接衔接 `groupActions` / `.tab-create-actions`（已有 `1px solid var(--border-color)` 左边框），无多余双竖线。

---

## 五、实施改造清单（仅规划，本次未改源码）

审批确认后，按方案 A 落地仅涉及 **5 个文件**（若不接入真实 `canGoBack/canGoForward`，零主进程/IPC 改动）：

1. **`src/renderer/src/components/common/Icons.tsx`**
   - 新增 `IconBrowserBack`、`IconBrowserForward`（带箭杆 `← →`，`strokeWidth="1.55"`）。
   - 新增 `IconChevronLeft`（与 `IconChevronRight` 配对，或新增 `IconTabScrollLeft/Right`，`strokeWidth="1.6"`）。
   - 可选：将 `IconRefresh` 的 `strokeWidth` 从 `1.2` 微调至 `1.35`，与新浏览器箭头视觉重量对齐。
2. **`src/renderer/src/components/workbench/TabBar.tsx`**（约 529–554 行）
   - 将 `.tab-scroll-actions` 内的 `IconArrowLeft/Right size={13}` 替换为新标签滚动尖角 `size={14}`。
   - 在 `.tab-strip` 上按 `overflow.before` / `overflow.after` 添加 `tab-strip-overflow-before` / `tab-strip-overflow-after` class，用于渲染左右边缘淡出遮罩。
   - 给 `.tab-scroll-actions` 补 `role="group"`，保留原有 `aria-label="向前滚动标签"` / `"向后滚动标签"` 与 `title`。
3. **`src/renderer/src/components/workbench/BrowserToolbar.tsx`**（约 436–464 行、1112 行）
   - 将 `navButtons` 及选项面板 `browser-forward-compact` 中的 `IconArrowLeft/Right` 替换为 `IconBrowserBack` / `IconBrowserForward`（保持 `size={16}` / `size={15}`，保留 `aria-label="后退"` / `"前进"`）。
4. **`src/renderer/src/assets/main.css`**（约 5833–5892 行、5962–5974 行、6091–6096 行）
   - 更新 `.tab-scroll-actions`（去掉隐形 `--border-subtle`，改用居中竖线、24×26 按钮、`color-mix` 前景与 hover 底色、`opacity: 0.42` 禁用态）。
   - 新增 `.tab-strip-overflow-before` / `.tab-strip-overflow-after` 渐隐伪元素（注意不要阻挡点击 `pointer-events: none`，且激活态标签的顶部 2px 蓝线不应被遮挡或仅覆盖非激活区/合理 z-index）。
   - 更新 `.tab-browser-controls-slot`：`border-left: 1px solid var(--border-color)` + 轻度台面底色 `color-mix(in srgb, var(--bg-workbench) 45%, var(--bg-tab))`。
   - 更新 `.tab-scroll-actions button:focus-visible` 焦点环为 `2px solid var(--text-accent)`。
5. **`src/renderer/src/components/workbench/browser-toolbar.css`**（约 22–57 行、371–384 行）
   - `.browser-strip-controls` 内的导航按钮正常前景色提升至 `var(--text-primary)`，hover 底色改为 `color-mix(in srgb, var(--text-active) 11%, transparent)`，disabled 调整为 `opacity: 0.4`，`focus-visible` 同步为 `2px solid var(--text-accent)`。
   - 同步核对完整地址栏模式（`.browser-toolbar`）下新 `IconBrowserBack/Forward` 的观感与对齐。

---

## 六、边界拷问与需要用户拍板的点

按项目协作规范，主动暴露潜在隐患与待决事项：

### 需关注的技术边界
1. **窄屏断点下的隐藏规则**：`browser-toolbar.css:485-488` 在 `@container workbench (max-width: 720px)` 会隐藏 `.browser-forward-button`（只留后退 `←` 和刷新 `⟳`），并在 `max-width: 540px` 编辑网址时隐藏导航按钮。换用带杆箭头后，单枚 `←` 反而比旧版单枚 `‹` 更不容易与左侧标签滚动 `‹ ›` 混淆；但实施后仍需在 `720px` 和 `540px` 宽度及分屏（Editor Groups）下实测。
2. **边缘淡出遮罩与当前激活标签**：如果当前激活标签（`--bg-tab-active` 背景 + 顶部蓝条）恰好停在 `.tab-strip` 最左或最右边缘，`linear-gradient(to left, var(--bg-tab), transparent)` 遮罩会轻微压暗激活标签边缘。因为 `TabBar.tsx:209` 有 `revealActive()` 保证激活标签完整滚入视口，通常不会半截被遮，但手动滚动后可能出现——实施时需确认是否保留淡出遮罩或把宽度控制在 `12–16px`。
3. **非紧凑浏览器模式（完整地址栏）**：`BrowserToolbar.tsx` 复用同一份 `navButtons`，因此换成 `IconBrowserBack/Forward` 后，完整地址栏也会一并变成带杆 `← →`（整体更符合浏览器直觉，且需要同步检验 `42px` 工具栏高度下的配色）。

### 请用户拍板的 4 个问题
1. **选哪个方案？**
   - 推荐 **方案 A（语义图形分离 + 台面隔离）**；若希望从布局彻底消灭“四枚箭头靠在一起”，可改选 **方案 B（左右包裹）** 或 **方案 C（`+N ⌄` 全部标签下拉）**。
2. **是否顺带打通浏览器后退/前进的真实 `disabled` 状态？**
   - 现状 `BrowserToolbar.tsx` 没给后退/前进绑 `disabled`（永远可点）。是否在本轮实施时一并把主进程 `canGoBack`/`canGoForward` 推给渲染进程，让浏览器按钮真实反映可后退/可前进状态？还是先只做纯视觉改动，后续单独做状态联动？
3. **方案 A 里 `.tab-browser-controls-slot` 的轻度台面底色是否喜欢？**
   - 如果偏好更极简的纯平标签行，可以去掉轻台面底色，仅保留 `1px solid var(--border-color)` 竖分隔线 + 10px 呼吸间距（两者差异可在 [mockup.html](./mockup.html) 里对照方案 A 与方案 B 的浏览器区）。
4. **分屏（Editor Groups）非激活标签组（`.tab-bar-group-inactive`）下的弱化策略**：
   - 非聚焦分屏组目前会弱化当前标签高亮；标签滚动与浏览器导航在非聚焦分屏下是保持清晰还是轻微降不透明度（如 `0.75`）？

---

## 七、整体位置重设计：这些控件到底应该放在哪里？（第二轮扩展）

> 配套交互式原型：[placement-mockup.html](./placement-mockup.html)（含现状作用域解剖图、L1–L4 四套整体布局、暗/亮双主题以及「非网页 / 未溢出 / 分屏非激活组 / 720px & 540px 窄窗」压力测试）

把视角从“箭头长什么样”拉高到“整条 36px 标签行的空间分配”后，问题本质就更清楚了：**两对箭头只是症状，根因是单条标签行里塞进了 4 种不同作用域的控件。**

### 7.1 现状全元素盘点与归属解剖（已核实源码）

#### A. 默认紧凑模式（`browserAddressBarAutoHide: true`，单行 36px）

从左到右实际渲染顺序（见 `TabBar.tsx:486-575`、`BrowserToolbar.tsx:436-464, 779-896`、`EditorGroupParts.tsx:19-52`、`Workbench.tsx:542-605`）：

```text
[ 置顶标签 🏠 | 溢出 ••• | 普通标签条 | 滚动 ‹ › ] │ [ ‹ › ⟳ | 🔒 ti.com | ☆ ⬇ 以…打开 缩放 👤 ••• ] │ [ ◫ ⋯ ] │ [ 🌐 📄 >_ 🖥 ↺ ]
|<--------------- 标签级 (TabBar) --------------->| |<------ 当前网页级 (BrowserToolbar Portal) ----->| |<组级>| |<- 工作台全局级 ->|
```

| 位置 | 元素 | 归属作用域 | 典型占宽 | 现实问题 |
| --- | --- | --- | --- | --- |
| 最左 | 固定标签（`visiblePins`，每枚 40px）+ 固定溢出（`extraPins` `•••`） | 标签组级 | 40–120px | 稳定 |
| 中左 | 普通标签条（`.tab-strip`，每枚 100–260px）+ 标签滚动（`.tab-scroll-actions` `‹ ›`） | 标签组级 | 剩余弹性空间（常被压到 350–450px） | 放不下 3 个标签就溢出，导致 `‹ ›` 常驻 |
| 中右 | 紧凑浏览器挂载点（`.tab-browser-controls-slot`，**仅聚焦组且当前为网页 Tab 时存在**）：后退/前进/刷新 + 网站 chip + 书签 + 下载 + 以…打开 + 缩放（非 100%）+ 账号 + `•••` | 当前网页级（`BrowserManager` 拥有导航状态） | ~290–380px（编辑网址时扩到 62%+56px） | 与左侧 `‹ ›` 撞成四连尖角；末尾 `•••` 又与右侧组 `⋯` 撞成双更多；切非网页 Tab 时整块消失 |
| 靠右 | 编辑器组操作（`GroupActions`：`◫` 向右拆分 + `⋯` 组菜单） | 编辑器组级 | ~60px | `⋯` 紧贴浏览器 `•••`，难分谁管网页谁管标签组 |
| 最右 | 新建与历史（`TabCreateActions`：🌐 📄 `>_` 🖥 ↺，分屏时仅最右侧组显示） | 工作台全局级 | ~164px | 固定占宽大，挤压左侧标签条 |

#### B. 非紧凑模式（`browserAddressBarAutoHide: false`，两行 36px + 42px = 78px）
- **上行（36px）**：`[ 固定标签 | 普通标签条 | 滚动 ‹ › ] | [ ◫ ⋯ ] | [ 🌐 📄 >_ 🖥 ↺ ]`（纯标签 + 组 + 新建）。
- **下行（42px）**：`[ ‹ › ⟳ ] [ 完整可输入地址栏 flex:1 ] [ ☆ ⬇ 以…打开 缩放 账号文字 ••• ]`（纯网页级，仅当前是网页 Tab 时渲染）。

---

### 7.2 四套整体放置方案对比与取舍

| 方案 | 整体放置方式 | 用户心智 | 网页可视高度 | 非网页 Tab 表现 | 窄窗（720/540px）与分屏退化 | 与现有紧凑开关冲突？ | 改动面与风险 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **L1 · 导航左置**（Chrome/Arc 式） | `[←→⟳] \| [标签条(两端‹›)] \| [ti.com ☆ 👤 •••] \| [◫⋯] \| [新建]` | **割裂**：浏览器被标签劈成左导航 + 右网址两半 | **0 损失**（36px） | **硬伤**：切到 Markdown/Terminal 时左端 `←→⟳` 消失，最左固定标签 🏠 及全部标签**整排向左横跳 ~88px**，极易误点 | 540px 编辑网址时需跨左右两个 slot 联动隐藏 | 改造紧凑模式，但需把 `BrowserToolbar` 拆成 **2 个 Portal slot** | 中高（双 Portal + 左端跳动无优雅解） |
| **L2 · 紧凑单行重构（推荐）** | `[固定\|标签条(淡出)] [+N ⌄] \| [←→⟳ \| 🔒 ti.com] [☆ ⬇ 👤 •••] \| [◫⋯] \| [新建]` | **清晰**：左标签区（无箭头，改 `+N ⌄` 溢出下拉）→ 右中一体化网页地址胶囊（全行**唯一一对箭头**）→ 组/全局 | **0 损失**（36px） | **极稳**：左侧所有标签位置纹丝不动，右侧胶囊整体收起，空间自然让给标签条 | 720px / 分屏藏 `→` 与下载/账号，保留 `←⟳ \| ti.com + ☆ •••`；540px 留 `←⟳ \| ti.com + •••`，编辑态展开输入框 | **完全兼容**：直接升级紧凑模式；关掉开关仍可切回独立双行完整地址栏 | 中（新增 `FloatingSurface` 标签下拉 + `onWheel` 横滚 + 地址胶囊 CSS） |
| **L3 · 双行职责分离（精炼独立栏）** | 上行 36px 纯标签；下行 **36px** 独立浏览器栏（比现有 42px 省 6px） | **最彻底**：一行一域，消灭四箭头、消灭双 `•••`、标签条瞬间多出 **~330px** | **-36px**（14 寸屏约 4.5–5%） | 上行标签零变化；下方内容区顶边会随 Tab 类型上下移动 36px | **极佳**：540px 与左右分屏下标签和完整网址各自独立，完全不挤 | 翻转 `browserAddressBarAutoHide` 默认值为 `false`；紧凑模式退为省高度可选项 | **最低**（现有代码已具备完整双行模式，仅精炼高度 + 换图标 + 改默认值） |
| **L4 · 混合自适应（宽单窄双）** | 单屏宽窗走 L2（36px 单行）；分屏（`groups.split`）自动退化为 L3 双行 | 宽屏省高度、分屏不拥挤；但进出分屏时工具栏形态会变化 | 单屏 0 / 分屏 -36px | 单屏同 L2，分屏同 L3 | **极佳**（彻底根治分屏窄组挤爆） | 紧凑模式在分屏态下自动降级为双行 | **最大**（需同时维护 L2 + L3 精炼栏 + split 自动切换；**禁止按实时像素宽度动态折行**，防止拖分屏线时 `WebContentsView` 反复跳高度） |

---

### 7.3 推荐结论与上一轮箭头样式（方案 A）在新位置下的适配

- **首选推荐：布局 L2（去滚动箭头改 `+N ⌄` 下拉 + 右侧一体化「导航+网站」地址胶囊）**。
  - **为什么选 L2 而不是 L1**：CCLink Studio 是多类型工作台（网页 + Markdown + Terminal + 远程桌面），不是纯浏览器；L1 会造成非网页 Tab 左端整排标签横跳 88px，并且把浏览器控件劈成左右两半，得不偿失。
  - **为什么优先推荐 L2，同时把 L3 作为强备选**：L2 尊重项目默认 `browserAddressBarAutoHide: true` 的核心诉求（不牺牲内嵌网页高度），同时用“消除滚动箭头 + 合并地址胶囊”把整条标签行减到**只有唯一一对箭头**，彻底根治混淆；如果团队更在意“分屏/多标签绝不拥挤”且能接受网页少 36px 高度，则直接选 **L3**（改动甚至更小）。
- **上一轮方案 A 的箭头样式在新位置下如何调整？**
  - **若采纳 L2**：
    - 标签滚动箭头 `‹ ›` **直接退休**，不再需要新增 `IconChevronLeft` 或调滚动箭头 disabled 态，改为复用现有 `IconChevronDown`（11–12px）组成 `+N ⌄` 按钮。
    - 浏览器后退/前进 **完整保留方案 A 结论**（16px 坐标系 `IconBrowserBack` / `IconBrowserForward` 带箭杆 `← →`，`strokeWidth="1.55"`，`--text-primary` 正常态，`opacity: 0.4` 禁用态，`color-mix` hover 底色与 `2px --text-accent` 焦点环），仅因嵌入 `28px` 高一体化地址胶囊内，按钮外形微调为 `24×24px` 圆形/圆角热区（`size={15}`，与胶囊 14px 圆角同心），整体比散装三按钮还省 6px 宽。
  - **若采纳 L3（双行）**：
    - 下行独立栏使用带杆 `← →`（`size={16}`, `26–28px` 按钮）。
    - 上行标签条若仍保留滚动 `‹ ›`，**上一轮方案 A 对 `‹ ›` 的加粗与对比度修复仍必须保留**（否则 1.6:1 的 disabled 依然看不清）；或者上行也可以同步换成 `+N ⌄` 下拉。

---

### 7.4 实施改造清单（按推荐方案 L2，保持状态所有者不变）

- **状态所有权红线不变**：`BrowserManager` / `useBrowserStore` 继续唯一拥有网页导航与地址状态；`TabBar` 继续唯一拥有标签列表、滚动与溢出列表状态；不新增第二状态源。
- **需改动的文件与要点（本次未改源码）**：
  1. `src/renderer/src/components/common/Icons.tsx`：新增 `IconBrowserBack` / `IconBrowserForward`（带杆 `← →`）；复用已有 `IconChevronDown`，微调 `IconRefresh` 线宽至 `1.35`。
  2. `src/renderer/src/components/workbench/TabBar.tsx`：
     - 用「`+N ⌄` 溢出下拉按钮 + `FloatingSurface` 全部标签列表」（参考同目录 `RecentlyClosedMenu.tsx` 的 `FloatingSurface` 接入与键盘导航）替换 `.tab-scroll-actions` 双箭头；计算被视口裁切的隐藏标签数 `hiddenCount`。
     - 给 `.tab-strip` 补一段轻量的 `onWheel`（目前源码**无 `onWheel` 处理**），让普通鼠标用户滚轮悬停标签条时可直接横向滚动，弥补取消步进箭头后的微调手感。
     - 保留 `role="tablist"`、焦点管理与全部 `aria-label`。
  3. `src/renderer/src/components/workbench/BrowserToolbar.tsx`：
     - 紧凑模式 `stripControls` 中将 `navButtons`（使用 `IconBrowserBack/Forward`）与 `siteChip` 合进同一个 `.browser-unified-capsule` 容器，中间加 `<span className="capsule-divider" aria-hidden="true" />`；编辑网址 / 网页内查找时胶囊无缝切换为输入框。
     - 可选同步把 `canGoBack`/`canGoForward` 从主进程 `BrowserManager` 推入 `browserState` 以点亮真实 `disabled` 态。
  4. `src/renderer/src/assets/main.css` & `src/renderer/src/components/workbench/browser-toolbar.css`：
     - 替换 `.tab-scroll-actions` 样式为 `.tab-overflow-trigger` + `.tab-overflow-popover` 与 `.tab-strip` 右缘淡出。
     - 新增 `.browser-unified-capsule` 样式，并用 `border-left: 1px solid var(--border-color)` + 轻台面底色清晰区隔标签区与网页区；校准 `@container workbench (max-width: 720px / 540px)` 下胶囊的折叠优先级与 `focus-visible` 焦点环。
  - *（若改选 L3，则只需把 `src/shared/settings-constants.ts:289` 的 `browserAddressBarAutoHide` 默认值改为 `false`，将 `.browser-toolbar` 高度从 `42px` 精炼到 `36px`，并替换 `Icons.tsx` / `BrowserToolbar.tsx` 图标与 `main.css` 滚动箭头对比度，无需做 `FloatingSurface` 下拉。）*

---

### 7.5 第二轮拷问与需要用户拍板的 4 个决策点

1. **大方向怎么定：L2（保 36px 高度的单行重构）还是 L3（默认双行 36+36px，彻底分层）？**
   - 如果你在意“内嵌网页多留 36px 高度” → 选 **L2**（推荐）；
   - 如果你常同时开 6–10 个标签或频繁左右分屏，觉得单行怎么改都偏挤 → 选 **L3**（顺带还能把“浏览器 `•••` 紧挨编辑器组 `⋯`”一并根治！）。
2. **是否顺带处理“右侧两个 `•••` 挨在一起”？**
   - 在 L2 单行模式下，浏览器胶囊右侧仍有 `•••`（更多浏览器操作），紧接着编辑器组 `⋯`（组菜单）。是否考虑把浏览器 `•••` 改用明确图标（如设置/滑块图标，或与缩放/账号合并收口），避免和组 `⋯` 再次撞脸？
3. **如果选 L2，取消 `‹ ›` 改「滚轮/触控板横滑 + `+N ⌄` 溢出下拉」是否接受？**
   - 现有 `TabBar.tsx` 尚未绑定垂直鼠标滚轮转横滚（仅触控板双指原生支持），实施 L2 时必须补齐 `onWheel` 横滚，确保纯鼠标用户顺手。
4. **是否需要 L4 的「分屏自动退化为双行」？**
   - 如果采用 L2，左右分屏时每个组只有 ~450–550px 宽，单行里标签和胶囊都会被压到极简态（见 [placement-mockup.html](./placement-mockup.html) 场景 C）；是否希望在 `groups.split === true` 时自动折为双行（L4），还是分屏也保持单行？

