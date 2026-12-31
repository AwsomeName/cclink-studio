# 项目每日汇总线开发计划

> 日期：2026-12-30 · 状态：待派发，尚无实现代码
> 执行：Codex 按阶段开发
> 依据：[ADR 0106](../decisions/0106-project-daily-rollup-pipeline.md)· [已确认原型](../design/project-daily-rollup-2026-12-30/index.html) · [架构宪法](../architecture.md) · [现行说明](project-panorama.md)
>
> 2026-12-31 起，入口、归类、计划、撤销和重排以 [ADR 0106 第 8 节](../decisions/0106-project-daily-rollup-pipeline.md)和[现行说明](project-panorama.md)为准。本文保留第一版的开发记录。

**用户现在能做什么**：打开「项目」页时延续昨天的正文，手动让 AI 重写整篇。切页会中断，重启会丢掉待应用结果，不能凌晨自动运行。
**全部阶段完成后**：主力 Mac 每天 01:00 自动归档各项目汇报，把当日进展插入今日正文。手写内容不动，晚到汇报手动补录，按规则重写先看差异再应用。

代码结论来自 2026-12-30 的只读核对，没有运行类型检查、测试或构建。文中以符号名定位。标有「先核对」的地方，动手前要读代码确认。

---

## 1. 开工前必须知道的事实

| #   | 现状                                                                                                                      | 对实现的影响                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1   | 复审时检出的是 `backup/pre-sync-v0.3.53-688536b3`，与 `main` 差 8/33 个提交，且有大量未提交改动                           | **从 `main` 开始开发**，不带入工作区里其他会话的改动。ADR、原型和本计划目前未提交，需单独带到 `main` |
| 2   | `main` 的 0102–0105 已占用，0103 是 HTML 自定义能力                                                                       | 汇总线 ADR 已定为 0106，更新索引、原型和本计划的引用。不改动已有的 0103                              |
| 3   | `requestInternalText` 固定传 `automaticRuntime: true`，最终进入 `selectAutomaticTaskAgent`，默认只试 Codex 和内置 Claude  | 只读取 `runtimeOrders.local` 不会生效，需要新增按指定引擎执行的入口（阶段 2）                        |
| 4   | `predictionBinding` 能指定引擎，但它占用单一的预测会话状态，有独立的取消和超时语义                                        | 不得借用，会影响输入建议                                                                             |
| 5   | `sendLocalMessage` 允许 agy 执行非普通会话的无工具回合。`LocalAcpBackend` 拒绝图片，出现工具调用即停止                    | agy 纯文本通道可用。图片只传说明，由程序插入                                                         |
| 6   | `GitExecutor` 会清空 `credential.helper`，只支持传入 Token。汇总仓库读取却支持仅登录 `gh`                                 | 只用 `gh` 的用户能看汇总，但拉不了裸仓，必须补认证（阶段 1）                                         |
| 7   | `GitExecutor` 的普通输出会转成文本。`main` 已有返回字节的 `readPolicyBytes`                                               | 图片必须走字节读取，走文本会损坏                                                                     |
| 8   | `loadHubText` 除 500 份外还有 8 MB 总量上限。本机扫描上限 6000 项，远端目录超过 30000 项会整体报错，缓存超过 16 MB 不保存 | 只改 500 不够，图片积累后仍会失败                                                                    |
| 9   | `diffLines` 最多输出 400 行，超大文档退化为整体替换                                                                       | 不能直接用于「逐行 Diff」预览，需要不截断的分段输出                                                  |
| 10  | `initialJournal` 在渲染层生成首日正文                                                                                     | 后台没有任何历史正文时不能自行编造，跳过并提示先打开一次项目文档                                     |
| 11  | 正文由 `EditorStore` 编辑，主进程看不到未保存内容。`EditorModule.querySessionState` 可以查询                              | 每次写入前先查询，再按哈希写入                                                                       |

---

## 2. 架构边界与唯一所有者

