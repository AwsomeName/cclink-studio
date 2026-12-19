# 第一阶段 · 我的空间多 Mac 同步 · 技术评估与实施方案

2026-12-19 · 待用户确认原型与下列决策后才能开发。本文只评估源码、列缺口和计划，没有改动应用实现。
[返回产品方案](README.md) · [协作草案](protocol.md) · [交互原型](index.html)

## 0. 结论

**用户现在能做什么：** 在一台 Mac 上给「我的空间」填 GitHub 私有仓库地址（或新建），进入空间、回到前台、前台整点、手动时双向同步；同段冲突会暂停，可用 AI 文字说明或「采用这台电脑的写法 / 采用另一份的写法」统一选一边。

**还不能做什么：** 不能从账号发现并「接回」另一台 Mac 已关联的空间；退出 Studio 不会尝试上传；推送失败后底栏不显示「待上传」；不能逐段选择、都保留或手动改写冲突；同步记录分不清进入、前台和整点触发；两台都启用每日起草时会重复执行并制造冲突。

**判断：** 现有同步引擎（`syncScoped`）的 Git 语义是对的：先在本机提交，再在临时 worktree 里三方合并，只快进主目录，推送后用 `ls-remote` 读回核验。中断、重复触发和网络失败都可以在 Git 层幂等恢复，**不需要换引擎**。缺口集中在五处：接回流程、轮次归属与退出、待上传判定、冲突交互、定时任务去重。都可以在现有 GitWorkspaceService、生命周期和 WorkspaceState 分区上补齐，不需要新增状态所有者或实时服务。

## 1. 现有能力清单（源码核对）

| 能力         | 位置                                                                                                                                                                                                               | 现状                                                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 同步范围     | [sync-diary.ts:55](../../../src/main/git/sync-diary.ts) `diaryScope`                                                                                                                                               | 日记目录、计划目录、非本机任务说明、`workspace-settings.json`、`.cclink-studio/shared/scheduled-tasks/*.json`；隐藏目录、私密文件、Studio 私有状态都会拒绝                                           |
| 一轮双向同步 | [sync-diary.ts:87](../../../src/main/git/sync-diary.ts) `syncScoped`                                                                                                                                               | 本机改动先 commit；`ls-remote` 定位目标；分叉时在临时 worktree 里用 `merge --allow-unrelated-histories` 合并；只 `merge --ff-only` 主目录；推送后 `ls-remote` 读回核验，同时检查本机期间是否有新改动 |
| 原文保护     | 同上                                                                                                                                                                                                               | 冲突期间主目录不动；双方内容分别留在本机提交和远端提交里；取消就是不前进                                                                                                                             |
| 过期决定保护 | [sync-diary.ts:248](../../../src/main/git/sync-diary.ts) `decided`                                                                                                                                                 | 必须同时满足 `expectedHead/expectedTarget` 等于本轮的 head/target，才会应用用户决定；否则返回最新冲突                                                                                                |
| 冲突解析     | [diary-conflict.ts](../../../src/main/git/diary-conflict.ts)                                                                                                                                                       | 128 KB 以内的 `.md` 可按段（hunk）取出；解决方式只有「整轮全选一边」或「AI 解析自然语言」；非文本文件只能整文件选                                                                                    |
| 冲突持久化   | [git-workspace-service.ts:582](../../../src/main/git/git-workspace-service.ts)                                                                                                                                     | 结果写入 WorkspaceState 的 `personal-diary-sync` 分区；重启后有冲突就直接返回已保存的快照，不再推进                                                                                                  |
| 互斥         | [git-workspace-service.ts:568](../../../src/main/git/git-workspace-service.ts)                                                                                                                                     | 同一仓库并发时直接抛出「已有 Git 操作正在执行」，不会合并成同一轮                                                                                                                                    |
| 认证         | 同文件 `resolveAuthentication`                                                                                                                                                                                     | github.com HTTPS 默认使用 Studio 已保存的 GitHub 账号，也可本次传入 Token 或 SSH 私钥；不使用钥匙串                                                                                                  |
| 触发         | [DiarySyncStatus.tsx:121](../../../src/renderer/src/features/workspace-open/DiarySyncStatus.tsx) `useDiarySyncSchedule`                                                                                            | 挂载即进入；回到前台时同步；下一个整点仍在前台才同步，后台不补跑；手动。由 [StatusBar.tsx:92](../../../src/renderer/src/components/status-bar/StatusBar.tsx) 只为已确认的我的空间挂载                |
| 未保存保护   | [DiarySyncStatus.tsx:32](../../../src/renderer/src/features/workspace-open/DiarySyncStatus.tsx)                                                                                                                    | 任意标签页有未保存内容，整轮就跳过并记录 `DIRTY_TABS`                                                                                                                                                |
| 同步记录     | [git-sync-event-log.ts](../../../src/main/git/git-sync-event-log.ts)                                                                                                                                               | 每个工作空间保留最近 10 条，已有 trigger、outcome、reasonCode 和收发计数                                                                                                                             |
| 退出         | [index.ts:97](../../../src/main/index.ts)、[renderer-workspace-state-flush.ts](../../../src/main/workspace/renderer-workspace-state-flush.ts)、[core-services.ts:1771](../../../src/main/runtime/core-services.ts) | macOS 的 before-quit 先让 renderer 刷草稿和自动保存，失败时弹窗；will-quit 后由 `serviceRegistry.stopAll()` 逐步关闭；目前没有 Git 步骤                                                              |
| 固定目录     | [workspace-state-service.ts:1483](../../../src/main/workspace/workspace-state-service.ts)                                                                                                                          | `~/CCLink Studio/我的空间`，身份不符时解除绑定，不改动目录                                                                                                                                           |
| 私有仓库核验 | [git-backup-service.ts:270](../../../src/main/git-backup/git-backup-service.ts) `assertPrivateRepository`                                                                                                          | 检查是否私有、是否有写权限；**只用于项目同步，我的空间没有调用**                                                                                                                                     |
| 双机测试夹具 | [project-sync.test.ts:45](../../../src/main/git/project-sync.test.ts) `twoComputers`                                                                                                                               | 用本地 bare 仓库模拟两台电脑，已覆盖项目同步；**我的空间同步没有对应的真实 Git 测试**                                                                                                                |

