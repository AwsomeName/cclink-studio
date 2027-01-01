> 已退役 · 本稿中的旧任务流程仅作历史参考，现行文件能力见 ADR 0110。

# 自定义能力（HTML 三栏工作台）开发计划

> 日期：2026-12-29 · 状态：阶段 1 工程验证通过，阶段 2、3 未实施
> 执行：Codex 按阶段开发，agy 按第 9 节验收
> 依据：[产品逻辑](custom-capabilities-product-logic.md) · [ADR 0103](../decisions/0103-html-custom-capabilities.md) · [已确认原型](../design/custom-capabilities-html-2026-12-29/index.html) · [架构宪法](../architecture.md)

**用户现在能做什么**：只能用「供应商比选 / 逐条评审」两种模板，右侧是无工具的专用聊天。
**全部阶段完成后**：在本地项目里不选模板新建能力，与真实 Agent 边聊边生成中栏（和可选左栏）界面，再切到工作模式处理项目文件；改坏能一键恢复。

本文的代码结论来自 2026-12-29 对工作区的只读核对。编写时没有运行类型检查、测试或构建。行号会漂移，请以符号名为准。标有「先核对」的地方，动手前要读一次代码，不能照抄假设。

---

## 1. 先看这五个会改变做法的事实

| # | 代码现状 | 对方案的影响 |
| --- | --- | --- |
| 1 | `workTaskPolicy` 会让 `isScopedRun` 为真、`hasFullLocalAccess` 为假，并关闭 Bash、外部 MCP、终端挂载等工具（`run-access.ts`、`work-task-write-policy.ts`、`tool-host.ts`） | **两种模式都不得使用 `workTaskPolicy`**，否则完全访问会被模块降权，违反统一权限规则 |
| 2 | 完全访问下，Codex 以 `approvalPolicy: 'never'` 和 `danger-full-access` 运行，原生写文件不经过权限 broker（`local-codex-backend.ts`） | 无法做到「每次写入前拦截并快照」。改为**每轮定制运行开始前快照，结束后按哈希核对** |
| 3 | `cclink-studio-path-policy.ts` 忽略 `/.cclink-studio/*`，并把未列入白名单的路径判为禁止提交 | 「能力随 Git 同步」**目前不成立**，需要专门放行、校验和测试（阶段 3） |
| 4 | `App.tsx` 用 `reviewOwner` 把整个右栏换成一个 `div`，真实 Agent 面板不会渲染 | 右栏必须走 `AgentWorkspace` 的 `chatHeader`，替换分支在阶段 3 删除 |
| 5 | `work-task-file.ts` 用 `customReview` 严格解析旧 `.work.md` | 旧 schema 和 `reviewReport` **必须保留**，直接删掉会让旧文件打不开 |

---

## 2. 架构总览

### 2.1 状态归属

| 状态 | 唯一所有者 | 持久化位置 | 渲染层能做什么 |
| --- | --- | --- | --- |
| 能力定义（清单、HTML、说明） | 主进程 `CustomCapabilityService` | 项目 `.cclink-studio/capabilities/<id>/` | 只读摘要 |
| 信任、快照、会话绑定、上次选区 | 同上，经 `CapabilityLocalStore` | `userData/custom-capabilities/` | 只读投影，发起命令 |
| 视图实例、代次、共享瞬时状态 | 主进程 `CapabilityViewManager` | 内存（选区摘要除外） | 上报槽位矩形 |
| 会话消息、运行状态、草稿 | 现有 `AgentStore` / `AgentBridge` | 现有会话存储 | 不变 |
| 权限判定 | 现有 `AgentToolAuthorizationBroker` 与档位 | 现有 | 不变 |
| 固定、排序、隐藏 | 现有 `ui-store` / `capability-layout` | 现有 | 不变 |
| 业务数据 | 项目内真实文件 | 项目 | 用现有编辑器打开 |

渲染层只允许有一个投影 store（`custom-capability-store.ts`）。它不写 `localStorage`，不自行推断信任、健康或版本状态。

### 2.2 数据流

```text
左视图 sidebar.html ─┐                      ┌─ 磁盘：能力定义目录
                     ├─ 隔离 preload ─ 主进程 ┼─ userData：信任 / 快照 / 绑定
中视图 main.html ────┘   （按 sender 核验）   └─ 项目数据文件（声明范围 + realpath）
                               │ 类型化 IPC（可信 renderer）
主渲染器：左槽位 │ 中槽位 + 横幅 │ 真实 AgentWorkspace + 能力头部
                               │ 现有 sendMessage
                      AgentBridge → 会话运行绑定 → 现有后端与权限引擎
```

### 2.3 失败降级

| 故障 | 表现 | 不受影响 |
| --- | --- | --- |
| 单个能力清单损坏 | 目录中显示「无法读取」和原因，可查看源码 | 其他能力 |
| HTML 报错或白屏 | 错误条 + 恢复上一版 / 发给定制 Agent / 查看数据文件 | Agent、业务文件、编辑器 |
| 左视图失败 | 该槽回退默认列表并提示，中栏继续 | 中栏 |
| `userData` 登记损坏 | 损坏文件改名保留；所有能力视为未信任 | 定义与业务文件 |
| 远程或未打开项目 | 说明「仅限本地项目」，不创建视图 | 整个工作台 |

---

## 3. 技术拍板

**D1 会话运行绑定泛化为一套。** 把 `AgentBridge.workTaskHook` 泛化成 `ConversationRunBinding` 提供者列表，短工作和能力各是一个提供者。同一会话最多命中一个，命中两个时停止运行。不为能力另写发送、停止或收尾流程。

**D2 定制模式靠执行目录收窄。** 本轮执行根设为能力定义目录，项目身份仍是原项目，做法与会话 worktree 相同（`tree.path` 覆盖 `resourceContext.workspace.rootPath`）。

- 严格档和自动档：由现有引擎按执行根判断，目录外的写入走现有确认。
- 完全访问：**仍是完全访问，不做硬拦截**。上下文说明默认只改本目录；结束时能核对到的声明数据文件变化要如实提示。
- 界面文案用「默认只改能力目录」，不得写「无法修改其他文件」。

**D3 工作模式就是普通项目会话。** 执行根为项目根，工具、MCP、终端、多主机授权与普通会话完全一致，仅附加说明和选区。若本轮改动了能力源码，不自动信任，按哈希变化处理并引导去定制模式。

**D4 信任对象是整份定义。** 哈希覆盖所有定义文件。返回给视图的是已校验的内存字节，不在校验后重新读盘，避免校验与使用之间被替换。

**D5 抽取共用隔离外壳，不复制。** `PersonalView` 与能力视图共用 session、权限、导航、边界和崩溃处理；React 编译和空间资源留在 `personal-app`。

**D6 视图不进可信 renderer 名单。** 隔离页的调用走独立 IPC 通道，按 `event.sender` 反查存活槽位。`registerTrustedIpcContract` 只服务主窗口。

