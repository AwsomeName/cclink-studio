> 已退役 · 本稿中的旧任务流程仅作历史参考，现行文件能力见 ADR 0110。

# Agent 文件移动 / 重命名 / 建目录工具：产品逻辑与架构设计

> 文档日期：2026-12-07  
> 状态：2026-12-07 用户确认按本完整方案实现（D-1～D-4 采用推荐方案）  
> 约束基线：`AGENTS.md`（产品交付纪律、架构宪法、默认 `$grill-me` 拷问）、`docs/architecture.md`、`docs/decisions/0020-auto-except-destructive-permission-mode.md`、`docs/decisions/0035-work-modes-and-task-files.md`、`docs/decisions/0039-owner-runtime-in-main-process.md`、`docs/decisions/0041-owner-permissions-orca-aligned.md`、`docs/architecture/ipc-contract-convergence.md`

---

## 1. 先给结论（含 `$grill-me` 拷问摘要）

### 1.1 核心结论

**值得做，且应走“复用既有底座的最小纵向闭环”，而不是新造一套文件移动系统或新 UI。**

对照仓库事实：

1. **工具落点与形态**：直接扩展现有 `editor` MCP 模块（`src/main/mcp/modules/editor/index.ts`），新增 **2 个工具**：
   - `editor_mkdir`：一次创建 1..100 个工作空间内目录（幂等，已有同名文件则拒绝）。
   - `editor_move`：一次移动或重命名 1..200 个工作空间内文件/文件夹（统一覆盖同目录重命名、跨目录移动、移动+改名、目录整体搬移与批量整理；**不单独新增 `editor_rename`，明确不提供任何删除/覆盖能力**）。
2. **状态所有权不分裂**：
   - **磁盘执行与崩溃日志唯一 owner**：主进程 `FileService` + `FileRelocationJournal`（`src/main/fs/file-service.ts`、`src/main/fs/file-relocation-journal.ts`），并复用 `MarkdownDocumentService.relocate` 自动随迁单篇 Markdown 的配套 `.assets` 资源目录。
   - **工作台投影唯一执行链**：抽取 `src/renderer/src/features/file-relocation/file-relocation-transition.ts` 中的投影阶段为统一入口，让 **文件树右键重命名、文件树拖拽移动、Agent `editor_move`、启动崩溃恢复** 四条入口走同一套 `editor-store / tab-store / agent-store / browser-store / fs-store` 跟随逻辑，绝不引入第二状态所有者。
3. **冲突与未保存草稿红线**：
   - 目标已存在：**预检即失败（`EEXIST`），绝不覆盖、绝不静默加“副本”改名**（仅对大小写不敏感文件系统上的纯大小写改名做同 inode 特判）。
   - 编辑器有未保存修改或保存中/冲突：复用 `editorSessionState` 语义，**预检即全批拒绝并返回 `EDITOR_SESSION_DIRTY`**（包括移动整个目录时命中其下任意已打开脏文件），绝不自动替用户保存、绝不在草稿底下偷搬文件。
   - 批量中途失败：先全量预检挡掉 99% 错误；执行中若某项失败或 Run 被取消，主进程按逆序自动回滚已搬项与本次新建的空目录；进程强杀崩溃则由 `FileRelocationJournal` 在重启后自动续播或标 `conflict`。
4. **风险分级与确认 UI 决策**：
   - `editor_mkdir` 与 `editor_move` 静态注解均为 **`write`（`readOnlyHint: false, destructiveHint: false`）**，不是删除类。
   - 但遵守架构宪法 §7（“批量影响必须暂停并由用户处理”）：通过 `EditorToolModule.getExecutionPolicy` 在 **批量移动（`moves.length >= 6`）、跨层级搬移大目录（后代 >= 20 项）、或破坏日记路径格式** 时强制触发**一次性批量确认**（`requireConfirmation: true, allowAlways: false`），即便在 `auto` / `auto-except-destructive` 模式下也会先亮清单请用户点一次“允许”。
   - **不需要新 UI，不出 `mockup.html`**：复用现有 `PermissionCard`（`src/renderer/src/components/agent-panel/agent-panel-view.tsx`）与 `summarizeToolConfirmation`（`src/main/mcp/tool-confirmation-summary.ts`），在既有 16 行有界摘要内展示统计、新建目录与前 8 条 `来源 → 目标` 预览，同时兼容 `AgentPanel` 与 `WorkbenchAgentConversation`。

### 1.2 自拷问：四个最容易做错的地方

| 拷问点 | 如果不做防护会出什么事 | 本设计的硬约束 |
| --- | --- | --- |
| **1. 后台工作空间切换竞态** | Agent 在工作空间 A 跑 `editor_move` 时，用户切到了工作空间 B；若主进程直接让渲染进程改当前 `tab-store`/`fs-store`，会改错工作空间或丢投影。 | 主进程先写 `FileRelocationJournal`（`disk-committed`）再通知渲染进程；若当前激活工作空间不是 A，渲染进程跳过内存改写并保留 journal，下次切回 A 或重启由既有 `recoverPendingFileRelocations` 自动重放。 |
| **2. 既有 `recoverPendingFileRelocations` 对多条 moves 的隐藏缺陷** | 现状 `file-relocation-transition.ts:114-117` 只对第一条 `input.targetPath` 更新了 `tab.title`，批量 29 项时其余重命名 Tab 标题不会更新。 | 抽取统一投影函数时必须遍历全部 `moves` 更新 `tab.title` 与 `editorStore`，让单条和批量共用同一条路径。 |
| **3. 移动 `.md` 时配套 `.assets` 与批量清单冲突** | Agent 整理目录时，可能把 `方案.md` 和 `方案.assets/` 都列进 `moves`；若 `relocateMarkdownDocument` 自动搬走 `.assets`，下一条再搬就会中途失败触发回滚。 | 预检显式检测“单篇 `.md` 移动 + 其托管 `.assets` 目录同时出现在 `moves`”，直接拒绝并提示无需重复列出 `.assets`。 |
| **4. 现有 `PermissionCard` 60 秒超时** | `PermissionManager` 默认 60 秒无回应自动拒绝（`src/main/mcp/permission.ts:52`）；用户如果第一次在卡片里细看 29 项搬移方案，可能超过 60 秒被静默拒绝。 | 提示词要求 Agent 先在对话正文给出整理方案再发起调用，确认卡仅作清单核对与一键拍板；超时后工具不触盘且卡片撤除，用户可明确让 Agent 重试（残余 UX 风险在第 9 节单列）。 |

---

## 2. 用户可执行的端到端验收动作（真实 Studio）

> 遵守 `AGENTS.md` 产品交付纪律：以下 **AC-1 ~ AC-8** 全部在真实 Studio 应用中由真人执行并通过，才可宣称本功能产品闭环完成；单测、`pnpm verify` 与 CI 通过仅计工程准备度。