## 2. 缺口（按任务七项）

### 2.1 接回与已有数据保护

- **G1 没有接回流程。** 只能手填地址。没有「同账号发现 → 核验 → 判断本机状态 → 预览 → 确认」这条链路。
- **G2 我的空间不核验私有和写权限。** 仓库转为公开或失去权限后仍会照常推送。
- **G3 换地址先落盘。** [git-transfer.ts:228](../../../src/main/git/git-transfer.ts) 的 `onDiaryAddress` 在同步成功前就写入新地址。失败后本机已改绑，原型要求的「已绑定其他空间就停止接回」也无从判断。
- **G4 本机已有日记会被直接合并上传。** 第一次带地址同步时，本机内容先提交，再和远端做无关历史合并并推送，没有先预览、再确认。
- **G5 首次接回大概率冲突（待测试确认）。** 两台各自初始化都会生成 `workspace-settings.json`。只要 A 改过时区或计划目录，内容就不同，会形成非 `.md` 的整文件冲突，只能 AI 解析或整轮选一边。
- **G6 接回暂停会造成任务定义重复。** [DiarySetupWizard.tsx:66-72](../../../src/renderer/src/features/workspace-open/DiarySetupWizard.tsx) 在同步之后调用 `ensureBuiltInDiaryTasks`。如果同步因冲突暂停（不抛错），远端的任务定义还没有进入主目录，就会用新 UUID 再建一份「每日起草」。

### 2.2 触发