| 状态或行为                                   | 唯一所有者                          | 位置                                     | 其他模块                             |
| -------------------------------------------- | ----------------------------------- | ---------------------------------------- | ------------------------------------ |
| 汇总运行、归档状态、消费台账、候选、本机设置 | `ProjectRollupService`              | `userData/project-panorama/<sourceKey>/` | 渲染层只订阅和发命令                 |
| 每天何时触发                                 | `ScheduledTaskService`              | 现有内置每日流程                         | 汇总服务不建计时器                   |
| 裸仓与归档提交                               | `HubMirror`，仅由汇总服务调用       | `userData/hub-sync/<repoKey>.git`        | 不与业务仓库共用                     |
| 今日正文与规则                               | 磁盘 Markdown，草稿归 `EditorStore` | 项目管理工作空间                         | 经 `FileService` 按哈希写入          |
| 首日建档、历史、旧每日 JSON、`access.json`   | `HubJournal`                        | 现有位置                                 | 汇总服务只读                         |
| 汇总仓库浏览快照                             | `ProjectHubSession`                 | 现有缓存                                 | 汇总服务从裸仓读登记，不依赖当前页面 |
| 引擎执行                                     | `AgentBridge`                       | 现有运行账本                             | 汇总服务只传顺序和提示词             |

```text
ScheduledTaskService ─触发─┐
渲染层命令 ─类型化 IPC ────┤
                          ▼
                 ProjectRollupService（每个来源同时只有一个任务）
                  ├─ HubMirror：拉取 → 校验 → 拼树 → 推送
                  ├─ 汇报读取：report/* 快照 → 未消费汇报
                  ├─ AgentBridge：无工具纯文本，最多换一个引擎
                  ├─ 正文合入：定位 → 插入或替换 → 校验
                  └─ 写入：查询编辑器 → 按哈希保存，或保存为候选
                          │ changed 事件
                          ▼
                 状态条 / 待应用卡片 / 更新依据
```

**失败降级**

| 故障                             | 结果                                                               |
| -------------------------------- | ------------------------------------------------------------------ |
| 无网络或认证失败                 | 有上次快照则继续，标明快照时间和原因。没有快照则失败并给出设置入口 |
| 某个分支越界、未登记或含符号链接 | 只拒绝该分支，其余继续，状态为部分完成                             |
| `main` 推送失败                  | 标「待归档」，正文照常生成                                         |
| 所有引擎不可用                   | 正文不变，保留已收集的汇报，可重试                                 |
| 编辑器有未保存内容，或无法确认   | 保存为候选，不写正文                                               |
| Agent 或调度未就绪               | 不自动运行，手动入口显示原因，本地编辑不受影响                     |

---

## 3. 数据、落盘与 IPC 契约

### 3.1 落盘

```text
userData/project-panorama/<sourceKey>/
  YYYY-MM-DD.json, access.json       现有文件，汇总服务只读
  rollup/settings.json               { version, autoEnabled: false, time: "01:00", preferredEngine: "follow" }
  rollup/state.json                  最近运行、归档状态、分支结果、消费台账
  pending/YYYY-MM-DD.json            当天唯一候选
userData/hub-sync/<repoKey>.git      repoKey = sha256(小写仓库名) 前 16 位
<工作空间>/项目进度与计划/<sourceKey 前 16 位>/assets/<sha256>.<ext>
```

- 复用 `writeAtomic`、`readRegular`，目录 `0700`，文件 `0600`。状态或候选损坏时将原件重命名为 `.corrupt-<ts>`，界面提示隔离文件名，恢复读取和手动操作。
- `sourceKey` 算法从 `HubJournal` 提取为共用函数，不复制。
- 设置文件缺失等于关闭。设置不得写入 `AppSettings` 或工作空间。
- 日期与时区沿用现有日记时区。跨日后旧候选只读，不能应用到新一天。

### 3.2 共享类型（`src/shared/project-rollup.ts`，用 Zod 定义）

