# Mac 同步 · 本地客户端架构、交互与实施方案

2026-12-19 · **待确认，未改应用代码。** [返回产品方案](README.md) · [业务云协作草案](protocol.md) · [交互原型](index.html)

范围：Mac 同步设置、首次加入与差异预览、偏好同步、设备管理、项目索引与下载副本、本地持久化与恢复、第二阶段远程打开，以及可替换的同步适配层和 Mock。「我的空间」Git 同步引擎由另一任务负责，本方案只做账号关联入口、状态呈现和接口衔接。不访问任何真实云服务、IM、短信或认证接口，所有服务端行为都用接口定义、Mock 和合成数据代替。

## 0. 结论

- **用户现在能做什么：** 在右上角登录或注册 CCLink（这部分代码另一会话已写好，尚未提交）。手动在每台 Mac 上设置主题、字号和换行。用 GitHub 下载项目。通过「远程项目」打开已配对主机的目录并编辑。
- **用户现在还不能做什么：** 账号下的偏好不能跨 Mac 同步。看不到参与同步的设备。没有「其他 Mac 的项目」。项目列表不能直接远程打开原机目录。全部是空白，没有半成品。
- **可直接复用：** `SettingsService` 的原子写入和 schema 校验，项目 `project.json` 里的稳定 `projectId`，`GitWorkspaceService.downloadProject` 的私有仓库校验和下载，`RemoteProvider` 接口，远程草稿持久化，以及带 `expectedSha256` 和 UUIDv7 `operationId` 的幂等远程写入。
- **动工前必须先补的三处缺口：**
  1. 主题只存在 renderer 的 `localStorage`，主进程既读不到也写不了。
  2. `SettingsService` 没有变更事件，主进程改了设置，各窗口都不知道。
  3. `CclinkAuthService` 没有账号变化事件，也不持久化稳定的账号键，同步状态无法按账号分区，也无法丢弃迟到的响应。
- **结构判断：** 新增一个 `AccountSyncService`，只负责「同步账本」这一新数据域：游标、基线、待发项、冲突、设备授权引用和条目关联。偏好值仍归 `SettingsService`，工作空间身份归 `WorkspaceStateService`，下载归 `GitWorkspaceService`，远程打开归 `RemoteProvider`，日记同步归 Git 引擎任务。它不是现有状态的第二所有者，但确实是一个新的状态所有者（见 §2 决定 D1）。

## 1. 代码现状评估

