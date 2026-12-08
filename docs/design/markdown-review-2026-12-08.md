# CCLink Studio 内置 Markdown 编辑器产品与体验评估报告

## 核心结论（Executive Summary）

1. **假设核实结论：初步假设成立，且实际存在“双重阻断”**。
   - **第一重（中文标点失配）**：代码块直接复用 Tiptap `CodeBlock` 默认正则 `/^```([a-z]+)?[\s\n]$/` 与 `/^~~~([a-z]+)?[\s\n]$/`，只认半角 ASCII `` ` `` / `~`；中文输入法（中文标点）下反引号键产出的 `·`（U+00B7）、`｀`（U+FF40）或连续点号联想出的 `…`（U+2026）完全不匹配（注：编辑器未加载 Tiptap `Typography` 扩展，屏幕上的 `···` / `…` 完全由输入法直接产出，非编辑器自动替换）。
   - **第二重（触发时机与语言名过严）**：即使切回英文输入法，**只敲三下 `` ``` `` 也不会像 Typora / Notion 那样立即变代码块**，必须再敲**空格或回车**（`[\s\n]$`）；且语言名写死小写 `[a-z]+`，输入 ` ```c++ `、` ```C# `、` ```ts-node ` 后回车在英文下也会失败。
   - **更广谱的中文输入断层**：全仓库目前**仅有顶层段落 `【】` + 空格转任务列表**这一处全角兼容；其余如 `1。 `（有序列表）、`》 `（引用）均不触发。更隐蔽的是，`Bold` / `Italic` / `Strike` 沿用 Tiptap 默认前导空白要求 `(?:^|\s)`，导致中文连续无空格行文（如 `这是**重点**`）即使敲半角 `*` 也**无法触发加粗/斜体/删除线**。
2. **整体质量判断（先看短板，不报喜）**：
   - **底座强项在“数据安全与表格/图片深度打磨”**：Round-trip 字节级未改动块恢复、16 项结构签名保存守卫、飞书式表格手柄与 `<br>` 换行、本地图片懒加载与宽度拖拽互通，工程水准很高。
   - **核心产品短板在“高频输入顺畅度”与“AI 协同粘贴闭环”**：① 中文 IME 下快捷语法大面积“伪失灵”；② `@tiptap/markdown` 未接管纯文本粘贴，**从 AI 回复/终端复制多行纯文本 Markdown 粘贴进编辑器，标题/代码块/表格全部塌陷为带反斜杠转义的纯文本**；③ YAML Frontmatter 与脚注直接“一票否决”封锁富文本编辑（非日记工作区甚至无一键切源码按钮）。

---

## 一、 代码块与常用快捷语法在中文输入法下的逐项核实（任务 1）

### 1.1 代码块与行内代码规则现状

- **代码块（`CodeBlockLowlight`）**：
  - [MarkdownEditor.tsx:251-270](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L251-L270) 禁用了 `StarterKit` 的 `codeBlock: false` 与 `code: false`，改挂 `CodeBlockLowlight` 与自定义 `MarkdownCode`。
  - `CodeBlockLowlight`（[extension-code-block-lowlight/dist/index.js:119-145](file:///Users/apple/Desktop/cclink-studio/node_modules/@tiptap/extension-code-block-lowlight/dist/index.js#L119-L145)）未覆写 `addInputRules()`，直接继承 `@tiptap/extension-code-block`（[extension-code-block/dist/index.js:5-6](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-code-block@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0__@tiptap+pm@3.25.0/node_modules/@tiptap/extension-code-block/dist/index.js#L5-L6)、[extension-code-block/dist/index.js:259-276](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-code-block@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0__@tiptap+pm@3.25.0/node_modules/@tiptap/extension-code-block/dist/index.js#L259-L276)）：
    ```js
    var backtickInputRegex = /^```([a-z]+)?[\s\n]$/
    var tildeInputRegex = /^~~~([a-z]+)?[\s\n]$/
    ```
  - 无任何 `·`（U+00B7）、`｀`（U+FF40）、`～`（U+FF5E）兼容；且必须匹配末尾空格或回车（`@tiptap/core` 在 `handleKeyDown` 中将 `Enter` 映射为 `"\n"` 执行规则，见 [@tiptap/core/dist/index.js:3385-3401](file:///Users/apple/Desktop/cclink-studio/node_modules/@tiptap/core/dist/index.js#L3385-L3401)）。
- **行内代码（`MarkdownCode`）**：
  - [markdown-code-mark.ts:9-13](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-code-mark.ts#L9-L13) 与 [markdown-code-mark.ts:75-77](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-code-mark.ts#L75-L77) 自定义了 `addInputRules`：
    ```ts
    const match = /`([^`]+)`(?!`)$/.exec(text)
    ```
  - 优点是不要求前导空格（`中文`code`` 在切英文反引号时可触发），但只认 ASCII `` ` ``，中文标点 `·行内代码·` 或 `｀行内代码｀` 不触发。