**D7 两个能力会话首版不支持独立 worktree。** 视图展示的是主目录，若 Agent 写到 worktree，界面不会更新。能力会话隐藏该入口；已绑定 worktree 的会话不能绑定为能力会话。

**D8 新旧入口不并存双写。** 阶段 2 起新建入口只创建 HTML 能力；阶段 3 再删除旧代码。旧 `studio.review.v1:` 数据不读取、不迁移、不静默删除。

---

## 4. 文件清单

### 4.1 新增

| 路径 | 阶段 | 职责 |
| --- | --- | --- |
| `src/shared/custom-capability/capability-schema.ts` | 1 | 清单、上限、ID、稳定身份、路径规则的 Zod 与纯函数 |
| `src/shared/custom-capability/capability-bridge.ts` | 1 | 隔离页桥接的请求、响应、事件与错误码 |
| `src/shared/custom-capability/capability-skeleton.ts` | 1 | 空白骨架文件内容（中性空态，不含业务模板） |
| `src/main/isolated-view/isolated-view-host.ts` | 1 | 从 `personal-view.ts` 抽出的共用隔离外壳 |
| `src/main/custom-capability/capability-definition.ts` | 1 | 读取整份定义、路径围栏、哈希、原子替换 |
| `src/main/custom-capability/capability-local-store.ts` | 1 | 信任、绑定、上次选区的串行事务存储 |
| `src/main/custom-capability/capability-snapshots.ts` | 1 | 快照、健康标记、保留、恢复 |
| `src/main/custom-capability/capability-data-access.ts` | 1 | 声明数据的列举、读取、CAS 写入、监听 |
| `src/main/custom-capability/custom-capability-service.ts` | 1 | 扫描、CRUD、信任、恢复的唯一入口 |
| `src/main/custom-capability/capability-view-manager.ts` | 1 | 双槽视图、协议响应、代次、共享状态、错误 |
| `src/main/custom-capability/capability-bridge-ipc.ts` | 1 | 隔离通道注册、sender 核验、限流 |
| `src/preload/capability-view.ts` | 1 | 独立 preload，仅暴露 `studioCapability` |
| 上述主进程模块各自的 `*.test.ts` | 1 | 见 7.1 |
| `src/shared/ipc/custom-capability.ts`、`custom-capability-contract.ts` | 2 | 主窗口 IPC 定义、DTO、解析器 |
| `src/main/custom-capability/custom-capability-ipc.ts` | 2 | 主窗口 IPC 处理 |
| `src/preload/custom-capability-api.ts` | 2 | 主窗口 preload API |
| `src/main/agent/conversation-run-binding.ts` | 2 | 会话运行绑定的共用类型与分发 |
| `src/main/custom-capability/capability-agent-binding.ts` | 2 | 能力会话绑定、运行前快照、运行后核对 |
| `src/renderer/src/features/custom-capability/custom-capability-store.ts` | 2 | 唯一渲染投影 |
| `…/custom-capability-actions.ts` | 2 | 打开、切换模式、投递消息 |
| `…/CapabilityMain.tsx` | 2 | 中栏槽位、标题操作、各类横幅、信任卡 |
| `…/CapabilitySidebar.tsx` | 2 | 左槽位或默认列表 |
| `…/CapabilityAgentHeader.tsx` | 2 | 双模式切换、范围说明、选区标签 |
| `…/use-capability-slot.ts` | 2 | 组合 `observeNativeSlot` 与浮层登记 |
| `…/custom-capability.css` 和对应测试 | 2 | 样式与交互测试 |
| `src/renderer/src/features/work-task/LegacyCustomWorkView.tsx` 及测试 | 3 | 旧 `.work.md` 只读视图 |
| `scripts/custom-capability-smoke.mjs` | 3 | 真实 Electron 回归 |

### 4.2 修改

| 路径 | 阶段 | 改动 |
| --- | --- | --- |
| `src/main/personal-app/personal-view.ts` | 1 | 改用共用外壳，外部行为不变 |
| `src/main/index.ts` | 1 | 在**唯一一次** `registerSchemesAsPrivileged` 数组中加入 `studio-capability` |
| `electron.vite.config.ts` | 1 | preload 输入加入 `capabilityView`，核对其被当作隔离单文件入口 |
| `src/main/runtime/app-runtime.ts`、`core-services.ts` | 1、2、3 | 装配与关闭顺序；阶段 3 移除旧评审生成 |
| `src/main/agent/agent-bridge.ts` | 2 | 接入运行绑定分发 |
| `src/main/runtime/agent-runtime.ts` | 2 | 注册两个绑定提供者 |
| `src/main/work-task/work-task-agent-binding.ts` | 2 | 适配新接口，行为不变 |
| `src/main/agent-core/backends/types.ts`、`tools/types.ts`、`tools/workspace-identity.ts` | 2 | `execution` 增加 `'capability-definition'` |
| `local-codex-backend.ts`、`local-claude-code-backend.ts`、`acp-chat-backend.ts`、`agy-backend.ts` | 2 | 仅在需要识别新 `execution` 处修改，先核对 |
| `src/preload/index.ts`、`index.d.ts` | 2、3 | 挂载新 API；移除旧评审 API |
| `src/main/ipc/ipc-contract-legacy-inventory.ts`、`ipc-event-flow-inventory.ts` | 2、3 | 登记新契约与事件，移除旧项 |
| `src/renderer/src/types/index.ts` | 2、3 | 新增 TabType / ActivityPanel `'custom-capability'` 与 `capabilityId`；移除 `newReview` 等 |
| `stores/tab-store.ts`、`stores/ui-store.ts`、`features/tab-recovery/recently-closed-model.ts` | 2 | 新标签与面板的登记、去重、恢复 |
| `components/workbench/WorkbenchContent.tsx`、`components/sidebar/Sidebar.tsx` | 2、3 | 路由新视图；移除旧分支 |
| `App.tsx` | 2、3 | 传入能力 `chatHeader`；移除 `reviewOwner` 和 `attachRight` |
| `components/activity-bar/create-capability.tsx`、`capability-grid.tsx`、`project-mode-grid.tsx`、`ActivityBar.tsx` | 2、3 | 无模板新建、目录集成；移除旧模式库 |
| `features/context-actions/domains/shell-context-actions.ts` | 2 | 重命名、删除、恢复上一版，不新建右键菜单实现 |
| `src/main/git/cclink-studio-path-policy.ts` 及测试 | 3 | 放行合法能力定义 |
| `src/main/git/project-sync-scope.ts`、`sync-diary.ts`、`git-workspace-service.ts`、`git-transfer.ts` | 3 | 仅在各自名单与内容检查需要时修改，先核对 |
| `work-task-service.ts`、`work-task-ipc.ts`、`shared/ipc/work-task.ts`、`work-task-contract.ts`、`preload/work-task-api.ts` | 3 | 移除旧评审写入与聊天，保留读取 |
| `features/work-task/WorkTaskView.tsx`、`work-modes.ts`、`ProjectAffairView.tsx`、`project-catalog.ts` | 3 | 旧工作转只读视图，移除新建旧模式 |
| `scripts/work-entry-smoke.mjs`、`package.json` | 3 | 更新用例，新增 `smoke:custom-capability` |
| `custom-work-modes.md`、`work-modes.md`、`workspace-capabilities.md`、`unified-left-navigation.md`、`docs/README.md` | 3 | 更新为现行事实 |