### 验收前置准备

- 准备一个隔离测试工作空间（如拷贝一份包含 **29 项混合资料**的 `生产/` 目录：含普通 `.md`、带 `.assets` 配图目录的 `.md`、`.zip` 压缩包、多版本 `.xlsx`/`.pdf`/`.SchDoc`/`.PcbDoc`、本地 `.html` 预览文件、以及含嵌套文件的子文件夹）。
- 验收前在终端记录该测试目录的文件总数与全部普通文件的 `shasum -a 256` 清单，用于结束后核对“零删除、零内容损毁”。

### 端到端验收清单

| 编号 | 真人操作步骤 | 预期可见与可核验结果 |
| --- | --- | --- |
| **AC-1 核心整理闭环（29 项零删搬移）** | 在真实 Studio 打开测试工作空间，在右侧 Agent 面板直接发自然语言（不提示工具名）：「按类型把 `生产/` 里的 29 项资料归类到子目录，保留所有版本和压缩包，不要删除任何文件。」若弹出批量确认卡，核对摘要后点「允许」。 | 1）Agent 主动调用 `editor_mkdir`（或 `editor_move` 自动建父目录）与 `editor_move`，不再回复“没有移动工具”，也不绕道用 shell `mv`；<br>2）`生产/` 下子目录创建完成，29 项全部到达目标位置，左侧文件树自动刷新为新结构；<br>3）带 `.assets` 的 Markdown 在新路径打开后图片仍完整显示；<br>4）终端核对文件总数与所有未改写二进制/版本文件 SHA-256 100% 一致，**零文件丢失或被删除**。 |
| **AC-2 已打开标签页与关联引用自动跟随** | 整理前先打开 3 类对象并保持干净（已保存）：<br>a）单篇 `.md` 文档 Tab；<br>b）某子文件夹内的一篇文档 Tab（随后整目录搬移）；<br>c）一份本地 `.html` 浏览器预览 Tab，并把一个待搬文件挂载到会话资源栏（`@`）。<br>让 Agent 搬移这些文件与父目录。 | 1）所有已打开 Tab 均保持打开不关闭，路径与标题（若改名）自动更新为新路径，再次 `Cmd+S` 保存到新路径且旧路径不再复活；<br>2）整目录搬移后，目录内已打开的 Tab 同样自动跟随；<br>3）本地 HTML 浏览器 Tab URL 跟随新路径且可继续预览；<br>4）会话资源栏的挂载路径自动更新为新路径。 |
| **AC-3 未保存修改保护（`EDITOR_SESSION_DIRTY`）** | 1）在编辑器中修改一篇已打开 `.md`（不按 `Cmd+S`，Tab 显示未保存圆点），让 Agent 移动该文件；<br>2）同样保留某子目录内一篇 `.md` 未保存，让 Agent 移动该子目录；<br>3）用户按 `Cmd+S` 保存后，再让 Agent 重试。 | 1）场景 1 与场景 2 均在触盘前整批拒绝，返回 `EDITOR_SESSION_DIRTY` 并指明未保存文件路径，**同批其余文件也未动**，用户草稿 100% 保留；<br>2）Agent 停止重试并提示用户先保存或放弃修改；<br>3）用户保存后重试，移动成功且 Tab 跟随新路径。 |
| **AC-4 目标已存在绝不覆盖（`EEXIST`）** | 在目标子目录中预先放置一个同名文件（例如 `02_BOM/BOM.xlsx`，内容为“已有原件”），让 Agent 执行包含搬移 `BOM.xlsx` 到该路径的批量整理。 | 1）预检即失败返回 `EEXIST` 及冲突路径；<br>2）目标 `02_BOM/BOM.xlsx` 原内容完全不变，未发生覆盖，也未静默生成 `BOM 副本.xlsx`；<br>3）同批其他文件未被半截搬走。 |
| **AC-5 边界与非法路径阻断** | 分别让 Agent 尝试：① 把文件移到工作空间外（`../outside.md`）；② 移动工作空间根目录本身；③ 把文件夹移进其自身子目录；④ 移动 `.git` 或其内部文件。 | 全部在主进程预检拒绝，返回结构化错误码（`OUTSIDE_WORKSPACE` / `EINVAL` / `PROTECTED_PATH`），工作区与外部目录零变更。 |
| **AC-6 权限模式与批量确认卡** | 1）在 `auto` 模式下让 Agent 重命名 1 个普通文件 → 应自动放行无弹窗；<br>2）在 `auto` 或 `auto-except-destructive` 模式下让 Agent 一次移动 >= 6 项 → 弹出单张批量确认卡（显示总数、目标目录、前 8 条映射、无「始终允许」按钮）；点「拒绝」后核对磁盘无任何变动；<br>3）切到 `categorized` 模式移动 1 个文件 → 弹出常规写入确认卡（允许选择「始终允许」）。 | 权限模式矩阵与卡片展示完全符合预期；点击「拒绝」后零文件变动，Agent 停止当前搬移并给出说明。 |
| **AC-7 中途失败回滚与重启恢复** | 1）在测试目录中构造中途失败条件（例如对批次中间某目标父目录设只读权限 `chmod 500`）后发起 5 项批量移动 → 验证前面已搬项自动滚回原位、新建空目录已清理，无残留半成品；<br>2）在开发调试下验证“已落盘 `disk-committed` 后关闭 Studio 再重启” → 启动后 Tab 路径与文件树自动对齐到新路径，journal 清空。 | 回滚后磁盘恢复到调用前精确状态；崩溃恢复后工作台与磁盘一致且无孤儿报错。 |
| **AC-8 跨工作空间切换安全** | 发起一次需要确认的批量移动，批准前切到工作空间 B（或在执行中切到 B），完成后切回工作空间 A。 | 工作空间 B 的 Tab 与文件树零污染；切回工作空间 A 时，文件树与 Tab 已正确反映移动后的新路径（或由 journal 恢复补齐）。 |

---

## 3. 工具清单、模块归属与参数契约

### 3.1 模块归属与命名风格

- **归属模块**：现有 `editor` 模块（`src/main/mcp/modules/editor/index.ts`），**不新建独立 `fs` MCP 模块**。
  - **理由**：
    1. `editor` 模块已包含面向整个工作空间的通用目录/文件读取能力（`editor_list`、`editor_read` 含 Office 提取），并非纯 Markdown 编辑器；
    2. `EditorToolModule` 已持有 `mainWindow`、`fileAccess.withAccess({ trustedWorkspace })`、`withProjectRelativePaths` 和 `pending` main↔renderer 请求确认表，是唯一能同时做“编辑器未保存会话检查 + 磁盘搬移 + 工作台投影”的现有宿主；
    3. 复用 `editor` 模块可零成本继承 `AgentScope`（`all` 与 `editor` 作用域均可见）、设置页模块开关与既有授权链，避免拆分 `editor_list` 与 `file_move` 造成模型选错工具或复制第二套编辑器 IPC。