- **G7 没有区分触发来源。** 自动轮次统一传 `trigger: undefined`（[DiarySyncStatus.tsx:45](../../../src/renderer/src/features/workspace-open/DiarySyncStatus.tsx)），同步记录无法区分进入、前台和整点。项目同步已经区分。
- **G8 进入可能被重复触发（待真机确认）。** `diaryPath` 依赖 `projectSettings`；设置重新加载、短暂变为 null 时，会卸载再挂载并再次触发「进入」。项目同步已用 `enteredPath` 避免这种情况。
- **G9 未保存判断范围过宽。** 任意项目的任意未保存标签页都会阻止我的空间同步。

### 2.3 保存与退出

- **G10 退出时没有同步。**
- **G11 Git 命令没有整体期限。** 每条命令默认超时 120 秒（[git-executor.ts:45](../../../src/main/git-backup/git-executor.ts)），一轮可能有十条以上，也没有中止信号。直接接到退出流程上会卡住退出。

### 2.4 离线、未推送、重复与异常退出

- **G12 「待上传」只看工作区改动。** 本机已提交、推送失败的内容不算待上传（[DiarySyncStatus.tsx:171](../../../src/renderer/src/features/workspace-open/DiarySyncStatus.tsx)），底栏会显示成正常。
- **G13 两个状态源。** 轮次状态（busy/error/pending）只存在 renderer 的 zustand 里，持久结果在主进程分区。退出轮次运行在主进程时，renderer 看不到；重复触发只在单个窗口内去重。
- **G14 异常退出残留没有处理。** 强制退出可能留下 `.git/index.lock`、已登记但目录已删的临时 worktree（`studio-sync-*`）。下次运行会因 lock 报错，或在 `worktree add` 时累积残留。
- 已具备：推送中断后，下一轮 `ls-remote` 会识别远端已经是本机 head，不会重复提交，也不会强推。这一点需要用测试固定下来。

### 2.5 冲突

- **G15 冲突交互和原型不一致。** 原型是逐段「用本机 / 用仓库 / 都保留」，可手动改写，并有「稍后处理」。现在只有 AI 文本框，摘要每侧截断到 1600 字（[sync-diary.ts:279](../../../src/main/git/sync-diary.ts)），只有一份拼接字符串，没有结构化数据。
- **G16 删除与编辑相撞、JSON 设置冲突没有专门处理。** 两者都退化成整文件「保留这台电脑的文件 / 已删除」的文字说明。
- **G17 收到内容后打开的标签页不刷新。** 需要核实编辑器在文件被外部快进后，是否刷新干净的标签页、并保护未保存的标签页（README 验收 4）。

### 2.6 状态与恢复

- **G18 状态缺少几类展示：** 待上传计数、上次退出未能上传、上次同步被中断、仓库已转公开、权限丢失。

### 2.7 定时任务重复执行（评估见第 5 节）

- **G19** 共享任务定义会随空间同步，本机启用状态和运行记录只存在本机。两台都启用时会各跑一次。
- **G20** 每日起草用 `create-only` 输出，只能看到本机文件。A 已经起草但还没同步到 B 时，B 会再起草同一天的文件，下一轮变成 add/add 冲突。

## 3. 技术方案

### 3.1 状态所有者与生命周期（不新增第二套状态）

- **唯一所有者：** 在主进程 `GitWorkspaceService` 内新增一个很小的 `PersonalSpaceSyncCoordinator`（同进程，不新建服务进程）。它负责：
  - 正在进行的那一轮（单个 Promise，后到的触发直接复用它）；
  - 待上传判定；
  - 轮次标记、退出尝试和启动恢复。
- **持久化：** 继续使用 WorkspaceState 的 `personal-diary-sync` 分区，在原快照上增加可选字段：
  - `round?: { id, trigger, startedAt, phase }`：开始时写，结束时清；
  - `lastExit?: { at, outcome, reasonCode }`；
  - `binding?: { repository: { host, owner, name, id? }, branch, linkId?, confirmedAt }`。
- **renderer 只做投影：** `useSync` 改为订阅主进程的状态事件，复用现有可信 IPC 事件通道，不新增 IPC 契约族。renderer 只保留触发检测，因为前台状态和标签页的未保存状态都在 renderer。
- **触发统一走一个入口：** `transfer({action:'diary-sync', trigger})`。trigger 为 `workspace-enter | foreground | hourly | manual | exit | setup`，需要在 `gitSyncTriggerSchema` 里新增 `exit`。

