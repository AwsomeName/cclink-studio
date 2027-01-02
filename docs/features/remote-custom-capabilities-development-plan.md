# 远程自定义能力开发计划

> 日期：2026-12-29 · 状态：阶段 1、2 通过模拟远端回归，真实远端待验收。阶段 3 未实施。
> 执行：Codex 按阶段开发，agy 按第 9 节验收
> 依据：[ADR 0105](../decisions/0105-remote-html-custom-capabilities.md) · [ADR 0103](../decisions/0103-html-custom-capabilities.md) · [本地能力开发计划](custom-capabilities-development-plan.md) · [架构宪法](../architecture.md)

**阶段 1 验收范围**为本地原有功能和模拟远程项目中的查看、信任、双槽运行、声明数据读取及断线恢复。页面直接写入远程文件仍未开放。

**阶段 2 验证范围**包括两条通道的模拟会话。真实 Electron 中通过「全部 → 新建能力」创建骨架，切到定制会话修改 HTML，确认后用工作会话更新一条数据，再预览上一版并恢复远端。CodexHost 关闭对话后仍可查看页面。测试替换了远端会话 IPC 和文件提供方，实际发送服务另有单元测试。尚未在真实在线设备上核对点目录、审批和完整执行结果。

**全部阶段完成后**：在 CCLink 或 CodexHost 远程项目中查看、新建、定制和使用能力。页面在本机隔离运行，文件和 AI 会话留在远端。

代码结论来自 2026-12-29 对分支 `codex/html-custom-capabilities`（`a536af20d`）的只读核对。编写时没有运行类型检查、测试、构建或真机。行号会漂移，请以符号名为准。标有「先核对」的地方，动手前要再读代码。

---

## 项目首页补充验收（2027-01-02）