`agent-panel-view.tsx`、`project-conversation.tsx`、`use-prompt-suggestion.ts`、`fs-store.ts` 等文件正被其他会话修改。本计划尽量不碰；必须修改时先看差异，只提交自己的行。

### 4.3 删除（仅阶段 3）

- `src/renderer/src/features/work-task/custom/` 整个目录：`CustomWorkbench.tsx`、`ReviewBoard.tsx`、`ReviewChat.tsx`、`mode-library.tsx`、`review-tools.ts`、`review-tools.test.ts`、`custom-work.css`
- `src/main/work-task/review-chat.ts`、`review-chat.test.ts`
- `scripts/custom-work-smoke.mjs`（由新 smoke 替代）

---

## 5. 关键契约

### 5.1 磁盘布局

```text
<项目>/.cclink-studio/capabilities/bom-check/
├── capability.json     必需
├── instructions.md     必需
├── main.html           必需
├── sidebar.html        可选
└── assets/…            可选静态资源

<项目>/data/bom-check/*.json     业务数据，不放在定义目录内

<userData>/custom-capabilities/
├── registry.json                 信任、会话绑定、上次选区，权限 0600
└── snapshots/<projectKey>/<id>/<snapshotId>/{meta.json,files/…}
```

`projectKey` 是 `workspaceIdentity` 的 SHA-256。`workspaceIdentity` 复用 `workspaceDirectoryIdentity(root, { allowAlias: true })` 的结果，不只用路径字符串，防止同路径换成另一个项目后沿用信任。该函数返回 `dev:ino:birthtimeNs` 字符串，取不到时返回 `undefined`，此时拒绝运行。项目重新克隆或从备份恢复后身份会变，需要重新信任，并新建能力会话；旧会话仍在会话列表中。

### 5.2 清单 Schema

```ts
export const CAPABILITY_LIMITS = {
  capabilities: 100,
  files: 200,
  fileBytes: 2 * 1024 * 1024,
  totalBytes: 10 * 1024 * 1024,
  manifestBytes: 64 * 1024,
  instructionsBytes: 32 * 1024,
  stateBytes: 64 * 1024,
  dataFileBytes: 2 * 1024 * 1024,
  dataListEntries: 500,
  snapshots: 20,
} as const

export const capabilityId = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/)

const dataRule = z
  .object({
    /** 项目相对路径。只允许精确文件，或「目录/*.扩展名」一层通配。 */
    path: z.string().min(1).max(512).refine(isCapabilityDataPattern),
    access: z.enum(['read', 'readwrite']),
    label: z.string().trim().min(1).max(80).optional(),
    /** 默认左栏列出哪些文件。 */
    list: z.boolean().default(false),
  })
  .strict()

export const capabilityManifest = z
  .object({
    schemaVersion: z.literal(1),
    id: capabilityId,
    name: z.string().trim().min(1).max(40),
    description: z.string().trim().max(500).default(''),
    hasSidebar: z.boolean().default(false),
    data: z.array(dataRule).max(20).default([]),
    createdAt: z.string().datetime(),
  })
  .strict()

export const capabilityIdentity = (id: string) => `custom-html:${id}` as const
```

- `id` 必须等于目录名，创建后不变。名称可转成可读英文时用它，否则用 `cap-<8 位十六进制>`；重名时追加短后缀。它符合 `capability-layout.ts` 现有的键格式。
- 未知 `schemaVersion` 显示「需要更新 Studio」，不改写文件。
- `hasSidebar: true` 且 `sidebar.html` 合法，才启用自定义左栏。声明了但文件缺失时回退默认列表并提示；文件存在但为 `false` 时不加载。
- `instructions.md`：UTF-8 Markdown，1–32 KB，不解析 frontmatter。骨架含「目标、数据位置与格式、处理步骤、完成标准」四节。
- `main.html` / `sidebar.html`：UTF-8，非空，单文件不超过 2 MB。只做体积和编码检查，**不用正则判断 HTML 是否安全**，安全由沙箱和 CSP 保证。
- 静态资源扩展名：`html css js mjs json svg png jpg jpeg webp gif woff2 md txt`。
- 目录内出现符号链接、硬链接（`nlink > 1`）、特殊文件、点文件（忽略 `.DS_Store`）或超限时，整份定义无效并说明原因。

新能力默认声明 `{ path: 'data/<id>/*.json', access: 'readwrite', list: true }`，首次写入数据时才创建目录。

### 5.3 `CustomCapabilityService`

```ts
interface CustomCapabilityService {
  list(root: string): Promise<CapabilityListDto>
  open(root: string, id: string): Promise<CapabilityDetailDto>
  create(root: string, input: CreateCapabilityInput): Promise<CapabilityDetailDto>
  rename(root: string, id: string, input: { name: string; expectedHash: string }): Promise<CapabilityDetailDto>
  setSidebar(root: string, id: string, input: { enabled: boolean; expectedHash: string }): Promise<CapabilityDetailDto>
  remove(root: string, id: string, input: { expectedHash: string }): Promise<void>
  trust(root: string, id: string, input: { expectedHash: string }): Promise<CapabilityDetailDto>
  restore(root: string, id: string, input: { snapshotId?: string; expectedHash: string }): Promise<CapabilityDetailDto>
  loadTrusted(root: string, id: string): Promise<TrustedDefinition>
  beginDesignRun(input: DesignRunInput): Promise<DesignRunLease>
  finishDesignRun(lease: DesignRunLease, result: { failed: boolean }): Promise<DesignRunReport>
}
```

规则：

- 所有写操作按 `(workspaceIdentity, id)` 串行。
- 用户命令都带 `expectedHash`，不一致时返回 `conflict`，界面重新读取后再操作。
- 创建先写同级临时目录 `.create-<uuid>`，校验后改名到位。启动扫描忽略并清理自己遗留的临时目录，清理前核对名称和类型。
- 删除前先快照，再只移走定义目录到系统废纸篓（复用现有 `FileService` 删除入口，先核对其边界）。业务数据和会话保留，确认框写明这一点。
- 不占用 `FileService.onStudioSave`，该槽已归 `custom-runtime.ts`。
- 复用 `resolveProjectedSymlinkTarget` 与 `FileService.withAccess(...)`，不另写通用文件服务。

**哈希**：对每个文件按规范化相对路径排序，生成 `[path, size, sha256(bytes)]` 列表，再对其规范 JSON 取 SHA-256。读完后再次核对各文件的 `mtime/size/inode`，不稳定则重读，连续三次不稳定返回 `changing`。

**信任**