| 领域         | 现状（证据）                                                                                                                                                                                                                                                                                                 | 对同步的影响                                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| 主题         | `theme-store.ts:19,69` 读写 `localStorage['cclink-studio-theme']`，取值为 `dark/light/system`，不经过主进程                                                                                                                                                                                                  | **阻塞。** 同步服务读不到也写不了主题。必须先把主题迁入 `SettingsService`                                                           |
| 字号、换行   | `settings-constants.ts:180,184` 定义 `editorFontSize` 和 `editorWordWrap`。`settings-schema.ts:64,66` 校验字号范围 6–96。Markdown、源码编辑器和源码面板都已使用（`MarkdownEditor.tsx:238,240`，`SourceTextEditor.tsx:86-87`）。`settings-constants.ts:175` 的注释还写着「暂未消费」，已过时                  | 可直接同步。同步字号要比 schema 更严，建议 10–32 的整数                                                                             |
| 设置写入     | `SettingsService` 串行写队列加临时文件 `rename`，是原子写（`settings-service.ts:76,211`）。preload 只有 `getAll/set/reset`，没有变更事件（`preload/index.ts:139-164`）                                                                                                                                       | **缺口。** 同步写入后各窗口不会刷新。现有多窗口之间改字号很可能也不同步，需核实                                                     |
| 本机身份     | `LocalIdentityService` 生成 `deviceId`，`deviceName = hostname()`（`local-identity-service.ts:30-36`）                                                                                                                                                                                                       | 设备别名不能沿用 hostname，因为常含人名。设计稿要求默认用「设备类型＋序号」                                                         |
| 账号会话     | `CclinkAuthService` 有 `accountOnly`，用内存 `generation` 防止迟到响应（`auth-service.ts:38-39`）。启动时删除持久化的用户资料（`:55`），`user.id` 要等刷新成功才可得。没有对主进程其他服务的订阅接口                                                                                                         | **缺口。** 同步账本无法按账号分区，换号时也无法及时停止                                                                             |
| 工作空间身份 | 每个本地工作空间在 `project.json` 里有稳定的 `projectId`，并做冲突检查（`workspace-state-service.ts:139,989-992`）。状态分区 ID 由 `ownerKey + 路径` 散列得出（`:690`）                                                                                                                                      | 同步条目只关联 `projectId`，不关联路径。目录移动后，由 `WorkspaceStateService` 按 `projectId` 重新定位                              |
| 项目来源入口 | 「＋」打开 `WorkspaceSources`，已有「打开文件夹」和「从 Git 下载」（`WorkspaceSources.tsx:263,354`）。`ProjectDownload.tsx` 列出 GitHub 私有仓库                                                                                                                                                             | 「其他 Mac 的项目」作为同一面板里新的来源卡片，不另起入口                                                                           |
| 下载副本     | `downloadProject` 会校验 GitHub HTTPS 地址、私有性和凭据，要求目标为空目录，clone 后生成新的 `projectId`，并写入项目同步分区（`git-workspace-service.ts:804-845`）                                                                                                                                           | 可以直接复用。缺一步：`assertPrivateRepository` 要返回不可变的仓库 ID，才能核对「仓库已换」                                         |
| 打开的项目条 | `open-projects-store.ts` 同时保存本地路径和 `RemoteWorkspaceRef`。`workspaceRefSourceLabel` 已经能显示「远程 · CCLink · 主机名」                                                                                                                                                                             | 第二阶段远程打开后，直接复用现有的远程项目条目和标签                                                                                |
| 远程编辑     | `RemoteProvider` 接口有两种实现（`remote-protocol.ts:169`）。草稿经 `remote:getDraft/saveDraft` 持久化到主进程（`remote-file-draft-store.ts`）。保存时带 `expectedSha256` 和 UUIDv7 `operationId`，有效期 24 小时，结果不明时可用原 ID 重放（`RemoteFileViewer.tsx:157-205`，`remote-mutation-identity.ts`） | 第二阶段的草稿保护、版本冲突和幂等保存大多已有。缺的是断线冻结的表现、目录重新关联后的草稿隔离，以及「同步条目 ↔ 远程工作区」的关联 |
| 日记同步     | `DiarySyncStatus.tsx:22` 在 renderer 的 zustand 中按路径保存同步状态，触发点有进入、前台、整点和手动。代码中没有正常退出时的同步                                                                                                                                                                             | 归 Git 引擎任务。本任务只需要它提供一份只读状态投影和一个「接回」命令，见 §4.4                                                      |
| 设置页       | 「远程设备与主机」在资源管理分组（`SettingsPage.tsx:100`）。偏好分散在「外观」和「编辑器」两节                                                                                                                                                                                                               | 原型把「Mac 同步」放在「远程设备与主机」下面，和「同步不等于远控」相矛盾。见 §7                                                     |
| 生命周期     | 有 `ServiceRegistry` 统一启停，也有 `RuntimeCapabilityRegistry`                                                                                                                                                                                                                                              | 同步服务注册为可选服务。失败只影响它自己的状态（`unavailable/failed`），不能阻塞启动                                                |
| Mock 先例    | `scripts/cclink-account-smoke.mjs` 用 `CCLINK_API_URL` 指向 localhost 夹具，并用隔离的 `userData`（`CCLINK_STUDIO_TEST_USER_DATA_PATH`）。单实例锁按 `userData` 区分                                                                                                                                         | 一台 Mac 上可以同时跑两份隔离的 Studio，共用一个 Mock 云，在真实 Electron 中演练「两台 Mac」                                        |

## 2. 硬约束与待确认事项

| #   | 待确认                                                                                                                                                                                  | 我的建议                                                                                                                                               |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | 「不得新增独立状态所有者」能否容纳一个只拥有同步账本的 `AccountSyncService`？游标、基线、待发项、冲突和条目关联是新数据，放进 `SettingsService` 或 `WorkspaceStateService` 都会混淆职责 | 允许，范围写死：它不复制偏好值、工作空间、远程会话或 Git 状态。renderer 只拿可丢弃的投影。如果不允许，只能把账本拆进 `SettingsService`，不推荐         |
| D2  | 把主题迁入 `SettingsService` 作为唯一所有者，`theme-store` 退为投影                                                                                                                     | 同意迁移。旧值只迁移一次。`localStorage` 只作为启动时防闪烁的只读缓存，由设置变更事件回写                                                              |
| D3  | 本机修改偏好后多久上传                                                                                                                                                                  | 协作草案写的是加入、回到前台和手动。我建议另加「本机改完、窗口在前台、停顿 5 秒后上传一次」，否则另一台 Mac 要等这台下次回到前台才能收到。不做后台轮询 |
| D4  | 同步设置放在哪里                                                                                                                                                                        | 设置里新增独立分区「Mac 同步」，放在资源管理组，和「远程设备与主机」并列。账号菜单提供直达入口，「远程设备与主机」只留一行链接                         |
| D5  | 第二阶段的 Mock 远端怎么做                                                                                                                                                              | 只在开发模式下增加 `MockRemoteProvider`，用临时目录充当「原机目录」，模拟断线、版本变化、回执丢失和目录身份不符。不接触 IM 或 Agent。生产构建不包含它  |