- **是否需要单独的 `editor_rename`？**
  - **不需要**。重命名本质是同目录移动（`a/旧名.md` → `a/新名.md`），跨目录移动+改名是同一原子语义。合并为单一 `editor_move` 可减少工具选择歧义，并天然支持把“建目录 + 批量归类 + 顺手规范命名”合并为一次调用和一次确认。

### 3.2 工具清单总览

| 工具名 | 职责 | 风险注解 | 定时任务 | 短工作（MVP） |
| --- | --- | --- | --- | --- |
| `editor_mkdir` | 在当前本地工作空间内创建一个或多个目录（自动递归建父目录） | `readOnlyHint: false, destructiveHint: false`（write） | 拒绝（只读策略） | 拒绝（见 §5.2） |
| `editor_move` | 在当前本地工作空间内移动或重命名一个或多个文件/目录（单条与批量统一） | `readOnlyHint: false, destructiveHint: false`（write；批量/大目录/日记守卫动态要求确认） | 拒绝（只读策略） | 拒绝（见 §5.2） |

> 明确说明：**本模块不提供任何 `editor_delete` / `editor_trash` 工具**。

### 3.3 `editor_mkdir` 参数与返回契约

- **Description（给模型看）**：
  > 在当前本地工作空间内创建一个或多个目录（自动创建缺失的父目录）。目录已存在时幂等跳过；若目标路径已是普通文件或超出工作空间则拒绝。不删除或覆盖任何文件。
- **Input Schema**：
  ```json
  {
    "type": "object",
    "properties": {
      "paths": {
        "type": "array",
        "description": "要创建的目录路径列表（1–100 项），支持相对当前工作空间根目录的路径或工作空间内绝对路径。",
        "minItems": 1,
        "maxItems": 100,
        "items": { "type": "string", "minLength": 1 }
      }
    },
    "required": ["paths"]
  }
  ```
- **返回结构（成功）**：
  ```ts
  interface EditorMkdirResult {
    success: true
    created: string[]        // 本次新建的目录（工作空间内规范路径）
    alreadyExisted: string[] // 调用前已存在的目录
  }
  ```
- **关键语义**：
  - 全量预检所有 `paths`（工作空间边界、非空、无 `\0`、非 `.git` 内部、无路径段已是普通文件或越界符号链接）后再顺序创建；任一项不合法则整批拒绝，不创建任何目录。
  - 若 `paths` 中重复出现同一路径，自动去重。

### 3.4 `editor_move` 参数与返回契约

- **Description（给模型看）**：
  > 在当前本地工作空间内移动或重命名一个或多个文件/文件夹（支持同目录改名、跨目录搬移、目录整体搬移与批量整理）。`targetPath` 必须是包含最终文件/文件夹名的完整目标路径。目标已存在时拒绝且绝不覆盖；源文件（或被移动目录内任意文件）在编辑器有未保存修改时拒绝并返回 `EDITOR_SESSION_DIRTY`；移动单篇 Markdown 时会自动随迁其配套 `.assets` 资源目录并更新已打开标签页路径。不删除任何文件。
- **Input Schema**：
  ```json
  {
    "type": "object",
    "properties": {
      "moves": {
        "type": "array",
        "description": "移动/重命名清单（1–200 项）。每项的 targetPath 必须是最终完整路径（含文件名），不能只填父目录。",
        "minItems": 1,
        "maxItems": 200,
        "items": {
          "type": "object",
          "properties": {
            "sourcePath": {
              "type": "string",
              "description": "源文件路径或目录路径（工作空间相对路径或绝对路径）。"
            },
            "targetPath": {
              "type": "string",
              "description": "目标完整路径（必须含目标文件或目录名）。"
            }
          },
          "required": ["sourcePath", "targetPath"]
        }
      },
      "createParents": {
        "type": "boolean",
        "description": "目标父目录不存在时是否自动创建，默认 true。"
      },
      "summary": {
        "type": "string",
        "description": "可选，一句话说明本次整理意图（最多 120 字），用于审计日志与批量确认摘要。"
      }
    },
    "required": ["moves"]
  }
  ```
- **命名对齐说明**：单条对象字段固定使用 `sourcePath` / `targetPath`，与现有 `src/shared/ipc/fs.ts` 的 `FsFileRelocationMove`、`src/main/fs/file-service.ts` 的 `relocateMarkdownDocument` 以及 `src/main/mcp/tool-confirmation-summary.ts` 的 `PATH_KEYS` 保持 1:1 一致，不做二次字段映射。
- **返回结构（成功）**：
  ```ts
  interface EditorMoveResult {
    success: true
    operationId: string
    moved: Array<{
      sourcePath: string
      targetPath: string
      kind: 'file' | 'directory' | 'symlink'
      companionMoves?: Array<{ sourcePath: string; targetPath: string }>
    }>
    unchanged: string[]      // sourcePath === targetPath 的空操作项
    createdDirs: string[]    // 本次因 createParents 新建的目录
    projection: 'applied' | 'deferred-to-recovery' | 'warning'
    warnings?: string[]
  }
  ```

---

## 4. 核心行为规则与边界条件

### 4.1 工作空间边界与路径安全

1. **仅限本地工作空间**：依赖宿主签发的 `context.trustedWorkspace`（`kind === 'local'`）；`remote`、`global` 或缺失时 fail-closed 返回 `OUTSIDE_WORKSPACE`。相对路径由主进程统一按 `trustedWorkspace.rootPath` 解析（扩展 `withProjectRelativePaths` 支持 `paths[]` 与 `moves[]`）。
2. **禁止移出或逃逸工作空间**：
   - 所有路径复用 `FileService.validateEntryPath` 与 `validatePath(..., 'write')`，校验 `realpath` 归属 `canonicalRoot`；
   - **禁止移动/重命名工作空间根目录本身**（`sourcePath === root` 或 `targetPath === root` → `EINVAL`）；
   - **符号链接规则**：
     - 移动符号链接条目本身时，按 `validateEntryPath` 语义仅移动链接文件本体，不解引用外部目标；
     - 若路径中间段包含指向工作空间外的符号链接目录，因 Agent 非交互式上下文（`isInteractiveFileAccess() === false`），主进程直接拒绝 `OUTSIDE_WORKSPACE`（不继承交互式 linked directory 授权）。
3. **保护敏感路径**：
   - **`.git` 保护**：禁止将 `.git` 目录本身或其内部任何路径作为 `sourcePath`、`targetPath` 或 `mkdir` 目标（`PROTECTED_PATH`），防止破坏 Git 仓库。
   - **调度配置保护**：纳入 `claude-native-scheduling-policy.ts`（`STUDIO_FILE_MUTATION_TOOLS` + symlink 检查），阻断把文件移入 Claude/系统调度配置目录。