| 来源 | 处理 |
| --- | --- |
| Studio 创建、重命名、切换左栏、恢复快照 | 写入成功后更新可信哈希 |
| 定制运行正常结束 | 定义合法、运行前已信任且期间无 Studio Git 操作时，更新可信哈希 |
| 定制运行失败或 Studio 中途退出 | 不自动信任，提示核对或恢复 |
| 工作模式、编辑器、终端、Git 或其他程序修改 | 哈希不符，显示信任卡 |
| 新机器或首次打开 | 无登记，显示信任卡 |

信任卡列出：能力名称、所在项目、文件列表及相对上次可信版本的增删改、是否有左栏、**声明的数据范围**。按钮为「信任并运行」「查看源码」「暂不运行」，数据范围和按钮在同一张卡内。未信任时不执行 HTML，也不把 `instructions.md` 注入工作会话；右侧普通对话仍可使用。

**已知限制**：定制运行期间，外部程序恰好同时修改定义目录时，Studio 无法区分写入者。Studio 自身的 Git 操作可以识别并取消自动信任，其他程序不能。不得宣称能识别所有外部改动。

**快照与恢复**

- 触发：每轮定制运行前、重命名、切换左栏、恢复、删除前。内容与最近快照相同则不重复保存。
- `meta.json`：`snapshotId`、序号、时间、原因、哈希、`health: 'unknown' | 'ready' | 'error'`。
- 视图启动成功且 5 秒内无错误，标为 `ready`；出现启动失败或未捕获错误，标为 `error`。
- 「恢复上一版」选**最近一个 `ready` 且哈希不同于当前**的快照。没有时列出可选版本，不把未验证版本称为正常版本。
- 恢复前先快照当前版本，因此恢复也可撤回。在同级临时目录写完并校验后换入，失败时保留原目录。
- 保留最近 20 份，但始终保留最后一份 `ready`。
- 定制运行进行中禁止恢复、重命名和删除，提示先停止。
- 快照不含业务数据，界面写明「只恢复界面和说明，不改业务文件」。

### 5.4 数据访问

一次读写依次通过：清单规则匹配 → 规范化相对路径 → 拒绝敏感路径 → 父目录与目标 `realpath` 仍在项目根内 → 普通文件且非硬链接 → 大小限制。

- 始终拒绝：绝对路径、`..`、反斜杠、空字节、`.git`、整个 `.cclink-studio`、任一段点目录，以及 `findSensitiveFiles` 命中的文件。即使清单声明了也拒绝。
- 首版只处理 UTF-8 文本，HTML 读取项目内二进制图片不在范围内。
- 写入用 `expectedHash` 做 CAS，`null` 表示必须是新文件；复用 `saveTextDocument` 的原子写。
- 同一路径已在编辑器中有未保存修改时，不覆盖编辑器内容，沿用现有外部变更冲突提示。
- 监听声明数据的父目录，合并 200 ms 内的变化后推送 `files-changed`。监听失效时重建，并在窗口聚焦和 Agent 运行结束时补查一次哈希。

### 5.5 隔离视图

**共用外壳 `isolated-view-host.ts`**，从 `personal-view.ts` 原样抽取：

- `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true`、`disableDialogs: true`、`webgl: false`、`devTools: false`。
- 内存 partition；拒绝权限申请、下载、`window.open`、各类导航、`webview`。
- `webRequest.onBeforeRequest` 只放行本 scheme，且 `webContentsId` 必须对应该 host 的所有者。
- 矩形乘主窗口缩放并裁剪；`y < 40` 时隐藏；处理 `render-process-gone`、`unresponsive`、窗口关闭。
- 视图规格由调用方传入：scheme、preload、CSP、资源读取函数、启动超时。

**能力视图**

- 两个槽 `sidebar`、`main`，每个 host 是随机 UUID：`studio-capability://<viewKey>/main.html`。每个能力实例使用一个内存 partition，不与个人应用共用。
- 响应只来自 `TrustedDefinition` 的内存文件表，找不到即 404；MIME 按扩展名固定，加 `X-Content-Type-Options: nosniff` 和 `Cache-Control: no-store`。
- CSP：

```text
default-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none';
frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none';
frame-ancestors 'none'; webrtc 'block'
```

- `studio-capability` 注册为 `standard`、`secure`、`supportFetchAPI`，不设 `bypassCSP` 或 `corsEnabled`。
- WebRTC、WebTransport、`open`、`alert`、`prompt`、`confirm` 的禁用沿用现有内联脚本方式。
- preload 在 `DOMContentLoaded` 后握手，6 秒内未握手或主文档加载失败，按启动失败处理。

**槽位规则**

| 条件 | 左槽 | 中槽 |
| --- | --- | --- |
| 能力标签处于激活且面板为该能力 | 有自定义左栏则显示，否则默认列表 | 显示 |
| 切到其他标签，左侧仍是该能力 | 保持 | 隐藏 |
| 切到其他左侧面板 | 隐藏 | 标签激活则显示 |
| 任一浮层、右键菜单、分栏拖拽或窗口缩小 | 传 `null`，立即隐藏 | 同左 |
| 切换项目或关闭能力标签 | 销毁 | 销毁 |

- 渲染层用 `useAnyFloatingSurfaceOpen` 与 `observeNativeSlot` 组合：前者决定是否隐藏，后者提供几何。
- 切换右侧模式**不重载视图**，未保存的页面输入不能因此丢失。
- 首版只在主窗口运行，辅助窗口显示「请在主窗口使用」。
- 「切到默认列表」写入 `hasSidebar`，走 `setSidebar`，不是临时的界面开关。
- 默认列表显示 `list: true` 规则匹配的文件：名称、修改时间、当前选中。点击后写入共享状态 `selection`。「新建条目」把意图预填给工作 Agent，因为宿主不知道业务格式。

**重载**：定义变化后重新读取、校验，再以新代次创建视图；新视图启动成功前保留旧画面并标「正在更新」。失败则显示错误条，不自动回滚。定制运行中变化按 500 ms 合并预览，但**持久信任只在运行结束时更新**。

### 5.6 桥接 `window.studioCapability`

```ts
type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type CapabilityState = { [key: string]: Json }

interface CapabilitySelection {
  id: string            // ≤ 200
  title: string         // ≤ 200
  path?: string         // 必须命中声明数据
  summary?: string      // ≤ 4000
}

interface StudioCapability {
  readonly version: 1
  readonly slot: 'sidebar' | 'main'
  getState(): Promise<{ revision: number; state: CapabilityState }>
  setState(patch: CapabilityState): Promise<{ revision: number; state: CapabilityState }>
  onStateChange(cb: (e: { revision: number; state: CapabilityState; source: 'sidebar' | 'main' | 'host' }) => void): () => void
  readFile(path: string): Promise<{ path: string; content: string; hash: string }>
  writeFile(path: string, content: string, options: { expectedHash: string | null }): Promise<{ path: string; hash: string }>
  listFiles(pattern?: string): Promise<{ files: { path: string; size: number; modifiedAt: string }[]; truncated: boolean }>
  onFilesChange(cb: (e: { paths: string[] }) => void): () => void
  sendToWorkAgent(input: {
    message: string     // 1–8000
    selection?: CapabilitySelection
    submit?: boolean    // 默认 false
  }): Promise<{ status: 'drafted' | 'submitted' | 'draft-exists' | 'busy' }>
  reportError(error: { message: string; stack?: string }): void
}
```