硬约束：本地免登录；登录不触发同步；同步不调用 IM、配对或 `getPairedAgents`；token 只在主进程内存，不进 renderer；不用系统钥匙串，服务端如果签发设备密钥，就存到 `userData` 下权限为 0600 的独立文件；不把整份设置打包上传；诊断不含值、路径、项目名、仓库地址或账号。

## 3. 模块边界

```text
renderer                                 preload                 main
──────────────────────────────           ───────────             ───────────────────────────────────────────
设置 › Mac 同步（AccountSyncPage）  ──┐                          AccountSyncService  ← 唯一拥有「同步账本」
账号菜单摘要（CclinkAccountEntry） ───┼─ accountSync.*  ──────►   │  ├─ SyncLedgerStore（按账号分区、原子写）
「＋ → 其他 Mac 的项目」          ───┘  (有界、类型化、          │  ├─ PrefsSyncer（三方比较，经 SettingsService 读写）
冲突、预览、设备对话框                    sender 校验)            │  ├─ ProjectIndexSyncer（条目、意图队列、本机关联）
account-sync-state（只读投影）                                    │  └─ AccountSyncGateway ◄─ 可替换：Unavailable / Mock / Cloud
                                                                  │
theme-store（投影） ◄── settings:changed ◄────────────────────── SettingsService（偏好唯一所有者，新增变更事件和 CAS）
                                                                  WorkspaceStateService（projectId → 路径，唯一所有者）
                                                                  GitWorkspaceService.downloadProject（下载副本）
                                                                  CclinkAuthService（新增 onAccountChanged、withAccountAccess）
                                                                  RemoteProvider（第二阶段远程打开，原链路）
                                                                  DiarySpaceSync（Git 引擎任务提供的只读状态和接回命令）
```

| 模块                             | 拥有                                                                                                              | 不拥有，也不得做                                                                         |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `AccountSyncService`（主进程）   | 加入状态、范围、游标、基线、待发项、收件批次、冲突、设备授权引用、条目 ↔ `projectId` 和远程工作区的关联、最近结果 | 偏好值，工作空间路径，Git 收发，远程会话，账号 Session，常驻定时器（只在前台按事件触发） |
| `AccountSyncGateway`（接口）     | 与服务端交互的形状：预览、加入、拉取、提交、设备、清空                                                            | 业务判断。实现只做传输、映射和错误归类                                                   |
| `SettingsService`                | 主题、字号、换行的当前值，变更事件，CAS 写入                                                                      | 同步语义                                                                                 |
| `account-sync-state`（renderer） | 页面瞬时状态（选中项、展开的对话框）和服务投影                                                                    | 持久化，自行重试，计时判定成功                                                           |
| 日记 Git 引擎（另一任务）        | 日记收发、触发、冲突、退出时同步                                                                                  | 本任务不改 `sync-diary.ts`、`DiarySyncStatus` 的调度或 Git 冲突逻辑                      |

## 4. 接口需求

### 4.1 同步适配层（主进程内部，`src/main/account-sync/gateway.ts`）

```ts
export interface SyncCaller {
  accountKey: string
  authGeneration: number
  signal: AbortSignal
}
export type PrefKey = 'appearanceTheme' | 'editorFontSize' | 'editorWordWrap'
export type SyncErrorCode =
  | 'offline'
  | 'timeout'
  | 'rate_limited'
  | 'auth_expired'
  | 'device_revoked'
  | 'account_mismatch'
  | 'epoch_changed'
  | 'cursor_expired'
  | 'unsupported_version'
  | 'quota_exceeded'
  | 'invalid_payload'

export interface AccountSyncGateway {
  readonly kind: 'unavailable' | 'mock' | 'cloud'
  capabilities(
    c: SyncCaller,
  ): Promise<{ protocol: number; scopes: ('prefs' | 'projects' | 'space-link')[] }>
  preview(c: SyncCaller, input: { deviceAlias: string }): Promise<SyncPreview> // 只读
  enroll(
    c: SyncCaller,
    input: { previewVersion: string; deviceAlias: string; scopes: Scope },
  ): Promise<Enrollment>
  pull(
    c: SyncCaller,
    input: { scope: 'prefs' | 'projects'; cursor: string | null; limit: number },
  ): Promise<PullPage>
  commit(c: SyncCaller, input: { epoch: number; changes: SyncChange[] }): Promise<CommitResult[]>
  listDevices(c: SyncCaller): Promise<SyncDevice[]>
  revokeDevice(c: SyncCaller, input: { deviceRef: string; reauthProof: string }): Promise<void>
  leave(c: SyncCaller): Promise<void> // 本机退出同步
  wipe(c: SyncCaller, input: { reauthProof: string }): Promise<{ newEpoch: number }> // 清空账号同步数据
}
// SyncChange = { id: 'pref/<key>' | 'project/<itemId>'; base: number | null; value: unknown | null(删除); mutation: UUIDv7 }
// CommitResult = { mutation; status: 'accepted' | 'conflict' | 'rejected'; version?; value?; sourceDevice?; reason? }
// PullPage = { epoch; items: { id; version; value | null; sourceDevice }[]; cursor; hasMore } | { resync: 'cursor_expired' | 'epoch_changed' }
```

