# 对 Claude 审视稿（`claude-review.md`）的反向审稿

> **历史评审与设计**　保留本轮讨论与原型供对照。当时采纳的范围见[ADR 0056](../../../decisions/0056-affairs-as-markdown-engineering.md)。

> 日期：2026-12-13 · 作者：agy · 审稿对象：[`../claude-review.md`](../claude-review.md)（重点为第六节 5 个回答，并核对前五节全部代码引用与判断）
> 已定前提（不可推翻）：以事务为核心、不以对话上下文为核心；Markdown 为事务本体；事务是通用的，调研只是其中一种。
> 审稿范围声明：本次核对基于本审稿工作区副本中的源码与文档；副本未包含的文件（如 `MarkdownEditor.tsx`、`editor-store.ts`、`owner-tool-policy.ts`、`owner-affair-write-guard.ts`）均在正文明确标注「未能核对」，不作猜测。

---

## 〇、结论先行：总体判断与最严重的 3 个问题

### 总体判断

先认账：Claude 在前五节里抓住了两份原稿里**真实且致命的盲点**——尤其是 **C1（Studio 富文本编辑器拒绝 frontmatter）**、**C2（局部无损改写难度）**、**C3（门禁可被执行者改测试绕过）**、**C5（多写入者并发污染工作树）**、**C10（内置模板写死 `pnpm` 命令）** 以及**第四节（事务间关联未建模）**。这些批评有确凿源码证据，原稿确实漏了，必须认。

但进入第六节“对 5 个问题的尝试回答”后，Claude 的方案**经不起同样的代码级拷问**：5 个回答里 **2 个直接反对（回答 1、回答 3），3 个仅部分同意（回答 2、回答 4、回答 5），0 个可以原样落地**。原因不是方向不对，而是 Claude **用想象中的代码边界替代了 Studio 真实运行时的硬约束**——一边为了绕开 frontmatter 把机器字段塞进更脆弱的 YAML 代码块与裸锚点，一边把极其沉重的 git worktree 说成“只是把可写根目录换到隔离目录”，同时漏掉了 macOS Seatbelt 沙箱、全局自动保存、权限模式死锁、重启回执丢失等 6 项真正会让新架构当场卡死的底层约束。

### 5 个回答判定总览