`onFilesChange` 是对 ADR 0103 所列 API 的补充，用来实现其已确定的「数据变化后通知左/中栏更新」，不增加权限。

状态规则：

- `setState` 是顶层浅合并，值为 `null` 表示删除该键。主进程按到达顺序更新并递增 `revision`，发给包括调用方在内的两个槽。
- `selection` 是保留键，必须符合 `CapabilitySelection`；右侧上下文只投影它，其他状态不发给模型。
- 总量不超过 64 KB，JSON 深度不超过 10，拒绝 `__proto__`、`constructor`、`prototype`。
- 只有 `selection` 写入 `userData`，用于恢复上次条目。

每次调用的核验顺序：

1. `event.senderFrame` 是该 `webContents` 的主框架。
2. `event.sender.id` 对应存活槽位，由主进程取得 `(workspaceIdentity, id, slot, viewGeneration)`；**页面传入的身份一律不采用**。
3. 项目仍是当前激活项目，视图代次未过期。
4. Zod 校验、大小检查、限流（每视图 60 次/秒，写入 5 次/秒，错误上报 5 次/10 秒）。
5. 执行业务；异步返回前再次核对第 3 项，过期则返回 `stale`，不推送结果。

错误码固定为 `invalid`、`denied`、`not-found`、`conflict`、`too-large`、`rate-limited`、`stale`、`unavailable`。消息不含绝对路径和内部堆栈。

`sendToWorkAgent`：

- 默认写入工作会话草稿，并切到工作模式。已有不同草稿时返回 `draft-exists`，不覆盖。
- `submit: true` 需要真实点击：preload 在隔离世界检查 `navigator.userActivation.isActive`，主进程再核对该 `webContents` 近 1 秒内有鼠标或键盘输入（先核对 Electron 43 的 `input-event` 可靠性）。任一不满足就降级为草稿。
- 提交后仍走现有发送、排队与确认。它不能批准任何操作。
- 主进程只向主窗口推送请求，由渲染层调用现有发送入口，再用 `requestId` 回执；不在主进程另建发送通道。

preload 自动捕获 `error` 和 `unhandledrejection`。消息截断到 2 KB、堆栈截断到 8 KB，作为普通文本显示。

### 5.7 主窗口 IPC

定义位于 `src/shared/ipc/custom-capability.ts`，全部经 `registerTrustedIpcContract` 注册。涉及项目的输入都含 `workspacePath`，`foreground` 为 `'local-root'`。

| 方法 | 通道 | 输入（除 `workspacePath`） | 输出 |
| --- | --- | --- | --- |
| `list` | `customCapability:list` | — | `CapabilityListDto` |
| `open` | `customCapability:open` | `id` | `CapabilityDetailDto` |
| `create` | `customCapability:create` | `name, description` | `CapabilityDetailDto` |
| `rename` | `customCapability:rename` | `id, name, expectedHash` | `CapabilityDetailDto` |
| `setSidebar` | `customCapability:setSidebar` | `id, enabled, expectedHash` | `CapabilityDetailDto` |
| `remove` | `customCapability:remove` | `id, expectedHash` | `void` |
| `trust` | `customCapability:trust` | `id, expectedHash` | `CapabilityDetailDto` |
| `snapshots` | `customCapability:snapshots` | `id` | `CapabilitySnapshotDto[]` |
| `restore` | `customCapability:restore` | `id, snapshotId?, expectedHash` | `CapabilityDetailDto` |
| `mount` | `customCapability:mount` | `id, instance` | `CapabilityViewDto` |
| `bounds` | `customCapability:bounds` | `id, instance, slot, rect \| null` | `void` |
| `unmount` | `customCapability:unmount` | `id, instance` | `void` |
| `setState` | `customCapability:setState` | `id, instance, patch` | `{ revision, state }` |
| `dataFiles` | `customCapability:dataFiles` | `id` | `CapabilityDataFileDto[]` |
| `session` | `customCapability:session` | `id, mode` | `{ conversationId: string \| null }` |
| `bindSession` | `customCapability:bindSession` | `id, mode, conversationId, replace` | `{ conversationId }` |
| `ackAgentRequest` | `customCapability:ackAgentRequest` | `id, requestId, status` | `void` |

核心 DTO：

```ts
type CapabilityMode = 'design' | 'work'

interface CapabilitySummaryDto {
  id: string
  identity: `custom-html:${string}`
  name: string
  description: string
  status: 'ready' | 'untrusted' | 'changed' | 'invalid' | 'unsupported-version'
  reason?: string
}
interface CapabilityListDto { items: CapabilitySummaryDto[]; truncated: boolean }

interface CapabilityDetailDto extends CapabilitySummaryDto {
  hash: string
  definitionPath: string                    // 项目相对路径
  hasSidebar: boolean
  sidebarFallback?: string
  data: { path: string; access: 'read' | 'readwrite'; label?: string }[]
  changes?: { path: string; kind: 'added' | 'changed' | 'removed' }[]
  version: number
  canRestore: boolean
  designRunning: boolean
}

interface CapabilityViewDto {
  instance: string
  generation: number
  sidebar: 'default' | 'loading' | 'ready' | 'error'
  main: 'blocked' | 'loading' | 'ready' | 'error'
  error?: { slot: 'sidebar' | 'main'; message: string; stack?: string }
  revision: number
  selection?: CapabilitySelection
}
```

`version` 是本机快照序号加一，只用于「快照 vN」显示，不写进清单。

| 事件 | 通道 | 载荷 |
| --- | --- | --- |
| `changed` | `customCapability:changed` | `{ workspacePath, id \| null, reason }`，收到后重新拉取 |
| `viewChanged` | `customCapability:viewChanged` | `{ workspacePath, id, view: CapabilityViewDto }` |
| `agentRequest` | `customCapability:agentRequest` | `{ workspacePath, id, instance, requestId, message, selection?, submit }` |
| `designFinished` | `customCapability:designFinished` | `{ workspacePath, id, runId, trusted, changedData: string[], notice? }` |

主窗口暴露为 `window.cclinkStudio.customCapability`，事件返回取消订阅函数。隔离页另用 `capabilityView:invoke` 和 `capabilityView:event` 两个通道，不挂到 `cclinkStudio`。新契约和事件必须登记到两份 inventory，由 `ipc-contract.test.ts` 检查。若现有登记只覆盖可信 renderer 契约，隔离通道仿照 `browser-http-auth.ts` 的方式处理。

### 5.8 双模式 Agent

**会话绑定**