实现选择在主进程启动时一次确定：

- **`UnavailableGateway`**：默认实现。生产构建在服务端契约批准前一律使用它，能力状态为 `unavailable`，界面显示「服务尚未开放」。
- **`MockAccountSyncGateway`**：仅在开发构建中，且同时满足 `CCLINK_ACCOUNT_SYNC_MOCK=<绝对目录>` 和 `CCLINK_API_URL` 指向 localhost 时启用。任一条件不满足就退回 `Unavailable`，防止误连真实服务。它把云端状态保存在该目录的 `cloud.json` 中（版本号加原子重命名，允许多个进程共用），故障配置放在 `faults.json`。它完整实现游标分页、游标过期、代次切换、幂等重放（同键同载荷返回同一结果，同键异载荷返回 `invalid_payload`）、版本冲突、设备撤销、额度已满、限流和随机延迟。
- **`CloudAccountSyncGateway`**：本任务不实现，只保留接口。

### 4.2 renderer IPC 契约（`src/shared/ipc/account-sync.ts`，Zod 加 `defineIpcCall`）

| 调用                                                                                   | 说明                                                                   |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `accountSync:getView` → `AccountSyncView`                                              | 只读投影：状态、范围、计数、设备、条目列表（不含路径）、冲突和最近结果 |
| `accountSync:preview` → `JoinPreview`                                                  | 用于首次开启或加入。每项给出本机值、账号值和建议，附预览版本           |
| `accountSync:enroll({previewVersion, alias, prefSources, receiveProjects})`            | 预览版本过期时返回 `preview_stale` 和新的差异                          |
| `accountSync:syncNow` / `pause` / `resume` / `leave`                                   | `resume` 先拉取，再返回需要复核的项                                    |
| `accountSync:setPrefScope({key, mode: 'sync' \| 'local'})`                             | 改为「仅本机」只影响本机                                               |
| `accountSync:resolvePrefConflict({key, choose: 'local' \| 'remote', conflictVersion})` | 版本过期时返回最新冲突                                                 |
| `accountSync:shareProjects({items: {projectId, alias, includeRepo}[]})`                | renderer 只传 `projectId`，仓库标识由主进程自己读取并核验              |
| `accountSync:unlinkLocal({itemId})` / `removeFromAccount({itemId})`                    | 后者要求二次确认的令牌                                                 |
| `accountSync:downloadItem({itemId, destinationParent, destinationName})`               | 内部调用 `downloadProject`，核对仓库 ID 后再建立关联                   |
| `accountSync:linkExisting({itemId, path})`                                             | 有仓库就核对远端，没有仓库则要求用户明确确认                           |
| `accountSync:revokeDevice({deviceRef})` / `wipe()`                                     | Mock 模式下用「模拟重新验证」代替真实再认证                            |
| 事件 `accountSync:changed`                                                             | 只携带新的投影版本号，renderer 收到后重新获取视图                      |
| 第二阶段：`accountSync:linkRemote({itemId, ref})` / `resolveRemoteOpen({itemId})`      | 只保存或读取「条目 ↔ 远程工作区」的本机关联。打开仍走现有远程项目流程  |

全部校验 sender，字符串和数组都设上限，别名不超过 40 字，条目最多 200 个。

### 4.3 对现有模块的接口需求（实施时最小改动）

1. **`SettingsService`**：新增 `appearanceTheme: 'dark' | 'light' | 'system'`，并从旧值迁移一次。新增 `onChanged(listener)`，回调参数为 `{keys, origin: 'user' | 'sync' | 'reset'}`，同时广播 `settings:changed`。新增 `compareAndSet(key, expected, next, origin)`，用于远端值写入时检测本机在请求期间的改动。
2. **`theme-store`**：订阅设置变更事件并应用，`setTheme` 改为调用 `settings.set`。`localStorage` 只作为启动缓存。
3. **`CclinkAuthService`**：新增 `onAccountChanged(({accountKey | null, generation}) => void)`，其中 `accountKey = sha256(user.id)` 的前 16 位，只在内存里保存原始 ID。新增 `withAccountAccess(fn)`，在主进程内部提供 access token，不经 IPC。纯账号会话也能使用，**不触发设备登记**。
4. **`WorkspaceStateService`**：新增 `resolveProjectId(projectId) → {path} | null`，复用已有的 manifest 检查。
5. **`GitWorkspaceService`**：`assertPrivateRepository` 的返回值增加不可变仓库 ID。`downloadProject` 接受可选的 `expectedRepoId`，不一致就中止，并且不建立关联。
6. **能力注册表**：增加 `accountSync` 能力，状态取 `ready/degraded/unavailable/failed`。