### 3.2 接回流程（G1–G6）

只在用户点「接回我的空间」时进入。分两步执行，都在主进程完成：

1. **`inspectSpaceAttach(link)`，只读。** 依次检查：
   - 账号关联：`SpaceLinkProvider.get()`，第一阶段只接 Mock（见 3.8）；
   - 本机绑定：已有 `remoteUrl` 且仓库不同时，直接返回 `bound-elsewhere` 并停止；
   - 私有与写权限：`assertPrivateRepository`，用 B 自己保存的 GitHub 账号；
   - 分支存在：`ls-remote`；
   - 远端不含 Studio 私有状态：沿用 `findForbiddenCclinkStudioPaths`；
   - 本机目录分类：`absent / fresh`（只有 Studio 生成的默认设置、没有日记文件）、`has-local`（有日记、计划或任务）、`foreign`（其他类型项目或其他 Git 仓库）。

   对 `has-local`，先把远端 fetch 到 `refs/cclink/attach/preview`，再和本机工作区做只读比较。差异分三类：只在本机、只在远端、同路径内容不同。全部在内存中完成，不写主目录。

2. **`attachSpace({inspected token})`，执行。**
   - 重新核对 inspect 返回的 head/target，任何一项变化就要求重新预览。
   - **备份：** 把本机现状提交到 `refs/cclink/attach-backup/<时间>`。只在本地仓库、不推送，提交内容只含同步范围内的文件。这一步就是原件保护，不需要另外复制文件。
   - `fresh`：直接把主目录快进或检出到 target。本机生成的默认 `workspace-settings.json` 由远端版本取代，旧版本留在备份 ref 中。这样可以避免 G5。
   - `has-local`：走 `syncScoped` 的无关历史合并。同路径冲突进入 3.5 的冲突页。
   - **全部成功并读回核验后**，才写入 `binding` 和 `remoteUrl`（修复 G3）。
   - 接回成功并读回之后，才调用 `ensureBuiltInDiaryTasks`；冲突暂停时不调用（修复 G6）。

- **「暂时只在本机写」：** 什么都不写；入口保留，可以下次再接回。
- `foreign`、`bound-elsewhere`、无权限、已转公开都停在核验页，本机文件不动。

### 3.3 轮次与触发（G7–G9、G13）

- 主进程协调器使用 `inflight: Promise | null`。轮次进行中再收到触发时，直接返回同一个 Promise，不再报「已有 Git 操作」。手动触发会等当前轮结束；若这期间又有新的改动，再追加一轮。这样即使进入、整点、手动和退出同时发生，也只推送一次。
- renderer 触发补上 trigger，并参照项目同步的 `enteredPath` 写法，只在真正进入时标记 `workspace-enter`，修复 G8。
- **未保存判断收窄（G9）：** 只看位于我的空间同步范围内的未保存标签页。其他项目的未保存内容不阻止同步。
- 整点逻辑保持不变：只在前台执行，后台和休眠跳过，回到前台补一次。

### 3.4 保存只写本机，退出时限时尝试一次（G10–G11）

- 保存路径不变：Markdown 自动保存和手动保存都只写磁盘，提交与推送只发生在轮次里。
- **退出时机：** 在 `shutdownMainProcessServices` 的 `RendererWorkspaceStateFlush` 步骤之后、`gitWorkspaceService` 被置空之前（[core-services.ts:1787](../../../src/main/runtime/core-services.ts)），新增 `runShutdownStep('PersonalSpaceExitSync')`。此时 renderer 的草稿和自动保存都已经写盘（macOS 上 before-quit 已经完成这一步）。
- **执行条件**（全部满足才执行）：
  - 空间已确认，并且有 `binding/remoteUrl`；
  - 没有未解决的冲突，也没有认证暂停；
  - 有待上传内容（见 3.6）；
  - 关闭时 renderer 没有报告同步范围内的未保存标签页。需要在 flush ack 里增加一个布尔字段 `personalSpaceDirty`，属于 `shared/ipc/workspace-state` 的有界扩展。