### 4.2 目标已存在策略：硬拒绝，绝不覆盖，不静默改名

| 场景 | 行为 | 错误码与返回信息 |
| --- | --- | --- |
| `targetPath` 已存在普通文件/目录/符号链接 | **预检拒绝，零覆盖、零自动加“副本”改名** | `EEXIST`；若目标恰好是已存在目录，补充提示「`targetPath` 必须包含最终文件名，例如 `目标目录/原文件名`」。 |
| `sourcePath === targetPath`（完全相同） | 视为无害空操作，跳过并记入 `unchanged` | 成功（无磁盘写入）。 |
| **大小写不敏感文件系统上的纯大小写改名**（如 macOS APFS：`bom.xlsx` → `BOM.xlsx`） | 若 `lstat(source)` 与 `lstat(target)` 的 `dev + ino` 相同且仅大小写不同，允许通过，**不误报 `EEXIST`**；执行时在同父目录经唯一临时名两步 `rename` 落盘，确保大小写变化生效。 | 成功。 |
| 批次内部重复 `sourcePath` | 预检拒绝 | `EINVAL: 批次中包含重复的 sourcePath`。 |
| 批次内部重复 `targetPath`（macOS/Windows 按大小写不敏感查重） | 预检拒绝 | `EEXIST: 批次中多个来源指向同一目标路径`。 |
| 批次内存在父子嵌套（同时移动 `dir` 与 `dir/a.md`） | 预检拒绝 | `EINVAL: 不能在同一批次同时移动目录及其内部子项`。 |
| 批次内首尾链式/互换（如 `a → b` 且 `b → c`，或 `a ↔ b`） | MVP 预检按目标已存在拒绝（`EEXIST`），避免临时中转命名复杂度；需要互换时由 Agent 分两步经明确中间名完成。 | `EEXIST`。 |

> **为什么不选择“冲突时自动改名（如 `_1` / `副本`）”？**
> 整理业务资料（如含多个版本与压缩包的 `生产/` 目录）时，文件名本身承载版本号与引用关系；静默改名会让 Agent 刚写的索引文档失效，也会掩盖本该由用户判断的重复文件问题。硬拒绝并一次性返回所有冲突项，与现有 `FileService.rename` / `FileService.move` 语义完全一致，也最安全。

### 4.3 跨目录移动、目录整体移动与 Markdown 配套资源

1. **跨目录移动**：
   - `createParents` 默认 `true`：预检阶段自顶向下检查缺失的父目录路径，确保路径上没有任何现有文件或外部符号链接阻挡（否则返回 `ENOTDIR` / `OUTSIDE_WORKSPACE`）；执行阶段按顺序创建并记录 `createdDirs`。
   - 若底层 `rename` 返回 `EXDEV`（跨挂载点/文件系统）：**直接失败并回滚**，绝不做“复制后删除源”，以守住“不提供删除”与原子性边界。
2. **目录本身移动**：
   - 使用 OS `rename` 原地移动整个目录树（保留全部子文件、子目录与时间戳），无需递归复制。
   - 严禁目录移入自身或其任意子目录（复用 `FileService.move` 的 `relative(safeOld, safeNew)` 校验 → `EINVAL`）。
   - 未保存草稿检查按**前缀匹配**覆盖该目录下所有已打开文档；成功后工作台按**前缀匹配**更新该目录下所有已打开 Tab 与资源挂载。
3. **单篇 Markdown 文件移动（含 `.assets` 随迁）**：
   - 若某项 `sourcePath` 与 `targetPath` 均为 `.md` / `.markdown` 且源为普通文件（非符号链接），复用 `FileService.relocateMarkdownDocument`：
     - 预检同时校验 `markdownAssetDirectoryPath(targetPath)` 不存在（否则 `EEXIST`）；
     - 若 `moves` 批次里又把该文档的托管 `.assets` 目录单独列了一项，预检直接拒绝并提示「移动 Markdown 会自动随迁配套 `.assets` 目录，请勿重复列出」；
     - 提交后将 `{ oldAssetDir, newAssetDir }` 记入 `companionMoves`，同步写入 `FileRelocationJournal` 并推送给渲染进程。
   - 若是在**整目录移动**中顺带移动的 `.md` + `.assets`，两者相对路径未变，走普通目录 `rename` 即可，不改写文档正文。
   - **明确边界**：仅随迁 Studio 托管的 `.assets` 目录；Markdown 正文中手写的其他相对链接（如指向同级 `.pdf`/`.xlsx`）不自动改写（见 §9 风险说明）。

### 4.4 编辑器未保存修改保护（`EDITOR_SESSION_DIRTY`）

严格对齐 `editor_write`（`src/main/mcp/modules/editor/index.ts:269-276`）与 `editorSessionState`（`src/renderer/src/features/editor-save-target.ts:25-36`）：

1. **触发范围**：对批次中每一项检查：
   - 源文件本身已在 `editorStore.files` 打开；
   - 源目录（`path.startsWith(sourcePath + '/')`）下有任意文件在 `editorStore.files` 打开；
   - 目标路径上存在未保存的编辑器缓冲（防御异常状态）。
2. **判定与行为**：
   - 命中任一文件满足 `dirty === true || saving === true || conflict === true`：**拒绝整批移动，零磁盘变更**，返回：
     `EDITOR_SESSION_DIRTY: 以下文件在编辑器中有未保存修改、正在保存或存在外部变更冲突，本次未移动任何文件：<列表>。请先请用户保存或放弃修改后再试。`
   - 渲染进程 5 秒未响应检查请求：**fail-closed 返回 `EDITOR_SESSION_UNKNOWN`**，零磁盘变更。
   - 命中的已打开文件全部为**干净状态**（`open: true, dirty: false, saving: false, conflict: false`）：允许移动，并在触盘前由渲染进程对涉及的 `sourcePath` 前缀加 `beginEditorFileRelocation` 保存锁，防止搬移几十毫秒窗口内 `Cmd+S` 写回旧路径。

### 4.5 已打开标签页与工作台投影跟随（复用唯一链路）

不另起新同步通道，直接复用 `src/renderer/src/features/file-relocation/file-relocation-transition.ts` 的 5 阶段投影（并做两项小补强以支持批量）：