### 4.4 与「我的空间」Git 引擎任务的衔接（只定义接口，不实现引擎）

- **账号同步提供：** 空间关联条目，即 `space-link` 范围：仓库 ID、分支和来源别名，不含凭据和路径。还提供「本机是否已确认接回」的账本标记。
- **Git 引擎提供：** `getDiarySyncProjection(path)`，返回 `{state, pendingCount, lastSuccessAt, conflict, reason}`，只读。另提供 `adoptSpace({repoId, branch, expectedAccountKey})` 命令，由引擎自己完成核验、目录隔离和首次合并，返回结果码。
- **界面：** 「Mac 同步 → 我的空间」只显示关联信息和 Git 引擎的投影，并把操作转到引擎的命令。日记的「立即同步」和偏好的「立即同步」分开显示，不合并成一个按钮。

## 5. 本地持久化与同步算法

**文件位置：** `userData/account-sync/<accountKey>/ledger.json`，权限 0600，串行写队列加临时文件 `rename`，与 `SettingsService` 写法一致。如有设备密钥，单独存入同目录的 `device-secret`，权限 0600。

```jsonc
{
  "version": 1,
  "accountKey": "…",
  "epoch": 3,
  "enrollment": "enrolled", // none|enrolled|paused|revoked|left
  "device": { "ref": "opaque", "alias": "MacBook Pro 1" },
  "scope": {
    "prefs": { "appearanceTheme": "sync", "editorFontSize": "local", "editorWordWrap": "sync" },
    "projects": true,
  },
  "cursor": { "prefs": "opaque", "projects": "opaque" },
  "prefs": {
    "editorWordWrap": {
      "baseVersion": 7,
      "baseValue": true,
      "outbox": { "value": false, "mutation": "uuidv7", "sent": true },
      "conflict": null,
    },
  },
  "inbox": [{ "id": "pref/appearanceTheme", "version": 9, "value": "light", "source": "device-a" }],
  "projects": {
    "items": {
      "<itemId>": {
        "version": 4,
        "name": "AI 眼镜",
        "kind": "eda",
        "sourceAlias": "Mac mini 1",
        "starred": false,
        "repo": { "provider": "github", "id": 123, "fullName": "o/r" },
      },
    },
    "outbox": [{ "mutation": "uuidv7", "id": "project/<itemId>", "base": 4, "value": null }],
    "links": { "<itemId>": { "projectId": "…", "via": "download" } },
    "remoteLinks": {
      "<itemId>": { "endpointId": "…", "workspaceId": "…", "path": "…", "confirmedAt": 0 },
    },
  },
  "lastSuccessAt": 0,
  "lastError": { "code": "offline", "at": 0 },
}
```

- **偏好按状态比较，不用操作日志。** 本机修改时，若当前值与 `baseValue` 不同，就写入或覆盖 `outbox`；值变了才换新的幂等键。同一键只保留一条，天然压缩。若改回基线值，就撤销 `outbox`。
- **提交：** 用原幂等键重试。只有收到 `accepted` 后才推进基线并清除 `outbox`。若请求进行中本机又改了值，先等回执，再用新键发送。收到 `conflict` 时写入 `conflict`，保留本机值，不自动处理。
- **拉取：** 先把每页数据和游标一起原子写入 `inbox`，再逐项应用。远端值经 `compareAndSet` 写入，读回一致后才推进基线并移出 `inbox`。本机在此期间改过值则转为冲突。崩溃后重放 `inbox` 是幂等的，因为只应用版本高于基线的项。
- **三方合并：** 只有一方修改，就采用那一方；两方值相同，直接收敛；两方不同，保留双方，交给用户选择。删除优先，旧写入不能让已删除的条目复活。重新共享必须生成新 ID。
- **游标过期或代次变化：** 取一致快照，重新做三方比较。代次变化（对方清空过账号数据）时丢弃旧 `outbox`，提示需要重新加入，不重放。
- **触发时机：** 确认加入、启动且会话恢复成功、窗口回到前台（距上次超过 60 秒）、手动、本机修改后在前台停顿 5 秒（待 D3 确认）。单账号单通道串行执行，限流时按服务端指示退避。没有后台轮询。
- **换号、退出、撤销：** 收到 `onAccountChanged` 后中止所有在途请求，关闭当前账号分区，界面隐藏账号目录。返回结果按 `(accountKey, authGeneration, epoch)` 校验，不匹配就丢弃。待发项留在原分区，只有原账号重新登录并确认后才恢复。收到 `device_revoked` 时进入 `revoked`，保留本机数据，要重新加入就得重新预览。
- **暂停本机：** 只改本机状态，不收发。恢复时先拉取，对两边都改过的项给出复核清单。
- **退出 Studio：** 偏好同步不做退出时上传，避免延长退出时间。`outbox` 留到下次。日记的退出同步由 Git 引擎负责。
- **诊断：** 只记录阶段、触发来源、计数、错误码、协议版本和匿名请求 ID。