- **期限：** 整轮 15 秒，可调。`GitExecutor.run` 增加可选的 `AbortSignal`，到期后结束子进程。中止发生在任何阶段都安全：
  - 中止在本机提交之前：什么都没发生；
  - 中止在提交之后、推送之前：下次轮次会推送；
  - 中止在推送中：下次 `ls-remote` 会识别；
  - 中止在临时 worktree 合并中：主目录不动。
- **不做的事：** 退出路径不触发登录、不调用 AI、不弹出交互；遇到冲突只记录 `paused`。结果写入 `lastExit` 和同步记录，下次启动时底栏显示「上次退出时未能上传 · 原因」。
- **更新安装：** 更新安装的退出（[update-install-lifecycle.ts](../../../src/main/update/update-install-lifecycle.ts)）明确不走此步骤，避免把安装时间拉长。待确认，见第 7 节。
- 强制退出（kill、断电）不保证发出，靠 3.6 的启动恢复。

### 3.5 冲突：三方合并与原文保护（G15–G17）

- **结构化冲突：** `syncScoped` 返回 `conflictHunks: [{path, index, base?, local, remote, digest}]`。digest 取 hunk 原文加 head/target，用来防止决定过期。同时保留现有的 `conflict` 字符串，兼容旧界面。单侧最多 64 KB，文件超过 128 KB 时退回整文件选择。
- **解决输入：** 新增 `hunkResolutions: [{path, index, digest, text}]`，`text` 是用户最终确认的这一段文字，可以是本机、仓库、二者拼接或手写。在 `applyDiaryFeedback` 的同一位置按 offset 替换，并先校验 digest。原有的 AI 入口保留为可选的「让 AI 起草」，只用于填充文本框，不直接提交。
- **过期：** 沿用 `decided`。用户确认前若两端任一变化，返回新的冲突；renderer 按 `path + index + 原文` 匹配并保留合并草稿，标注「内容已更新，请重新核对」。
- **稍后处理：** 只关闭冲突页。分区里的 `conflict` 继续让自动触发跳过，底栏保持「同步已暂停」。本机可以继续写，新改动会在下次确认时一起提交，并重新比较。
- **删除与编辑相撞：** 默认保留编辑方，并提示对方删除了该文件；用户可以选择删除。
- **`workspace-settings.json` 冲突：** 按字段展示，复用 `describeRecordConflict` 的形式。
- **打开的标签页（G17）：** 快进之后广播 `received` 路径。干净标签页重新读取；有未保存内容的标签页标记「磁盘已更新」，不覆盖。需要先核实编辑器现有的外部变更处理，缺什么补什么。

### 3.6 待上传、离线恢复与异常退出（G12、G14）

- **待上传 =** 同步范围内的工作区改动 ∪ `git rev-list <上次核验的 target>..HEAD` 非空。由主进程计算，renderer 不再自己推断。
- **离线：** 不轮询，也不因为网络恢复就上传，等下次进入、前台、整点、手动或退出。失败时保持「待上传 N 项 · 上次成功 hh:mm」。
- **启动恢复**（首次挂载或第一轮之前）：
  1. `round` 标记存在，说明上次轮次被中断：
     - 执行 `git worktree prune`；
     - 清理本进程前缀下的残留临时目录；
     - `.git/index.lock` 的处理：只有协调器确认本进程没有在执行 Git，且 lock 的 mtime 早于本次启动，才移除；否则提示用户。
  2. 之后照常进入一轮。`ls-remote` 读回决定是否需要推送，不重复提交，也不强推。
  3. 底栏显示「上次同步被中断，已核对」，并写入同步记录。

### 3.7 状态展示与错误恢复（G18）