```ts
type DocumentState = 'carried-over' | 'synthesized' | 'pending-apply' | 'unprocessed'
type RunState =
  | 'idle'
  | 'collecting'
  | 'archiving'
  | 'synthesizing'
  | 'succeeded'
  | 'partial'
  | 'skipped'
  | 'failed'
type ArchiveState = 'archived' | 'pending' | 'not-applicable'

interface RollupRun {
  id: string
  date: string
  trigger: 'scheduled' | 'catch-up' | 'manual' | 'late' | 'rewrite'
  state: RunState
  step?: string
  startedAt: number
  endedAt?: number
  reason?: { code: string; message: string; next?: 'retry' | 'open-settings' | 'open-document' }
  engine?: { slot: LocalSlot; model?: string; ms: number }
  attempts: { slot: LocalSlot; outcome: 'skipped' | 'failed' | 'used'; reason?: string }[]
  branches: { projectId: string; result: 'accepted' | 'rejected'; reason?: string }[]
}

interface InsertBlock {
  id: string
  projectId: string
  reportDate: string
  reportBlob: string
  target: { kind: 'item'; key: string } | { kind: 'unclassified' }
  text: string
  images: string[]
  evidenceRefs: string[]
}

interface RollupCandidate {
  id: string
  date: string
  mode: 'incremental' | 'rewrite'
  baseHash: string
  baseText: string
  blocks?: InsertBlock[]
  markdown?: string
  warnings: { heading: string; message: string }[]
  runId: string
  createdAt: number
}

interface ConsumedReport {
  projectId: string
  reportDate: string
  blob: string
  /** 写入正文的原文，用于判断用户是否改过。 */
  inserted: string
  documentDate: string
}
```

应用退出时未完成的运行，下次启动标为失败，原因为「应用退出」，不自动重发模型请求。

### 3.3 上游契约的读取规则

- 分支：`refs/heads/report/<project-id>`，ID 须符合 `hubRegistry` 且已登记。
- 正文文件名须为 `YYYY-MM-DD.md`，日期不晚于今天。图片只认正文引用且存在于同一分支的 `assets/YYYY-MM/*.{jpg,png}`。
- `latest.json` 所有字段可选，未知字段保留但不执行。缺失或无效时标「回执缺失」。**字段名须在阶段 4 前与上游核对。**
- 「未消费」指 `(projectId, reportDate, blob)` 不在台账内。自动和增量整理取最近 7 天的未消费汇报，首次启用每个项目只取最新一份。同一日期出现新 blob 时替换旧条目。

### 3.4 IPC（`projectRollup:*`）

| 命令           | 输入                                                                  | 作用                             |
| -------------- | --------------------------------------------------------------------- | -------------------------------- |
| `getView`      | `{ source, checkReports? }`                                           | 状态、设置、分支依据、候选和差异 |
| `run`          | `{ source, kind: 'incremental' \| 'late' \| 'rewrite', projectIds? }` | 立即返回 `runId`，后台执行       |
| `cancel`       | `{ source, runId }`                                                   | 仅取消对应任务                   |
| `apply`        | `{ source, candidateId, diffHash }`                                   | 应用用户看到的那一份差异         |
| `discard`      | `{ source, candidateId }`                                             | 放弃候选                         |
| `retryArchive` | `{ source }`                                                          | 只重试归档                       |
| `saveSettings` | `{ source, autoEnabled, preferredEngine }`                            | 保存本机设置并刷新调度           |

- 主进程用当前绑定重新核对 `source`，不接受渲染层传入路径、仓库地址或分支名。
- `projectRollup:changed` 只携带 `{ source, revision }`，界面收到后重新读取。
- 沿用 `techdaily` 的定义、解析、预加载和登记方式，并加入 `ipc-contract-legacy-inventory.ts`。
- 新增只读命令 `workspaceState:hubDocument`，输入 `{ readAt, path }`，用于按需读取历史汇报。只允许读取当前快照清单内的文本。

---

## 4. 改动文件清单

**新增**