| 投影对象 | 已有能力（复用） | 批量适配补强 |
| --- | --- | --- |
| `editor-store` | `rebaseFilePaths(old, new)` + `relocateMarkdownFile(old, new, snapshot)`（保留草稿键、视图状态、滚动/选区） | 顺序遍历批次全部 `moves`；对含 `.assets` 改写且当前已打开的 `.md`，渲染进程按 `fs.readTextDocument` 拉取新快照调 `relocateMarkdownFile`，避免主→渲染 IPC 塞大段文本。 |
| `tab-store` | `rebaseFilePaths(old, new)`（同时更新 `tab.filePath` 与 `tab.hardwareGerber.packagePath`，支持文件与目录前缀） | 修复现有 `file-relocation-transition.ts:114-117` 仅更新第一条 `targetPath` 标题的问题，改为对所有发生文件名变更的 `moves` 更新 `tab.title`。 |
| `agent-store` | `rebaseMountedResourcePaths(old, new)`（更新所有会话的 `@` 挂载文件/目录） | 按批次顺序全量重放。 |
| `browser-store` | `captureBrowserFileBindings` + `setUrl` + `browser.navigate`（本地 HTML 预览 Tab 跟随新 `file://` URL） | 对批次中所有 `moves` 统一采集并重导航。 |
| `fs-store` | `projectFileTreeRelocation`、`expandedPaths`/`selectedPath` 重映射 + 受影响目录 `refreshDir` + `persistWorkspaceSectionNow` | 批量场景对所有受影响的 `sourceParent` 与 `targetParent` 去重后统一刷新，避免逐项 29 次抖动刷新。 |

### 4.6 批量中途失败回滚与 `FileRelocationJournal` 崩溃恢复

```mermaid
flowchart TD
    A["Agent 调用 editor_move(moves)"] --> B["授权 Broker + 批量/日记守卫确认"]
    B -->|拒绝| Z1["返回 denied，零触盘"]
    B -->|允许| C["主进程全量预检（边界/存在性/无覆盖/无重叠/.git/.assets）"]
    C -->|任一失败| Z2["返回结构化错误，零触盘"]
    C -->|通过| D["IPC: relocationPrepare → 渲染进程查脏 + 加保存锁"]
    D -->|有脏文件或超时| Z3["返回 EDITOR_SESSION_DIRTY / UNKNOWN，零触盘"]
    D -->|clean + locked| E["FileRelocationJournal.begin(prepared)"]
    E --> F["按序创建父目录 + 顺序执行 move / relocateMarkdownDocument"]
    F -->|第 k 项失败或 abortSignal 取消| G["逆序回滚 0..k-1 + rmdir 本次新建空目录"]
    G -->|回滚 100% 成功| H1["删除 journal prepared + 释放保存锁 → 返回 MOVE_ROLLED_BACK"]
    G -->|回滚部分失败| H2["保留/标记 journal conflict + 释放锁 → 返回 MOVE_PARTIAL_ROLLBACK_FAILED（如实列剩余项）"]
    F -->|全部成功| I["FileRelocationJournal.markCommitted(disk-committed, actualMoves)"]
    I --> J["IPC: relocationCommit → 渲染进程执行统一投影 + 持久化 + 释放锁"]
    J -->|当前激活工作空间匹配且无警告| K1["completeFileRelocation(operationId) → 返回 projection: applied"]
    J -->|工作空间已切换或超时| K2["保留 disk-committed → 返回 projection: deferred-to-recovery（下次打开/重启由 recoverPendingFileRelocations 自动补齐）"]
```

- **直接复用 `FileRelocationJournal`**：
  - 既有数据结构 `moves: FileRelocationJournalMove[]` 天然支持批量数组，无需改文件格式（保持 `version: 1`）。
  - 仅需在 `FileService` 内提供进程内直调入口（与现有 `beginFileRelocation` / `markFileRelocationCommitted` / `removeFileRelocation` 共用同一 `FileRelocationJournal` 实例和串行 `queue`），避免与用户手动拖拽重命名并发交错。
  - **崩溃恢复闭环**：
    - 崩溃在首个 `rename` 之前 → 重启 `listForWorkspace` 见全部源在、目标无 → 自动清理 `prepared`；
    - 崩溃在全部 `rename` 落盘之后（即使未及 `markCommitted` 或未及渲染投影）→ 重启见源全无、目标全在 → 自动升为 `disk-committed`，`use-workspace-bootstrap.ts` 调用 `recoverPendingFileRelocations` 完成 Tab/编辑器/资源/文件树对齐；
    - 崩溃在 29 项搬移半途 → 重启见混合态 → 标记 `conflict`，写入诊断并保留记录供人工核查，**绝不瞎猜覆盖**。

---

## 5. 风险等级、确认点与策略联动

### 5.1 权限模式与确认矩阵（对齐 ADR 0020 & 架构宪法 §7）

| 场景 | 静态分类 | `auto` | `auto-except-destructive` | `categorized` | `strict` | 是否允许「始终允许」 |
| --- | --- | --- | --- | --- | --- | --- |
| `editor_mkdir`（任意 1..100 个目录） | `write` | 自动放行 | 自动放行 | 确认 | 确认 | 允许（常规 write） |
| `editor_move` 小规模（1–5 项，无大目录跨层级搬移，不破坏日记结构） | `write` | 自动放行 | 自动放行 | 确认 | 确认 | 允许（常规 write） |
| `editor_move` **触发批量/高影响守卫**：<br>• `moves.length >= 6`；或<br>• 跨目录搬移含 >= 20 个后代文件的目录（有界扫描上限 21 即停）；或<br>• 移动/改名日记工作空间已识别日记导致脱离 `YYYY/MM/MMDD_*.md` 规则 | `write` + `executionPolicy.requireConfirmation: true` | **一次性确认** | **一次性确认** | **一次性确认** | **一次性确认** | **禁用（`allowAlways: false`）** |

> **关键核对（`agent-tool-authorization-broker.ts:414-415`）**：
> `mandatoryConfirmation = destructiveFloor || input.executionPolicy?.requireConfirmation === true`。
> 因此在 `EditorToolModule.getExecutionPolicy` 返回 `{ requireConfirmation: true, riskLevel: 'write', allowAlways: false, reason }` 时，**无需修改 broker 核心状态机，就能在全部 4 种权限模式下稳定生效**，且不会把移动错误标成高危删除。
> 注：为了在 `PermissionCard` 与 `WorkbenchAgentConversation` 紧凑卡片里直接展示清晰的静态守卫文案，broker 对 `executionPolicy.requireConfirmation` 可同时透传静态有界 `guard`（如 `批量移动 29 项（不删除、不覆盖）需要本次确认`），不承载用户原始路径。

### 5.2 与现有特殊授权域的联动（一个不漏）

1. **短工作（`work-task-write-policy.ts`，ADR 0035）**：
   - 现状第 132 行对未白名单登记的非只读 Studio 工具默认拒绝。MVP **保持拒绝**（给 `editor_mkdir` / `editor_move` 补充可读提示：「短工作仅限修改任务声明的可写资源内容，运行中不支持搬移或重组目录」），避免在精确单文件任务中意外改动任务绑定的相对路径导致任务引用失效。