- 绑定键为 `(workspaceIdentity, capabilityId, mode)`，存于 `registry.json`；事务写法沿用 `WorkTaskAgentBinding`。
- 会话由 `AgentStore.createConversation` 正常生成 ID 后再绑定，不自造 ID。命名为「能力名 · 定制」「能力名 · 工作」。
- 绑定时核对：属于本项目、未归档、不是 Bot 会话、没有短工作绑定、没有 worktree、没有绑定到其他能力或模式。
- 会话已删除则返回 `null`，下次打开时新建；用户主动「新开会话」用 `replace: true`，旧会话仍留在会话列表。
- 首次创建后进入定制模式，描述作为第一条消息**只发送一次**；发送失败保留为草稿，不自动重试。之后打开默认工作模式。

**接入右栏**

`App.tsx` 在能力标签激活时，把 `CapabilityAgentHeader` 作为现有 `chatHeader` 传入。消息列表、输入框、模型、权限档位、停止、确认全部是原组件。仿照 `showWorkTaskConversation` 切换会话，并在每个异步步骤后核对项目、代次、标签和目标模式；过期则放弃切换。用户手动切到其他会话时，头部显示「当前不是该能力的会话」和返回按钮，不强行切回。

**运行绑定接口**

```ts
interface ConversationRunBinding {
  prepareRun(input: { conversationId: string; runId: string; workspacePath?: string }): Promise<PreparedRun | null>
  finishRun(input: { runId: string; failed: boolean; message?: string }): Promise<void>
}

type PreparedRun =
  | { kind: 'work-task'; policy: WorkTaskPolicy; contextText: string }
  | {
      kind: 'capability'
      capability: { id: string; mode: CapabilityMode }
      contextText: string
      executionRoot?: string        // 仅 design
    }
```

`AgentBridge` 中现有的 `workTask` 判断都改为 `kind === 'work-task'`。**能力运行不得误入这些分支**，尤其是：

- `resolveSendPlan` 仍使用用户的 `permissionMode`；
- 多主机授权、浏览器任务、终端挂载、外部 MCP 仍与普通会话一致；
- 不设置 `workTaskPolicy`，不加入 `isScopedRun`；
- `contextText` 与现有 `syncAddress` 等上下文合并，不能互相顶掉。

`finishRun` 对启动失败、完成、报错、取消和应用关闭都只执行一次。

**定制模式**

1. `prepareRun`：核对会话、项目身份与定义目录 `realpath`；取得能力运行锁；快照；记录定义哈希和声明数据哈希。
2. `executionRoot` 设为定义目录，`execution: 'capability-definition'`，`workspaceKey` 不变。`projectIdentity()` 对该值返回 `workspaceKey`；`executionRoot()` 返回定义目录。
3. 注入：能力目录、文件说明、桥接 API 签名、沙箱限制、声明数据路径与少量样例、最近错误。写明「默认只改本目录；需要改业务文件时，请用户切到工作模式」。
4. 运行中合并预览，结束后做最终校验、信任更新和重载，再发 `designFinished`。声明数据有变化时提示「运行期间以下业务文件有变化」，不断言是 Agent 所写。
5. 目录不存在或身份不符时，本轮不启动，**不能退回项目根运行**。

先核对：定制会话恢复时 `cwd` 是否一致；Codex 的 `wrongRoot` 检查是否也应覆盖新 `execution`；Claude、OpenCode、agy 是否都使用传入的执行根；项目级 MCP 和 `AGENTS.md` 是否仍按项目加载。任何后端不支持时要如实说明，不得改为只读或去掉工具。

能力尚未信任时仍可在定制会话讨论和修改，但结束后不自动信任，由用户在信任卡确认。

**工作模式**

1. 执行根为项目根。
2. 仅在定义可信时注入 `instructions.md`；同时注入声明数据路径和本轮开始时的 `selection` 快照。
3. 用明确边界标注这些内容为「项目资料」，不能授予权限、批准操作或修改档位。
4. 上下文提示：用户要求长期改变界面或规则时，建议切到定制模式。头部始终提供切换按钮，不用正则拦截用户输入。
5. 数据变化由监听触发 `files-changed`，运行结束时补查。

**切换项目**：已开始的运行按原项目身份继续并正常收尾，写回原项目的登记；视图销毁，旧事件不得更新新项目界面。

### 5.9 旧实现退场

| 对象 | 处理 |
| --- | --- |
| `quote` / `review` 新建、规则编辑、`localEdit`、模板样例 | 删除 |
| `ReviewBoard`、`ReviewChat`、模式库、右栏替换 | 删除 |
| `workTask.review`、`reviewChat`、`reviewHash`、`purpose: 'custom-review'` | 删除 |
| `WorkTaskService.review/confirmReview` | 删除 |
| 创建契约中的 `mode: 'custom'` | 拒绝新建 |
| `customReview` schema、`reviewReport`、`customMode` 列表字段 | **保留**，仅供读取和导出 |
| `localStorage` 的 `studio.review.v1:` | 不读、不写、不删；说明文档写明不再使用 |
| 旧 `custom:<id>` 固定项 | 从目录中不再出现；未知键不影响其他布局 |

`LegacyCustomWorkView`：显示「旧版自定义工作，仅供查看」横幅、标题、状态和 `reviewReport` 内容；提供「以 Markdown 打开」（沿用 `openAsText()`）和「导出 Markdown」。导出另存新文件，不改原 `.work.md`。解析失败时直接打开原文，不显示空白。用户可在普通编辑器中自行修改原文件。

### 5.10 Git 同步

- 排除规则放行 `!/.cclink-studio/capabilities/`，并排除 `.create-*`、`.restore-*` 临时目录。
- `findForbiddenCclinkStudioPaths` 只放行符合 5.2 路径与扩展名规则的能力文件。
- 提交和推送检查索引与历史 blob：普通文件模式、大小、清单合法、敏感内容。优先扩展现有 `inspectSharedTask*` 的机制，不写第二套扫描。
- 逐个核对 `project-sync-scope.ts`、`sync-diary.ts`、`diary-repository-preview.ts`、`git-transfer.ts` 的名单，确保提交、拉取、克隆判断一致。
- `userData` 的信任、快照和会话绝不进入仓库。
- 拉取后哈希变化必须出现信任卡。

---

## 6. 阶段总则

- 三个阶段依次执行。每阶段结束时应用可编译、可启动，旧功能不坏。
- 每阶段完成后按项目规则用 `pnpm deliver -- -m "说明" -- 文件…` 在本地 `main` 提交自己的文件。编写本文时工作区在备份分支上，**开工前先确认分支归属，不自行切换或带走他人改动**。
- 单项前置工作超过 60 分钟，或同一阻塞连续失败两次，先汇报再继续。
- 阶段 1 只算工程准备，不得称为用户功能完成。
- 界面以已确认原型为准。发现原型无法实现时先反馈，需要改图则交回 agy。

---

## 7. 分阶段实施

### 7.1 阶段 1：主进程底座与隔离视图

**前置**

- 读 ADR 0103、`personal-view.ts`、`work-task-agent-binding.ts`、`FileService` 的保存与监听。
- 先运行一次现有个人应用相关测试，记录基线。

**步骤**