| 文件                                                                                       | 职责                       |
| ------------------------------------------------------------------------------------------ | -------------------------- |
| `src/shared/project-rollup.ts`                                                             | 类型与 Zod                 |
| `src/shared/ipc/project-rollup.ts`、`project-rollup-contract.ts`                           | IPC 定义与解析             |
| `src/main/project-rollup/project-rollup-service.ts`                                        | 编排、互斥、生命周期       |
| `src/main/project-rollup/rollup-store.ts`                                                  | 设置、状态、候选落盘       |
| `src/main/project-rollup/hub-mirror.ts`                                                    | 裸仓、围栏、拼树、推送     |
| `src/main/project-rollup/report-reader.ts`                                                 | 汇报、回执、图片读取       |
| `src/main/project-rollup/rollup-document.ts`                                               | 定位、插入、替换（纯函数） |
| `src/main/project-rollup/rollup-synthesis.ts`                                              | 增量提示词与输出校验       |
| `src/main/project-rollup/rollup-rewrite.ts`                                                | 分块重写与保留校验         |
| `src/main/project-rollup/project-rollup-ipc.ts`                                            | IPC 注册                   |
| `src/main/agent/text-runtime.ts`                                                           | 引擎探测、顺序、换引擎重试 |
| `src/preload/project-rollup-api.ts`                                                        | 预加载接口                 |
| `src/renderer/src/features/project-hub/use-project-rollup.ts`                              | 投影与命令                 |
| 同目录 `RollupStatusStrip.tsx`、`RollupPendingCard.tsx`、`RollupSources.tsx`、`rollup.css` | 界面                       |
| `scripts/project-rollup-smoke.mjs`                                                         | 隔离环境真实应用检查       |

各模块配同名测试文件。

**修改**

| 文件                                                                                                                                                                                              | 改动                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `src/main/agent/agent-bridge.ts`                                                                                                                                                                  | 按指定引擎执行无工具文本，返回实际引擎和模型。修正引擎标签      |
| `src/main/agent/automatic-agent-selection.ts`                                                                                                                                                     | 导出单项探测供复用，默认顺序不变                                |
| `src/main/agent-core/backends/local-acp-backend.ts`                                                                                                                                               | 仅在现有事件缺少模型时，上报已解析的 `effectiveModel`           |
| `src/main/git-backup/git-executor.ts`                                                                                                                                                             | 支持由 `gh` 提供凭据，并清理继承的 Token 环境变量               |
| `src/main/workspace/project-hub.ts`、`project-hub-github.ts`、`project-hub-cache.ts`                                                                                                              | 读取预算、目录上限                                              |
| `src/main/workspace/project-hub-session.ts`、`workspace-state-service.ts`、`workspace-state-ipc.ts`、`src/shared/ipc/workspace-state.ts`、`workbench-contract.ts`、`src/preload/local-ops-api.ts` | 历史汇报按需读取                                                |
| `src/main/workspace/hub-journal.ts`、`hub-journal-markdown.ts`                                                                                                                                    | 提取 `sourceKey` 和单元格处理。更新默认规则文案并兼容旧默认文本 |
| `src/main/runtime/app-runtime.ts`、`core-services.ts`                                                                                                                                             | 创建、调度注册、停止                                            |
| `src/preload/index.ts`、`index.d.ts`、`src/main/ipc/ipc-contract-legacy-inventory.ts`                                                                                                             | 接口登记                                                        |
| `Panorama.tsx`、`use-panorama.ts`、`journal-document.ts`、`JournalChanges.tsx`、`hub-context.tsx`                                                                                                 | 接入新投影，移除旧自动采集和内存候选                            |
| `HubDetails.tsx`、`HubExplorer.tsx`、`research-reading.ts`                                                                                                                                        | 历史汇报按需打开（先核对各处对 `documents` 的读取）             |
| `docs/features/project-panorama.md`、`docs/README.md`                                                                                                                                             | 完成后更新现行说明                                              |

---

## 5. 分阶段实施

依赖关系：阶段 1 和阶段 2 可并行，之后依次为 3 → 4 → 5 → 6。`core-services.ts` 只在阶段 3 修改。每个阶段完成后在本地 `main` 单独提交。

### 阶段 1：裸仓归档与读取上限