2. **Owner 事务并发冲突守卫（`owner-affair-write-guard.ts`，ADR 0039）**：
   - 将 `editor_mkdir`、`editor_move` 加入 `EDITOR_WRITE_TOOLS`，扩展 `targetPaths` 提取 `paths[]` 与 `moves[].sourcePath` + `moves[].targetPath`。普通会话若试图搬移正在推进的 Owner 事务目录内的文件，自动先弹窗询问是否暂停该 Owner。
3. **Owner 会话自身权限（ADR 0041）**：
   - 在 Owner 事务写入范围内，按 ADR 0041 级别与审计要求执行；超出事务写入范围的批量移动属于 ADR 0041 §3.4 硬底线，一律暂停。
4. **定时任务（`scheduledTaskPolicy`）与只读子会话**：
   - 定时任务白名单固定只含 `editor_read` / `editor_list`，且 broker 对 `readOnlyHint: false` 直接拒绝；天然不可调用新工具。
5. **不提供删除的硬承诺**：
   - 不在 `delete-kill-policy.ts` 中把 `editor_move` 划入删除类，但同时在代码契约层保证 `editor_move` 绝不调用 `unlink` / `rm` / `trashItem`（仅允许 `rename` 与回滚时 `rmdir` 本次新建的空目录）。

### 5.3 批量确认卡片展示方案（复用现有 `PermissionCard`，无新 UI）

在 `src/main/mcp/tool-confirmation-summary.ts` 为 `editor_mkdir` 与 `editor_move` 增加专用摘要分支（复用 `summarizePath` 脱敏为工作空间相对路径，严守 `MAX_AGENT_CONFIRMATION_SUMMARY_ROWS = 16` 契约上限）：

- **`editor_move` 摘要示例（29 项整理场景）**：
  - `操作`：`editor_move`
  - `范围`：`移动 29 项（含 3 个目录、26 个文件），涉及 6 个目标目录，不删除、不覆盖`
  - `说明`：`将生产资料按类型归类到子目录`（来自可选 `summary`，截断 <= 120 字）
  - `自动建目录`：`./生产/01_原理图与PCB 等 6 个目录`（仅当有缺失父目录时展示）
  - `清单预览`（最多 8 行 monospace，每行 1 条）：
    - `1.` `./生产/LCD.PcbDoc → ./生产/01_原理图与PCB/LCD.PcbDoc`
    - `2.` `./生产/POWER.SchDoc → ./生产/01_原理图与PCB/POWER.SchDoc`
    - ……
    - `8.` `./生产/BOM_v2.xlsx → ./生产/02_BOM清单/BOM_v2.xlsx`
  - `其余`：`… 以及另外 21 项（同批次执行，任一冲突整批不落盘，失败自动回滚）`
  - `风险`：`写入`
  - `原因`（`guard`）：`批量移动 29 项（不删除、不覆盖）需要本次确认`
  - 按钮：`[允许]` `[拒绝]`（无 `[始终允许]`）

---

## 6. 状态所有者、IPC / 权限面、失败降级与诊断

### 6.1 状态所有者矩阵

| 状态 / 事实 | 唯一所有者 | 备注 |
| --- | --- | --- |
| 磁盘目录创建、移动、Markdown 随迁、逆序回滚 | Main `FileService`（`src/main/fs/file-service.ts`） | 复用 `validateEntryPath`、`validatePath`、`relocateMarkdownDocument`；新增 `relocateEntries` 批处理入口 |
| 崩溃恢复日志（`prepared` / `disk-committed` / `conflict`） | Main `FileRelocationJournal`（`src/main/fs/file-relocation-journal.ts`） | 单一串行队列，UI 重命名/拖拽与 Agent 移动共用同一份 journal 文件 |
| 工具授权、模式、批量/日记确认、Owner 暂停门禁 | Main `AgentToolAuthorizationBroker` + `PermissionManager` | 策略全在 broker + `getExecutionPolicy`，渲染端只渲染确认卡与回传点击 |
| 已打开编辑器会话脏状态、保存锁、Tab/文件树/资源栏实时投影 | Renderer `editor-store / tab-store / agent-store / browser-store / fs-store` | 通过 `file-relocation-transition.ts` 唯一投影引擎更新，禁止 `EditorToolModule` 绕过直接改写 `WorkspaceStateService` |
| 工作空间持久化快照（Tab 列表、文件树展开态等） | Main `WorkspaceStateService`（由渲染端投影阶段调用 `persistRuntimeSections` 统一写回） | 保持现有单写路径 |

### 6.2 IPC 与权限面收敛（遵守 `ipc-contract-convergence.md`）

在 `src/shared/ipc/editor.ts`、`src/preload/renderer-support-api.ts`、`src/main/ipc/editor-ipc.ts`、`src/renderer/src/bootstrap/use-editor-agent-requests.ts` 与 `src/main/ipc/ipc-event-flow-inventory.ts` 同步登记（零裸字符串、对称 disposer、preload 边界校验）：

| 通道 | 方向 | 负载与边界校验 | 职责 |
| --- | --- | --- | --- |
| `editor:relocationPrepareRequest` | main → renderer | `{ id, workspacePath, sourcePaths(<=200), targetPaths(<=200) }`（路径均 <= 4096 字符、无 `\0`） | 检查所有命中源/目标（含目录前缀）的打开会话是否 `dirty/saving/conflict`；干净时加 `beginEditorFileRelocation` 保存锁（带 60s 安全 TTL 防死锁） |
| `editor:relocationPrepareResult` | renderer → main | `{ id, ok, lockId?, dirtyPaths?, activeWorkspaceMismatch? }` | 回传检查结果与锁 ID（走 `TrustedRendererGuard`） |
| `editor:relocationCommitRequest` | main → renderer | `{ id, operationId, workspacePath, lockId?, moves(<=200), relocatedMarkdownTargets(<=200) }` | 磁盘已落盘后触发统一工作台投影、按需刷新已打开 Markdown 快照、持久化、调用 `completeFileRelocation` 并释放锁 |
| `editor:relocationCommitResult` | renderer → main | `{ id, applied, deferredToRecovery?, warnings? }` | 回传投影结果（走 `TrustedRendererGuard`） |
| `editor:relocationAbort` | main → renderer | `{ lockId, reason }` | 预检失败、确认拒绝或磁盘回滚后立即释放渲染端保存锁 |

> **负载安全设计**：`relocationCommitRequest` **不携带 Markdown 文件正文**，只传路径列表 `relocatedMarkdownTargets`；若某篇 Markdown 正在编辑器中打开，由渲染进程自行通过 `fs.readTextDocument` 拉取新快照，确保 main→renderer 事件永远落在 `isBoundedIpcEventPayload` 有界限制内。