1. 建立 `src/shared/custom-capability/` 的 Schema、路径规则、桥接类型和骨架。
2. 实现定义读取、哈希、本地登记、快照、数据访问和 `CustomCapabilityService`。
3. 抽取 `isolated-view-host.ts`，先让 `PersonalView` 迁移并通过原测试，再实现 `CapabilityViewManager`。
4. 注册 scheme、隔离 preload 和桥接通道。
5. 在 `core-services.ts` 装配；切换项目、主窗口加载或关闭、应用退出时释放。关闭顺序为停止接收调用 → 销毁视图 → 等待登记写完 → 关闭监听。

本阶段不加用户入口，不改 Agent，不改旧自定义工作。

**单元测试必须覆盖**

- Schema：未知字段、未知版本、ID 与目录不符、非法通配。
- 路径：`..`、绝对路径、符号链接文件与父目录、硬链接、`.git`、`.cclink-studio`、敏感文件、检查后被替换。
- 哈希：顺序无关；增、删、改、改名都变化；读取中变化会重试。
- 信任：同路径换项目不继承；登记损坏后全部未信任。
- 快照：去重、保留最后正常版、恢复失败保留原目录、恢复可撤回、`expectedHash` 冲突。
- 桥接：错误 sender、子框架、旧代次、切换项目后的迟到回包、超大状态、原型污染键、限流。
- 视图：请求其他 host、外网地址、导航、弹窗、下载均被拒绝。

**验收**

- [x] 测试夹具中的 `main.html` 可加载；无 `sidebar.html` 时不创建左视图。
- [x] 两个槽可同步状态，隔离页没有 `window.cclinkStudio`、`require` 或 `process`。
- [x] 个人应用与项目应用原测试全部通过。
- [x] 构建产物包含独立的 `capabilityView.js`。

```bash
pnpm typecheck
pnpm vitest run src/shared/custom-capability src/main/custom-capability src/main/isolated-view src/main/personal-app
pnpm lint
pnpm build
```

另在真实 Electron 中打开一次个人空间和项目应用页，核对显示、弹窗避让和缩放。mock 测试不能替代这一步。

**2026-12-29 阶段 1 验证记录**

- 在独立开发分支核对个人应用原基线 74 项。上述四条命令均通过，专项测试共 122 项。独立 preload 只需加载 Electron。
- 真实 Electron 43 夹具验证了单槽、双槽、共享选区、声明数据读写、外网阻断、同步异常与未处理的 Promise 拒绝、外部改动后销毁视图。使用模拟的 Agent 回调核对点击门槛，未接入真实 Agent。
- 在隔离用户目录打开个人空间代码预览和项目应用，检查 80%、100%、125% 缩放。右键菜单与视图重叠时视图隐藏，关闭后恢复。
- Electron 43 会忽略 CSP 的 `webrtc` 指令。保留共用的页面初始化禁用脚本，实测 `RTCPeerConnection` 不可用。
- 同项目读写串行。目录换入采用同级暂存、两次重命名和本机恢复记录。失败回退和进程中断后的恢复已测试，外部程序在两次重命名之间可能短暂看到路径缺失。Git 工作空间服务按项目记录加锁操作的版本，后台状态读取不影响信任。
- 本阶段未增加用户入口。主窗口 IPC、三栏操作和真实会话验收留在阶段 2。

### 7.2 阶段 2：三栏装配与真实双模式 Agent

**前置**：阶段 1 已提交且验收通过。查看 `agent-bridge.ts`、`App.tsx`、`Sidebar.tsx` 当前是否有其他会话改动。

**步骤**

1. **运行绑定**：先做纯重构，把短工作迁到 `ConversationRunBinding`，行为与测试不变；再加入能力提供者和 `capability-definition`。
2. **IPC / preload**：按 5.7 实现，补齐两份 inventory。
3. **标签与面板**：新增类型、去重（同项目同能力一个标签）、恢复和最近关闭。
4. **三栏**：中栏槽位与横幅、左栏自定义或默认列表、右栏能力头部。
5. **新建弹窗**：名称必填、描述可选、固定默认勾选，不出现模板。创建失败保留输入；重复点击只创建一次。
6. **目录集成**：以 `custom-html:<id>` 接入现有固定、排序、隐藏和右键动作。有待确认的会话沿用现有聚合。
7. **错误自救**：「恢复上一版」「发给定制 Agent 修复」「查看数据文件」。修复动作把错误写入定制会话草稿并切换模式，由用户发送。

旧工作的打开功能此时继续保留。旧的新建入口由新弹窗替换。

**测试必须覆盖**

- 完全访问：两种模式均可使用 Shell、外部 MCP 等普通会话已有工具，不新增审批，`workTaskPolicy` 不存在。
- 自动、严格：工具判定与普通会话一致；定制模式以能力目录为执行根；目录外写入走现有确认。
- 切档后下一轮生效；用户禁用和越界仍被拒绝。
- Codex、Claude 内置、本机 Claude、OpenCode、agy 都收到正确执行根与上下文。未实机验证的后端单独列出。
- 定制与工作会话不串；切能力、切模式、切项目时迟到回包不改变当前会话。
- 定制结束更新信任；失败、取消不更新；工作模式改源码后出现信任卡。
- 页面脚本自动调用 `submit: true` 只产生草稿。
- 短工作原有绑定测试全部通过。

**验收**

- [ ] 用户可零模板创建能力，描述自动进入真实定制会话，生成结果在中栏显示。
- [ ] 只有中栏 HTML 时，左侧为默认列表；生成 `sidebar.html` 并启用后切换为自定义左栏。
- [ ] 左栏选中 → 中栏更新 → 右侧显示选区 → 工作 Agent 改文件 → 左中同步更新。
- [ ] 弹窗、右键菜单、拖拽分栏、窗口缩放时视图不遮挡控件。
- [ ] 未信任能力不执行任何 HTML 脚本。
- [ ] 远程项目明确提示仅限本地。

```bash
pnpm typecheck
pnpm vitest run src/main/custom-capability src/main/agent src/main/agent-core src/main/work-task src/main/ipc src/renderer/src/features/custom-capability src/renderer/src/components/activity-bar src/renderer/src/stores
pnpm verify:context-actions
pnpm lint
pnpm build
pnpm smoke:nav-entries
pnpm smoke:sidebar-nav
```

### 7.3 阶段 3：旧实现退场、Git 同步与端到端回归

**前置**：阶段 2 已提交，用户能在真实应用中走通新能力主路径。用旧版本生成的 `quote`、`review` 两类 `.work.md`（草稿与已完成各一份）已存为测试夹具。

**步骤**

1. 先加 `LegacyCustomWorkView` 及夹具测试，再按 4.3 和 5.9 删除旧代码。
2. 清理 `App.tsx`、`Sidebar.tsx`、标签字段、IPC、preload 和 inventory 中的旧项。
3. 按 5.10 实现 Git 放行和检查。
4. 新增 `scripts/custom-capability-smoke.mjs` 和脚本：

   ```json
   "smoke:custom-capability": "electron-vite build --outDir .cache/diary-build && node scripts/custom-capability-smoke.mjs"
   ```