| 状态             | 底栏文字                           | 点击后                                                                 |
| ---------------- | ---------------------------------- | ---------------------------------------------------------------------- |
| 未关联           | 未设置同步                         | 设置或接回                                                             |
| 已同步           | 已同步 · hh:mm（本机最后一次核验） | 同步页和同步记录                                                       |
| 待上传           | 待上传 N 项                        | 立即同步                                                               |
| 同步中           | 同步中…                            | —                                                                      |
| 冲突             | ⚠ 两台改了同一段                   | 冲突页                                                                 |
| 认证失败、无权限 | ⚠ 需要重新授权 GitHub              | 设置页；账号保存后自动恢复（已有 `resumeDiarySyncAfterAccountChange`） |
| 已转公开         | ⚠ 仓库已公开，已暂停               | 说明；改回私有后手动继续                                               |
| 上次退出未上传   | 待上传 N 项 · 上次退出未能上传     | 立即同步                                                               |

同步记录展示触发、结果、收发数和原因码，不包含正文、路径或凭据，沿用 `sanitizeGitSyncMessage`。

### 3.8 账号关联只接 Mock

- 新增接口 `SpaceLinkProvider { get(): Promise<SpaceLink|null>; publish(link); clear() }`。`SpaceLink = { linkId, accountEpoch, repository: {host:'github.com', owner, name, id?}, branch, sourceAlias }`，不包含凭据、URL 密钥或绝对路径。
- 第一阶段只实现 `MockSpaceLinkProvider`，读写 `userData` 下的测试文件，或由测试注入。开发模式下通过环境变量开启，正式构建不暴露。真实业务云实现按 protocol.md 的跨仓流程另行登记，本任务不访问。
- 无关联、读取失败或账号退出时，接回入口隐藏或显示重试。**不能把读取失败当成没有关联**。已有的手动 Git 绑定完全不受影响。

## 4. 文件级修改计划

| 文件                                                                                        | 改动                                                                                                                                                             | 对应          |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `src/main/git/sync-diary.ts`                                                                | 结构化 `conflictHunks`；`hunkResolutions` 校验；轮次阶段回调（供 `round.phase` 使用）；`fresh` 接回的快进分支                                                    | G5 G15        |
| `src/main/git/diary-conflict.ts`                                                            | 按 digest 校验和应用逐段文本；处理删除与编辑相撞                                                                                                                 | G15 G16       |
| `src/main/git/git-transfer.ts`                                                              | `onDiaryAddress` 改为成功读回后才落盘；传入 AbortSignal                                                                                                          | G3 G11        |
| `src/main/git-backup/git-executor.ts`                                                       | `run(..., {signal})` 支持中止并结束子进程                                                                                                                        | G11           |
| `src/main/git/git-workspace-service.ts`                                                     | 新增 `PersonalSpaceSyncCoordinator`（复用轮次、待上传计算、启动恢复、退出尝试）；我的空间接入 `assertPrivateRepository`；新增 `inspectSpaceAttach / attachSpace` | G1–G4 G12–G14 |
| `src/main/git/personal-space-attach.ts`（新）                                               | 本机目录分类、预览比较、备份 ref                                                                                                                                 | G1 G4         |
| `src/main/git/space-link-provider.ts`（新）                                                 | 接口加 Mock 实现                                                                                                                                                 | 3.8           |
| `src/main/runtime/core-services.ts`                                                         | 新增 `PersonalSpaceExitSync` 关闭步骤；注入 SpaceLinkProvider                                                                                                    | G10           |
| `src/main/workspace/renderer-workspace-state-flush.ts`、`src/shared/ipc/workspace-state.ts` | flush ack 增加 `personalSpaceDirty`                                                                                                                              | G10           |
| `src/main/git/git-ipc.ts`、`src/shared/git/*.ts`、`src/preload/index.ts`                    | `exit` trigger；`conflictHunks / hunkResolutions`；接回两个调用；状态事件。都扩展在现有 git 契约内                                                               | —             |
| `src/renderer/src/features/workspace-open/DiarySyncStatus.tsx`                              | `useSync` 改为订阅主进程状态；补 trigger 与 `enteredPath`；收窄未保存判断；新状态文案                                                                            | G7–G9 G12 G18 |
| `src/renderer/src/features/workspace-open/DiaryConflictPage.tsx`（新）                      | 原型「两台 Mac 改了同一段」：逐段用本机、用仓库、都保留、手动改写、稍后处理                                                                                      | G15           |
| `src/renderer/src/features/workspace-open/SpaceAttachPage.tsx`（新）                        | 原型「接回我的空间」的核验、预览和确认                                                                                                                           | G1            |
| `src/renderer/src/features/workspace-open/DiarySetupWizard.tsx`                             | 接回成功后才建内置任务；新设备默认不启用每日起草                                                                                                                 | G6 G19        |
| `src/renderer/src/bootstrap/use-workspace-state-flush.ts`                                   | ack 时计算同步范围内是否有未保存内容                                                                                                                             | G10           |
| `src/main/scheduled-task/scheduled-task-service.ts`                                         | 我的空间里 `create-only` 任务执行前先尝试一轮同步，结果只作为跳过依据                                                                                            | G20           |
| `src/main/git/personal-space-sync.test.ts`（新）                                            | 见第 6 节                                                                                                                                                        | —             |
| `scripts/personal-space-sync-smoke.mjs`（新）                                               | 真实 Electron 加本地 bare 仓库的 smoke                                                                                                                           | —             |