1. 定义共享类型和 `rollup-store.ts`。
2. 实现 `HubMirror`：
   - 用固定地址 `https://github.com/<repo>.git` 拉取到内部引用：`+refs/heads/main:refs/hub/main`、`+refs/heads/report/*:refs/hub/report/*`。同一裸仓串行操作。
   - 使用 `GitExecutor({ isolatedConfig: true })`。提交身份显式传入，例如 `CCLink Studio <studio@localhost>`，不使用用户邮箱。
   - 认证顺序：现有 `getAuthenticationForRemote`，其次 Studio 已存 Token，最后是已登录的 `gh`。最后一种把 `gh` 的绝对路径设为该次命令的 `credential.helper`，并清除 `GH_TOKEN`、`GITHUB_TOKEN`。**先用私有仓验证拉取和推送。**
   - 有公共基线时检查 `diff --raw -z --no-renames`，没有时检查整棵树。只允许 `reports/<id>/` 下的 `100644` 文件，并限制单文件大小。
   - 从 `main` 读出索引，逐项 `update-index --add --cacheinfo` 叠加合法文件，再 `write-tree`、`commit-tree`。不删除 `main` 已有文件，树未变化时不提交。复审时已在临时仓库验证，可保留旧汇报并支持无公共基线的分支。
   - 推送 `<sha>:refs/heads/main`，不带 `--force`。因远端更新被拒时重做一次。
3. 调整读取上限：
   - 登记、看板、状态、`STUDIO_HOME` 和关键文档优先，不占历史汇报的名额。
   - 只对 `reports/<id>/YYYY-MM-DD.md` 应用 7 天窗口，每个项目另载 `latest.json`。`reports/library/...-sync.md` 等旧式报告沿用原规则。
   - 核心资料与近期汇报分别设总量预算，合计低于 16 MB 缓存上限。超限必须显示具体文件。
   - 汇报图片不占本机扫描名额。远端目录上限提高到 GitHub 接口的实际范围，接口返回截断时仍要报错。
   - 历史文件保留在清单中，打开时读取。

**门禁**：真实临时 Git 仓库测试覆盖合法、越界、未登记、符号链接、无公共基线、分支重建后旧档案保留、远端先更新、推送被拒、中文文件名和图片字节一致。读取测试覆盖 10 个项目 × 100 天，核心资料不丢。`pnpm verify:credential-boundary` 通过。

### 阶段 2：引擎顺序与真实归因

1. 新增 `AgentBridge.runTextWithFallback({ purpose, prompt, order, signal, timeoutMs, validate })`，返回 `{ text, engine, attempts }`。
2. 顺序取 `localOrder(settings.runtimeOrders)`。指定首选引擎时移到最前，其余顺序不变。
3. 逐项探测，不可用的记录原因并跳过，不算重试。每份汇报独立按完整顺序选择引擎，模型调用最多两次。单份失败记录原因并继续，成功块正常写入或保存为候选，失败汇报不计入消费台账。`validate` 不通过算本次失败。取消不重试。
4. 指定引擎的文本调用不走自动选择，也不使用 `predictionBinding`。先核对准备、取消、超时和配置切换仍生效。
5. 四种引擎都要验证无工具：尤其是本机 Claude 不得加载用户的 MCP 或执行内置工具。做不到就标为不可用，并说明原因。
6. 引擎名称统一使用 `handoffLabels` 和 `handoffKindOf`。模型取后端报告值，没有则为空。
7. 其他 `requestInternalText` 调用方和带工具任务的默认选择保持不变。

**门禁**：agy 排首位时实际启动 agy。首个失败时只再试一个。两次都失败、取消、全部不可用均有明确结果。现有 `agent-bridge-automatic-runtime`、`automatic-agent-selection`、输入建议测试通过。

### 阶段 3：插入式整理、调度与 IPC

1. **定位**（纯函数，先写测试）：
   - 事项由正文表格行或同名标题生成稳定 ID。优先用最近一份每日 JSON 中的项目关联，其次按规范化标题匹配。
   - 一个项目只对应一项时程序直接决定。对应多项时让模型从给定 ID 中选择。没有匹配或结果无效时放入 `## 待归类进展`。
   - 支持带「进展记录」列的表格和按标题分节的清单。代码块内的内容不得识别为表格或标题。