按 [ADR 0115](../decisions/0115-custom-capability-home.md)，在两条通道分别执行[项目首页五项操作](custom-work-modes.md#设为项目首页)。核对仅本机保存、同路径不同身份隔离、断线保留当前页面、离线重开暂停执行、重连重新核验、未确认远端改动不运行。关闭远端对话后仍可选择已有能力。远端删除必须等原操作核对目录消失后才清除设置。模拟提供方和会话 IPC 的检查不覆盖远端服务的真实目录围栏和设备连接。

## 1. 会改变做法的代码事实

| #   | 代码现状                                                                                                                      | 对实现的影响                                                            |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1   | `CODEXHOST_REMOTE_CAPABILITIES.file` 的 write、create、rename、delete 全为 `false`，对应方法返回 `unsupported()`              | Studio 不能直写 CodexHost。修改只能交给远端 Agent，再回读核对           |
| 2   | `CodexHostRemoteProvider.readDocumentAsset` 返回原始字节，缺失返回 `null`，并校验版本与路径。`readFile` 只返回文本            | 读取定义应使用 `readDocumentAsset`，可支持图片和字体                    |
| 3   | `CclinkRemoteService` 没有 `readDocumentAsset`。`readFile` 只支持文本                                                         | CCLink 能力含二进制资源时须明确拒绝。读取适配器不能假设两边都有字节接口 |
| 4   | CodexHost 目录每层最多返回 2000 项，超出静默截断。CCLink 请求最多 500 项，没有继续翻页，也不返回截断标志                      | 到达上限即按「不完整」拒绝，不能当作完整目录                            |
| 5   | CCLink 写入要求 `RemoteMutationContext`。`writeFile` 还要求 `expectedSha256`。接口逐文件执行，没有目录事务                    | 可以做单文件冲突检查，不能承诺整份定义原子更新                          |
| 6   | CodexHost 的 `createSession` 固定 `cwd: input.ref.path`，会话归属也按项目根校验，且必须带首条文本                             | 不能切到能力目录，也不能预建空会话                                      |
| 7   | CCLink 的 `createSession` 固定 `workspace_path: ref.path`，可以建立空会话。`sendAgentMessage` 上限为 8 KiB UTF-8              | 不能内联最长 32 KiB 的 `instructions.md`，只发送路径、哈希和短说明      |
| 8   | `prepareRemotePrompt`、`originalRemotePrompt` 和 `withTerminalContext` 已在主进程附加、剥离上下文                             | 能力上下文沿用该机制，不在渲染层拼接                                    |
| 9   | `AgentWorkspace` 在各类 `AgentPanel` 上方统一渲染 `chatHeader`，但 `App.tsx` 只在 `kind === 'local'` 时传入能力头部           | 解除条件即可挂载，不需要重写远程面板                                    |
| 10  | 能力的主窗口 IPC、服务和事件均使用 `workspacePath`。远程项目激活时 `workspaceActivation().workspacePath` 为 `null`            | 必须统一改为 `WorkspaceRef`，不能把远端路径塞进旧字段                   |
| 11  | `parseDefinitionContents` 与 `fingerprint` 只依赖内存文件，`CapabilitySnapshots.save` 接收 `DefinitionBytes`                  | 解析、哈希和快照保存可以直接复用                                        |
| 12  | 宣发功能已有「交给远端会话执行，再由 Studio 回读」的流程，见 `features/promotion/remote-session.ts` 和 `remote-operation.tsx` | 提取共用命令层，不再写第三套                                            |

### 阶段 1 点目录核查记录（2026-12-29）

- 基线为 `034d0b9b6`。CodexHost 通过 `workspaceFiles/list` 列目录，经 `stat` 和 `readDocumentAsset` 读取字节。Studio 会跳过非普通文件和非目录项，未发现针对 `.cclink-studio` 的过滤。原始返回达到 2000 项时，保留截断标记。
- CCLink 的 `listFileTree`、`requestFileTree`、`treeFromPage` 及 `readFile` 未发现按点前缀过滤。目录请求上限为 500。两端的外部服务实现均不在本仓库内。
- 同机 CodexHost 0.55.0 正在运行。未认证访问 Web 入口返回 HTTP 401，CLI 的 `thread file` 限于报告已链接的文件，当前工作树没有能力清单。未取得真实项目的目录与清单读取结果。未连接 CCLink 真机。HTTP 401 发生在认证环节，未向文件服务发起点目录请求。
- 复测时在两条通道分别打开已有能力的项目，进入「全部」并选择能力，在信任卡查看文件和源码，核对远端 `.cclink-studio/capabilities/<id>/capability.json`。确认信任后按第 9.1 节检查双槽、数据和断线恢复。

### 尚未验证

- 两条通道真实服务对点目录的列举和读取，以及跨设备端到端验收。
- CCLink 是否会自动创建父目录，以及移动或改名目录时的准确行为。
- 轮次结束事件到达时，远端文件是否都已可读。
- Relay v2 与 Studio 共享文件夹的实际表现。共享文件夹没有 AI 会话，至多提供查看能力。

---

## 2. 架构

### 2.1 数据流

```text
远端 .cclink-studio/capabilities/<id>/
        │ RemoteProvider：列目录、读字节
        ▼
CapabilityWorkspaceSource（本地 / 远程）
        │ DefinitionBytes
        ▼
解析与哈希 → 本机信任 → 隔离视图（内存字节）
                         │ studioCapability
                         ├─ 读数据 → Source
                         ├─ 写数据 → Source，或返回 read-only
                         └─ 发消息 → 远端工作会话

远端定制会话 ─ 修改文件 ─ 轮次结束 ─ Studio 回读 ─ 确认卡 ─ 更新视图
```

### 2.2 状态归属

| 状态                             | 唯一所有者                      | 位置                               |
| -------------------------------- | ------------------------------- | ---------------------------------- |
| 能力定义、业务数据               | 远端项目文件                    | 远端                               |
| 信任、快照、会话绑定、选区       | `CustomCapabilityService`       | `userData/custom-capabilities/`    |
| 当前定义字节、视图代次、离线标记 | `CapabilityViewManager`         | 主进程内存                         |
| 等待回读的操作                   | `CustomCapabilityService`       | 主进程内存。重启后重新读取远端事实 |
| 会话、轮次、审批、队列           | 现有 CodexHost 或 CCLink 功能域 | 原位置                             |
| 固定、排序、隐藏                 | 现有界面布局存储                | 原位置                             |

等待回读的操作不建立持久账本。重启后只显示实际读到的版本，不推断先前操作是否成功。

---

## 3. 技术拍板

**D1 一次改完身份字段。** 能力 IPC 从 `workspacePath` 改为 `workspaceRef`，主进程、preload 和渲染层同批更新，不保留双字段。

**D2 本地键不变。** 本地继续使用 `sha256(workspaceDirectoryIdentity)`。远程键使用下列稳定数组的 SHA-256，因此 `registry.json` 格式无需迁移：

```ts
const remoteKeyParts = [
  'remote-v1',
  transport,
  endpointId,
  workspaceId,
  normalizedPath,
  accountId ?? '',
]
```

CodexHost 的 `accountId` 为空。CCLink 取当前账号 id，取不到时不打开能力。

**D3 只替换文件来源。** 建立一个本地实现和一个远程实现。远程实现看能力位和 `readDocumentAsset` 是否存在，不判断 transport 名称。

**D4 定义必须稳定且完整。** 列目录、读取全部文件、再列一次目录。两次目录摘要一致且所有文件完整，才计算哈希。首次不一致时重试一次，仍不一致则提示「远端正在修改，请稍后刷新」。

**D5 自动信任只认预期哈希。** 新建、改名、左栏开关和恢复可以事先算出结果。回读一致时自动信任。定制轮次的结果始终由用户确认。

**D6 信任时保存快照。** 快照原因增加 `trust`。先核对旧版 `metadata` 遇到新枚举时的表现，回退版本不得删除快照。

**D7 预览上一版与恢复远端分开。** 预览只能选择健康状态为 `ready` 的快照，因为它曾在本机受信运行。未运行过的快照只能查看源码。

**D8 主进程附加会话上下文。** 已绑定会话由 `conversationOwner` 反查。新会话在创建参数中携带 `{ capabilityId, mode }`，创建成功后由主进程写入绑定。渲染层不传说明正文。

**D9 权限沿用远端会话。** 不增加能力专属审批、降权或白名单。CodexHost 对话开关关闭时，在右栏给出现有的开启入口。

**D10 直写放在阶段 3。** 前两阶段用同一条远端会话路径完成两种通道的闭环。直写依赖 CCLink 真机验证，不让它阻塞已有价值。

---

## 4. 关键契约

类型名可以按代码风格调整，语义不可减少。

### 4.1 文件来源

```ts
interface CapabilityWorkspaceSource {
  readonly project: CapabilityProject // key、ref、assertCurrent
  access(): Promise<CapabilitySourceAccess>
  listIds(signal: AbortSignal): Promise<string[]>
  readDefinition(id: string, signal: AbortSignal): Promise<DefinitionBytes>
  listData(rules: DataRule[], signal: AbortSignal): Promise<DataEntry[]>
  readData(path: string, signal: AbortSignal): Promise<Uint8Array | null>
  writeData?(input: DataWrite): Promise<{ hash: string }>
  replaceDefinition?(input: DefinitionWrite): Promise<DefinitionBytes>
  removeDefinition?(input: DefinitionRemove): Promise<void>
  /** 本地用 fs.watch，远程用会话、重连、聚焦和手动刷新事件。 */
  subscribe(listener: () => void): () => void
}

interface CapabilitySourceAccess {
  online: boolean
  canReadBinary: boolean
  canWriteData: boolean
  canWriteDefinition: boolean
  canUseAgent: boolean
  reason?: string
}
```

可选写方法存在，不等于当前允许写入。每次执行前仍要核对能力位、当前项目和代次。

### 4.2 读取上限

| 项目                             | 上限                                              |
| -------------------------------- | ------------------------------------------------- |
| 单文件、整份定义、文件数、能力数 | 沿用 `CAPABILITY_LIMITS`：2 MiB、10 MiB、200、100 |
| 同一项目并发读取                 | 4                                                 |
| 一次定义读取                     | 30 秒                                             |
| 焦点触发刷新                     | 同一项目至少间隔 10 秒                            |
| 同一能力同时刷新                 | 1 次，期间的新请求合并为最多一次补读              |

并发、时限和间隔是初始工程值，不是实测结论。能力目录先读 `capability.json`，打开具体能力时才读取整份定义，避免一次拉取全部内容。

CCLink 目录结果总数达到 500，或 CodexHost 单层结果达到 2000 时，返回 `too-large`。CCLink 找不到文件时错误不可靠，应从父目录判断是否存在。

### 4.3 错误与页面桥接

`BridgeCode` 新增 `read-only`。桥接版本保持 1，并新增：

```ts
getInfo(): Promise<{
  workspaceKind: 'local' | 'remote'
  online: boolean
  canWriteFiles: boolean
  readOnlyReason?: string
}>
```

- `writeFile` 不可用时返回 `read-only`。断线返回 `unavailable`。远端内容已变化返回 `conflict`。
- 不向页面提供 transport、设备 id、远端绝对路径或账号信息。
- 定制说明要求页面先调用 `getInfo()`。只读时隐藏保存按钮，提供「交给 Agent 处理」。
- 旧页面不调用 `getInfo()` 仍可运行，保存时会收到明确错误。

### 4.4 会话上下文

上下文块使用固定的开始和结束标记，包含：

1. 模式、能力 id 和名称。
2. 项目相对的能力目录、`instructions.md` 路径和当前哈希。
3. 工作模式的当前选区摘要。
4. 定制模式的目标目录、桥接 API 摘要，以及「默认只修改此目录」。

发送前按 UTF-8 计算合计长度。CCLink 超过 8 KiB 时，先缩短选区摘要，并在上下文中注明已缩短。仍超限则不发送，保留用户草稿。不得截断用户原文。

剥离只匹配 Studio 生成的完整标记块。用户正文中的相似文本不得被删除。CodexHost 的本地发送匹配和 CCLink 历史均要覆盖。

### 4.5 结构化操作

| 操作           | 发给远端 Agent 的内容              | 核对条件                                   |
| -------------- | ---------------------------------- | ------------------------------------------ |
| 新建           | 主进程生成的 id 和三个骨架文件全文 | 目录原先不存在，结果哈希等于预期           |
| 改名、左栏开关 | 新 `capability.json` 全文和原哈希  | 整份哈希等于预期                           |
| 恢复           | 需新增、覆盖和删除的文件及原哈希   | 整份哈希等于快照                           |
| 删除           | 目标目录和原哈希，默认保留业务数据 | 完整父目录列表中已无该 id                  |
| 定制           | 用户原话                           | 读到新版本后显示确认卡，不要求哈希预先匹配 |

发送后依次显示「已发送」「远端执行中」「正在核对」「已完成」。审批、停止、失败、投递结果未知和内容不一致都有单独文案。投递结果未知时先回读，不自动重发。

骨架本身很小，预计可放入 CCLink 单条消息。加入上下文后仍须由测试验证。超限或含二进制文件的恢复操作不发送，界面列出原因。

---

## 5. 界面行为

沿用现有三栏、信任卡和远程 Agent 面板，不新增独立页面。

| 场景                 | 中栏                                                                     | 右栏                       |
| -------------------- | ------------------------------------------------------------------------ | -------------------------- |
| 首次打开             | 信任卡列出文件，按钮在同一张卡片中                                       | 可进入远端会话             |
| 定制结束且内容变化   | 旧版本继续显示。上方确认卡列出变化文件，提供「查看源码」和「信任并更新」 | 保持原会话                 |
| 远端只读             | 页面正常显示，保存不可用                                                 | 可把修改交给工作会话       |
| 离线                 | 显示已打开的内容和最后读取时间。未打开过则显示重试                       | 沿用现有离线提示和草稿     |
| 对话关闭             | 文件查看不受影响                                                         | 说明原因并提供现有开启入口 |
| 查看上一版           | 持续显示「仅本机预览，远端未改变」，提供返回和「恢复远端」               | 不改变会话绑定             |
| 含不支持的二进制资源 | 列出文件，说明当前连接无法读取                                           | 可要求定制会话改为文本资源 |

定制模式头部使用「默认只改能力目录」。工作模式使用「在远端项目中执行」。两者都不显示目录已切换。

---

## 6. 文件清单

### 6.1 新增

| 路径                                                                     | 阶段 | 职责                                     |
| ------------------------------------------------------------------------ | ---- | ---------------------------------------- |
| `src/main/custom-capability/capability-source.ts`                        | 1    | 来源接口、能力位和项目身份               |
| `src/main/custom-capability/capability-local-source.ts`                  | 1    | 包装现有本地读取、写入和监听，不改变行为 |
| `src/main/custom-capability/capability-remote-source.ts`                 | 1    | 通用远程读取、上限、取消和刷新           |
| 上述文件的测试与共用来源契约测试                                         | 1    | 同一组用例覆盖本地和远程                 |
| `src/shared/custom-capability/capability-prompt.ts`                      | 2    | 上下文编码、剥离和长度检查               |
| `src/renderer/src/features/remote-session/remote-session-command.ts`     | 2    | 从宣发提取的选择、发送和观察命令         |
| `src/renderer/src/features/custom-capability/capability-session-port.ts` | 2    | 本地、CodexHost 和 CCLink 的会话选择适配 |

### 6.2 修改

| 路径                                                                                                          | 阶段   | 改动                                                         |
| ------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------ |
| `src/shared/ipc/custom-capability.ts`、`custom-capability-contract.ts`                                        | 1      | `workspaceRef`、来源状态和错误契约                           |
| `src/main/custom-capability/custom-capability-service.ts`、`capability-local-store.ts`                        | 1、2   | 按来源工作，加入远程键、预期哈希和操作核对                   |
| `capability-definition.ts`、`capability-data-access.ts`、`capability-snapshots.ts`                            | 1、2   | 抽出内存逻辑和来源写回                                       |
| `capability-view-manager.ts`、`capability-bridge-ipc.ts`                                                      | 1、2   | 按项目键核验，来源订阅、离线标记和快照预览                   |
| `src/shared/custom-capability/capability-bridge.ts`、`src/preload/capability-view.ts`                         | 1      | `read-only` 和 `getInfo()`                                   |
| `custom-capability-ipc.ts`、`src/main/ipc/trusted-renderer-guard.ts`                                          | 1      | 按当前 `WorkspaceRef` 与代次核验。本地来源检查保留           |
| `src/main/runtime/core-services.ts`                                                                           | 1、2   | 惰性解析 provider，接入重连与轮次事件，核对关闭顺序          |
| `src/preload/custom-capability-api.ts`、IPC 清单文件                                                          | 1      | 更新契约登记                                                 |
| `CapabilityMain.tsx`、`CapabilitySidebar.tsx`、`custom-capability-store.ts`                                   | 1、2   | 去掉仅本地假设，增加各类状态                                 |
| `App.tsx`、`CapabilityAgentHeader.tsx`                                                                        | 2      | 远程项目挂载同一个双模式头部                                 |
| `ActivityBar.tsx`、`capability-grid.tsx`、`project-mode-grid.tsx`、`create-capability.tsx`                    | 1、2   | 阶段 1 开放列表，阶段 2 开放新建。不得顺带开放其他仅本地能力 |
| `tab-store.ts`、`recently-closed-model.ts`、`Sidebar.tsx`、`WorkbenchContent.tsx`、`shell-context-actions.ts` | 1、2   | 远程标签恢复和现有右键操作                                   |
| `codexhost-session-service.ts`、`codexhost-session-projection.ts`、`codexhost-session-ipc.ts`                 | 2      | 上下文附加、剥离和首条消息绑定                               |
| `cclink-remote-service.ts`、`cclink-remote-ipc.ts`                                                            | 2、3   | 上下文、绑定和阶段 3 直写                                    |
| `features/promotion/remote-session.ts`、`remote-operation.tsx`                                                | 2      | 改用提取后的共用命令层，行为不变                             |
| `scripts/custom-capability-smoke.mjs`                                                                         | 1、2   | 增加模拟远端项目                                             |
| `custom-capabilities-product-logic.md`、`docs/README.md`、`codexhost-integration.md`                          | 每阶段 | 只写已经实现并验证的能力                                     |

远程文件若用现有源码标签页打开，应调用 `openRemoteFile`，不能把远端路径交给本地编辑器。

---

## 7. 分阶段实施

每阶段独立编译、测试和提交。前一阶段未通过，不开始下一阶段。

### 阶段 1：远程项目能运行已有能力

**用户结果**：打开含有能力的远程项目，确认信任后看到左栏和中栏，可以读取声明的数据。新建、定制和写入尚不可用，界面须直接说明。

**开工前检查（只读，超过 60 分钟即止损）**：

1. 从最新本地 `main` 建立工作分支。能力代码已进入 `main`，且相关文件之后又有修改，不要在旧提交上继续。
2. 用真实 CodexHost 和 CCLink 项目列出并读取 `.cclink-studio/capabilities/<id>/capability.json`。没有设备时标记未验证，可先做模拟实现，不得宣称可用。
3. 若远端明确拒绝点目录，停止并汇报，不擅自改目录名。

**步骤**：

1. 先加来源契约测试，再把现有本地逻辑移入 `capability-local-source.ts`。本步不改变用户行为。
2. 将 IPC 和服务改为 `WorkspaceRef`，加入远程键和前台核验。
3. 实现远程读取、完整性检查、并发、取消和单次合并刷新。
4. 视图改为订阅来源变化，加入 `read-only`、`getInfo()` 和离线标记。
5. 开放远程列表、标签恢复和三栏页面。新建按钮保持禁用并说明原因。
6. 确认信任时保存快照。

**必测**：

- 旧 `registry.json` 不变，已有本地能力仍为可信。
- 相同远端路径在不同设备、transport、workspaceId 或 CCLink 账号下互不串用。
- 目录达到上限、读取中断、两次目录不一致、二进制不支持和单文件超限均拒绝执行。
- 哈希变化后，新字节在确认前不会到达页面。
- 切换项目或关闭标签后，迟到的读取不更新状态。
- 断线不清空已打开页面。重启后离线不自动运行旧快照。
- 远程项目中，其他仅限本地的能力仍保持原状。

**完成标准**：本地回归通过，模拟远程项目在真实 Electron 中能信任、显示、断线和恢复。真机结果单独记录。

### 阶段 2：远端 Agent 完成新建、定制和工作

**用户结果**：在远程项目中新建能力，用定制会话修改页面，用工作会话处理数据，并能恢复上一版。

**步骤**：

1. 从宣发提取共用远端会话命令层，先让宣发原有测试通过。
2. 建立会话端口，解除 `App.tsx` 的本地条件，挂载双模式头部。
3. 在两个服务的唯一提交点附加能力上下文，并完成历史剥离和首条消息绑定。
4. 接入新建、改名、左栏、删除和恢复的结构化操作。完成后按预期哈希回读。
5. 接入定制后的确认卡、本机预览上一版和「发给定制 Agent 修复」。
6. 会话轮次结束后刷新定义与数据。工作会话改动定义时，同样要求确认。

**必测**：

- CodexHost 首条消息失败时不留下绑定，成功时只绑定一次。CCLink 空会话可切换和恢复。
- 两种模式的消息不串。切换项目后，旧轮次不能绑定或刷新新项目。
- 审批、拒绝、停止、提问、断线和投递结果未知均显示真实状态。
- 自述成功但文件未变时，显示未核对成功。
- 用户原文、图片和终端附件不因上下文附加而丢失。历史和重复发送判断保持正确。
- CCLink 恰好 8 KiB、超过 1 字节和中文选区均有测试。
- 完全访问、自动、严格档及切档后下一轮，与同项目普通远端会话一致。
- 页面发送消息仍须真实用户操作。后台脚本不能自动提交。

**完成标准**：两条通道在模拟环境中完成「新建 → 定制 → 确认 → 工作 → 数据刷新 → 恢复」。至少用一台真实 CodexHost 走完同一流程后，才能称 CodexHost 用户闭环完成。

### 阶段 3：CCLink 直写与完整回归

**用户结果**：支持写入的 CCLink 设备可由页面直接保存数据。改名和恢复不必等待 Agent。

**前提**：先在 CCLink 真机核对建目录、冲突、删除、审批、断线和逐文件写入。任一语义不明确时，该操作继续走会话路径。

**步骤**：

1. 实现 `writeData`：使用绑定的工作会话、变更身份和 `expectedSha256`，写后回读哈希。
2. 实现定义直写：写前核对整份哈希并保存快照，按依赖文件在前、`capability.json` 在后的顺序写入，最后回读整份哈希。
3. 中断或部分失败时保留旧视图，列出已写与未写文件，提供重试。不得把重试称为原子回滚。
4. 设备弹出审批时显示等待，不重复提交，不自动批准。
5. 完成跨设备、弱网、重连和大能力回归，更新用户文档。

**必测**：

- 能力位缺失、未绑定会话或设备离线时，不发起写入。
- 数据在读取后被他人修改时返回 `conflict`，不覆盖。
- 在每个写入步骤注入断线，半成品均不运行，重试后哈希正确。
- 二进制内容不走 UTF-8 直写。
- CodexHost 的 `writeFile` 始终返回 `read-only`，没有伪写入。

**完成标准**：自动化通过，并在真实在线 CCLink 设备上完成写入、冲突和断线恢复。没有该设备时，阶段 3 保持未验收。

### 每阶段命令

```bash
npx vitest run src/main/custom-capability src/shared/custom-capability src/renderer/src/features/custom-capability
pnpm typecheck
pnpm lint
pnpm smoke:custom-capability
```

阶段 2 另跑 `src/main/codexhost`、`src/main/cclink-remote` 和宣发相关测试。`pnpm verify` 按仓库的交付与发版规则执行。未运行的项目在汇报中写明。

---

## 8. 风险与处理

| 风险                         | 处理                                 | 停止条件                             |
| ---------------------------- | ------------------------------------ | ------------------------------------ |
| 点目录不可读                 | 阶段 1 首先真机确认                  | 任一通道明确拒绝，暂停该通道         |
| 身份改造影响本地能力         | 先搬本地实现，再接远程。固定旧键测试 | 已有能力需要重新信任，立即停止       |
| 定义在读取时变化             | 两次目录核对、完整哈希和一次重试     | 不得降低为只核对清单                 |
| 会话适配形成第三套流程       | 先提取宣发共用层                     | 能力内出现独立队列或轮次状态机       |
| 上下文影响历史或去重         | 同批实现附加与剥离，覆盖旧消息       | 历史出现内部说明或重复消息           |
| 用户误以为定制会话受目录限制 | 使用固定文案，结束时列出变化         | 界面出现无法保证的承诺               |
| CCLink 部分写入              | 可信哈希阻止运行，展示逐文件结果     | 无法判断写入结果时改回会话路径       |
| 大能力拖慢连接               | 按需读取、并发 4、可取消、不轮询     | 影响普通会话时先降低并发并取真实数据 |

单项前置工作超过 60 分钟，或同一阻塞连续失败两次，先汇报替代办法。不得用测试或重构进度代替用户能力进度。

---

## 9. agy 验收清单

验收报告分成三栏：**自动化或模拟、同机真实服务、另一台真实在线设备**。一栏通过不能替另一栏打勾。每项附操作时间、连接类型、结果和截图。

### 9.1 阶段 1

- [ ] 本地已有能力无需重新信任，打开、定制和恢复与原来一致。
- [ ] CodexHost 和 CCLink 项目分别显示已有能力，不出现「仅限本地项目」。
- [ ] 首次打开只显示信任卡。确认按钮与文件列表在同一张卡片中。
- [ ] 信任后左栏、中栏和选区联动正常。
- [ ] 在远端修改 `main.html` 后刷新，旧版继续显示。确认后才出现新版。
- [ ] 含图片的能力在 CodexHost 可显示，在 CCLink 明确列出不支持的文件。
- [ ] 断线后页面保留并标明时间。重连后恢复刷新。
- [ ] 快速切换两个远程项目十次，没有内容、标题或信任状态串用。

### 9.2 阶段 2

- [ ] 新建能力后，Studio 核对远端文件才显示完成。
- [ ] 定制会话修改页面，确认变化后生效。右侧仍是原来的远程面板和审批卡。
- [ ] 工作会话修改一条数据，轮次结束后页面更新。
- [ ] 两种会话切换和重启后保持各自历史。
- [ ] 拒绝审批、停止任务和断开网络时，没有成功提示。
- [ ] 「查看上一版」明确写着远端未改变。返回后显示当前版本。
- [ ] 「恢复远端」核对成功后才显示已恢复。
- [ ] 关闭 CodexHost 对话开关后，页面仍可查看，右侧有明确开启入口。
- [ ] 三种权限档位与同项目普通远端会话一致，没有能力专属审批。
- [ ] CodexHost 页面点击保存时显示只读，并可交给 Agent 处理。

### 9.3 阶段 3

- [ ] CCLink 页面保存数据后，在远端直接打开文件能看到相同内容。
- [ ] 保存前由另一端修改同一文件，Studio 显示冲突且不覆盖。
- [ ] 恢复过程中断网，旧页面仍在，界面列出部分写入。重连后可重试。
- [ ] 能力位不足的旧设备不显示可直写。

### 9.4 完成口径

| 已有结果                                | 可以说                 | 不可以说                    |
| --------------------------------------- | ---------------------- | --------------------------- |
| 单元测试和模拟 smoke 通过               | 自动化验证通过         | 远程能力可用                |
| 本机 CodexHost 回环通过                 | 同机真实服务通过       | 跨设备通过                  |
| 另一台 CodexHost 完成 9.1 与 9.2 对应项 | CodexHost 用户闭环通过 | CCLink 已通过               |
| 真实在线 CCLink 完成 9.1 与 9.2 对应项  | CCLink 会话闭环通过    | 直写已通过                  |
| CCLink 真机完成 9.3                     | CCLink 直写通过        | Relay v2 或共享文件夹已通过 |

Relay v2 和 Studio 共享文件夹分别记录。未测试时写「未验证」。