| # | Claude 的回答摘要 | 判定 | 一句话理由 |
| --- | --- | --- | --- |
| 1 | 不用 frontmatter，机器字段放固定标题下 ```` ```yaml ```` 块；状态不写文件由主进程推导 | **反对** | 误读 `markdown-codec` 保护边界；1.5 秒自动保存会把半截 YAML 写坏致事务变只读；状态不落盘违背“离开 Studio 仍可读懂 Markdown 本体”的前提 |
| 2 | 按“人主写 / 机器主写 / 共写”三分文件；按 `[#o1]` 锚点局部改写 | **部分同意** | 同意三分归属与“绝不整份重生成”；反对裸 `[#o1]`（Tiptap 会转义成 `\[#o1\]`）、忽视 `markdown-autosave` 缺事务只读豁免，且“保留多余空行/HTML 注释”与 Studio 编辑器自身行为冲突 |
| 3 | 写代码事务默认开独立 git worktree，事务文件留在主工作区 | **反对** | 严重误判 `owner-runtime` / `owner-tool-authority` 现状；与 ADR 0049（Seatbelt 禁 `file-link`/禁网/护 `.git`）、ADR 0052（登记表可读边界）、ADR 0053（`交办/` 进 Git 后双份副本冲突）及未提交代码场景全面撞车 |
| 4 | 自动验收器只能推到“核验通过，待你验收”；开工跑基准门禁，改测试文件即降级 | **部分同意** | 同意诚实披露“证明了/没证明”及篡改门禁配置/删改旧测试需标红；反对一刀切要求所有一次性事务（含运维派生的大量小修与只读子事务）强制人工点确认，也反对“凡改测试文件即告警”的误报机制 |
| 5 | 事务关联只有“派生”和“阻塞”，写相对路径，主进程补反向链接 | **部分同意** | 同意只保留两种关系且不造子事务层级；反对以易碎相对路径做机器主键（违背 ADR 0053 改名/移动不影响身份，且示例含空格违反 CommonMark）、反对主进程跨事务直接改写对方人主写 `事务.md` |

### 最严重的 3 个问题

1. **问题一（架构碰撞最深）：回答 3 把 worktree 轻描淡写成“换个可写根目录”，实际上与 ADR 0049 / 0052 / 0053 及 `owner-runtime` / `owner-tool-authority` 全面冲突。**
   - 代码事实：`owner-runtime.ts:372` 与 `owner-tool-authority.ts:50-56, 70` 把执行会话 `cwd` 锁死在事务目录、`writableSubdirs` 锁死在 Bot 绑定项目根下（`owner-write-directories.ts:5-15`）；更重要的是 `macos-owner-command.ts:47, 101, 221, 259` 的 Seatbelt 沙箱**明令 `(deny default file-link)`、`(deny network*)`、50 秒超时、32 KiB 输出上限**，且 ADR 0049 明令保护 Git 元数据——`pnpm install` 在 worktree 里既不能联网也不能用硬链接，主进程在沙箱外替它跑 `pnpm install` 又会直接以宿主全权执行不可信仓库的 `postinstall` 脚本（违背 `docs/architecture.md:79-82`）。再叠加 `交办/` 一旦进 Git 就会在 worktree 里检出第二份陈旧副本、未提交改动进不去 worktree、worktree 放项目外被 ADR 0052 挡住读不到 Diff，“默认 worktree”根本不是轻量方案。
2. **问题二（前提自相矛盾）：回答 1 + 2 的“YAML 代码块 + 状态不写文件 + 裸 `[#o1]` 锚点”既不能在 Studio 编辑器里真正无损，也让脱离 Studio 后的 Markdown 变成“必须靠主进程翻译才能看懂的半成品”。**
   - 一方面，`markdown-codec.ts:1060-1088` 显示 Tiptap 会把正文里的裸 `[#o1]` 转义成 `\[#o1\]`，`collapseSerializerBlankLines`（`:1150-1165`）会删掉多余空行，而 `markdown-autosave.ts:7, 10-21` 在用户编辑 ```` ```yaml ```` 停顿 1.5 秒后就会把未写完的坏 YAML 落盘触发只读锁死。
   - 另一方面，把状态彻底赶出文件、只靠主进程从 `进度.md` + `记录.md` + 关联事务推导，意味着 Studio 关闭后在 GitHub/Finder/VS Code 里打开一个事务目录，人根本无法一眼判断它是“待确认 / 执行中 / 已暂停 / 被阻塞 / 待验收 / 已关闭”，直接违背“Markdown 为事务本体”的已定前提。
3. **问题三（整套体系最大的真实盲区）：Claude 在 C1–C11 之外完全漏掉了 Studio 底层执行链的 6 个硬约束，最致命的是“沙箱 + 权限组合 + 定时任务服务 + 多运行时”四重卡死。**
   - 即便按 Claude 的 5 个回答全部改完，真实代码事务和持续运维照样跑不起来：`macos-owner-command.ts:33-71, 221, 259` 挡住了 `$HOME` 下的 `pnpm/nvm/volta/cargo`、50 秒以上的构建与 32 KiB 以上的测试日志；`agent-tool-authorization-broker.ts:312-355` 在默认 `auto-except-destructive` 模式或开启 `confirmAfterExternalRead` 时会逐项拦截写入与命令；`broker.ts:229-233` 把 `scheduledTaskPolicy` 锁死为只读，且 `scheduled-task-service.ts:137-140` 是全局单并发；`owner-runtime.ts:333` 对 `agy` 运行时硬编码关闭全部写工具；`owner-runtime.ts:67-68, 387-394` 的运行回执只存内存、重启即丢。

---

## 一、逐条审查 Claude 的 5 个回答

### 回答 1：核心文件不用 frontmatter，机器字段放进固定标题下的 yaml 代码块；状态不写进文件

**判定：反对**（仅同意“在编辑器未支持无损编辑前，不要把用户必须常改的文件锁死在不可编辑的 frontmatter 上”这一问题意识，反对他的具体解法。）

#### 证据与反驳

1. **Claude 误读了 `markdown-codec.test.ts:502` 的含义，高估了 Studio 编辑器对 YAML 代码块的安全性。**
   - Claude 称：“代码块本来就能编辑，编解码器对代码块有防丢内容保护（`markdown-codec.test.ts:502`）”（`claude-review.md:128`）。
   - 实际源码：`markdown-codec.test.ts:502-514` 测试的是 `analyzeMarkdown(before, after)`（在 `markdown-save-guard.ts:20-51` 的保存前复查阶段调用），它检查的是 **Tiptap 重解析时不把代码块清空**（`criticalStructureSignature` 比对 `codeBlocks` 数组，`markdown-codec.ts:401-407`）。它**完全不校验 YAML 语法、不防缩进被误改、不防用户在富文本里把 `yaml` 块拆坏**。
   - **更致命的 1.5 秒自动保存炸弹**：Studio 对工作空间内所有 `.md` 文件默认开启 1.5 秒防抖自动保存（`src/renderer/src/features/markdown/markdown-autosave.ts:7, 10-21, 80-90`；`docs/features/document-autosave.md:7, 15`）。当用户在 Studio 富文本编辑器里打开 `方案.md` 或 `事务.md` 修改 ```` ```yaml ```` 块时，因为代码块通过了 `analyzeMarkdown`（`safeToEdit: true, safeToSave: true`），只要思考停顿超过 1.5 秒，半截非法 YAML 就会被自动写盘。按 ADR 0053 §3（`0053:46-48`“不合法就只读”）与 Claude 回答 2，这件事务会在用户还没打完字时就当场报错并转只读。
2. **Claude 漏看了 Studio 编辑器现有的三处关键基础，把“改编辑器支持 frontmatter”说得过重。**
   - 现状本身就在写 frontmatter：今天 `src/main/owner/affair-documents.ts:71-82` 与 `src/main/owner/directory-files.ts:213, 236, 239` 生成的 `事务.md`、`事务配置.md`、`调度.md` 全都带 YAML frontmatter，预览时由 `src/renderer/src/features/owner/owner-document.tsx:8` 剥离。frontmatter 不是 agy 凭空塞进来的异物，而是 Studio 既有产物与富文本编辑器之间的历史债。
   - Studio 已有源码编辑面 `MarkdownSourcePane`（`src/renderer/src/features/markdown/markdown-source-pane.tsx:54-226`，基于 CodeMirror 6，支持无损纯文本编辑与行号；注：`MarkdownEditor.tsx` 本身未复制到本副本，对带 frontmatter 文件是否自动切源码模式**未能核对**）。
   - Studio 的 `markdown-codec.ts` 已经有两种成熟隔离机制：`stripCclinkMarkdownMetadata`（`markdown-codec.ts:2, 130, 220, 278, 364, 1101`，测试见 `markdown-codec.test.ts:256-264`）可在进入 Tiptap 前剥离受控元信息头；`protectMarkdownHtml` + `MarkdownLiteralBlock`（`markdown-html-blocks.ts:35-66`、`markdown-literal-block.ts:4-22`、`markdown-editor-document.ts:79, 88-95`）已演示如何把非富文本块无损保护为只读/原文块。把 frontmatter 按同等模式在编辑器边界保护（或仅在源码模式/结构化头区编辑）的改造成本，远小于把整个事务格式设计成依赖固定二级标题 + YAML 代码块的脆弱约定。
3. **“固定二级标题下的 ```` ```yaml ```` 代码块”在人机共写场景下反而更脆弱。**
   - 标题一旦被用户顺手改名（例如 `## 基本信息` 改成 `## 事务信息`）、改层级（`###`），或在正文里贴了一段示例 ```` ```yaml ````（代码开发/运维事务极常见！），定位逻辑就会歧义或失灵。
   - 在 `markdown-codec.ts:566-569`，`normalizeCodeBlockLanguage` 保留原始语言标识，`yaml` 与 `yml` 是不同字符串；用户手写成 `yml` 或省略语言标签都会触发解析失败。
   - 模板文件（如 `builtin/ops.md`、`user/release-check.md`）若把大量嵌套配置塞进正文里的 YAML 代码块，既失去了行业通用生态兼容性（GitHub / Obsidian / 静态站点 / IDE 均原生识别 frontmatter 折叠渲染），又在正文里暴露大段配置噪音，体验不如 frontmatter 自然。
4. **“状态不写进文件、由主进程推导”在 Studio 关闭后直接破坏“Markdown 为事务本体”的前提。**
   - 专项核查详见第二节第 2.3 小节：关闭 Studio 后，人打开目录无法从 `事务.md` 知道事务是草稿、等待确认、执行中、已暂停、被阻塞、待验收还是已关闭；且 `paused`、`closedAt`、本机授权是否漂移、跨事务阻塞、崩溃中断等状态，根本无法仅靠 `进度.md` + `记录.md` 的碎片事件让肉眼推导。
   - **这里还有一处内部引用错误**：Claude 在 `claude-review.md:130` 写“C11 里提到的‘`status` 写在人可改的文件里会出现两个事实源’的问题也就不存在了”，但回看 `claude-review.md:95-98`，C11 讲的是旧事务目录迁移，整篇 C1–C11 从未写过这句话。

---

### 回答 2：按“人主写 / 机器主写 / 共写”分三类文件，Studio 只做按锚点的局部改写

**判定：部分同意**

- **同意的部分**：
  1. 按“人主写 / 机器主写 / 共写”划清写入边界完全正确，切中了原稿 `product.md:42`（允许人和主进程同时整文件改写 `事务.md`）的竞态缺陷；
  2. 看板修改人主写文件时绝不能“解析成结构 → 整份重新生成”，必须做基于源码位置的局部改写，并配往返逐字节不变测试，这是守住“Markdown 为本体”的正确工程标准。

- **反对与指出的漏洞**：
  1. **裸锚点 `[#o1]`、`[#s2]` 在 Studio 编辑器里会被 Tiptap 转义破坏！**
     - 对比证据：原稿 `agy/product.md:100, 107` 写的是反引号包裹的行内代码 `` `[#o1]` ``、`` `[#s1]` ``，而 Claude 在 `claude-review.md:141, 194` 去掉了反引号，写成裸文本 `[#o1]`、`[#s2]`。
     - 代码铁证：`src/renderer/src/features/markdown/markdown-codec.ts:1060-1088` 的注释写得清清楚楚：“`Tiptap escapes even inactive inline punctuation`”，函数 `preserveTextEscapes` 专门处理 `\[`、`\]` 等转义（`:1065`）。但：
       - `restoreUntouchedMarkdownBlocks`（`:1096-1141`）按**顶层块**比对（`topLevelMarkdownBlocks`，`:1030-1042`），整个任务列表 `- [ ] [#o1] ...\n- [ ] [#o2] ...` 是**同一个顶层块**。用户只要在富文本编辑器里改了第 2 条的任意一个字，整个列表块就失配；
       - 兜底函数 `preserveTextEscapes` 只有在 `preserveInlineEscapes === true`（仅 `nativeMath` 路径传入，`:947`）**且** `blocks.length === referenceBlocks.length`（`:1121`）时才运行。用户只要顺手新增/删除一段文字，或者在列表里增删一条带 `[ ]` 的任务项，整张清单里的裸 `[#o1]` 就会被 Tiptap 序列化成 `\[#o1\]`！
       - 反观行内代码 `` `[#o1]` ``，由 `MarkdownCode`（`src/renderer/src/features/markdown/markdown-code-mark.ts:53-56`）解析为 `codespan` 并原样输出 `` `[#o1]` ``，且受 `criticalStructureSignature` 的 `inlineMarks` 保护（`markdown-codec.ts:539-540`）。
  2. **“保留多余空行和注释”与 Studio 自身编解码器直接矛盾。**
     - Claude 在 `claude-review.md:143` 要求往返测试覆盖“多余空行、注释、自定义段落、不同表格对齐”。
     - 实际源码：即使主进程 AST 局部改写保留了它们，只要用户在 Studio 编辑器里打开保存一次，`collapseSerializerBlankLines`（`markdown-codec.ts:1150-1165`）会**强制把代码块外的连续空行折叠成单个空行**；而 Markdown 里的 HTML 注释 `<!-- ... -->` 在 `analyzeMarkdown`（`:239-254`）直接报错 `unsupported-html`（“HTML 注释”），在 `analyzeEditableMarkdown`（`markdown-html-blocks.ts:18-30`、`markdown-literal-block.ts:15`）会被抽成刺眼的 `<pre>` 原文块。如果不先对齐编辑器语义，这条验收标准只在“永远不用 Studio 编辑器改”的纸面测试里成立。
  3. **“机器主写文件在编辑器里只读打开”在现有 `EditorStore` / 自动保存链路里并不存在。**
     - 现状的只读预览只存在于事务 Tab 内部的 `OwnerDocument`（`src/renderer/src/features/owner/owner-document.tsx:15-85`）。但按 ADR 0053，`交办/<标题>/进度.md`、`记录.md` 就在项目文件树里，用户随时会从左栏文件树直接点开进入普通 Markdown 编辑器。
     - 查看 `src/renderer/src/features/markdown/markdown-autosave.ts:10-21` 与 `docs/features/document-autosave.md:15`：`canAutoSave` 只排除虚拟文档、加载/保存中、错误和冲突，**没有任何基于路径或事务归属的只读保护**（`EditorStore` 与 `MarkdownEditor.tsx` 本身在副本中**未能核对**，但自动保存调度器已明确不含该判断）。如果不在文件打开与自动保存层补齐“事务机器区文件强制只读”，用户点开 `进度.md` 误敲一个空格，1.5 秒后就会自动落盘并触发“外部修改 → 事务转只读”的自我毁灭。
  4. **哈希变化后“重读重定位锚点再应用”有静默覆盖风险。**
     - `claude-review.md:142` 说写入前哈希变了就重读并重新对 `#o2` 应用改动。但如果用户刚才在编辑器里改的**正是 `#o2` 这一行**，主进程重读后静默套用看板旧操作，就会把用户刚敲的文字覆盖掉。正确做法必须是“比较目标锚点行本身的旧内容哈希（line-level CAS）”，只有目标行未变时才可自动重试，目标行已变必须停下提示冲突。
  5. **未回答自己留下的坑**：`claude-review.md:194` 承认用户删掉或重复 `[#o1]` 时局部改写会失败，但没给出确定策略。且结合回答 5（主进程要改写对方 `事务.md` 的 `## 关联`），回答 2 的边界在回答 5 里被自己打破了。

---

### 回答 3：会写代码的事务默认在独立 git worktree 里做，事务文件本身留在主工作区

**判定：反对**（反对把独立 worktree 作为“默认必选”方案；它只应是“多代码事务并行或用户显式要求隔离大改动”时的可选模式，而非默认。）

#### 证据与反驳

1. **Claude 对现有代码的判断严重失实。**
   - Claude 称：“已有基础：事务的可写子目录在运行时已经生效（`src/main/owner/owner-runtime.ts:357`、`src/main/owner/owner-tool-authority.ts:70`）。worktree 只是把‘可写根目录’从主工作区换到隔离目录”（`claude-review.md:156`）。
   - 核对真实源码，这不是“换个根目录”，而是要重写整条执行与鉴权链路：
     - `owner-runtime.ts:334-336, 356-359, 372`：执行会话的 `workspaceRef.path` 固定是 `worker.directory!.path`（事务目录），可写子目录是通过 `join(project!, dir)` 拼在 **Bot 绑定项目根**（`profiles.deskPath(worker.ownerId!)`）下的；
     - `owner-tool-authority.ts:37, 50-56`：鉴权层强校验 `cwd = a?.directory?.path ?? project` 且 `realpath(context.trustedWorkspace.rootPath) === cwd`，不符直接抛错“当前运行未绑定到负责 Bot 的项目或交办目录”；
     - `owner-tool-authority.ts:70` + `owner-write-directories.ts:5-15` + `desk-revision.ts:4-14`：`resolveWritableSubdirs(project, ...)` 把所有可写子目录锁死在 `project` 内部，拒绝 `..` 和绝对路径。
     - 如果按 Claude 方案把事务目录留在主工作区 `<main>/交办/<标题>/`，代码改动放在 `<worktree>`：那执行会话的 `cwd` 到底在哪？留在主工作区事务目录，则 `pnpm test` / `git diff` 跑在主工作区仓库里，完全没隔离；移到 `<worktree>`，则 `owner-tool-authority.ts:50-56` 直接报错，且同一执行会话必须跨两棵目录树同时拥有写权限（worktree 写代码 + 主工作区事务目录写 `中间结果/`/`产出/`），`owner-runtime.ts`、`owner-tool-authority.ts`、`affair-directory.ts:638-644` 全部要改写。
2. **与 ADR 0049（macOS Seatbelt 命令沙箱）正面撞毁——Claude 完全没检查这一层！**
   - 查看 `src/main/agent-core/backends/macos-owner-command.ts` 与 `docs/decisions/0049-macos-bot-command-sandbox.md:9`：
     - **worktree 的 `.git` 指针直接冲突**：git worktree 的 `<worktree>/.git` 是一个文件，指向 `<main-repo>/.git/worktrees/<name>`。在 worktree 内跑 `git status` / `git diff` / 提交，必须读写主仓库的 `.git/worktrees/` 和 `.git/objects/`；而 ADR 0049 明确要求沙箱阻止写入 Git 元数据，且 `macos-owner-command.ts:104-109` 禁止对所有祖先目录做 `file-write-unlink`。
     - **依赖安装无解**：Claude 轻描淡写“每个 worktree 都要装依赖，pnpm 有共享存储，比 npm 便宜”（`claude-review.md:154`）。但 `macos-owner-command.ts:47` 明写 **`(deny default file-link)`**（硬链接全禁，直接废掉 pnpm content-addressable store 的核心机制），`:101` 明写 **`(deny network*)`**，`:33-44` 的 `runtimeRoots` 不包含 `~/Library/pnpm/store` 或 `~/.local/share/pnpm/store`！如果在沙箱外由 Studio 主进程直接跑 `pnpm install`，就会以无沙箱全权限执行项目里不可信的 `postinstall` 脚本，直接击穿架构宪法第 2 条（`docs/architecture.md:79-82`）。
3. **与 ADR 0053（“交办文件就是项目文件”）和 ADR 0052（“项目登记表是唯一可信来源”）冲突。**
   - **Git 双副本灾难**：ADR 0053 §8（`0053:92`）允许用户把 `<项目>/交办/` 纳入 Git 版本管理（Claude 自己在 C7 里也把“方案、产出、记录进 Git”当作常规形态）。一旦 `交办/` 已提交进 Git，执行 `git worktree add` 就会**在 worktree 里检出一份旧的 `交办/<标题>/`**！于是同一件事务在磁盘上同时存在主工作区和 worktree 两份副本：Bot 在 worktree 里读到陈旧的 `方案.md`；合并 `交办/<事务名>` 分支时极易在 `交办/` 下产生合并冲突，甚至把主工作区较新的事务状态冲掉。
   - **worktree 放哪都撞边界**：放在 `<project>` 外面（如 `~/.cclink/worktrees/` 或兄弟目录），则违背 ADR 0052 §1（`0052:46-48`“工作台 renderer 永远读不到未登记目录里的文件”），工作台连打开 worktree 文件看 Diff 都读不到；放在 `<project>/.worktrees/` 里面，则会被 `owner-desk-files.ts:64`（`withinDeskRoot(files.workspace, path)`）默认视为 Bot 主聊天可写目录（除非把所有 worktree 动态塞进 `deniedRoots`，而每次改动 `deniedRoots` 又会触发 `owner-tool-authority.ts:71-85` 让运行中的主聊天直接报“交办目录已变化”！），且极易被用户的 `git add .` 或 ADR 0046 一键同步误卷入主分支。
4. **与 ADR 0039 并发守卫的真实实现脱节，且遗漏两个日常高频场景。**
   - **现有守卫根本拦不住主聊天和其他事务**：`src/main/agent-core/tools/agent-tool-authorization-broker.ts:221-227, 475-481` 明确写着 `const ownerGate = ownerSession ? null : await this.ownerAffairGate(...)`——**所有 Owner 会话（包括 `owner-desk-<ownerId>` 主聊天和其他事务的执行会话 `owner-<affairB>-a`）全部跳过 `ownerAffairGate`！** 而且 `affair-directory.ts:1079-1093` 的 `engaged()` 只返回事务目录 `a.directory!.path`，根本不包含 `writableSubdirs`（`owner-affair-write-guard.ts` 本身在副本中**未能核对**，但仅从 `broker.ts:224-226` 与 `affair-directory.ts:1079-1093` 已足以证明现有守卫既不拦主聊天也不覆盖项目代码子目录）。这意味着 Claude 的非 git 降级方案“项目写租约”并不是现成可复用的，而是必须从头补齐。
   - **高频日常场景断裂**：开发中最常见的用法是用户刚在主工作区改了一半代码（尚未 commit），然后交办 Bot“帮我给刚改的模块补单测/修类型错误”。`git worktree add` 只从 `HEAD` 检出，**完全看不到主工作区的未提交改动**！用户被迫先做假 commit 才能交办，体验极差。
   - **把冲突从“执行期”推迟到“人工合并期”**：两件代码事务各自开 worktree 改了相邻代码，验收完各自合并时仍然会撞上 git merge 冲突；而 ADR 0046（`0046:9`）明文规定“Studio 不执行强推、rebase 或 autostash”，遇到冲突只能退回人工在终端解冲突。对非 Git 专家用户，多出来的 `交办/*` 分支（顺带一提：`交办/<事务名>` 含空格或 ` (2)` 后缀时根本不合法，过不了 `git check-ref-format`！）是沉重的心智与清理负担。

---

### 回答 4：自动验收器永远只给出“核验通过，待你验收”；门禁被改动时自动降级

**判定：部分同意**

- **同意的部分**：
  1. 每个验收器在看板固定诚实展示“证明了 / 没证明”两行，非常克制且有产品纪律；
  2. 不粗暴禁止 Bot 改测试（改测试本就是正当开发工作），但一旦本事务改了门禁定义文件（测试配置、`package.json` scripts、CI 配置）或削弱了既有测试，自动降级标红并把对应 Diff 置顶供人工审阅，这个方向正确。

- **反对与指出的漏洞**：
  1. **“所有一次性事务进入‘已完成’，必须有一个人的动作”在持续运维派生修复与多子事务场景下不可行，且与回答 5 及架构宪法第 7 条矛盾。**
     - 推演 Claude 自己在回答 5（`claude-review.md:184-187`）画的运维闭环：
       1. 运维发现异常 `#a3` → 人点“派生修复事务”（第 1 次打扰）；
       2. 修复事务起草方案 → 人点“确认方案并开始”（第 2 次打扰）；
       3. 修复事务跑通全部门禁、且未篡改门禁 → 按回答 4 **不能完成**，卡在“核验通过，待你验收”，等人点“认可”（第 3 次打扰），运维异常台账才能更新为“待下一轮确认”。
     - 一旦持续运维一周派生出 5–10 件低风险小修（断链修复、依赖小版本更新、文档同步、格式化/lint 修复、只读根因排查子事务），每件都卡在“待你验收”，不仅产生严重的点击疲劳，还会持续占着 `blocksOwnerDeletion`（`affair-directory.ts:187-197`）与左栏/顶栏红点（`ADR 0048:78`）。
     - **更严重的阻塞连锁**：在回答 5 中，父事务 A 若 `阻塞于` 3 个子事务 B1/B2/B3（哪怕 B1/B2/B3 只是只读资料核查或文档整理），每个子事务核验通过后都停在“待你验收”不算交付，于是父事务 A 全部卡死等人逐个点 3 次“认可”才能继续，最后 A 结束再点第 4 次！
     - **违背架构宪法第 7 条既有精神**：`docs/architecture.md:114-116` 早已确立“有界授权原则”——用户在开工前确认完整方案与验收标准，符合快照边界的常规收口不应因位于流程末尾而机械地再次拦截；ADR 0048 §6（`0048:76`）也已区分了“已交付（不挂阻塞红点，写入 `deliveries` 回执并靠 48 小时 `viewedDeliveryAt` 提示查阅）”与“卡在你（需人工决策）”。Claude 把**“有副作用/待合并的代码交付”**和**“只读交付/受控低风险交付”**混为一谈，用一刀切代替了分层收口。
  2. **“开工时先在基准提交上跑一次门禁 + 交付时对比测试数量/跳过/断言删减”在通用引擎里既不现实又容易误报。**
     - **基准门禁本身可能就是红的**：修 Bug 或运维派生修复事务开工时，测试/构建本来就可能是失败的；而且每次建件小修都先白跑一遍几分钟的 `pnpm verify`，冷启动耗时不可接受。
     - **“测试数量减少、被跳过、断言被删”无法在类型盲引擎里通用实现**：Vitest、Jest、pytest、`go test`、`cargo test`、Playwright 的输出格式与源码 AST 千差万别。为了统计断言是否被删，要么把解析逻辑写死成 JS/Vitest 专用（重蹈 C10 覆辙），要么让 LLM 自己数（违背“不信自述”）。
     - **告警疲劳（90% 误报）**：正常代码开发几乎必然要修改或补充测试文件（`*.test.ts`）。按 `claude-review.md:174`“测试文件……被本事务改过，门禁结果标为‘门禁被本事务改动’”，绝大多数正当的“修 bug + 补回归测试”都会亮红警报，用不了三天用户就会对红标脱敏。
     - **仍存在未覆盖的绕过面**：Bot 不改任何测试文件，直接改生产代码硬编码返回值或 `try/catch` 吞错，测试同样全绿——所以“没改测试”也绝不等于“实现正确”，真正该标红的是**修改门禁配置/scripts/CI**以及**删除或修改既有测试行**（而非新增测试文件或纯追加测试用例）。

---

### 回答 5：第一天就支持事务关联，只有“派生”和“阻塞”两种关系

**判定：部分同意**

- **同意的部分**：
  1. 关系集合收敛为“派生”与“阻塞”两种，不造“父子事务/项目集/史诗”等重型层级概念，克制且够用；
  2. “被阻塞的事务不算卡在你，而是显示‘等 X 交付’”，对降低假红点非常关键。

- **反对与指出的漏洞**：
  1. **用相对路径当关联主键直接违背 ADR 0053 §1，且示例语法本身非法！**
     - `claude-review.md:182` 举的例子是：`派生自 [CI 巡检](../CI 巡检/事务.md) 的异常 #a3`。
     - **语法硬伤**：CommonMark 规范不允许 `(...)` 链接目标里出现未转义/未编码空格；`src/main/owner/directory-files.ts:145, 231` 专门用 `encodeURI(...)` 编码路径，`src/renderer/src/features/owner/evidence-preview.tsx:12` 的链接正则 `/^((?:\.\.\/)?[^?#:\\\s]+\.md)/` 也明确拒绝含空白的 `href`。`[CI 巡检](../CI 巡检/事务.md)` 在 `markdown-it`、`marked` 和 GitHub 里甚至不会被解析成链接！
     - **身份模型硬冲突**：ADR 0053 §1（`0053:28`）明确规定：“用户自己把文件夹改名，或者在 `交办/` 里移动它，不影响身份：身份是 journal 里的交办 id，不是路径。”如果主进程靠解析相对路径驱动“阻塞解除”和“反向链接”，用户一旦把 `CI 巡检` 改名成 `CI 每日巡检` 或移到子目录，所有派生与阻塞关系瞬间断裂。
  2. **“另一端由主进程自动补上反向链接”直接击穿了回答 2 的写入边界与只读契约。**
     - 在回答 2（`claude-review.md:137`），`事务.md` 是**人主写**文件；在回答 5（`:182`），创建事务 B 时主进程要自动修改事务 A 的 `事务.md`。
     - 边界漏洞立刻暴露：
       - 如果事务 A 正在用户编辑器里打开且有未保存编辑，主进程回写 `事务.md` 会直接制造编辑冲突；
       - 如果事务 A **已关闭**（`affair-directory.ts:104, 613, 924`：“已关闭的交办只读”）或其负责 Bot **已删除**（`affair-directory.ts:241`：“已删除 Bot 的交办只读”），或者 A 正处于解析异常只读态，此时基于 A 派生事务 B，主进程无权修改 A 的 `事务.md`——是拒绝派生，还是允许单向链接？回答 5 完全没写；
       - **跨事务原子性缺失**：A 和 B 分属两个目录，同时写 A 的反向链接 + 创建 B，或者 B 验收时同步改写 A 的异常 `#a3` 状态（`:186`），中途崩盘或任一目录权限失败，就会留下半边悬空状态，且可能与 `AffairDirectoryService` 的锁产生死锁或循环阻塞（A 阻塞于 B、B 阻塞于 A 的环检测也没提）。
  3. **把“派生修复后自动更新运维异常 `#a3`”与回答 1（状态不写文件）叠在一起会出现信息空洞。**
     - 按回答 5，运维异常 `#a3` 标为“已派生修复，待下一轮确认”，但该状态究竟写在运维事务的 `进度.md`（机器主写）还是 `事务.md`（人主写）？回答 5 没交代；若按回答 1 状态都不落盘，则外部打开运维事务目录根本看不出 `#a3` 已经派了修复事务。

---

## 二、Claude 的事实性错误、引用偏差与逻辑漏洞汇总

### 2.1 事实性与引用核对表

| # | `claude-review.md` 位置 | Claude 的原话 | 真实源码/文档事实 | 严重度 |
| --- | --- | --- | --- | --- |
| 1 | `claude-review.md:23` | `src/shared/owner/desk-revision.ts:3` 只有 `scope/output/timing/outcome` | **行号与范围双错**：第 3 行是空行，`revisionField` 在 `desk-revision.ts:16`；且 `deskChanges`（`:24-31`、`revisedAgreement` `:62-71`、`mcp/modules/owner-affair/index.ts:52`）还支持 `add`/`remove` 可写项目子目录（最多 16 个）和 `note`，并非只有 4 个文字字段 | 中 |
| 2 | `claude-review.md:130` | C11 里提到的“`status` 写在人可改的文件里会出现两个事实源” | **幽灵交叉引用**：C11（`claude-review.md:95-98`）讲的是旧目录与 `.owner.json` 迁移，全篇 C1–C11 从未写过这句话 | 低 |
| 3 | `claude-review.md:128` | 代码块本来就能编辑，编解码器对代码块有防丢内容保护（`markdown-codec.test.ts:502`） | **夸大函数语义**：`:502` 只校验 Tiptap 保存前重解析不丢代码块内容，既不校验 YAML 合法性，也挡不住 `markdown-autosave.ts:7, 80-90` 在 1.5 秒后自动落盘半截坏 YAML；且漏看了 Studio 已有 `MarkdownSourcePane`（`markdown-source-pane.tsx:54-226`）、`stripCclinkMarkdownMetadata`（`markdown-codec.ts:130`）与 `MarkdownLiteralBlock`（`markdown-literal-block.ts:4-22`） | 高 |
| 4 | `claude-review.md:156` | `owner-runtime.ts:357`、`owner-tool-authority.ts:70`：worktree 只是把“可写根目录”从主工作区换到隔离目录 | **严重低估改造面**：`owner-runtime.ts:372` 与 `owner-tool-authority.ts:50-56` 将 `cwd` 锁死在事务目录，`owner-write-directories.ts:5-15` 将可写子目录锁死在 Bot 绑定项目根内；更忽略了 ADR 0049（`macos-owner-command.ts:47, 101, 104-109`）对硬链接、网络与 Git 元数据的拦截 | 极高 |
| 5 | `claude-review.md:22` | 执行会话关闭全部内置工具（`src/main/owner/owner-runtime.ts:376`） | **表述有偏差**：`:376` 的 `disableBuiltinTools: true` 关闭的是运行时原生内置工具，但 `:337-338, 375` 在 `writable` 为真时已经传入 `allowedTools: workerEditorTools`（MCP 写工具集；`owner-tool-policy.ts` 未在副本中，具体工具名**未能核对**）。Claude 自己在 `:156` 也承认了可写子目录已生效，前后口径轻微打架 | 低 |
| 6 | `claude-review.md:182` | 相对路径链接示例：`[CI 巡检](../CI 巡检/事务.md)` | **非法 CommonMark 链接**：未编码空格在 `markdown-it`/`marked`/GitHub 中无法解析为链接；现有代码 `directory-files.ts:145, 231` 均做 `encodeURI`，`evidence-preview.tsx:12` 正则直接拒绝 `\s` | 中 |

> 注：其余引用经逐行核对均准确：`affair-directory.ts:801, 556, 269`、`research.ts:278, 71-74, 402-441`、`affair-documents.ts:108, 147`（及全文无 `outcome`）、`directory-files.ts:119`、`affair-presentation.ts:368-378`、`owner-quick-actions.tsx:201`、`owner-agreement.tsx:125-128`、`owner-panel.tsx:388-391`、`markdown-codec.ts:229-237`、`markdown-codec.test.ts:245`、`research-work-core.ts:78`、`docs/features/scheduled-tasks.md:102`、`0053-affair-files-live-in-project.md:92`。

### 2.2 四项专项核查结论（按审稿要求逐项回答）

#### 核查 1：YAML 代码块与锚点方案在 Studio 编辑器里是否真的能无损编辑？

**结论：不能。存在四处直接破口。**

1. **半截 YAML 被 1.5 秒自动保存写坏**：`markdown-autosave.ts:7, 10-21` 会在停止输入 1.5 秒后自动落盘所有通过 `analyzeMarkdown` 的 `.md` 文件。编辑 ```` ```yaml ```` 块中途停顿即可能写入非法 YAML，导致事务被主进程判为损坏并转只读。
2. **裸 `[#o1]` 锚点会被 Tiptap 转义为 `\[#o1\]`**：`markdown-codec.ts:1060-1088, 1096-1141` 表明，任务列表属于单个顶层块，编辑其中任意一行都会破坏块级原文还原；一旦块数变化或增删列表项，`preserveTextEscapes` 失效，裸 `[#o1]` 被转义，局部改写锚点当场丢失。
3. **多余空行与 HTML 注释无法在 Studio 编辑器中无损往返**：`collapseSerializerBlankLines`（`markdown-codec.ts:1150-1165`）必然吞掉连续空行；HTML 注释在 `markdown-codec.ts:239-254` 报 `unsupported-html` 或在 `markdown-html-blocks.ts:35-66` 被转成 `markdownLiteralBlock` 原文盒。
4. **“机器主写文件只读打开”尚未在编辑器/自动保存层建立**：`markdown-autosave.ts:10-21` 无事务路径只读豁免，用户在项目文件树打开 `进度.md` 一改即存，立刻撞毁机器主写不变量。

#### 核查 2：Worktree 方案与 ADR 0053、ADR 0039、`owner-runtime.ts` / `owner-tool-authority.ts` 是否冲突？

**结论：四处全部存在实质性冲突，且额外撞上 ADR 0049 与 ADR 0052。**

- **与 `owner-runtime.ts` / `owner-tool-authority.ts` 冲突**：`cwd` 强绑定 `a.directory.path`（`owner-runtime.ts:372`、`owner-tool-authority.ts:50-56`），可写子目录强绑定 Bot 项目根内（`owner-write-directories.ts:5-15`）。事务目录在主工作区、代码在 worktree 会导致单会话跨两棵树且 `cwd` 分裂。
- **与 ADR 0053 冲突**：`交办/` 是普通项目文件且允许进 Git（`0053:46, 92`），开 worktree 会检出第二份陈旧 `交办/` 目录并在合回时引发事务文件冲突；放项目外又撞 ADR 0052（`0052:46-48` 禁止 renderer 读未登记目录）。
- **与 ADR 0039 并发守卫冲突**：`broker.ts:224-226, 478-480` 跳过了所有 Owner 会话（含主聊天 `owner-desk-*` 和并行事务），且 `affair-directory.ts:1079-1093` 的 `engaged()` 只跟踪事务目录、不跟踪代码子目录，因此无论 worktree 还是降级写租约都无法直接复用现有守卫。
- **与 ADR 0049 冲突**：`macos-owner-command.ts:47, 101, 104-109` 禁硬链接、禁网络、护 `.git` 与祖先路径，worktree 内的依赖安装与 git 操作在现有沙箱内直接跑不通。

#### 核查 3：“状态不写进文件、由主进程推导”在 Studio 关闭后外部只看 Markdown，人还能不能看懂？

**结论：看不懂，而且部分关键状态根本推导不出来。**

- Studio 关闭后（或在 GitHub PR / Finder / VS Code / 团队共享仓库里查看），人打开 `交办/<标题>/`：
  - 看 `事务.md`：没有状态字段；
  - 看 `方案.md`：不知道是否已确认、是否发生授权漂移（`affair-trust.json` 在本机 `userData`）；
  - 看 `进度.md` + `记录.md`：如果 Studio 是异常退出/崩溃的，最后一条仍停在“执行中”，而外部读者没有 `AgentRuntimeStateStore`（ADR 0039:51）可对账；`paused`（暂停原因）、`closedAt`（是否已关闭）、`阻塞于事务 B`（需跨目录去读 B 的状态并同样推导 B）都无法一眼读出。
- 对比现状：`directory-files.ts:226-228` 与 `affair-documents.ts:155-156` 之所以在 `事务.md` 和 `调度.md` 显式写“最近一次记录的状态”，正是为了离开运行态也能一目了然。
- **核心误区**：Claude 把“不把 `status` 放进人可改的 `事务.md`”错推理成了“状态干脆不写进任何文件”。其实只要把状态作为**机器生成的只读状态头**写在机器主写的 `进度.md` 顶部，既消灭了双事实源，又保证脱离 Studio 3 秒可读懂。

#### 核查 4：“所有一次性事务都要人点一下才算完成”对持续运维派生出的大量小修复事务是否可行？

**结论：不可行，会导致审批积压、假阻塞和红点泛滥。**

- 持续运维一旦跑起来，高频派生的是两类小事务：**只读排查/复现事务**（如“查明构建抖动根因”）和**边界清晰的机械小修**（如修断链、补缺失类型、同步文档）。如果每一件都强制停在“待你验收”等人手动点“认可”，就会把“无人值守减负”异化成“每天清一屏验收红点”；
- 叠加回答 5 的“阻塞”关系后，父事务被多个派生子事务阻塞时，每个子事务都要人点确认才能解除阻塞，直接把多步骤协作退化成逐节点人工放行；
- 这也比 Studio 既有规范更倒退：架构宪法第 7 条（`docs/architecture.md:114-116`）与 ADR 0048 §6（`0048:76`）早已区分“开工前有界授权后的核验交付（异步查阅、不挂阻塞红点）”与“高风险/代码合回/门禁降级/有缺口交付（必须人工拍板）”。

---

## 三、Claude 漏掉的 6 个真实硬约束（代码级证据）

除 C1–C11 和第四节外，以下 6 项硬约束均已在当前仓库源码中存在，如不在架构阶段正面处理，新引擎落地时会直接撞墙：

### M1. macOS 命令沙箱（ADR 0049）会卡死绝大多数真实的 `command_gate` 与 `health_baseline`

- **代码证据**：`src/main/agent-core/backends/macos-owner-command.ts`
  - `:47`：`(deny default file-link)`——禁止创建硬链接（`pnpm`、部分构建/打包工具直接失败）；
  - `:33-44, 59-71`：`runtimeRoots` 仅含系统目录和 `/opt/homebrew/Cellar`，PATH 扫描**只给 `node`、`python`、`python3` 三个可执行文件放行 `literal`**——凡通过 `nvm`/`volta`/`fnm`/`asdf`/`corepack`/`rustup`/`go` 装在 `$HOME` 下的工具链（包括 `pnpm` 本身！）均会被 Seatbelt 拒绝；
  - `:101`：`(deny network*)`（ADR 0049:9 连 `127.0.0.1` 回环监听端口也显式阻断）——导致需要本地 dev server / API 健康检查 / Playwright 回归的测试与运维巡检全部跑不通；
  - `:221, 259`：默认超时仅 **`50_000` ms（50 秒）**，stdout+stderr 合计截断在 **`32_768` 字节（32 KiB）**——本仓库自己的 `pnpm verify` 或中型项目测试集轻松超时或截断。
- **架构后果**：`command_gate` 和 `health_baseline` 不能偷懒复用“Bot 对话里的 `owner_command` 工具”。必须区分“Bot 探索性命令（走 ADR 0049 严格沙箱）”与“用户在 `方案.md` 明文签字授权的确定性门禁命令（由主进程 Verifier Runner 按显式声明的超时、日志落盘与网络/工具链策略执行；涉及修改 ADR 0049 边界须先立 ADR）”。

### M2. 权限三层组合死锁：默认模式与 `confirmAfterExternalRead` 会让代码/运维事务频繁卡死

- **代码证据**：`src/main/agent-core/tools/agent-tool-authorization-broker.ts:312-355`
  - `:338, 353`：`fullAutoWorker = !!authority.affairId && authority.level === 'full' && mode === 'auto'`。Studio 的默认推荐权限模式是 `auto-except-destructive`（ADR 0020），**不等于 `'auto'`**！因此在默认模式下，哪怕 Bot 是 `full` 档，运行脚本/命令仍会被 `owner.interpreter && !fullAutoWorker` 拦住逐次弹窗；若 Bot 设成 `edits` 档，`:349`（`authority.level === 'edits' && !read`）更是每次写入都弹窗；
  - `:312-316, 324`：若用户开启了单 Bot 设置 `confirmAfterExternalRead`（ADR 0041 §6），注意 `:324` 写的是 `mayReadExternal = read || ...`——**只要执行会话调用过任意一次只读工具（哪怕只是读本项目源码或日志），整轮就被标记为“已接触外来内容”，后续每一次文件写入和命令全部强制弹窗人工确认**。
- **架构后果**：如果不把“事务方案里逐条显式确认的授权边界（`confirmedAuthDigest`）”与全局 `PermissionManager` / `confirmAfterExternalRead` 的优先级重新理清，持续运维的无人值守轮次在默认 `auto-except-destructive` 模式下根本无法自动跑完一轮。

### M3. `ScheduledTaskService` 只读锁死 + 全局单并发 + `OWNER_MAX_ACTIVE = 2` 调度饿死

- **代码证据**：
  - `src/main/agent-core/tools/agent-tool-authorization-broker.ts:229-233`：`if (request.context.scheduledTaskPolicy)` 强制只允许 `readOnlyHint && !destructiveHint`，否则直接拒绝；
  - `src/main/scheduled-task/scheduled-task-service.ts:137-140, 1130-1144`：调度器靠单一 `this.currentRunId` 串行执行，且 `scheduled-task-agent-runner.ts:34` 单次超时长达 10 分钟（`600_000` ms）；一个慢速日报任务就能堵死所有项目的持续运维；
  - `src/shared/owner/research-work-core.ts:78`：`OWNER_MAX_ACTIVE = 2`。两件正在跑的代码开发事务会直接饿死所有持续运维巡检（反过来，两个卡顿的持续运维轮次也会堵死用户刚交办的一次性事务）；
  - ADR 0039:93 明确当前 `OwnerRuntime` 唤起队列**尚未接入**定时和事件来源。
- **架构后果**：持续运维只能复用 `ScheduledTaskService` 的**单一主时钟与漏跑窗口**（类似 `builtInFlows`，`scheduled-task-service.ts:150-153`），绝不能走 `scheduledTaskPolicy` 执行链；同时 `OwnerRuntime` 必须把并发槽拆分为“交互式一次性事务槽”和“后台持续轮次槽”，避免互相饿死。

### M4. 多运行时能力门槛失配：`agy` 硬禁写工具，算力位路由只认 `coordinate` / `research`

- **代码证据**：
  - `src/main/owner/owner-runtime.ts:333, 339`：`writable` 条件里写死 `kind !== 'agy'`，协调会话工具也写死 `kind !== 'agy'`；
  - `src/shared/owner/affair.ts:87-88` 与 `owner-runtime.ts:295`：`agentPins` 和选型类型只支持 `coordinate` 与 `research` 两种工作类型；ADR 0043（`0043:44-50`）的能力门槛也只定义了统筹/检索取证/纯文本。
- **架构后果**：一旦通用事务支持代码开发、测试、运维，若用户给某件事务或 Bot 选了 `agy` 或未来仅具 `text_only` 能力的算力位，在现行代码里它会**静默降级为 `writable = false, tools = []`**，Bot 拿着空工具空转报错。必须把模板/步骤所需能力（`text_only` / `read_evidence` / `workspace_write` / `command_exec`）接入 ADR 0043 算力位能力门槛，在开工前即 fail-closed 提示不匹配。

### M5. 重启后运行回执丢失、缺少绑定代次、全局单串行锁与持续事务锁死 Bot 删除

- **代码证据**：
  - **回执只驻内存**：`src/main/owner/owner-runtime.ts:67-68, 218-230, 387-394`（以及 ADR 0039:92）显示 `replies` 是内存 `Map`，重启后对重启前完成的运行一律返回 `[]` 按“未取得匹配回复”处理。只读调研丢一次回执大不了重查；但代码事务如果重启前已经改了 15 个文件并跑完门禁，重启后无法对账会导致误判中断或重复修改；
  - **绑定代次未落地**：ADR 0039:91 承认“没有单独实现绑定代次”。在 `.owner.json` 单体时期尚可控；换成多文件 Markdown + 局部改写 + 跨事务回调后，没有单调递增的事务代次（`generation` / `revision`），旧运行的迟到回调会污染新方案；
  - **全局单串行写队列**：`src/main/owner/affair-directory.ts:214, 250-254` 所有事务共用一条 `private tail` 串行链。以后加上 AST 局部改写、门禁证据落盘、持续运维轮次和跨事务联动，必须拆成**按事务 ID 分片锁**（跨事务联动按 `affairId` 字典序加锁防死锁）；
  - **持续事务导致 Bot 永远无法删除**：`affair-directory.ts:187-197` 的 `blocksOwnerDeletion` 以 `!affairDelivered(a)` 拦截删除 Bot。持续运维事务按定义永不进入“已交付”，除非显式支持“暂停并交接/关闭持续事务”，否则拥有持续运维事务的 Bot 永远删不掉。

### M6. `deskFolders` 热失效陷阱 + 现有并发守卫漏掉主聊天

- **代码证据**：
  - `src/main/owner/owner-tool-authority.ts:71-85`：在 macOS 上，每次工具调用都会重算 `canonicalDeskFiles`，只要本项目的 `交办/` 文件夹列表发生变化（新建交办、派生修复事务、改派），正在跑的主聊天工具调用就会立刻抛错：`Bot 名下的交办目录已变化，请开始新一轮运行`。在回答 5 的高频“派生事务”场景下，主聊天会被反复打断；
  - `src/main/agent-core/tools/agent-tool-authorization-broker.ts:224-226, 478-480`：`ownerAffairGate` 明确对所有 `isOwnerConversationId` 返回 `null`——**主聊天 (`owner-desk-*`) 改项目代码时不会触发任何事务冲突暂停提示**；而 `affair-directory.ts:1079-1093` 的 `engaged()` 也只列出事务目录，不含 `writableSubdirs`。这是多写入者防撞车（C5）里必须先补的底层漏洞。

---

## 四、针对 5 个问题的替代答案与代价

以下替代方案均严格遵守既定前提（事务为核心、Markdown 为本体、通用事务），并兼容现有架构宪法与已接受 ADR（若涉及修订 ADR 0049/0052/0053，文中明确标出须先立 ADR）。

### 替代答案 1：保留轻量标准 YAML Frontmatter + `进度.md` 顶部落盘机器状态摘要

- **方案**：
  1. **机器身份与强类型配置仍用标准 YAML Frontmatter**（仅放极简、低频变更的机器字段：`事务.md` 放 `schema / id / template_ref / owner_id / created_at`；模板文件放元配置；`方案.md` 放 `affair_id / plan_version / lifecycle / verifiers / board_widgets`），正文 100% 留给人类可读的标题、列表、表格，不把 YAML 代码块硬塞进正文。
  2. **彻底修掉 C1 而不是绕路**：分两步让 Studio 编辑器原生无损编辑带 frontmatter 的文件——
     - 复用 `markdown-codec.ts:130` 的 `stripCclinkMarkdownMetadata` 思路：进入 Tiptap 前将文件头部的 YAML frontmatter **无损剥离并保存在缓冲区的独立 `frontmatter` 槽**（或渲染为顶部的只读折叠“文档头信息”条，点击“源码模式”即切入已有的 CodeMirror `MarkdownSourcePane` 编辑原文），序列化写回时原字节拼回顶部。
     - **对事务核心文件关闭 1.5 秒盲目自动保存，或增加“保存前结构预检门禁”**：对带事务/模板 frontmatter 的文件，YAML/Schema 校验未通过时仅保留编辑器草稿并标红报错，**绝不把半截坏文件自动落盘**。
  3. **解决“脱离 Studio 看不懂状态”**：不在人主写的 `事务.md` 里存 `status`，而是在**机器主写的 `进度.md` 顶部写入确定性的状态摘要头**（含 `当前状态`、`阻塞/待决原因`、`已确认方案版本`、`最后更新时间戳`、`是否被其他事务阻塞及目标 ID`）。它是主进程从运行事件推导后落盘的唯一可读快照——既无双事实源，又保证关闭 Studio 后在 Finder/GitHub 3 秒看懂全部状态。
- **代价**：
  - 需对 `markdown-codec.ts` / `markdown-editor-document.ts` / `markdown-autosave.ts` 做一次有边界的编辑器前置改造（约 2–3 天工作量 + 往返单测 + Electron smoke）；但收益是永久性的——Studio 全产品所有带 frontmatter 的 Markdown 文档（不只是交办）都从此能正常打开和无损编辑。

### 替代答案 2：保留三分文件边界，用行内代码锚点 `` `[#o1]` `` + 行级 CAS + 编辑器只读锁

- **方案**：
  1. **沿用 Claude 的三类文件划分**（人主写：`事务.md`、`方案.md`；机器主写：`进度.md`、`记录.md`、`轮次/`、`证据/`；共写：`中间结果/`、`产出/`），但**在 `EditorStore` 与 `markdown-autosave.ts` 中接入事务机器区路径识别**：从项目文件树打开机器主写文件时强制以只读视图打开，禁止自动保存和误编辑（提供“复制内容”而非直接写盘）。
  2. **锚点改回行内代码 `` `[#o1]` `` / `` `[#s2]` ``（绝不用裸 `[#o1]`）**：经 `MarkdownCode`（`markdown-code-mark.ts:53-56`）实证，反引号锚点不会被 Tiptap 转义为 `\[#o1\]`，且受 `criticalStructureSignature` 保护。
  3. **行级 CAS + 锚点容错规则**：
     - 看板局部改写前同时校验整文件哈希与目标锚点行旧内容；整文件哈希变了但目标行未变时自动重读重定位并写入；**目标行本身已被用户改动则暂停并弹 diff 冲突提示，绝不静默覆盖**。
     - 用户手写新增条目漏写锚点时，解析器在内存按顺序临时编号、**仅在下次用户触发看板操作或确认方案时才按局部插入补齐锚点**，不主动骚扰磁盘；用户把两个锚点改重复时，看板该条目置灰提示“锚点 `#o2` 重复，请修改其中一处”，不把整件事务打成只读。
  4. **诚实界定无损往返边界**：主进程 AST 局部改写保证除目标行外逐字节不变；但同时如实告知，一旦用户在 Studio 富文本编辑器（而非源码模式）编辑保存，受限于 `collapseSerializerBlankLines`（`markdown-codec.ts:1150-1165`），连续空行会归一化为单空行。需要严格逐字节保留空白/HTML 注释的专家用户使用 `MarkdownSourcePane` 源码模式。
- **代价**：
  - 行内代码 `` `[#o1]` `` 在视觉上多了一层浅灰胶囊底色（其实在富文本里反而比裸方括号更清晰、不易误删）；编辑器需增加“只读文件”视图状态。

### 替代答案 3：分层写入隔离——默认“目录级写租约”，按需开启“受管 Git Worktree”

- **方案**：不把 worktree 设成所有代码事务的默认门槛，而是按场景两档分层：
  1. **默认档（单事务 / 轻中度修改 / 非 Git 项目 / 依赖主工作区未提交改动）：项目子目录写租约 + 真实补齐并发守卫**。
     - 事务开工确认 `writableSubdirs` 后，主进程 `OwnerRuntime` 为这些子目录签发排他写租约；
     - **补齐现有 `broker.ts:224-226` 与 `affair-directory.ts:1079-1093` 的缺口**：把 `ownerAffairGate` 扩展到 `owner-desk-*` 主聊天与并行事务（`engaged()` 同时登记 `writableSubdirs`），任何第二写入者试图改写已租用子目录时，统一走 ADR 0039 的“先暂停当前事务再写”，避免两件事互踩；
     - 事务开工前记录基准 `git status` / 未提交文件快照（或要求目标子目录干净，或在 Diff 中只计算本事务改动），交付时展示本事务精确 Diff；用户无需忍受 `pnpm install`、分支清理、或把未提交代码强行 commit。
  2. **隔离档（可选开关，且当同一项目同时并发推进 ≥2 件写代码事务、或事务声明为“高风险重构/大改动”时推荐开启）：受管 Git Worktree**。
     - 分支名使用 ASCII 稳定标识 `cclink/affair-<8位id>`（标题只放分支描述或元数据，绝不把中文/空格/`(2)` 塞进 git ref）；
     - worktree 路径放在 `userData/worktrees/<projectId>/<affairId>`（不污染 `<project>` 目录树，避免被 `git add .` 或 `owner-desk-files.ts` 误卷入），并通过**单独 ADR** 扩展 ADR 0052（允许只读 Diff 视图查看本机受管 worktree）与 ADR 0049（解决 worktree `.git` 指针与只读共享 `node_modules` / 预装依赖策略，且**绝不在无沙箱下自动执行不可信仓库的 `postinstall`**）；
     - 若项目已把 `交办/` 纳入 Git，创建 worktree 时用 `git sparse-checkout` 排除 `交办/`（或明确禁止执行会话写 worktree 内的 `交办/`），杜绝双副本冲突；
     - 事务结束（合并或丢弃）后，由主进程自动 `git worktree remove` 回收目录并清理分支。
- **代价**：
  - 默认档下，同一项目同一时间不能让两件事务同时修改**重叠的子目录**（不重叠的子目录仍可并行）；如果用户自己绕开 Studio 在外部 IDE 里直接改正在运行事务的子目录，写租约挡不住外部进程（只能靠交付前文件哈希/git 脏检查发现并提示人工审阅）。但这换来的是第 1 天就能稳定可用、不卡死在 ADR 0049 沙箱和 `pnpm install` 上。

### 替代答案 4：双轨收口（交付 ≠ 签收）+ 基于 Git Diff 粒度的门禁篡改检测

- **方案**：
  1. **区分“已核验交付”与“待人工拍板”两轨收口**，而不是所有一次性事务一刀切强制点击：
     - **强制人工验收（停在「核验通过，待你验收」，直到用户显式动作）**：
       1. 产生项目代码修改 / 待合并分支（合并或保留 Diff 本身就是验收动作）；
       2. 含外部不可逆副作用（公开发布、对外发送等）；
       3. 触发了“门禁被篡改/降级”警告，或属于“部分交付（有缺口）”；
       4. 模板或用户在 `方案.md` 显式勾选了 `human_review: required`。
     - **自动收口为「已核验交付」（不挂阻塞红点、可解除上游阻塞，进入 48 小时查阅提醒，沿用 ADR 0048 §6 `viewedDeliveryAt` 机制）**：
       1. 只读事务（调研、只读排查、报告整理、测试矩阵核查）且全部必需验收器客观通过、零缺口、零门禁降级；
       2. 持续运维在“经用户预先批准的低风险自愈模板”下派生的无门禁篡改、范围极窄的小修事务（仍保留完整 Diff、审计记录与一键回滚，用户事后抽查或“退回重做”）。
     - 看板文案保持绝对诚实：前者标「待你验收」，后者标「已核验交付（自动门禁通过 · 未人工审阅）」——**诚实靠措辞区分“核验通过”与“人工认可”，不靠用弹窗逼人把每件小事点一遍**。
  2. **修复门禁防篡改机制（告别开工空跑与 90% 误报）**：
     - **不默认开工先跑全量门禁**（太慢且修 bug 事务基准本就是红的）；仅记录开工时的基准 `HEAD` commit SHA 与门禁配置文件（`package.json`、`vitest/jest/pytest/tsconfig`、CI workflow）的文件哈希；
     - **交付时用确定性 `git diff <base>..HEAD` 分类检查，不解析各语言测试输出**：
       - **红色强告警（强制降级为人工验收）**：改动了 `package.json` scripts / 测试配置 / linter 配置 / CI 配置；或者在**既有测试文件**中出现了删除行 / 修改既有断言行 / 新增 `skip`/`only`/`xit`/`xfail` 标记；
       - **绿色正常展示（不误报篡改）**：新增测试文件，或在既有测试文件中纯追加新测试用例（在 Diff 卡片中单独列出“新增测试 +N 行”供快速扫一眼）；
     - 独立 **Studio Verifier Runner** 在主进程运行 `command_gate`（不混在 Bot 对话工具里），完整流式落盘到 `证据/cmd-<name>.md`，突破 50 秒 / 32 KiB 限制。
- **代价**：
  - 自动收口类事务存在“形式门禁通过但语义未达用户预期”的风险——通过“已核验交付（未人工审阅）”诚实标签 + 48 小时未读交付列表 + 一键「退回重做」来兜底，把打扰成本压到合理区间。

### 替代答案 5：用稳定 `affair_id` 做关联主键 + 相对路径仅作展示缓存 + 单向写入、派生反向视图

- **方案**：
  1. **关系集合保持 2 种（`derived_from` 派生、`blocked_by` 阻塞）**，但底层关联记录改为 **`affair_id`（UUID）为主键**，相对路径仅作为方便外部阅读的展示链接（且必须经 `encodeURI` 编码，如 `[CI 巡检](../CI%20%E5%B7%A1%E6%A3%80/%E4%BA%8B%E5%8A%A1.md)`）：
     - 格式落在该事务 `事务.md` 的 frontmatter（`relations: [{ kind: 'derived_from', target_id: '<uuid>', anomaly_id: 'a3' }]`），同时在 `进度.md`（机器主写）渲染人类可读的带编码链接摘要行；
     - 用户把 `CI 巡检` 改名或移动到 `交办/归档/` 后，主进程通过 `affair-index.json`（按 UUID 定位，ADR 0053 §4）依然 100% 保持关联有效，并在下次更新 `进度.md` 时自动刷新展示链接。
  2. **彻底取消“主进程跨事务回写对方 `事务.md`”**：
     - 关联事实只写在**发起方/下游事务**自己的文件里（B 记录 `derived_from: A`；A 记录 `blocked_by: B`）；
     - **“A 派生出哪些事务（derived_to）”与“B 正在阻塞哪些事务（blocking）”由主进程从索引反向推导**，展示在看板顶栏，并按需投影到各自机器主写的 `进度.md` 摘要区——绝不为了补反向链接去修改已关闭、只读或正在被用户编辑的另一件事务的 `事务.md`！
     - 建立 `blocked_by` 时主进程执行有向无环图（DAG）环检测，直接拒绝循环阻塞（A→B→A）。
  3. **运维异常 `#a3` 的状态归属清晰化**：
     - 运维事务的未解异常台账住在机器主写的 `进度.md`（每轮落盘 `轮次/*.md`）。当派生修复事务 B 达到“已核验交付”或“已验收”时，主进程在 B 落盘成功后发出事务事件，异步唤醒运维事务仅更新其机器主写的 `进度.md`（将 `#a3` 标为 `待下轮复验`），**两件事务分别原子提交，无需跨目录分布式事务**；即便中途崩溃，重启扫描索引时从 B 的 `derived_from: { target_id: A, anomaly_id: 'a3' }` 与 B 的状态即可幂等重建。
- **代价**：
  - 如果用户在 Studio 外只看 `A/事务.md`（不看 `A/进度.md`），看不到反向派生列表；但 `A/进度.md` 已经由主进程投影了最新的反向链接与状态摘要，且彻底消除了跨事务写冲突和“改已关闭事务”的死角。

---

## 五、审稿范围说明（本副本未能核对的文件）

以下文件在本次审稿引用的源码中被 `import` 或在设计讨论中被提及，但未包含在当前只读审稿副本中，审稿中未对其内部实现作假设：

1. `src/renderer/src/components/editor/MarkdownEditor.tsx`（或同等主编辑器组件）与 `src/renderer/src/stores/editor-store.ts`：未能核对编辑器面对 `unsupported-frontmatter` 时是否允许一键切入 `MarkdownSourcePane` 源码编辑，以及 `EditorStore` 是否已预留按路径的只读模式开关。
2. `src/main/agent-core/tools/owner-tool-policy.ts`：未能核对 `workerEditorTools` 的精确工具列表及 `ownerToolPlan` 对命令/路径的细粒度判定规则。
3. `src/main/agent-core/tools/owner-affair-write-guard.ts`：未能核对 `ownerAffairConflicts` 的精确路径匹配实现（但 `agent-tool-authorization-broker.ts:224-226, 478-480` 跳过所有 Owner 会话、以及 `affair-directory.ts:1079-1093` 的 `engaged()` 仅返回事务目录路径均为直接核实的源码事实）。
4. `src/main/agent-core/backends/owner-command-sandbox.ts`：未能核对 `ownerCommandFilesystem` 的具体规则生成细节（但 `macos-owner-command.ts:33-114, 221, 259` 的 Seatbelt 策略、禁硬链接、禁网络、50 秒超时和 32 KiB 截断均为直接核实的源码事实）。
5. `src/shared/markdown-document.ts`：未能核对 `stripCclinkMarkdownMetadata` 的正则实现（但其在 `markdown-codec.ts:2, 130, 220, 278, 364, 1101` 的调用及 `markdown-codec.test.ts:256-264`、`markdown-document.test.ts:16-33` 的测试行为已核实）。