## 6. 交互方案

**状态标签**统一由服务投影生成，renderer 不自行推断：

| 状态                | 页头标签                      | 账号菜单摘要            |
| ------------------- | ----------------------------- | ----------------------- |
| 服务未开放 / 未登录 | 「未开启」并说明原因          | 不显示                  |
| 已登录未加入        | 「未开启 · 设置这台 Mac」     | 「设置这台 Mac 的同步」 |
| 同步中              | 「同步中…」                   | 同左                    |
| 正常                | 「已同步 · 10:42」            | 「已同步 · 10:42」      |
| 离线或服务异常      | 「离线 · 待发送 2 项」        | 同左                    |
| 有冲突              | 「需处理 1 项」               | 同左，点击直达          |
| 已暂停 / 已停用     | 「已暂停」/「本机同步已停用」 | 同左                    |

状态栏不新增条目，底栏保留给日记同步，避免两种同步混在一起。

**1. 设置与首次加入**

- 入口有两个：账号菜单里的「设置这台 Mac 的同步」，以及「设置 → Mac 同步」。
- **第一台 Mac：** 填写别名，默认为「设备类型＋序号」。勾选三项偏好，逐个勾选要共享的项目，并逐个决定是否附带仓库。确认页列出将上传的字段和只留在本机的内容。点「确认并开启」前不发出任何写请求。
- **加入的 Mac：** 预览表每行列出「这台 Mac / 账号中的值 / 加入时使用」。两边值相同的行折叠显示。确认时若预览版本已过期，只刷新受影响的行，并提示「云端有变化，请重新核对」。
- **读取失败：** 显示重试，绝不把失败当成空账号。

**2. 偏好**

- 在「外观」和「编辑器」的对应设置行旁显示小标记：「同步」或「仅本机」，点击直达 Mac 同步页。
- 冲突卡片列出：本机值、另一台的值和来源设备、两边的原值，按钮为「用本机值」「用 Mac mini 的值」。卡片下方是「稍后处理」，关闭后本机值不变。

**3. 设备**

- 列表显示别名、「· 本机」、上次成功同步时间和授权状态，不显示「在线」。
- 本机一行提供「暂停 / 恢复」。其他设备一行提供「停用同步」：先弹确认框说明影响，再要求重新验证，Mock 模式下为模拟验证。
- 页面底部提供「退出本机同步」和「清空账号同步数据」，后者需要重新验证，并在确认框里列出受影响的设备数和条目数。

**4. 项目**

- 「＋」面板新增卡片「其他 Mac 的项目」。未登录或未加入时，卡片说明原因并链接到同步设置。
- 进入后左侧是条目列表，右侧是详情。详情分两张卡片：「在原机打开」（第二阶段）和「在这台 Mac 打开」。
- 第二张卡片按 README 的五种状态显示：已关联可打开、可从私有仓库下载、可关联已有副本、仅在原机、受阻（附原因和下一步）。
- 条目菜单区分「解绑本机目录」和「从账号列表移除」，后者需二次确认。

**5. 我的空间（入口和状态）**

- 显示空间关联来源和仓库名，以及 Git 引擎投影的状态。
- 「接回我的空间」调用引擎的 `adoptSpace`。「停止共享空间入口」只撤销账号中的关联，并明示已有的 Git 绑定仍然有效。

**6. 第二阶段 · 远程打开**

- 「在 Mac mini 上打开」的按钮状态取决于远程连接的新鲜状态（复用 `CclinkRemoteService` 的状态），不看同步时间。
- 首次打开：先确认远程授权，再在原机上选目录，核对主机、规范路径和项目名，写入 `remoteLinks`。之后打开时，用现有流程核验 `workspaceId` 和路径。证据不足时每次都显示目标，请用户确认。
- 打开后项目条显示「远程 · CCLink · Mac mini」，编辑器保存按钮写「保存到 Mac mini」。本机副本写「保存到本机」。
- **断线：** 保存按钮停用，草稿保留，显示「已断开 · 草稿已保留」。重连后若 `expectedSha256` 不一致，就打开比较视图，由用户决定。
- **回执丢失：** 用原 `operationId` 查询或重放，读回后核对。没有证据时显示「保存结果未确认」，不自动重发新写入。
- **目录重新关联：** 旧草稿进入只读隔离区，只能查看和复制。

## 7. 原型调整建议（确认后由我修改原型，再开发）