不改动：业务云、cclink-remote 认证、IM、远程 Agent、项目同步范围、公司空间同步。

## 5. 定时任务多设备重复执行评估

**现状**

- 共享定义（`.cclink-studio/shared/scheduled-tasks/<uuid>.json`）随空间同步。
- 启用状态（activation）和运行记录都在本机。occurrence key 是 `workspaceId + taskId + 时间`（[scheduled-task-service.ts:2402](../../../src/main/scheduled-task/scheduled-task-service.ts)），workspaceId 每台机器不同。
- 新同步来的共享定义需要在本机点「在此设备启用」，不会自动执行，这个保护是对的。

**风险**

| 场景                                 | 后果                                                                                                    | 严重度             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------- | ------------------ |
| 两台都启用「每日起草」               | 两台各自在 01:00（或醒来后当天补跑）起草同名文件。`create-only` 只检查本机文件，下一轮产生 add/add 冲突 | 高（日常必现）     |
| 两台都启用周、月、年计划             | 同上，并且计划文件冲突更难读                                                                            | 中                 |
| 接回因冲突暂停后又建了内置任务（G6） | 出现两份「每日起草」定义，各自启用时重复执行                                                            | 中                 |
| 任一 Agent 类共享任务两台都启用      | 重复调用 AI、重复写文件，可能还会重复发送等外部副作用                                                   | 中，取决于任务内容 |
| 同一台 Mac 的 B 下载副本             | 新 workspaceId，运行记录不继承；但不会自动启用                                                          | 低                 |

**第一阶段建议**（不做跨设备去重承诺，和 README 一致）

1. 修复 G6：接回读回成功后才建内置任务。
2. 新设备接回时，内置任务默认「不在此设备启用」。接回页明示「每日起草建议只在一台 Mac 启用」，用户可以改。
3. 我的空间里的 `create-only` 任务执行前，若空间已关联且在线，先复用协调器跑一轮同步（复用同一轮，有期限）。如果目标文件已经从另一台到达，就按现有语义「已存在 → 跳过」。离线时照常执行，冲突交给冲突页。这能消除绝大多数重复，但两台同时离线时仍会重复，需要说明。
4. 不新增跨设备「执行者」字段或锁，否则要改共享定义 schema，并依赖实时状态。留到后续评审。

## 6. 验收方案

### 6.1 本地自动化（只用临时目录、本地 bare 仓库和合成数据）

参照 `project-sync.test.ts` 的 `twoComputers` 夹具，新增 `personal-space-sync.test.ts`。私有核验和账号关联都注入 Mock，不联网。