2. **条目格式**：`YYYY-MM-DD：内容（report/<project-id>）`，后接图片。新条目放在进展单元格开头，换行用 `<br>`，竖线转义。
3. **幂等**：按日期和来源标记查找，再与台账 `inserted` 比较。一致则替换，用户改过或删除则生成候选。
4. **整理**：提示词只包含规则、事项目录、相关事项的现有进展和汇报。逐份检查敏感内容，命中的汇报跳过并说明。校验 JSON、字数和所有 ID。模型输出不得改变程序给出的日期、来源或图片路径。
5. **图片**：按字节读取，核对文件头和大小，用本机计算的 SHA-256 命名。写入成功后才引用，失败只省略该图并标为部分完成。
6. **写入判断**：
   - 今日正文不存在时，沿用 `documents.carry` 延续上一份。没有任何历史正文时跳过，提示先打开一次项目文档。
   - 当前正文与「延续内容」或「上次汇总写入后的哈希」一致，且编辑器无未保存内容时，直接写入。否则保存候选。
   - 用工作空间受限的 `FileService` 访问上下文调用 `saveTextDocument`，携带 `expectedHash`。冲突时重新计算一次，再冲突则保存候选。
   - 写入后除插入条目外的正文必须与写入前逐字一致，不一致则不写。
7. **任务与调度**：
   - 每个来源一个任务，重复命令返回当前 `runId`。切页不传取消信号，退出时停止拉取和模型调用。
   - 在 `core-services.ts` 注册 `project-daily-rollup`。未开启时 `readSchedule` 返回 `null`，开启后为 01:00 并允许补跑。
   - 补跑时每 2 分钟拉取一次，最多等 15 分钟。最近 7 天有汇报的项目都出现新汇报时提前结束。准点运行不等待。
   - 拉取失败且没有新产出时不标当天完成。开启自动汇总后，复用调度器依次延迟 5、10、15 分钟重试，当天最多三次，重启保留次数。单独推送失败不影响完成判定。
   - 当天已成功整理则不再自动运行。开启自动汇总后每 30 分钟检查一次新汇报。打开今日项目页和刷新资料时通过 `checkReports` 只读检查未消费汇报，即使自动汇总关闭也可手动补录。订阅事件只刷新投影。
   - 01:00 已过再打开开关，会在约 30 秒后补跑当天。这是现有内置流程的行为，设置区须写明。
8. 注册 IPC、事件和停止步骤。

**门禁**：手写段落、计划列、暂缓项、CRLF、转义竖线、代码块、同名事项和 10 万字正文保持不变。同日重跑结果一致。编辑器有草稿时正文不变。切换工作空间后任务完成。自动汇总关闭时不安排定时拉取，打开页面和刷新触发的只读检查不得调用模型、改写正文或推送。退出后不再写入。

### 阶段 4：界面与持久化候选

1. 按原型接入双状态条、「增量整理」、晚到补录、待归档重试、更新依据、汇总设置和待应用卡片。
2. 手动操作前先用 `saveJournalDocument` 保存正文和规则。设置页启动增量整理后返回正文查看进度。
3. 候选差异由主进程基于最新正文计算，返回 `diffHash`。把 `diffLines` 的核心提取为不限制 400 行的版本，默认显示增删行数和改动前后各 3 行，可展开全部。预览失败时仍可放弃候选。
4. 应用时重新计算。差异与用户看到的一致才写入。正文已变化时刷新差异，增量候选重新定位，重写候选要求再次确认。
5. 移除 `pendingSynth`、`collect` 的自动触发、业务仓库读取范围和旧「AI 整理今日文档」入口。旧每日 JSON、历史正文、规则和计划建议继续可用。
6. 用主编辑器往返检查表格内图片：打开、编辑其他单元格、保存后，图片路径和条目来源标记不变。

原型文案「仅指定：本机 agy」与已确认的失败切换规则不一致，界面使用「优先：本机 agy」。

**门禁**：组件测试覆盖全部状态和按钮。重启后候选仍在。历史日期没有写入口。改动规则不弹提示条。`project-panorama-smoke` 两种模式和新增汇总 smoke 通过。

### 阶段 5：按规则重写

1. 界面在此阶段启用常驻「按规则重写」。结果一律保存为候选，不直接写正文。
2. 每次模型请求超时为 300 秒。正文不超过 10,000 字时整篇处理。超过时先根据标题和事项目录生成排列方案，再按章节重写，最后由程序拼合。单章仍过长时按表格行或段落继续拆分，每块含续表表头最多 10,000 字，无法拆分的超长行或段落保留原文并提示。
3. 每块检查标题、段落、事项、计划、链接、图片和敏感内容。检查时忽略分组变化。未通过的块保留原文并在差异上方列出。
4. 全部块失败时不生成候选。首选引擎中途失败后，后续块使用切换后的引擎，不为每块重复切换。
5. 新的重写结果会替换当天候选时，先在界面说明。应用重写后重新核对未消费汇报，显示剩余份数并提供增量整理入口。