1. **入口位置。** 页面路径从「远程设备与主机 / CCLink 账号与设备」改为独立的「设置 › Mac 同步」，并在「远程设备与主机」里加一行说明「Mac 同步不开放远程控制」（对应 D4）。
2. **加入预览加本机影响汇总。** 现在只写「本次会更新 0 项账号偏好」，应同时写「这台 Mac 将改变 3 项」。值相同的行默认折叠。`setup.png` 中三行默认都是「采用账号值」，会悄悄改掉本机的 16 px 和「跟随系统」。
3. **在「外观」「编辑器」设置行上显示同步标记**（原型里没有），否则用户在原地改字号时不知道会影响其他 Mac。
4. **把「已联网」改为同步状态标签。** 原型页头的「已联网」只是网络状态，换成 §6 的状态标签。
5. **项目详情的远程卡片。** 「已连接」徽章要标明来源，例如「远程连接 · 刚刚验证」。未主动连接时显示「需要连接」，不能用同步时间推测在线。
6. **补两个演练场景：** 「回执丢失」（偏好和远程保存各一个）和「游标过期 / 账号数据已清空」。现在的下拉菜单里没有。
7. **「额度已满」场景标注为提案。** 加上「服务端行为未定，Mock 演示」字样，避免被当成已确认的规则。

## 8. 实施计划

每批都要能在真实 Electron 里让人验收，并分列用户功能进度和工程准备度。下面的「先决」都是工程准备度，不计入功能进度。

| 批次                  | 用户在真实应用里能看到什么                                                                                                                              | 主要改动                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| P0 先决（工程准备）   | 两个窗口里改字号或主题，彼此立即一致。升级后主题保持原值                                                                                                | `SettingsService` 事件和 CAS，主题迁移，`theme-store` 改为投影，`onAccountChanged`，`resolveProjectId` |
| P1 偏好同步加设置页   | 两个隔离实例共用 Mock 云：首次开启、加入预览、三项偏好互相收发、「仅本机」、离线修改后重连、冲突选择、暂停与恢复                                        | 同步服务、账本、`MockGateway`、IPC、设置页、账号菜单摘要、外观和编辑器行上的标记                       |
| P2 设备管理           | 设备列表、停用另一台（对方随即变为「已停用」）、退出本机同步、清空账号数据（对方的旧 `outbox` 不能复活数据）                                            | 设备接口、代次处理、二次确认                                                                           |
| P3 项目索引与本机副本 | A 共享两个项目、留一个不共享。B 在「＋ → 其他 Mac 的项目」只看到这两个，可以下载有仓库的条目（用测试私有仓库或本地 Git 夹具），关联已有副本，解绑或移除 | 项目同步器、`downloadProject` 核对仓库 ID、`WorkspaceSources` 卡片                                     |
| P4 我的空间入口       | 显示空间关联和 Git 状态，「接回」调用引擎命令。是否可交付取决于 Git 引擎任务                                                                            | 只做投影和转发                                                                                         |
| P5 第二阶段远程打开   | 在 Mock 远端演练远程打开、保存到原机、副本不受影响、断线保留草稿、版本冲突、回执丢失、目录不符                                                          | `remoteLinks`、详情卡片、开发模式下的 `MockRemoteProvider`、断线冻结、草稿隔离                         |

估计：P0 约半天，P1 约 1.5–2 天，P2 半天，P3 约 1 天，P4 取决于另一任务，P5 约 1.5 天。每批结束都运行 `pnpm verify` 和受影响的 smoke，并新增 `scripts/account-sync-mock-smoke.mjs`，用双实例驱动。

**真实服务未接通前，最多只能声明「本地交互和异常处理已在 Mock 上验收」，不能声明「Mac 同步完成」。**

## 9. 可操作验收清单（Mock，真实 Electron）

**准备两台模拟 Mac。** 每个实例各在一个终端里启动，路径都用临时目录：

```bash
CCLINK_API_URL=http://localhost:<夹具端口> CCLINK_ACCOUNT_SYNC_MOCK=/tmp/<目录>/cloud CCLINK_STUDIO_TEST_USER_DATA_PATH=/tmp/<目录>/mac-a pnpm dev
```

第二个实例把 `mac-a` 换成 `mac-b`。账号和短信用本地夹具，与 `cclink-account-smoke` 相同。Mock 模式下，设置页底部出现「同步演练」面板，用来切换断网、限流、回执丢失、游标过期、额度已满和撤销。