1. A 首次同步，B 在 `fresh` 状态接回：快进到 A 的内容；B 的默认设置进入备份 ref；没有冲突；没有新建任务定义。
2. B 在 `has-local` 状态接回：预览列出三类差异；确认前主目录和远端都不变；确认后两端收敛，备份 ref 里有 B 的原件。
3. `bound-elsewhere`、不是私有仓库、没有写权限、远端含私有状态：都在核验阶段停止，主目录和 `remoteUrl` 不变（G3）。
4. 保存后不产生提交；只有轮次运行时才提交和推送。推送失败后，待上传计数包含未推送提交。
5. 并发触发 3 次只产生一次推送（检查远端提交数和同步记录）。
6. 推送后、读回前中止（模拟）：下一轮不重复提交，远端历史线性。
7. 残留 `index.lock`（mtime 早于启动）加残留 worktree：启动恢复后同步成功；lock 较新时不删除，并给出提示。
8. 不同段并发修改自动合并；同段冲突返回 `conflictHunks`；分别用本机、用仓库、都保留、手写文本解决后，两端收敛。
9. 用户确认前远端又被修改：旧决定被拒绝，返回新冲突，原文都在。
10. 删除与编辑相撞默认保留编辑方；`workspace-settings.json` 按字段冲突展示。
11. 退出尝试：15 秒期限，用挂起的本地 git 服务模拟卡住，退出有界；冲突或认证暂停时跳过；有未保存内容时跳过。
12. 每日起草：B 执行前同步，收到 A 的文件后跳过；离线时照常执行，并在冲突页可以解决。
13. 同步记录区分 trigger；诊断文本中没有正文、路径、URL 凭据。

### 6.2 真实 Electron smoke（本机、合成数据）

`scripts/personal-space-sync-smoke.mjs`：用两个隔离的 `userData` 和 HOME 启动两个 Studio 实例，指向同一个本地 bare 仓库（`validateUrl` 允许用户目录内的本地路径），账号关联用 Mock。按「写入 → 退出 → 另一台进入」跑完整一轮，检查底栏文案和磁盘内容。

### 6.3 真人验收（需要两台 Mac 和专用测试私有仓库，按 README「第一阶段 · 两台 Mac 上的真实日记」1–5 执行）

以下真人步骤完成后，才能宣称「我的空间多 Mac 同步」可用：

1. MacBook Pro 打开「接回我的空间」，核验后接回；Mac mini 的日记、计划和附件出现。
2. MacBook 保存一段，Mac mini 进入后看不到；MacBook 点「立即同步」或等到前台整点，Mac mini 再次进入后看到。
3. MacBook 断网保存后退出，重开后底栏显示「待上传 · 上次退出未能上传」；联网后手动同步成功。
4. 两台改同一段，冲突页逐段选择后两端一致；确认前另一台又改了一次，旧决定不会覆盖新内容。
5. 检查仓库提交范围和诊断日志：没有越界文件、凭据或绝对路径。

## 7. 开发前需要你确认的决策

1. **原型是否确认？** 按 AGENTS.md，确认前只改设计稿。冲突页以 `diary-conflict.png` 为准（逐段选择、手动改写、稍后处理），AI 只保留为「帮我起草」。
2. **退出时同步范围内有未保存内容：** 建议跳过这次退出同步，保留草稿和待上传状态。另一种做法是只上传已保存的部分，但重启恢复草稿时可能和刚收到的内容冲突。
3. **退出期限：** 建议 15 秒；更新安装时不做退出同步。
4. **定时任务：** 采用第 5 节的 1–3 条，新设备默认不启用每日起草，执行前先同步。
5. **账号关联：** 第一阶段只做 Mock 接口和开发开关；真实业务云接入另行跨仓登记。

## 8. 进度分列

- **用户功能进度：** 本轮为 0，只有评估和计划。确认后按以下顺序交付可验收的能力：① 待上传准确、退出时尝试上传、中断恢复 → ② 冲突页 → ③ 接回（Mock 关联）→ ④ 定时任务防重复。
- **工程准备度：** 已核清引擎、生命周期和测试夹具，可以直接复用；需要补 AbortSignal、主进程协调器和双机测试。