**门禁**：分组重排、超长正文、部分失败、取消、重启后应用、生成后又修改正文均有测试。未点击应用时正文哈希不变。

### 阶段 6：收敛与验收

1. 删除不再被调用的整篇整理代码和测试，保留历史读取。
2. 更新现行说明和索引。ADR 状态由用户流转，Codex 不改为 `accepted`。
3. 执行第 6 节验收，分别汇报用户功能和工程检查结果。

### 各阶段通用检查

```bash
pnpm typecheck
pnpm exec vitest run src/main/project-rollup src/main/workspace/project-hub src/main/workspace/hub-journal src/renderer/src/features/project-hub
```

阶段 2 加跑 `src/main/agent`，阶段 3 加跑 `src/main/scheduled-task`。涉及 IPC 时加跑契约登记测试。开发会话不推送、不查询 CI，完整 `pnpm verify` 和六组 smoke 由发版会话执行。

---

## 6. 真人端到端验收

使用专门的私有测试汇总仓库，不直接用正式仓库验证越界和推送失败。

1. **默认关闭**：在新配置中打开「更新依据」，自动汇总为关闭。等待过 01:00，没有整理或推送。
2. **归档**：准备两个合法分支和一个越界分支，点击「增量整理」。`main` 出现两个项目的汇报，旧汇报仍在，`report/*` 未删除，界面说明越界原因。
3. **归档失败**：保护测试仓库的 `main` 后重试。正文仍更新，界面显示「待归档」。解除保护后重试成功。
4. **保护手写**：在正文写判断、自由段落和计划，保存后点击「增量整理」。卡片显示差异，应用后只增加当日条目和图片。再次整理不重复。
5. **待归类**：提交一个没有对应事项的已登记项目，进展出现在 `## 待归类进展`。
6. **晚到补录**：整理后推送新汇报。正文不变，出现「收到 1 份新汇报」，点击后只增加该项目。
7. **按规则重写**：修改规则，没有提示条。点击「按规则重写」，退出并重启，卡片仍在。先改一处正文再应用，界面要求核对新差异。
8. **引擎**：把 agy 排在首位，运行后显示 agy 和实际报告的模型。退出 agy 登录后重试，显示切换原因和接手引擎。
9. **后台运行**：开始整理后切到其他工作空间，再回来查看，任务已完成。
10. **自动与补跑**：在主力 Mac 开启自动汇总，验证 01:00 运行。另选一天在 01:00 关机，开机后补跑一次且不重复。
11. **跨月图片**：打开下月第一天的正文，上月带来的图片仍能显示。

只有以上步骤在真实 Studio 中通过，才能宣称功能完成。

---

## 7. 禁碰红线

- 不强推，不删除 `report/*`，不写业务代码仓库，不用 AI 合并 Git 冲突。
- 不读取个人日记或 Studio 会话内容。
- 不给整理模型开放文件、命令、网络或 MCP 工具，也不改变其他场景的权限。
- 不读取系统钥匙串，不调用 `gh auth token`，不在日志、状态或 IPC 中出现 Token。
- 不让模型返回整篇正文来完成日常整理。
- 不在后台覆盖编辑器中的未保存内容，不使用强制保存。
- 不把自动汇总开关写入会同步的设置。
- 不新增计时器、第二套编辑器状态或渲染层候选存储。
- 不改写原型确认的产品方向。遇到与本计划不符的代码事实，先停下说明。

## 8. 待上游确认

以下两项不阻塞阶段 1–3，阶段 4 开始前需要确认：

1. `latest.json` 的字段名、版本号和示例，尤其是汇报者、覆盖时段、提交区间、引擎和图片清单。
2. `YYYY-MM-DD.md` 的日期代表汇报生成日还是进展所属日。当前正文条目直接使用文件日期。