| #   | 操作                                                                             | 通过条件                                                                       |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 1   | 两个实例都不登录，打开文件、编辑、退出                                           | 无任何同步请求。`cloud.json` 不变。能力状态为 `unavailable`                    |
| 2   | A 登录但不开启同步，改字号                                                       | `cloud.json` 不变                                                              |
| 3   | A 开启：勾选主题和换行，取消勾选字号                                             | 确认前云端不变。确认后只出现两项                                               |
| 4   | B 登录，预览加入，取消                                                           | B 的本机值不变，云端不变                                                       |
| 5   | B 加入：主题选「采用账号值」，换行选「仅本机」                                   | B 主题立即改变，所有窗口一致。换行不变                                         |
| 6   | 在 B 预览期间 A 改了主题，B 再点确认                                             | 提示重新核对，只刷新主题一行                                                   |
| 7   | A 改为浅色，B 切回前台                                                           | B 在 60 秒内变为浅色                                                           |
| 8   | B 开启断网，把字号改为 16（字号改成同步）。A 改为 18。B 恢复网络后点「立即同步」 | B 出现冲突卡片，本机仍是 16。选 18 后，A、B 都是 18                            |
| 9   | 第 8 步的冲突卡片打开时，A 再改成 20，B 再选 16                                  | 提示已过期，显示最新冲突，旧选择不生效                                         |
| 10  | 开启「回执丢失」后 B 改换行，然后重启 B                                          | 重启后用原幂等键重发，云端版本只增加 1                                         |
| 11  | B 在拉取应用过程中被强制结束（演练面板「应用后崩溃」）                           | 重启后重放收件批次，值正确，基线不重复推进                                     |
| 12  | B 暂停，A 改主题，B 改换行，B 恢复                                               | 恢复时显示两边都改过的项，确认后收敛                                           |
| 13  | A 停用 B                                                                         | B 变为「本机同步已停用」，本机值保留，再写请求被拒，重新加入需要预览           |
| 14  | B 换另一个夹具账号                                                               | 看不到原账号的条目。原账号的待发项不会发到新账号。登回原账号后，需要确认才继续 |
| 15  | A 清空账号同步数据，B 带着旧 `outbox` 上线                                       | B 提示重新加入，旧数据不复活                                                   |
| 16  | A 共享「AI 眼镜」（含仓库）和「展会资料」（无仓库），不共享第三个项目            | B 的「＋ → 其他 Mac 的项目」只有这两项，「展会资料」显示「仅在 Mac mini」      |
| 17  | B 下载「AI 眼镜」：依次试仓库 ID 不符、目标目录非空、正确的情况                  | 只有最后一次成功，生成新的 `projectId`，条目显示「已关联」                     |
| 18  | B 移动下载目录后重开                                                             | 按 `projectId` 重新定位，不按同名文件夹匹配                                    |
| 19  | A「从账号列表移除」，同时离线的 B 改了别名后重连                                 | 条目不复活，B 的本机文件仍在                                                   |
| 20  | 远程打开 Mock 原机目录，编辑并点「保存到 Mac mini」                              | Mock 原目录的文件改变，B 的本机副本不变                                        |
| 21  | 编辑时断网                                                                       | 保存按钮停用，草稿保留。重连后，若原机文件已变，就显示比较视图                 |
| 22  | 开启「远程回执丢失」后保存                                                       | 显示「结果未确认」。查询后只写入一次                                           |
| 23  | 把原目录换成同名的其他项目                                                       | 停止打开，旧草稿只读隔离                                                       |
| 24  | 检查诊断和日志                                                                   | 不含值、路径、项目名、仓库地址、手机号或 token                                 |
| 25  | 关闭 Mock 环境变量后启动                                                         | 同步显示「服务尚未开放」，本地功能、远程项目和 Git 同步都正常                  |

真实服务接通后，仍需按 [README 的双机验收清单](README.md#双机验收清单) 在两台真实 Mac 上重做一遍。

## 10. 风险与审查

- **最大风险在服务端，不在客户端：** 「仅启用同步」的凭据，以及新设备在额度检查前不得挤掉旧设备，都只能由业务云保证。客户端的 Mock 证明不了这些。在服务端确认前，生产环境一律使用 `UnavailableGateway`，入口显示「尚未开放」。
- **主题迁移有回归面：** 可能出现启动闪烁，迁移逻辑也可能把旧值覆盖成默认值。验收：老用户升级后主题不变。
- **多窗口设置不同步可能是现有缺陷：** P0 会顺带修复，但只能汇报为「修复了设置在窗口间不同步」，不能算作同步功能进度。
- **第二阶段的 `MockRemoteProvider` 只能证明 Studio 侧的交互和状态，不能证明真实的 Agent 链路、授权隔离或目录身份。** 这些仍需真机验证。
- **与其他会话的冲突：** 账号入口相关文件（`CclinkAccountEntry.tsx`、`auth-service.ts`、`cclink-store.ts`）还是另一会话未提交的改动。§4.3 第 3 条要等它们提交后，以此为基础再改，避免覆盖。
- **范围控制：** 不做跨机 Bot 进度、会话接管、浏览器收藏同步、端到端加密，也不改日记同步引擎。