**同时需同步更新的后端路径/白名单登记点**：
- `src/main/agent-core/backends/local-claude-code-backend.ts`：`STUDIO_EDITOR_TOOLS` 增加 `editor_mkdir`、`editor_move`，`resolveWorkspaceToolInput` 扩展支持 `paths[]` 与 `moves[].sourcePath/targetPath`。
- `src/main/agent-core/backends/claude-native-scheduling-policy.ts`：`STUDIO_FILE_MUTATION_TOOLS` 与路径提取器覆盖 `paths[]`、`moves[]`。
- `src/main/agent-core/tools/owner-affair-write-guard.ts`：`EDITOR_WRITE_TOOLS` 与 `targetPaths` 覆盖 `paths[]`、`moves[]`。
- `src/main/agent-core/tools/work-task-write-policy.ts`：明确对 `editor_mkdir` / `editor_move` 返回可读短工作拒绝文案。

### 6.3 失败降级表

| 故障点 | 降级行为 | 用户与 Agent 看到的事实 |
| --- | --- | --- |
| `editor` 模块在设置中被禁用或初始化失败 | MCP 隐藏/拒绝工具；不影响文件树手动重命名/拖拽与其他模块 | 返回「工具模块 `editor` 不可用」 |
| 主窗口不存在或 `relocationPrepare` 超时（5s） | **Fail-closed**，不触盘 | 返回 `EDITOR_SESSION_UNKNOWN`，磁盘零变更 |
| `FileRelocationJournal` 不可用或文件损坏 | `editor_move` **Fail-closed**，不触盘；`editor_mkdir` 不依赖 journal 仍可用 | 返回 `FILE_RELOCATION_JOURNAL_UNAVAILABLE / DAMAGED` |
| `relocationCommit` 超时（10s）或渲染端工作空间已切换 | 磁盘已提交，journal 保留 `disk-committed`，锁到期自动释放 | 返回 `projection: 'deferred-to-recovery'` 与 `operationId`；下次切换回该工作空间或重启自动补齐投影 |
| 磁盘执行中途单条失败（`EACCES` / `EBUSY` / `EXDEV` / `AbortSignal`） | 立即逆序回滚已搬项与新建空目录 | 回滚全成功返回 `MOVE_ROLLED_BACK`；回滚局部失败返回 `MOVE_PARTIAL_ROLLBACK_FAILED` 并如实列出每项实际位置与 `operationId` |

### 6.4 诊断与审计方式

- **主进程结构化诊断日志**（默认脱敏，只记工作空间相对路径与计数，不记文件内容）：
  记录 `{ operationId, conversationId, agentRunId, toolName, requestedCount, movedCount, createdDirCount, rolledBackCount, confirmationRequired, confirmationOutcome, projection, errorCode, durationMs }`。
- **渲染进程诊断日志**（接入现有「复制完整诊断日志」）：
  复用 `recordRendererDiagnosticLog` 的 `[FileRelocation]` 事件，新增 `origin: 'agent' | 'ui' | 'recovery'` 字段，与主进程通过同一个 `operationId` 串联，方便定位任何“磁盘已搬但 Tab 未跟”的问题。

### 6.5 验证方式（工程门禁 + 真实验收）

1. **自动化测试（工程门禁）**：
   - **主进程 `FileService` 单测**：`mkdir` 批量预检与文件冲突、`move` 批量预检（重源/重目标/父子嵌套/自嵌套/工作空间外/符号链接逃逸/`.git` 保护/大小写纯改名/Markdown `.assets` 随迁与重复列出拒绝）、中途失败逆序回滚与空目录清理、部分回滚失败如实报告、`FileRelocationJournal` 崩溃三态恢复。
   - **`EditorToolModule` 单测**：相对路径解析（`paths[]`、`moves[]`）、`EDITOR_SESSION_DIRTY`（单文件与目录子文件）、`EDITOR_SESSION_UNKNOWN` 超时拒绝、`abortSignal` 中途取消回滚、非激活工作空间 `deferred-to-recovery`、锁释放 `relocationAbort`。
   - **授权与策略单测**：`AgentToolAuthorizationBroker` 四模式 × 小搬移/批量(>=6)/大目录(>=20)/日记路径破坏矩阵、`allowAlways: false`、`tool-confirmation-summary` 脱敏与行数边界、`owner-affair-write-guard` 冲突暂停、`work-task-write-policy` 与 `scheduledTaskPolicy` 拒绝、`claude-native-scheduling-policy` 阻断。
   - **渲染端投影单测**：`file-relocation-transition` 批量 10+ 项重放（全部 Tab 标题更新、已打开 `.md` 快照刷新、目录内 Tab 前缀跟随、HTML 浏览器 Tab 重导航、`mountedResources` 更新、重启恢复多条 `moves`）。
   - **仓库门禁**：`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm verify`（含 IPC contract / 事件库存 AST 门禁）。
2. **真实应用验收（产品门禁）**：
   - 真人在真实 Studio 执行第 2 节 **AC-1 ~ AC-8** 全部用例，并核对 29 项样本前后 SHA-256 与文件数量。

---

## 7. 提示词调整方案（`EDITOR_WRITE_GUIDANCE` 及后端说明）

### 7.1 `src/main/agent-core/backends/editor-write-guidance.ts`

现状末尾两句（第 12–13 行）是过渡方案，允许模型用 shell 的 `mkdir` / `mv` 整理目录。新工具落地后应改为**明确引导优先使用 `editor_mkdir` 与 `editor_move`**：

```ts
export const EDITOR_WRITE_GUIDANCE =
  '修改工作空间里的 Markdown、日记、计划等文本文档时，使用 cclink_studio 的 editor_write、editor_append 或 editor_insert，' +
  '不要用 shell 命令、重定向或补丁直接改写：用户可能正在 Studio 编辑器里修改同一文件。' +
  '整理目录、新建文件夹、移动或重命名工作空间内的任何文件或文件夹（包括文档、图纸、图片、压缩包等）时，' +
  '优先使用 cclink_studio 的 editor_mkdir 和 editor_move，不要优先用 shell 的 mkdir 或 mv：' +
  'Studio 工具会自动检查未保存草稿、拒绝覆盖同名文件、随迁 Markdown 配套资源目录、让已打开标签页跟随新路径并支持批量失败回滚。' +
  '批量整理多个文件时，先用 editor_list 确认现状，先在回复中说明方案，再尽量合并为一次 editor_move 提交完整清单（targetPath 必须包含最终文件名）。' +
  '这些工具在用户有未保存修改时会返回 EDITOR_SESSION_DIRTY，目标已存在时会返回 EEXIST，均不会写入或覆盖；' +
  '收到它们时停止操作并告知用户，不要绕道用 shell 强行覆盖或顺带删除文件。' +
  '源代码文件的内容编辑仍可使用原生补丁工具；仅当需要 git mv 保留 Git 暂存语义或 editor 工具不可用时，才使用 shell。'
```

### 7.2 同步检查两处后端提示注入点