### 1.2 IME Composition（组字期）底层行为

- `@tiptap/core` 的 `inputRulesPlugin` 在 `run()` 入口处写死：`if (view.composing) return false;`（[@tiptap/core/dist/index.js:3259-3261](file:///Users/apple/Desktop/cclink-studio/node_modules/@tiptap/core/dist/index.js#L3259-L3261)），**组字期间不触发任何 InputRule**。
- `compositionend` 时虽有 `setTimeout` 异步传入空串 `text: ""` 补偿检查光标前文本（[@tiptap/core/dist/index.js:3366-3381](file:///Users/apple/Desktop/cclink-studio/node_modules/@tiptap/core/dist/index.js#L3366-L3381)），但存在两个中文 IME 陷阱：
  1. 凡是以 `\s$` 或 `[\s\n]$` 结尾的块级规则（` ``` `、`# `、`> `、`- `、`1. `），若用户在输入法候选态下按**空格**或**回车**上屏，该按键被 IME 消费用于确认文本，上屏结果末尾无空格/换行，`compositionend` 补偿的 `text: ""` 无法命中规则，必须再多敲一次空格或回车。
  2. 自定义 `Space` 快捷键（`applyMarkdownTaskInputShortcut`，[markdown-editor-shortcuts.ts:398](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-editor-shortcuts.ts#L398)）绑定在键盘 `Space` 事件上，若 `【】` 处于组字态按空格上屏同样不会触发，需额外再按一次空格。

### 1.3 常用语法在中文输入法下的触发与全角兼容核对表

| 语法 | 当前实现正则 / 入口（代码证据） | 中文输入法（中文标点）典型产出 | 能否触发 | 全角兼容现状 |
| :--- | :--- | :--- | :--- | :--- |
| `` ``` `` 代码块 | `/^```([a-z]+)?[\s\n]$/`（[extension-code-block/dist/index.js:5](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-code-block@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0__@tiptap+pm@3.25.0/node_modules/@tiptap/extension-code-block/dist/index.js#L5)） | `···`（U+00B7）或 `｀｀｀`（U+FF40） | **不能**（英文下不按空格/回车也不能） | 无 |
| `` `行内代码` `` | `/\`([^\`]+)\`(?!\`)$/`（[markdown-code-mark.ts:10](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-code-mark.ts#L10)） | `·代码·` 或 `｀代码｀` | **不能**（半角反引号紧贴汉字可触发） | 无 |
| `**粗体**` / `*斜体*` / `~~删除线~~` | `/(?:^|\s)(\*\*(?!\s+\*\*)((?:[^*]+))\*\*(?!\s+\*\*))$/`（[extension-bold/dist/index.js:4](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-bold@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0_/node_modules/@tiptap/extension-bold/dist/index.js#L4)、[extension-italic/dist/index.js:3](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-italic@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0_/node_modules/@tiptap/extension-italic/dist/index.js#L3)、[extension-strike/dist/index.js:3](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-strike@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0_/node_modules/@tiptap/extension-strike/dist/index.js#L3)） | Shift+8 通常出半角 `*`，但 Shift+`~` 出 `～`；**且中文行中无前导空格** | **行首可触发；紧跟汉字（`字**粗**`）即使半角也不触发**；删除线 `～～` 不触发 | 无 `＊` / `～` 兼容，且未适配 CJK 无空格分词 |
| `> ` 引用 | `/^\s*>\s$/`（[extension-blockquote/dist/index.js:4](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-blockquote@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0_/node_modules/@tiptap/extension-blockquote/dist/index.js#L4)） | `》`（U+300B）或 `＞`（U+FF1E） | **不能** | 无 |
| `- ` 无序列表 | `/^\s*([-+*])\s$/`（[extension-list/dist/index.js:11](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-list@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0__@tiptap+pm@3.25.0/node_modules/@tiptap/extension-list/dist/index.js#L11)） | `-` 键通常仍为半角 `-`（全角模式下为 `－`） | **半角 `- ` 可触发**；全角 `－`/`＋`/`＊` 不能 | 无 |
| `1. ` 有序列表 | `/^(\d+)\.\s$/`（[extension-list/dist/index.js:777](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-list@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0__@tiptap+pm@3.25.0/node_modules/@tiptap/extension-list/dist/index.js#L777)） | `1。`（U+3002）或 `1、`（部分输入法智能转 `.`） | **产出 `1。` / `1、` 时不能** | 无 |
| `# ` 标题 | `/^(#{1,level})\s$/`（[extension-heading/dist/index.js:77](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-heading@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0_/node_modules/@tiptap/extension-heading/dist/index.js#L77)） | Shift+3 通常为半角 `#`（全角下为 `＃`） | **半角 `# ` 可触发**；全角 `＃` 不能 | 无 |
| `---` 分隔线 | `/^(?:---\|—-\|___\s\|\*\*\*\s)$/`（[extension-horizontal-rule/dist/index.js:72](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-horizontal-rule@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0__@tiptap+pm@3.25.0/node_modules/@tiptap/extension-horizontal-rule/dist/index.js#L72)） | `-` 键出 `---`；但误按 Shift+`-` 出破折号 `——`（两个 U+2014） | **半角 `---` 及英文 Smart Dash `—-` 可触发**；中文 `——` / `－－－` 不能 | 仅兼容英文 `—-`，无中文 `——` 兼容 |
| `- [ ] ` / `[ ] ` 任务列表 | Tiptap `/^\s*(\[([( \|x])?\])\s$/`（[extension-list/dist/index.js:919](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-list@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0__@tiptap+pm@3.25.0/node_modules/@tiptap/extension-list/dist/index.js#L919)）+ 自定义 `/^(?:\[\s*([xX]?)\]\|【\s*([xX]?)\s*】)$/` 绑 `Space`（[markdown-editor-shortcuts.ts:56-79](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-editor-shortcuts.ts#L56-L79)） | `【】` / `- 【】` | **行首直接敲 `【】`+空格可触发**；但若先敲 `- ` 进无序列表再敲 `【】`+空格，因 `$from.depth !== 1` **失效**；先敲 `- ` 再敲英文 `[ ] ` 则会变成**二级嵌套**任务项 | **全仓库唯一一处全角兼容（`【】`/`【x】`）**，但仅限顶层空段落 |

---

## 二、 Markdown 支持现状全景盘点（任务 2）

| 能力维度 | 评估结论 | 现状说明与边界缺陷 | 代码证据（文件:行号） |
| :--- | :---: | :--- | :--- |
| **1. 输入快捷语法** | **部分支持** | 支持基础 ASCII Markdown 输入规则及顶层 `【】`+空格；**缺口**：无 `·`/`1。`/`》` 等中文标点兼容、粗斜删在中文行内无前导空格时不触发、无 `[文字](url)` 链接输入规则、无 `\|a\|b\|` 建表输入规则、无 `/` 斜杠命令菜单。 | [MarkdownEditor.tsx:251-283](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L251-L283)、[markdown-code-mark.ts:9-13](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-code-mark.ts#L9-L13)、[markdown-editor-shortcuts.ts:56-79](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-editor-shortcuts.ts#L56-L79) |
| **2. 渲染与所见即所得** | **部分支持** | 飞书/Notion 式纯富文本实时渲染（光标进入不展开 `#`/`**` 源码符）；支持行内代码叠加粗斜体/链接（`**\`x\`**`）、原生 HTML 块隔离为 `markdownLiteralBlock` 原文编辑；**缺口**：遇到 Frontmatter、脚注、MDX、Directive 直接判定 `safeToEdit: false` 拦截富文本渲染。 | [MarkdownEditor.tsx:659-683](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L659-L683)、[markdown-code-mark.ts:32-56](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-code-mark.ts#L32-L56)、[markdown-html-blocks.ts:35-66](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-html-blocks.ts#L35-L66)、[markdown-literal-block.ts:4-22](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-literal-block.ts#L4-L22) |
| **3. 保存回写保真（round-trip）** | **已支持** | **最强项**：未改动顶层块与未改动表格字节级原样恢复（保留原文档 `__`、`*` 列表符、表格排版与末尾换行）；打开和保存前双端校验 16 类结构签名，异常缩减或结构失配即拒绝落盘；表格列宽仅存本地视图状态不写文件。代价：已编辑块内连续多空行会折叠为单空行，且不支持语法时宁可阻断编辑。 | [markdown-codec.ts:597-635](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-codec.ts#L597-L635)、[markdown-codec.ts:888-914](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-codec.ts#L888-L914)、[markdown-codec.ts:1004-1060](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-codec.ts#L1004-L1060)、[markdown-codec.ts:1121-1139](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-codec.ts#L1121-L1139)、[markdown-save-guard.ts:16-45](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-save-guard.ts#L16-L45) |
| **4. 粘贴（网页 / VSCode / 纯 Markdown）** | **部分支持** | ① **网页 HTML / 截图文件**：已支持（图片自动落盘为文档资源）；② **VSCode 代码**：已支持（读 `vscode-editor-data` 自动建对应语言代码块，但复制 VSCode `.md` 源码可能被误包成 `markdown` 代码块）；③ **纯 Markdown 文本**：**块级未支持**！`@tiptap/markdown` 无粘贴解析器，右键粘贴也未传 `{ contentType: 'markdown' }`，粘贴多行 `# 标题`/```` ```代码 ````/表格会变成纯文本并被加上 `\` 反斜杠转义。 | [MarkdownEditor.tsx:299-307](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L299-L307)、[MarkdownEditor.tsx:563-566](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L563-L566)、[extension-code-block/dist/index.js:281-311](file:///Users/apple/Desktop/cclink-studio/node_modules/.pnpm/@tiptap+extension-code-block@3.25.0_@tiptap+core@3.25.0_@tiptap+pm@3.25.0__@tiptap+pm@3.25.0/node_modules/@tiptap/extension-code-block/dist/index.js#L281-L311)、[@tiptap/markdown/dist/index.js:945-946](file:///Users/apple/Desktop/cclink-studio/node_modules/@tiptap/markdown/dist/index.js#L945-L946)、[@tiptap/markdown/dist/index.js:1289-1388](file:///Users/apple/Desktop/cclink-studio/node_modules/@tiptap/markdown/dist/index.js#L1289-L1388) |
| **5. 代码块（语言 / 高亮 / 复制）** | **部分支持** | ① **高亮**：`lowlight(common)` 支持约 37 种语言及深浅主题着色；② **语言选择**：无块上悬浮选择器，仅光标入块时在顶部工具栏显示硬编码的 10 种语言下拉框（缺 Go/Rust/Java/C++/Swift 等，不可自定义输入），且 `defaultLanguage: 'plaintext'` 与下拉框 `<option value="">` 不一致，新建无语言代码块保存会写出 ```` ```plaintext ````；③ **一键复制**：**未支持**（聊天面板 `ConversationMarkdown` 反倒已有复制按钮）。 | [MarkdownEditor.tsx:113](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L113)、[MarkdownEditor.tsx:265-270](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L265-L270)、[EditorToolbar.tsx:323-348](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/EditorToolbar.tsx#L323-L348)、[ConversationMarkdown.tsx:248-288](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/common/ConversationMarkdown.tsx#L248-L288) |
| **6. 表格** | **已支持** | 飞书级体验：悬浮行列手柄、拖拽调整行/列顺序、边框 `+` 插入、底/右侧追加条、列对齐、`Tab` 跳格与末尾增行、`Enter` 上下跳格、`Option+Enter` 单元格内 `<br>` 换行保真、单元格图文混排、框选复制为 TSV 直粘飞书/Excel、列宽本机记忆。仅缺键盘输入 `\|a\|b\|` 自动建表。 | [MarkdownTableControls.tsx:172-512](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/MarkdownTableControls.tsx#L172-L512)、[markdown-table-ops.ts:264-457](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-table-ops.ts#L264-L457)、[markdown-table-breaks.ts:82-105](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-table-breaks.ts#L82-L105)、[markdown-table-commands.ts:30-188](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/context-actions/domains/markdown-table-commands.ts#L30-L188) |
| **7. 图片** | **已支持** | 支持文件导入/粘贴/拖入自动存为文档相对资源、另存为同步迁移资源、块级与行内图片混排、右下角拖拽调宽（写为严格 `<img src alt width>` 与 Typora/GitHub 互通）、视口懒加载与大图体积保护、双击灯箱原图、选中复制图片像素、缺失资源检查。限制：未保存新文档不可粘本地图；调宽后按设计舍弃 `title`。 | [MarkdownEditor.tsx:179-191](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L179-L191)、[MarkdownEditor.tsx:588-610](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L588-L610)、[MarkdownEditor.tsx:870-884](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L870-L884)、[MarkdownImage.tsx:58-105](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/MarkdownImage.tsx#L58-L105)、[MarkdownImage.tsx:271-303](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/MarkdownImage.tsx#L271-L303)、[markdown-sized-image.ts:41-92](file:///Users/apple/Desktop/cclink-studio/src/shared/markdown-sized-image.ts#L41-L92) |
| **8. 任务列表** | **已支持** | 支持多级嵌套、勾选交互与删除线、`Tab`/`Shift+Tab` 升降级、非标缩进与空任务项解析修复；边界瑕疵是先敲 `- ` 成列表后再敲 `[ ] ` / `【】 ` 不能原地转为一级任务列表。 | [MarkdownEditor.tsx:274-275](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L274-L275)、[markdown-codec.ts:746-857](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-codec.ts#L746-L857)、[markdown-editor-shortcuts.ts:56-79](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-editor-shortcuts.ts#L56-L79) |
| **9. 数学公式** | **部分支持** | **无 KaTeX/MathJax 渲染**，仅按普通文本展示并给出黄色诊断提示；但编解码层实现了 `$...$` / `$$...$$` 内部特殊符号（`_`、`*` 等）的转义隔离与回写还原，保证保存不丢公式。 | [markdown-codec.ts:261-267](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-codec.ts#L261-L267)、[markdown-codec.ts:637-737](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-codec.ts#L637-L737)、[markdown-codec.ts:915-964](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-codec.ts#L915-L964) |
| **10. Mermaid** | **未支持** | 未引入 `mermaid` 库；块扫描器虽识别 ` ```mermaid `，但编辑器内仅作普通纯文本代码块展示，无图表渲染与预览。 | [package.json:106-188](file:///Users/apple/Desktop/cclink-studio/package.json#L106-L188)、[markdown-codec.ts:156](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-codec.ts#L156) |
| **11. 脚注** | **未支持** | 命中 `/^\s*\[\^[^\]]+\]:/m` 直接报 `error` 阻断富文本打开（普通项目进只读阻断页，仅 `diary` 项目与 `compact` 嵌入页自动切源码）。 | [markdown-codec.ts:105](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-codec.ts#L105)、[markdown-codec.ts:268-274](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-codec.ts#L268-L274)、[MarkdownEditor.tsx:782-790](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L782-L790)、[MarkdownEditor.tsx:1221-1234](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L1221-L1234) |
| **12. 链接** | **部分支持** | 支持 `⌘K`/工具栏编辑弹窗、输入裸 URL 自动成链、选中文字粘贴 URL 自动成链、点击在内置浏览器新标签打开、右键复制链接地址；**缺口**：手敲 `[文字](url)` 不转链接；弹窗只能填地址不能填显示文字（**空选区按 `⌘K` 填地址点应用不会插入任何可见链接**）；无 `#锚点`、相对 `.md` 文件跳转及 `[[双链]]`。 | [MarkdownEditor.tsx:282](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L282)、[MarkdownEditor.tsx:329-335](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L329-L335)、[MarkdownEditor.tsx:1406-1447](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L1406-L1447)、[markdown-editor-shortcuts.ts:22-25](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-editor-shortcuts.ts#L22-L25) |
| **13. 源码模式切换** | **部分支持** | 工具栏支持 `切到源码` / `切到正文` 并共享同一 `EditorStore` 缓冲区；**缺口**：无切换快捷键（如 `⌘/`）；源码编辑器仅是裸 `<textarea>`（无行号、无高亮、无分栏预览）；未保存虚拟文档与 `compact` 正常态无切换按钮；切换不保持光标行号同步；预检查阻断页上无“切到源码”按钮。 | [ContentPresentationBar.tsx:72-86](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/ContentPresentationBar.tsx#L72-L86)、[SourceTextEditor.tsx:462-503](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/SourceTextEditor.tsx#L462-L503)、[content-presentation.ts:23-28](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/utils/content-presentation.ts#L23-L28)、[MarkdownEditor.tsx:1344-1358](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L1344-L1358) |
| **14. 搜索** | **部分支持** | `⌘F` 支持正文和源码页内查找、计数高亮与 `Enter`/`Shift+Enter` 跳转；**缺口**：无查找替换（Replace）、无大小写/全词/正则开关；且 `resolveFindSurface` 漏了 `workspace-home` 分支，导致 My Space 嵌入编辑器内按 `⌘F` 失效。 | [MarkdownEditor.tsx:395-445](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L395-L445)、[MarkdownEditor.tsx:1256-1307](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L1256-L1307)、[markdown-search.ts:27-68](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-search.ts#L27-L68)、[workbench-commands.ts:15-33](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/bootstrap/commands/workbench-commands.ts#L15-L33) |
| **15. 键盘快捷键** | **已支持** | 窗口级统一路由、支持自定义改键、屏蔽 Tiptap 硬编码旧键位、忽略 IME `isComposing`，覆盖标题/粗斜删/行内代码/列表/引用/代码块/时间戳/`⌘L` 添加到会话/表格行列操作。仅缺切换源码快捷键与源码模式下的 Markdown 格式热键。 | [markdown-commands.ts:18-143](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/bootstrap/commands/markdown-commands.ts#L18-L143)、[markdown-editor-shortcuts.ts:337-411](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/markdown/markdown-editor-shortcuts.ts#L337-L411)、[use-shortcut-router.ts:213](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/features/shortcuts/use-shortcut-router.ts#L213) |
| **16. 工具栏可发现性** | **部分支持** | 按钮 `title` 动态拼装当前快捷键，选区右下角浮现 `添加到会话 ⌘L`；**缺口**：图标使用抽象单字符（`▧` 图片、`▦` 表格、`{}` 代码块、无横线的 `S` 删除线）辨识度低；无选中悬浮气泡栏（Bubble Menu）；`compact` 模式砍掉了标题/代码块/引用/行内代码入口；无大纲与查找按钮。 | [EditorToolbar.tsx:80-88](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/EditorToolbar.tsx#L80-L88)、[EditorToolbar.tsx:124-226](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/EditorToolbar.tsx#L124-L226)、[EditorToolbar.tsx:249-253](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/EditorToolbar.tsx#L249-L253)、[MarkdownEditor.tsx:1504-1535](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L1504-L1535) |

---

## 三、 对照主流产品（Typora / Obsidian / Notion / 飞书文档）最影响中文用户的缺口（任务 3）

1. **中文输入法无缝输入断层（对比飞书文档 / Typora）**：
   - 中文用户写作时极少为敲一个符号专门按 Shift 切英文。当前除 `【】` 外，代码块 `···`、有序列表 `1。`、引用 `》` 全部撞墙；尤其是**中文无空格分词导致句子中间的 `**加粗**`、`*斜体*` 失效**，违背所有主流编辑器直觉。
2. **AI 工作流核心动作——粘贴纯文本 Markdown 块级塌陷（对比四款竞品全量标配）**：
   - Studio 用户高频把外部大模型回复、终端输出、微信发来的 Markdown 片段粘进编辑器。四款竞品都能把纯文本 Markdown 还原为标题、代码块和表格，而 Studio 会粘成死文本并在保存时刷满反斜杠 `\`。
3. **存量中文技术博客/笔记的“开门羹”阻断（对比 Obsidian / Typora）**：
   - 国内技术文章（掘金/公众号草稿/Hexo/VitePress）与 Obsidian 笔记普遍带顶部 YAML Frontmatter（`---`）或文末脚注 `[^1]`。竞品均将 Frontmatter 渲染为顶部属性区并正常编辑正文，而 Studio 直接拒绝渲染整篇文档，且非日记项目连页面中央的“切到源码”按钮都没有。
4. **免切输入法的 `/` 斜杠菜单与就近悬浮工具栏缺失（对比飞书文档 / Notion）**：
   - 飞书与 Notion 用户习惯在不切输入法时敲 `/代码`、`/表格` 插入块，选中文字即刻在光标上方点加粗/链接/AI 改写；Studio 只能眼球上移去顶部找 `▧`、`▦`、`{}` 符号，且 My Space 嵌入页连代码块按钮都被裁掉了。
5. **技术文档阅读与复用细节落差（对比 Typora / Obsidian / 飞书）**：
   - 主编辑器代码块没有右上角语言角标与一键复制、新建代码块污染 ```` ```plaintext ````、无侧边大纲目录（TOC）、无 Mermaid 流程图与 KaTeX 公式预览。

---

## 四、 产品改进建议（按 P0 / P1 / P2 排序，任务 4）

> 约束检查：**P0 共 3 条**；所有建议均不破坏现有 `WebAffair` / `EditorStore` 单一状态所有者与保存守卫边界。

### P0（最高优先，直接修复高频输入与 AI 粘贴断裂，共 3 条）

#### P0-1：代码块快捷输入全链路修复（中文反引号兼容 + 语言名放宽 + 空语言干净回写）
- **用户可验收的动作**：
  1. 在中文输入法（中文标点）下，于空行输入 `···`（3 个 U+00B7）或 `｀｀｀`（3 个 U+FF40），或带语言名 `···ts` / ` ```c++ ` / ` ```c# ` 后按**回车或空格**，立即转为对应语言的代码块；紧按一次 `⌘Z`（或空块 `Backspace`）可退回原文本。
  2. 在正文任意位置或行首输入中文省略号 `……`（Shift+6，U+2026）或 `...` 后按回车，**保持原样，绝不误变代码块**。
  3. 新建未选语言的代码块保存后，磁盘文件写出干净的 ```` ``` ```` 而非 ```` ```plaintext ````。
- **预计工作量**：**小**
- **风险与防控**：
  - *误触发风险*：严格限制**仅限段落行首（`^`）**且精确匹配 3 个连续 `·` 或 `｀`，严禁将 U+2026 `…` 纳入规则，防止正文写“未完待续……”回车时误变代码块；同时处理 IME `compositionend` 紧跟 `Enter` 的时序。
  - *Round-trip 风险*：InputRule 落入标准 `codeBlock` 节点，序列化始终输出标准 ASCII ```` ``` ````，不会把全角字符写进围栏；将 `defaultLanguage` 改为 `null`（或空串不输出 `plaintext`）与现有 `normalizeCodeBlockLanguage`（已视 `plaintext` 与空串等价）完全兼容。

#### P0-2：中文语境快捷语法打通（解除粗斜删 CJK 前导空格限制 + 受控行首全角块级触发 + `- [ ]` 原地转待办）
- **用户可验收的动作**：
  1. 中文连续输入 `核心结论是**不改文件**且*只读*`（汉字与 `*` 间无空格），敲完闭合 `*` 立即变为粗体/斜体。
  2. 中文输入法下行首输入 `1。` + 空格变为有序列表 `1. `；行首输入 `》` 或 `＞` + 空格变为引用块；紧按 `Backspace` 可撤销回原文 `1。 ` / `》 `。
  3. 行首先输入 `- ` 变成无序列表项后，紧接着输入 `[ ] ` 或 `【】 `，该列表项**原地替换为一级任务复选框**（保存为 `- [ ] `，而非嵌套 `- - [ ] ` 或残留 `【】`）。
- **预计工作量**：**小 ~ 中**
- **风险与防控**：
  - *误触发风险*：① 仅对 `**bold**`、`*italic*`、`~~strike~~` 放开 CJK 前导字符，**保留 `_italic_` / `__bold__` 的词边界限制**，防止英文变量名 `user_id_list` 误变斜体；② **不建议对任意两个 `·` 包裹纯中文做行内代码自动触发**（否则“卡尔·马克思·恩格斯”会误变行内代码；行内全角仅兼容 `｀code｀`，或对 `·code·` 严格限制内容含 ASCII 字符且无中文人名模式）；③ 中文破折号 `——`（两个 U+2014）在正文极常见，**切勿敲一下 Shift+`-` 就变分隔线**，仅在行首输入 `———`（连敲 3 个 `-` 的全角态 `－－－`）或 `——-` 时触发且支持 `Backspace` 撤销。
  - *Round-trip 风险*：低，所有产物均为既有标准节点，回写全为标准半角 GFM。

#### P0-3：纯文本 Markdown 智能粘贴（打通 AI / 终端 / 跨应用复制闭环）
- **用户可验收的动作**：
  1. 复制一段不含 `text/html` 的多行纯文本 Markdown（含 `# 标题`、```` ```python ```` 代码块、`| 表头 |` 表格、`- [ ] 待办`），在富文本编辑器内按 `⌘V` 或右键“粘贴”，直接渲染为对应富文本结构，保存后磁盘无多余 `\` 转义。
  2. 光标位于代码块内部按 `⌘V`，或使用“粘贴为纯文本（`⇧⌘V`）”时，保持字面纯文本不解析。
- **预计工作量**：**中**
- **风险与防控**：
  - *误触发风险*：仅当剪贴板无富文本 HTML（或 VSCode 剪贴板 `mode === 'markdown'`）、光标不在 `codeBlock`/`code` 内、且文本命中明确的多行/块级 Markdown 特征时才走 Markdown 解析；单次粘贴作为独立历史事务，按一次 `⌘Z` 即可退回。
  - *Round-trip 与保存守卫风险*：**严禁直接调用裸 `editor.markdown.parse(text)` 插入**！必须复用 `parseMarkdownEditorDocument` 的完整修复管线（HTML literal 隔离、表格 `<br>` 掩码、空列表项补全、行内图片拆分、数学公式保护），否则粘入含 `<br>` 或裸 HTML 的片段会触发 `inspectMarkdownEditorBeforeSave` 报错拦截保存。

---

### P1（重要体验补齐，消除阻断与高频交互摩擦）

#### P1-1：YAML Frontmatter 非破坏性保留 + 预检查阻断页“一键切到源码”
- **用户可验收的动作**：① 打开顶部含 `--- ... ---` Frontmatter 的 `.md` 文件，顶部展示折叠/只读的元数据块，下方正文可正常富文本编辑，保存后顶部 Frontmatter 字节级原样写回；② 打开含脚注/MDX 等暂不支持语法的文档进入保护提示页时，页面直接提供“切到源码模式编辑”按钮。
- **预计工作量**：**中**
- **风险与防控**：剥离顶部 Frontmatter 送入 Tiptap 时，必须同步维护 `sourceLineOffset`（[MarkdownEditor.tsx:510-518](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L510-L518) 已有偏移基础），确保选区“添加到会话”的 `L起-L止` 行号与磁盘真实行号完全一致，防止 Agent 改错行。

#### P1-2：代码块 NodeView 升级（右上角语言选择 + 一键复制）与链接弹窗/输入补全
- **用户可验收的动作**：① 代码块右上角悬浮显示语言选择器（覆盖 `lowlight` 全量常用语言 + `mermaid` 并支持搜索/自定义输入）与“复制”按钮；② 空选区按 `⌘K` 时弹窗支持同时输入“显示文本 + 链接地址”并插入链接；正文中手敲 `[文字](https://...)` 自动转为超链接。
- **预计工作量**：**小 ~ 中**
- **风险与防控**：NodeView 仅增强视图层，不改文档 Schema，零 round-trip 风险；注意在保护只读态下保留“复制”可用但禁用语言修改。

#### P1-3：`/` 斜杠命令菜单、选中悬浮气泡栏（Bubble Menu）与工具栏可读性优化
- **用户可验收的动作**：① 行首或空行输入 `/` 弹出块菜单，支持拼音/中文/英文过滤（如输入 `/代码` 或 `/code` 回车插入代码块，无需切输入法）；② 选中文本就近出现轻量格式气泡栏；③ 顶部工具栏替换为清晰 SVG 图标，并为“切到源码/切到正文”提供 `⌘/` 快捷键（同时在 `compact` 工具栏补回标题与代码块入口）。
- **预计工作量**：**中**
- **风险与防控**：正文中输入文件路径 `/Users/...` 极常见，斜杠菜单**绝不能吞掉 `/` 字符**，无匹配项或输入空格/`Esc` 立即静默收起；气泡栏需避让表格悬浮手柄与图片缩放手柄。

#### P1-4：补齐查找替换（Find & Replace）并修复 My Space 嵌入页 `⌘F` 失效
- **用户可验收的动作**：① 在正文和源码模式下按 `⌥⌘F`（或展开查找栏）可执行单次“替换”与“全部替换”，且一次 `⌘Z` 可撤销整批替换；② 在 My Space（今天/日记/计划）嵌入编辑器内按 `⌘F` 正常弹出查找栏。
- **预计工作量**：**小 ~ 中**
- **风险与防控**：富文本替换需用 ProseMirror 同一 `Transaction` 逆序执行 `tr.insertText`，保留被替换区间原有的粗体/链接等行内 Mark，避免跨块选区替换破坏节点约束。

---

### P2（进阶竞争力，面向长文与专业技术写作）

#### P2-1：文档大纲目录（Outline / TOC）与正文/源码切换定位同步
- **用户可验收的动作**：可展开文档 H1~H6 目录树点击跳转并高亮当前阅读章节；点击“切到源码/切到正文”时自动滚到切换前所在段落/行号附近。
- **预计工作量**：**中**
- **风险与防控**：纯视图层派生数据，零 round-trip 风险。

#### P2-2：Mermaid 图表与 KaTeX 数学公式“预览 + 点击改源码”双态渲染
- **用户可验收的动作**：打开含 ` ```mermaid ` 与 `$...$` / `$$...$$` 的文档自动渲染流程图与数学公式；点击图表或公式原地展开源码编辑，失焦恢复渲染，磁盘 `.md` 原文不变。
- **预计工作量**：**大**
- **风险与防控**：`mermaid` 与 `katex` 体积较大，必须按需动态 `import()` 懒加载；渲染层只读消费节点文本，绝不回写 SVG/HTML 到文档模型以保 round-trip 安全。

#### P2-3：源码模式编辑器升级（语法高亮、行号、基础快捷键对齐）
- **用户可验收的动作**：切到源码模式时具备行号、Markdown 语法着色，且支持 `⌘B` / `⌘I` / `⌘K` / `Tab` 缩进。
- **预计工作量**：**中 ~ 大**
- **风险与防控**：若替换 `<textarea>` 为轻量 CodeMirror 6，需控制包体积并复用统一上下文菜单注册契约（`registerEditorContextSurface`）。

---

## 五、 静态读码未能确认、需真机验证的点（任务 5）

1. **各主流中文输入法在 Electron 43（Chromium）下的真实键码与 `composition` 时序差异**：
   - 需在 macOS（系统简体拼音、微信输入法、搜狗输入法）及 Windows（微软拼音）真机分别实测：敲击物理反引号键时，究竟是直接派发 `insertText("·")`（不进 `composition`），还是触发 `compositionstart -> compositionend`，以及连续敲三下时哪些输入法会通过候选词联想把 `···` 合并成 `…` / `……`；组字态下按 `Enter` 上屏时 `@tiptap/core` 的 `setTimeout(0)` 补偿是否稳定拿到最新光标选区。
2. **从飞书文档 / Notion / 微信公众号后台直接复制粘贴复杂富文本的保真度**：
   - 浏览器剪贴板同时含复杂 `text/html`（嵌套 `div`、自定义 `data-*`、单元格内多段落、防盗链外链图）与 `text/plain` 时，ProseMirror `parseHTML` 消化后是否会偶发触发 `inspectMarkdownEditorBeforeSave` 的 `structural-roundtrip-mismatch` 导致保存报错，需真机实测。
3. **从 VSCode 复制 `.md` 文件片段粘贴进 Studio 的实际表现**：
   - 需真机验证在 VSCode 打开 Markdown 文件复制多行正文并粘贴到 Studio 富文本编辑器时，`codeBlockVSCodeHandler` 读取 `vscode-editor-data`（`mode: "markdown"`）是否会抢先拦截并把整段正文错误塞进一个 ```` ```markdown ```` 代码块。
4. **长篇复杂 Markdown（> 3,000 行 / 多表格多代码块）下中文快速连续输入的帧率**：
   - 代码显示 [MarkdownEditor.tsx:379-387](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L379-L387) 与 [MarkdownEditor.tsx:484](file:///Users/apple/Desktop/cclink-studio/src/renderer/src/components/workbench/MarkdownEditor.tsx#L484) 在**每次文本变更（`onUpdate`）及每次光标移动（`onSelectionUpdate`）**时都会同步执行 `editor.getMarkdown()` 全文档序列化 + `normalizeMarkdownEditorOutput` + 块扫描。长文档下中文拼音高频上屏是否存在主线程卡顿，需真机压测确认。