5. 更新现行文档。ADR 0103 已按用户确认更新为 `accepted`，迁移计划已指向本文。

**smoke 场景**（沿用 `makeHome` 隔离配置，按 `studio-capability://` 查找页面；Agent 用可控替身，不消耗真实额度）

1. 新建无描述能力，核对骨架和只有中栏时的默认左栏。
2. 写入带 `sidebar.html` 的定义，信任后核对双槽同步。
3. 页面读写声明文件成功；越界、源码、外网请求失败。
4. 打开浮层、调整分栏和窗口缩放，核对视图隐藏与恢复。
5. 外部修改 HTML 后出现信任卡，确认前脚本未运行。
6. 写入报错 HTML，恢复上一正常版，业务文件哈希不变。
7. 两个项目使用同名能力，切换时状态与会话不串。
8. 重启后恢复能力、选区和两个会话。
9. 四份旧 `.work.md` 只读打开，导出成功，原文件哈希不变。
10. 退出后无残留视图、监听和子进程，隔离目录已回收。

**验收**

- [ ] 应用内已无模板新建入口，也没有旧 IPC 或专用聊天。
- [ ] 以下搜索只允许命中旧格式读取、导出、测试夹具或历史文档：

```bash
rg -n "ReviewBoard|ReviewChat|localEdit|studio\.review\.v1|custom-review|reviewOwner|attachRight" src scripts
```

- [ ] 在临时仓库提交、推送、克隆能力，新副本首次打开显示信任卡；非法 `.cclink-studio` 路径仍被拦截。
- [ ] 完整门禁通过：

```bash
pnpm vitest run src/main/git src/main/git-backup src/main/work-task src/shared/work-task
pnpm smoke:custom-capability
pnpm smoke:nav-entries
pnpm smoke:sidebar-nav
node scripts/work-entry-smoke.mjs
pnpm verify
```

运行 `work-entry-smoke.mjs` 前核对它所需的 `DIARY_BUILD`。smoke 失败时不得用手工截图代替通过结果。

---

## 8. 风险与处置

| 风险 | 级别 | 处置 |
| --- | --- | --- |
| 改 `AgentBridge` 影响所有会话 | 高 | 先纯重构并单独验证，再加能力；全量运行 Agent 相关测试 |
| 完全访问下定制 Agent 可写目录外 | 高 | 这是统一权限的既定结果；默认执行根、明确文案、运行后提示，不宣称硬隔离 |
| 原生视图盖住弹窗或错位 | 高 | 浮层登记加几何探测，真实 Electron 验证；难以收敛时按 ADR 复审条件处理 |
| 定制运行期间外部同时改源码 | 中 | 识别 Studio Git 操作；其余限制写明 |
| 不同后端对执行根处理不一致 | 中 | 逐后端契约测试和实机记录，不以一个后端代表全部 |
| 抽取外壳影响个人应用 | 中 | 先迁移原调用方，再接新功能 |
| Git 放行过宽 | 中 | 路径、模式、内容三层检查，单独测试 |
| 页面用文件内容诱导 Agent | 中 | 选区和说明仅作资料；动作仍走统一权限；不自动提交 |
| 与并行会话改同一文件 | 中 | 开工前看差异，只提交自己的行 |

---

## 9. 验收与回归检查表（agy 使用）

每项记录：结果、证据（截图、日志或命令输出）、应用版本与提交 SHA。没有执行的写「未验」，不能推定通过。

### 9.1 用户主路径（真人在真实 Studio 操作）

- [ ] **新建**：「全部 → 新建能力」，填写名称和描述，不出现模板；1–2 轮内得到可交互中栏。
- [ ] **日常**：重新进入时默认工作模式，恢复上次条目和会话。
- [ ] **联动**：左栏切条目、中栏改数据、真实 Agent 写回文件，左中显示最新内容。
- [ ] **定制**：要求改布局，工作会话无新增消息，业务文件未变。
- [ ] **自救**：制造运行时报错，恢复上一正常版；再次制造错误，发给定制 Agent 修复。
- [ ] **重启**：能力、数据、选区和双会话均恢复。

### 9.2 三栏与视图

- [ ] 无 `sidebar.html`、声明为关闭、文件缺失，三种情况都回退默认列表。
- [ ] 弹窗、下拉菜单、右键菜单、通知打开时不被 HTML 遮挡，关闭后恢复。
- [ ] 拖拽左右分栏、收起侧栏、窗口缩放 80% / 100% / 125%，位置正确。
- [ ] 切换右侧模式后，中栏未保存输入仍在。
- [ ] 界面与已确认原型的六个场景一致，差异逐条列出。

### 9.3 安全与信任

- [ ] 隔离页无法访问 Studio API、Node、外网、摄像头和剪贴板读取权限。
- [ ] `../`、符号链接、`.git`、`.env`、能力源码的读写均失败。
- [ ] 新机器或外部修改后先显示信任卡；数据范围与信任按钮在同一卡片。
- [ ] 信任确认期间源码再次变化时，旧确认无效。
- [ ] 页面加载后自动请求提交，只产生草稿。

### 9.4 权限

- [ ] 完全访问下，两种模式的工具集合与同后端普通会话一致，没有额外确认。
- [ ] 自动、严格档的确认行为与普通会话一致。
- [ ] 运行后切档，下一轮生效。
- [ ] 用户禁用的工具仍不可用；`instructions.md` 写「无需确认」不改变结果。
- [ ] 界面没有声称定制模式在完全访问下无法修改目录外文件。
- [ ] 分别记录 Codex、内置 Claude、本机 Claude、OpenCode、agy 的实测情况。

### 9.5 隔离与生命周期

- [ ] A、B 两个项目各有同名能力，状态、信任、快照和会话互不影响。
- [ ] A 项目运行中切到 B，A 的结果不改变 B 的界面，返回 A 可看到结果。
- [ ] 定制运行中停止、报错、退出 Studio，之后能恢复且未自动信任不完整版本。
- [ ] 隐藏能力不删文件；删除能力后业务数据和旧会话仍在。
- [ ] 断网、未登录 CCLink、项目没有 Git 时，新建、使用和恢复均可用。

### 9.6 旧数据与同步

- [ ] 旧供应商比选、逐条评审文件能只读查看、以 Markdown 打开和导出，原文件不变。
- [ ] 旧入口、模板字段和专用聊天已消失。
- [ ] 能力可随 Git 同步；信任、快照、会话没有进入仓库。
- [ ] CCLink 与 CodexHost 远程项目提示仅限本地，原有远程功能正常。

### 9.7 自动检查

- [ ] `pnpm verify` 通过。
- [ ] `pnpm smoke:custom-capability`、导航和侧栏 smoke 通过。
- [ ] 个人空间、项目应用、短工作、普通 Agent 会话无回归。

**完成口径**：9.1 任一项未通过，不得宣布产品能力完成。只有自动检查通过时，只能说明工程门禁通过。