1. `src/main/agent-core/backends/local-claude-code-backend.ts`（第 454–463 行 `### 编辑器使用`）：
   - 补充一行：`- 需要新建目录、整理文件结构、移动或重命名工作空间内的文件/文件夹时，使用 editor_mkdir 和 editor_move（批量整理尽量合并为一次 editor_move 调用）`。
2. `src/main/agent-core/backends/local-codex-backend.ts`（第 281 行）：
   - 现状仅在 `this.nativeToolsAllowed` 为真时注入 `EDITOR_WRITE_GUIDANCE`。建议在 `nativeToolsAllowed === false` 时也保留一条精简指引，明确告知 Codex 可用 `editor_mkdir` / `editor_move` 完成目录整理，避免无 shell 作用域下模型误以为无法搬移文件。

---

## 8. 建议拍板项（实现前确认）

以下 4 项均已给出推荐默认值，若无异议可直接按推荐方案进入实现：

| 编号 | 决策点 | 推荐方案（默认写入上文） | 备选方案 |
| --- | --- | --- | --- |
| **D-1** | 工具模块与数量 | 放入现有 `editor` 模块，新增 `editor_mkdir` + `editor_move`（共 2 个，不单设 `editor_rename`） | 新建独立 `fs` 模块；或额外拆出 `editor_rename` |
| **D-2** | 同名冲突策略 | 预检硬失败（`EEXIST`），绝不覆盖、不静默加“副本”改名 | 增加 `onConflict: 'rename'` 自动后缀 |
| **D-3** | 批量确认阈值 | `moves.length >= 6` 或跨层级搬移含 `>= 20` 后代文件的目录，或破坏日记命名规则 → 一次性确认（`allowAlways: false`） | 无论数量多少，在 `auto` 模式下均不弹确认（与宪法 §7“批量影响需确认”冲突，不推荐） |
| **D-4** | 批量确认 UI | 复用现有 `PermissionCard` + 专用 `summarizeToolConfirmation`（展示统计 + 目标目录 + 前 8 条映射），暂不出新确认卡 UI | 新增可滚动展开全部 29 项的专用批量搬移确认卡片（Phase 2 按真实验收反馈再决定） |

---

## 9. 主要风险与明确不做的事

### 9.1 主要风险（如实披露）

1. **强杀/断电导致的跨多项半提交窗口**：POSIX 不支持多文件原子事务；运行时错误可通过预检 + 逆序回滚兜底，但进程在搬到第 15/29 项时被 `SIGKILL` 仍会产生半状态。现方案靠 `FileRelocationJournal` 在重启时识别为 `conflict` 并保留现场，不自动猜测覆盖，需用户查看诊断日志手动收尾。
2. **Markdown 非托管相对链接不自动改写**：`relocateMarkdownDocument` 只随迁并改写 Studio 托管的 `.assets/` 目录；文档中手工引用的同级 `.pdf` / `.xlsx` / 另一篇 `.md` 相对链接不会随移动自动更新，需由 Agent 在搬移后按需用 `editor_write` 刷新索引链接。
3. **批量确认 60 秒超时体验**：`PermissionManager` 固定 60 秒超时自动拒绝。若用户看到批量确认卡后想逐条对照目录超过 1 分钟，确认会超时失效；目前靠提示词先在对话中说明方案缓解，如真人验收中高频触发，后续可单独评估批量确认的超时策略。
4. **大批量搬移期间的 `fs.watch` 事件风暴**：单次搬移 29 项会触发大量原生文件监听事件，实现时需确认 `fs-store` 在投影提交期间不被乱序 watcher 事件覆盖旧树，真实验收需重点观察左侧文件树是否闪烁或残留幽灵节点。
5. **macOS Unicode NFC/NFD 与大小写不敏感细节**：中文或带重音符号文件名在 macOS 上可能出现 NFC/NFD 表示差异，预检查重与 `editorStore` 键匹配需保持与工作空间既有路径规范化一致。
6. **原生 Bash `mv` 的非强制绕过**：`EDITOR_WRITE_GUIDANCE` 属于引导而非硬禁令（遵守 ADR 0020 不破坏正常命令行构建/脚本工作流），模型仍可能主动选择 `Bash mv`；编辑器外部变更冲突提示与文件树监听继续作为最后安全网。

### 9.2 明确不做的事（Non-Goals）

- ❌ **不提供任何删除或移到废纸篓工具**（无 `editor_delete` / `editor_trash`，绝不调用 `unlink`/`rm`/`trashItem`）。
- ❌ **不支持覆盖目标**（不提供 `overwrite: true` 参数）或静默加“副本”改名。
- ❌ **不支持跨工作空间移动、访问工作空间外路径或通过符号链接写入外部目录**。
- ❌ **不支持跨文件系统拷贝+删除降级**（遇 `EXDEV` 直接失败并回滚）。
- ❌ **不新增 `editor_copy` 工具**（控制工具面增长）。
- ❌ **不自动保存用户编辑器中的未保存修改**（遇 `EDITOR_SESSION_DIRTY` 一律停止）。
- ❌ **不新建独立 `fs` MCP 模块、不新建第二套 Tab/文件树/Journal 状态所有者、不新建批量确认专用 UI 组件**。
- ❌ **不开放给定时任务与当前短工作模式，不覆盖远程工作空间（`RemoteProvider`）**。

---

## 10. 验收记录（2026-12-08）

用真实 Electron 应用、隔离 profile 和合成 12 项工作区，由真实默认 Agent（本机 Codex）执行 `scripts/agent-file-move-real-smoke.mjs`（需先 `electron-vite build`）：

| 项 | 结果 | 证据 |
| --- | --- | --- |
| AC-1 批量整理 | 通过 | Agent 先 `editor_list` 再一次 `editor_move` 归类 11 个文件到 5 个子目录；全部文件 SHA-256 前后一致，`方案.assets` 随迁 |
| AC-2 标签页跟随 | 通过 | 已打开的 `方案.md` 跟随新路径，`Cmd+S` 写入新路径，旧路径未复活 |
| AC-3 未保存拒绝 | 通过（需关闭 Markdown 自动保存制造未保存状态） | 返回 `EDITOR_SESSION_DIRTY`，文件未改名，Agent 停止并提示保存 |
| AC-4 不覆盖 | 通过 | 返回 `EEXIST`，目标原内容与源文件均不变 |
| AC-6 批量确认 | 通过 | `auto-except-destructive` 下弹一次确认卡，列前 8 条映射，仅「允许 / 拒绝」 |
| AC-5 边界、AC-7 回滚与重启恢复、AC-8 跨工作空间切换 | 仅单测覆盖，未做真实应用验收 | `src/main/fs/relocation-batch.test.ts` 等 |

验收中发现并修复：移动 Markdown 时即使相对路径未变也会把资源链接改写成百分号编码（文件树拖拽同样受影响）。
