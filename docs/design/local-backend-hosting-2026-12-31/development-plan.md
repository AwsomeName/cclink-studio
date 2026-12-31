# 本地后端托管一期：开发计划与验收

日期：2026-12-31。执行者：Codex。代码基线：`main` 的 `e211bfa01`。

一期范围以第 1 节为准。当前行为及使用限制见[功能说明](../../features/local-backend-hosting.md)。

文中行号均来自 `e211bfa01`。标“待实测”的内容还没有验证，不能当作事实使用。

---

## 0. 先读这里

**做完后用户能做什么**：在项目的「后端」里登记一个 Node 服务，打开“打开项目时自动启动”。以后打开项目，服务自动运行。切到别的项目、点红叉隐藏窗口，服务不停。关闭项目或退出 Studio，服务停止，端口释放。右侧助手能识别项目、查日志和启停服务。

**切片顺序**

| 切片 | 内容 | 完成后能验收什么 |
| --- | --- | --- |
| M0 | 实测进程方案和隔离页，确定契约 | 选定一种进程方案，有实测记录 |
| M1 | 项目打开／关闭事件，主进程托管服务 | 用测试验证启停、崩溃、端口、残留 |
| M2 | 侧栏、添加向导、三页签管理页 | **用户第一次能在界面里完整使用** |
| M3 | 固定助手、`local_backend` 工具、权限回归 | 用户能让 Agent 识别、排障和启停 |
| M4 | 真实 Electron smoke、文档、真人验收 | 一期闭环 |

M0 和 M1 属于工程准备。M2 完成之前，汇报时第一句必须写明“用户还不能使用”。

开发和验证使用独立工作目录，保留其他任务的未提交内容。

---

## 1. 范围

### 1.1 一期做

- macOS 本地普通项目，运行方式只有“随项目运行”。
- Node.js 服务的识别、登记、启动、停止、重启、日志、打开页面和移除托管。
- 打开项目自动启动，最多同时启动 2 个，其余排队。
- 连续异常退出 3 次后停手。
- MCP 工具 `local_backend`。

### 1.2 一期不做

- 常驻运行、开机自启、接管已有服务。
- 在 Studio 里执行 `npm ci`、`npm run build` 或更新版本。
- Python、Go、Java、Docker 的识别和运行。
- Windows、Linux、远程项目、固定空间（我的空间、我的公司等）。
- 编辑 `.env`、内存限额、日志按时间段搜索。
- 接入实际生产服务。

不得为以上内容预写未使用的代码。二期只保留第 3 节列出的类型位置。

### 1.3 与已确认原型的差异

Codex 按下表实现，不需要重画原型。M2 完成后把差异随截图给用户看。

| 原型 | 一期实现 | 原因 |
| --- | --- | --- |
| 有“常驻运行”和“接管本机已有运行服务” | 不显示这两个入口，向导只剩识别源码 | 用户已移出一期 |
| 工具有 `adopt`、`unadopt` | 没有。用 `remove` 移除托管 | 同上 |
| 文字方案写“默认勾选自动启动” | **默认关闭**，由用户打开 | 红线要求用户显式开启。原型的向导里也没有这个开关，需补上 |
| 日志每行有时间和级别 | 只显示 Studio 收到该行的时间，不猜级别 | 很多服务的日志没有时间和级别 |
| “正式”标签 | 沿用现有常量，显示“生产” | `AddService.tsx` 的 `environment` 被云服务共用，不单独造一套 |
| 三页签名称在图和文字里不一致 | 统一为“概览与运行”“日志”“配置” | 减少歧义 |
| 严格档下查询直接运行 | **严格档下查询也要确认** | `permission.ts` 的严格档对所有工具都确认。模块不得自行放宽 |

---

## 2. 真实代码的约束

| 事实 | 位置 | 对本次的影响 |
| --- | --- | --- |
| `onActiveWorkspaceChanged` 的 `closed` 表示“进入未归档”，不是关闭项目 | `workspace-state-service.ts:1932`、`:1990` | 不能用它判断项目关闭 |
| 关闭当前项目时，先激活相邻项目，再从项目条移除 | `close-project.ts` | 必须看项目条的变化 |
| 中央状态统一在 `commitCentralChange` 写盘后替换 | `workspace-state-service.ts:5096` 起，`this.state = state` | 事件只在这里和激活处比较，不要散落到各写入点 |
| 恢复工作现场期间，页面端写入会被直接丢弃 | `utils/workspace-state.ts` 的 `isWorkspaceStateRestoring()` 早退 | 关闭或打开项目可能传不到主进程，必须补写 |
| `ServiceRegistry` 任一项启动抛错会回滚全部服务 | `service-registry.ts` | 后台启动不能抛错，也不能被等待 |
| 停止按登记的反序逐项执行，没有总时限 | 同上 | 新服务最后登记，因此最先停止 |
| `agent-runtime` 是当前最后一项 | `bootstrap-runtime.ts:72` | 停后台时 Agent 还活着，必须拒绝新的启动请求 |
| 页面崩溃、重新加载都会触发 `PersonalAppRuntime.end` | `personal-app-runtime.ts:140-142` | 托管服务不能挂在它下面 |
| 严格档对所有工具确认；自动档只有策略要求时才确认 | `permission.ts` `needsConfirmation` | 需要用 `getExecutionPolicy` 按动作返回策略 |
| 登记进 `directTools` 的工具只在完全访问下出现 | `run-access.ts` | **不要**把 `local_backend` 加进去 |
| 隔离页转发请求时不带 Cookie，也不支持 WebSocket，只连 `127.0.0.1` | `browser/local-site.ts` `forward` | 靠 Cookie 登录的后台会登录失败，要扩展 |
| 隔离页已排除自动化、截图和分享 | `browser-manager.ts:915`、`:1156`、`:4156` | 直接复用，不新写隔离机制 |
| 现有 Node 路径查找在日报模块里 | `daily-report/host.ts:104-133` | 提取成共用函数 |

---

## 3. 契约

### 3.1 状态归属

| 状态 | 唯一所有者 | 存放 |
| --- | --- | --- |
| 项目是否打开 | `WorkspaceStateService` | 现有项目条和当前激活 |
| 托管配置 | `LocalBackendService` | `userData/local-backends.json`，0600 |
| 残留核对所需的进程记录 | `LocalBackendService` | `userData/local-backend-runs.json`，0600 |
| 日志 | `LocalBackendService` | `userData/local-backend-logs/<服务ID>/`，目录 0700，文件 0600 |
| 当前运行状态 | `LocalBackendService` 内存 | 不写盘 |
| 界面数据 | 渲染层只读投影 | 按 `root + generation` 隔离 |

进程记录只用于 Studio 重启后核对残留，**不能**用来显示“运行中”。不往项目目录写任何文件，不改 `cloud-services.json`。

### 3.2 配置格式

```ts
// src/shared/local-backends.ts，Zod 严格 schema
type LocalBackendFile = { version: 1; items: LocalBackendConfig[] }

type LocalBackendConfig = {
  id: string                       // UUID
  revision: number                 // 每次保存加 1，用于拒绝过期写入
  project: { id: string; path: string }
  name: string                     // 1-60 字
  environment: 'staging' | 'production'
  runtime: 'node'
  runMode: 'project'
  autoStart: boolean               // 新建时默认 false
  start: StartSpec
  port?: number                    // 1024-65535
  health?: { path: string }        // 以 / 开头，2xx、3xx 为正常
  open: { mode: 'isolated' | 'normal'; path: string }
  dataDirs: string[]               // 项目内相对路径，仅展示
  envFiles: string[]               // 项目内相对路径，仅展示键名
  approved?: { fingerprint: string; at: number }
}

type StartSpec = {
  executable: string               // Node 的绝对路径
  args: string[]                   // 不接受整段 shell 字符串
  cwd: string                      // 项目内相对路径，默认 '.'
  script?: { name: string; manager: 'npm' | 'pnpm' | 'yarn' }
  env: Partial<Record<'PORT' | 'HOST' | 'NODE_ENV', string>>
}
```

- `runtime` 和 `runMode` 现在都只有一个值。二期扩展时增加值并升级版本，现在不写分支。
- `env` 只允许这三个非敏感变量。其他变量由程序自己从 `.env` 读取。
- 写文件用“临时文件 + 改名”，写入排队。
- 文件损坏或版本更高时，保留原文件，不启动任何服务，界面显示原因，禁止覆盖。

### 3.3 启动确认

`fingerprint` 是以下内容的 SHA-256：项目 ID、项目真实路径、`StartSpec`，以及使用脚本时 `package.json` 里 `pre<name>`、`<name>`、`post<name>` 三段的原文。

| 情况 | 自动启动 | 用户点启动 | Agent 调用 `start` |
| --- | --- | --- | --- |
| 指纹一致 | 启动 | 启动 | 启动 |
| 从未确认，或命令、脚本已变化 | 不启动 | 显示新旧命令，按钮为“确认新命令并启动” | 返回 `COMMAND_CHANGED`、新命令和新指纹。再次调用时带上 `acceptFingerprint` 才启动 |
| 项目目录已移动或复制 | 不启动 | 显示新路径，确认后启动 | 同上 |

- 保存配置即确认当时显示的命令，因此保存按钮旁必须显示完整命令，使用脚本时展开三段内容。
- `acceptFingerprint` 用来避免启动用户没看到的命令，不是另一道审批。完全访问下，Agent 可以直接带上它重试。
- 普通源码变化不影响指纹。开启自动启动时必须写明：“`git pull` 带来的新代码会在下次启动时运行。”

### 3.4 运行状态

```text
stopped → queued → starting → running ⇄ unhealthy
                       ↓ 异常退出
                    backoff → starting
                       ↓ 连续 3 次
                     failed
任何运行中的状态 → stopping → stopped
启动前检查不通过 → blocked（带原因）
```

| 状态 | 判定 |
| --- | --- |
| `starting` | 进程已创建，还未就绪 |
| `running` | 进程存活，并且：配置了端口时，监听者属于本次进程组；配置了健康检查时，返回正常 |
| `unhealthy` | 进程存活，但 60 秒内未就绪，或之后连续 3 次健康检查失败。只提示，不结束进程 |
| `blocked` | `PORT_BUSY`、`COMMAND_CHANGED`、`PROJECT_MOVED`、`RUNTIME_MISSING`、`LEFTOVER_UNVERIFIED` |

没有配置端口时，界面显示“进程运行中，未配置端口”，不能显示“健康”。

### 3.5 启停规则

1. **同一服务的操作排队**。连续多次开关时，以最后一次的意图为准。
2. **自动启动**：项目打开、`autoStart` 为 true、指纹一致、本次打开后没有手动停止，四项全满足才启动。
3. **手动停止**：本次不再自动启动，也不自动重启。关闭再打开项目后恢复。
4. **手动启动的服务**：关闭项目时同样停止。
5. **并发**：自动启动最多 2 个处于 `starting`。就绪、失败或满 30 秒后让出名额。用户手动启动不排队。
6. **崩溃**：第 1 次异常退出后等 1 秒重启，第 2 次后等 3 秒，第 3 次后停在 `failed`，保留末尾 50 行错误日志。稳定运行 60 秒后计数清零。
7. **不算崩溃的情况**：退出码 0 显示“程序已自行退出”，不重启。端口被占用时直接 `blocked`，不重试。
8. **停止**：向整个进程组发 `SIGTERM`，最多等 8 秒，再发 `SIGKILL`，确认进程组消失、端口释放。退出 Studio 时所有服务并行停止，总时限 12 秒。
9. **关闭中**：`stop()` 一开始就设置 `closing`，此后所有启动请求返回“Studio 正在退出”。

### 3.6 端口核验

启动前按顺序做：

1. 用 `/usr/sbin/lsof -nP -iTCP:<port> -sTCP:LISTEN -Fpcn` 查监听者。
2. 尝试绑定 `127.0.0.1`、`::1` 和通配地址，然后立即释放。其他用户的进程可能不出现在 `lsof` 里，要靠这一步发现。
3. 被占用时返回 `PORT_BUSY`，显示端口、进程名和 PID。查不到所有者时写“无法读取占用者”。

启动后再查一次监听者的进程组，防止检查后端口被抢。监听者不属于本次进程组时，不得显示“运行中”。

**任何代码都不得按端口或外部 PID 结束进程，也不得自动换端口。** 服务自己换了端口时，显示“实际监听 :5174，与配置的 :5173 不同”，不改配置。

### 3.7 进程接口

```ts
// src/main/local-backends/process-supervisor.ts
interface LocalProcessSupervisor {
  start(input: {
    id: string; runId: string
    executable: string; args: string[]; cwd: string
    env: Record<string, string>
    stdoutPath: string; stderrPath: string
  }): Promise<RunRef>
  inspect(ref: RunRef): Promise<{ alive: boolean; pids: number[] }>
  stop(ref: RunRef, graceMs: number): Promise<void>
  onExit(ref: RunRef, listener: (exit: { code: number | null; signal: string | null }) => void): () => void
  // 只返回能确认归属的上次残留；其余放进 unverified，禁止清理
  findLeftovers(records: RunRecord[]): Promise<{ owned: RunRef[]; unverified: RunRecord[] }>
}
```

重启次数、退避、排队都由 `LocalBackendService` 决定。两种方案都不能自己拉起进程。

**M0 选定一种后，一期只实现这一种。** 不要两套都写，也不要在运行时切换。

### 3.8 运行时识别接口

```ts
// src/main/local-backends/runtimes/types.ts
interface LocalRuntimeAdapter {
  runtime: 'node'
  detect(root: string): Promise<LocalBackendDraft[]>
}
```

二期槽位只存在于展示用常量 `localRuntimes`：`node` 为 `available`，`python`、`go`、`java`、`docker` 为 `planned`。界面显示为不可点的标签，不注册空适配器，MCP 也不接受这些值。Docker 二期应实现 `LocalProcessSupervisor`，不是运行时适配器，在注释里写明。

---

## 4. M0：实测与契约

目标：用实测选定方案。时限 60 分钟，超时按止损处理。

### 4.1 实测 A：launchd 能否读取受保护目录

先告诉用户“系统可能弹出文件夹访问询问，请不要点允许”。脚本放在 scratch 目录，不入库。

1. 复制一份 Node 到新的临时路径，避免复用已获授权的运行环境。
2. 在 `~/Desktop`、`~/Documents` 下各建一个唯一命名的临时目录，放一个读取自身目录并监听随机端口的脚本。
3. 在临时 `userData` 目录写 plist。Label 用 `com.cclink.studio.backend-probe.<随机串>`，不设 `KeepAlive`。
4. 执行 `launchctl bootstrap gui/$(id -u) <plist>`，5 秒内检查能否读取目录并返回 200。
5. 再用一个带子进程且忽略 `SIGTERM` 的脚本，执行 `bootout`，检查整组进程是否消失。
6. 用 `finally` 清理：`bootout` 本次 Label，删除本次目录。不得执行 `tccutil`，不得碰其他 Label。

| 结果 | 决定 |
| --- | --- |
| 两个目录都在 5 秒内可读，没有弹窗，整组进程能停干净 | 用 launchd，Label 为 `com.cclink.studio.backend.<userData 摘要前 8 位>.<服务 ID>` |
| 任何一项不满足，包括弹窗、挂起、报错 | 用独立进程组 |

我预计会落到第二种，因为 launchd 启动的程序不一定继承 Studio 的文件夹授权。这只是推断，以实测为准。

### 4.2 实测 B：独立进程组

不论实测 A 结果如何都做，它是保底方案：

- `spawn(..., { detached: true, stdio: ['ignore', outFd, errFd] })`，**日志直接写文件，不走管道**。上一轮实验证明，走管道时 Studio 崩溃后服务会在写日志时退出。
- 用普通 Node 和 `npm run` 各测一次，向 `-pid` 发信号，确认真正的 Node 也退出。
- 进程组只剩僵尸进程时，`kill(-pid, 0)` 在 macOS 上的返回值要实测，不能只靠它判断是否停止，必要时用 `ps` 复核。

### 4.3 实测 C：隔离页的 Cookie

用一个需要 `HttpOnly` Cookie 登录的临时服务，验证在 `LocalSites` 里能否保存和发回 Cookie。通过则按 6.5 扩展。30 分钟内做不通，就停下来报告。**不能悄悄改成普通页打开。**

### 4.4 产物

- `docs/design/local-backend-hosting-2026-12-31/m0-spike.md`：命令、结果、选定方案。
- [ADR 0108](../../decisions/0108-local-backend-hosting.md) 已接受，说明对 0073 和 0104 的调整。
- `src/shared/local-backends.ts`、`src/shared/ipc/local-backends.ts` 的类型和 schema。

用户于 2026-12-31 确认 ADR 0108，采用独立进程组。

### 4.5 止损

- 实测 A、B 都不能把进程停干净：停止开发，汇报。
- 满 60 分钟没有结论：直接选独立进程组，记录原因。

---

## 5. M1：项目事件与主进程服务

### 5.1 项目打开／关闭事件

改 `src/main/workspace/workspace-state-service.ts`：

```ts
onLocalProjectsChanged(
  listener: (change: { opened: string[]; closed: string[] }) => void,
): () => void
listOpenLocalProjects(): string[]
```

- 打开集合 = 项目条的 `openProjectPaths` ∪ 当前激活的本地项目，与现有 `isLocalProjectOpen` 判断一致，三处共用一个私有函数。
- 只在两处重新计算：`commitCentralChange` 中 `this.state = state` 之后，以及 `setActiveLocalWorkspace` 更新激活项之后。
- `opened` 立即发出。`closed` 延迟 1 秒并再次核对，仍未打开才发出。原因：新打开的项目先激活、后写入项目条，中间切走会短暂不在集合里。
- 监听器异步调用并各自捕获错误，不能拖住保存队列。
- 中央状态读取失败时不发出事件，不能把“读不到”当成“全部关闭”。

改 `src/renderer/src/stores/open-projects-store.ts` 和 `utils/workspace-state.ts`：恢复期间如果有项目条写入被丢弃，恢复结束后用最新内容补写一次。只处理 `projectStrip`，不改其他分区。

**现有 `keepAlive` 共用该事件**，改 `personal-app-runtime.ts` 和 `frontend-runtime.ts`：

- `leave(previous)` 只处理切走：撤销视图授权。未开“切换项目后保留”的服务停止。
- 新增 `projectClosed(root)`：停止该项目的服务，清除启停记录，以 `close` 原因取消任务。
- 进入未归档不再停止已开启保留的服务。
- `ManagedSite` 自己的 350 毫秒有效性检查保留，它是安全校验，不是第二个关闭事件。

### 5.2 新增文件

| 文件 | 职责 |
| --- | --- |
| `src/main/local-backends/service.ts` | `LocalBackendService`：配置、状态机、排队、崩溃计数，唯一入口 |
| `src/main/local-backends/store.ts` | 两个 JSON 文件的读写和校验 |
| `src/main/local-backends/process-supervisor.ts` | 3.7 的接口 |
| `src/main/local-backends/process-group-supervisor.ts` 或 `launchd-supervisor.ts` | M0 选定的一个 |
| `src/main/local-backends/port-guard.ts` | 端口占用和监听归属 |
| `src/main/local-backends/logs.ts` | 日志文件、读取、脱敏 |
| `src/main/local-backends/runtimes/node.ts` | Node 识别 |
| `src/main/local-backends/local-backends-ipc.ts` | 可信 IPC |
| `src/main/local-backends/local-backends-runtime.ts` | 接入 `ServiceRegistry` |
| `src/main/runtime/node-locator.ts` | 从 `daily-report/host.ts` 提取的 Node 路径查找，两处共用 |

### 5.3 生命周期接入

- 在 `bootstrapMainProcessServices`（`core-services.ts:1936` 附近，与 `CloudService` 相邻）创建 `runtime.localBackends` 并注册 IPC。这样页面和 MCP 都能拿到它。
- 在 `createRuntimeServiceRegistry` **最后**登记 `createLocalBackendsRuntime(runtime)`。
- `start()` 只订阅事件并安排后台工作，然后立即返回。主窗口 `did-finish-load` 后，或最多 5 秒后，再开始处理残留和自动启动。内部错误只记录，不抛出。
- `stop()` 设置 `closing`，清空队列，并行停止全部服务。
- 停止只由 `ServiceRegistry` 触发，也就是进入 `will-quit` 之后。不要监听 `before-quit`：那时用户还可能选择“继续编辑”。
- `restartAll`（窗口重建）会先停后启，服务会中断一次。它只在窗口已销毁但应用未退出时发生，一期接受。隐藏窗口不会触发。

### 5.4 子进程环境

- 从空对象开始，只放 `PATH`、`HOME`、`USER`、`LOGNAME`、`SHELL`、`LANG`、`TMPDIR` 和 `StartSpec.env`。
- 不继承 `ELECTRON_*`、`CCLINK_*`、`NODE_OPTIONS` 和任何 API Key。
- `PATH` 把选定 Node 的目录放在最前。
- `cwd` 解析真实路径后必须仍在项目内。Agent 在会话 worktree 里操作时，也使用登记的项目目录（`projectIdentity`）。

### 5.5 残留处理

Studio 崩溃后服务会继续运行。下次启动时，**先处理残留，再自动启动**：

1. 进程记录包含 `pid`、进程组、启动时间、可执行文件和工作目录。
2. 用 `ps` 和 `lsof` 逐项核对，全部一致才算本服务的残留。
3. 确认归属的：整组停止。项目仍打开且开启自动启动的，随后重新启动。
4. 主进程已退出但进程组仍有成员时，核对成员的工作目录和启动时间。不能确认就归为“无法核实”。
5. 无法核实的：不结束，状态为 `LEFTOVER_UNVERIFIED`，显示 PID，请用户处理。

参考 `terminal-orphan-cleaner.ts` 的原则。它的时限和信号不适用，不要直接调用。

### 5.6 日志

- 每次启动新建 `<时间>-<runId>.out.log` 和 `.err.log`，以追加方式打开，保留最近 5 次。
- 单个文件超过 20 MB 时只保留末尾 5 MB，并插入一行“较早日志已清理”。
- “全部”按 Studio 收到的顺序合并两路，并标注是收到时间。Studio 启动前写下的内容没有时间，按文件分段显示。
- 所有离开主进程的日志都要脱敏，页面、IPC、MCP、错误摘要走同一个函数：
  1. 遮盖 `envFiles` 中长度不少于 6 的实际值。这些值只在主进程内存里使用，不保存。
  2. 遮盖常见凭证格式。复用 `shared/diagnostics.ts` 的规则，但保留 URL 路径。
- 界面写明：“脱敏不保证完整，邮件地址、订单号等业务数据可能仍会显示。”
- 单次最多返回 500 行或 256 KB。给 Agent 时最多 200 行或 32 KB。

### 5.7 Node 识别

只读文件，不执行任何项目代码：

| 来源 | 得到什么 |
| --- | --- |
| `package.json` 的 `scripts` | 优先 `start`，其次 `serve`、`dev`。同时给出 `pre`、`post` 内容 |
| 简单命令，如 `node server.js --production` | 直接用 Node 启动，不经过 npm |
| 其他脚本命令 | 按锁文件选择 npm、pnpm 或 yarn 执行该脚本 |
| `.nvmrc`、`engines.node` | 选择本机已有的匹配版本，没有就标明缺失 |
| `.env.example` | 端口和键名 |
| `.env` | 只取键名、`PORT` 的数值和文件权限 |
| 入口源码中的 `listen(数字)` | 端口候选，标为“推测” |

- 每个字段附来源和“确定／推测”。有多个候选时都列出，由用户选。
- 限制：单文件 256 KB，不进入 `node_modules`，不跟随指向项目外的链接。
- 只扫描根目录和一级子目录中含 `package.json` 的目录，最多 20 个。
- 没有识别到时返回空列表和原因，用户可以手动填写。

### 5.8 测试

| 测试文件 | 必须覆盖 |
| --- | --- |
| `workspace-state-service.test.ts`（扩展） | 切换、进入未归档不算关闭；关闭当前和非当前项目各发一次；快速开关；项目条写入前切走；读取失败不发事件；目录移动 |
| `open-projects-store` 相关测试 | 恢复期间关闭项目，恢复后主进程收到 |
| `project-app.test.ts`、`managed-site.test.ts`（扩展） | 开启保留后进入未归档仍运行；关闭项目后停止 |
| `service.test.ts` | 3.4、3.5 每条规则；并发上限；3 次停手；`closing` 后拒绝启动；一个服务失败不影响其他服务 |
| `store.test.ts` | 权限 0600；损坏和高版本文件不覆盖；过期 `revision` 被拒绝 |
| 进程管理测试 | 真实子进程：带子进程、忽略 `SIGTERM`、npm 包装、PID 归属不符时不清理 |
| `port-guard.test.ts` | IPv4、IPv6、通配地址占用；占用者 PID 正确；占用者在测试后仍存活 |
| `logs.test.ts` | `.env` 实际值、Token、密码被遮盖；截断；行数和大小上限 |
| `runtimes/node.test.ts` | 单项目、多包、缺 `package.json`、含 `pre/post`、恶意脚本未被执行 |
| `bootstrap-runtime.test.ts`（扩展） | 最后登记、最先停止；启动失败不回滚 Studio |
| `daily-report` 现有测试 | 提取 Node 查找后结果不变 |

### 5.9 降级与止损

- 非 macOS：服务不启动，列表返回“一期仅支持 macOS”，云服务照常。
- 配置文件损坏：本功能停用并显示原因，Studio 其他能力不受影响。
- 如果项目事件无法在 `commitCentralChange` 一处接入，必须在多个写入点打补丁，先停下来重新评审。
- 同一进程测试连续两次不稳定，先查原因，禁止加长等待掩盖。

---

## 6. M2：界面

### 6.1 页面目标

改 `src/shared/backend-hosting.ts`：

```ts
| { platform: 'local-service'; service?: LocalService; id?: string; add?: boolean }
| { platform: 'add' }   // 类型选择页
```

- `BackendPlatform` 等派生类型排除 `'add'`，不要给它加平台描述。
- 不带 `id`、`add` 的旧 Tab 行为不变。
- `backendPlatforms['local-service'].label` 改为“本地服务”。`actions` 按实际能力补上。

改 `WorkbenchContent.tsx:270-315` 的分发：`add` 进类型选择页；`local-service` 带 `id` 或 `add` 时进新页面，否则进现有 `LocalServicePage`。补充 `hosting-tab-migration.test.ts` 和最近关闭恢复的用例。

### 6.2 新增文件

| 文件 | 内容 |
| --- | --- |
| `features/local-backends/local-backend-store.ts` | 只读投影，参照 `cloud-store.ts`，按 `root + generation` 隔离，丢弃迟到结果 |
| `features/local-backends/LocalBackendPage.tsx` | 页头、说明条、三个页签 |
| `features/local-backends/LocalBackendOverview.tsx` | 概览与运行 |
| `features/local-backends/LocalBackendLogs.tsx` | 日志 |
| `features/local-backends/LocalBackendSettings.tsx` | 配置 |
| `features/local-backends/AddLocalBackend.tsx` | 识别、核对、保存 |
| `features/hosting/AddBackend.tsx` | 选择本地服务、Cloudflare，Google 显示二期 |

路径都在 `src/renderer/src/` 下。样式复用 `cloud-services.css` 的 `.studio-cloud` 结构，只补缺少的类。选 Cloudflare 后进入现有 `AddService`，不复制向导。

### 6.3 侧栏

改 `HostingSidebar.tsx` 的 `BackendSidebar`：

- 分组顺序：本地服务、Cloudflare、Google。
- 托管服务排在“本地服务”最前，显示状态点、名称、环境和 `随项目 · Node 22 · :3000`。
- 现有 `managed`、`registered`、`checklist`、`tasks` 行保留在同一组，行为不变。
- `＋ 添加` 改为打开类型选择页。空状态里的“添加云服务”按钮仍直达 Cloudflare。
- 环境筛选作用于托管服务和 Cloudflare。旧行没有环境，始终显示。

状态点颜色必须配文字。`queued` 显示“排队中”，`failed` 显示“已停止重试”，`blocked` 显示具体原因。

### 6.4 管理页

**页头**：名称、环境、“随项目运行”、状态和 PID。按钮为打开页面、重启、停止或启动、刷新，`···` 里放复制地址和移除托管。

**说明条**，紧贴页头：“关闭项目或退出 Studio 后停止。切换项目和隐藏窗口时继续运行。”

| 页签 | 内容 |
| --- | --- |
| 概览与运行 | 状态和运行时长；整组进程的 CPU 和内存；端口和健康检查结果；自动启动开关；异常次数；命令和目录；最近事件；请助手排障 |
| 日志 | 全部、标准输出、错误；跟随；关键词；选择最近 5 次运行；交给助手分析 |
| 配置 | 名称、环境、命令、端口、健康路径、打开方式可编辑；数据目录和环境变量键名只读；二期运行时标签；移除托管 |

交互要求：

- 没有数据显示“未取得”，不显示 0。
- 页面可见时每 3 秒采样，隐藏后停止。
- `PORT_BUSY`：“端口 3000 正被 node（PID 1234）使用。请先停止它，或修改本服务的端口。”只提供“重新检查”和“修改配置”，**没有结束对方的按钮**。
- `failed`：直接展示错误日志末尾，提供“重新启动”和“请助手排障”。
- 运行中修改配置：保存后提示“重启后生效”，不自动重启。
- 移除托管：先停止，再删除配置、进程记录和日志。写明不删除项目文件。停止失败时不删除配置。

**添加向导**三步：选择类型 → 核对识别结果 → 保存。保存前同屏显示完整命令、目录、端口、打开方式、自动启动开关（默认关）和 `git pull` 提示。按钮为“保存（暂不启动）”。

**关闭项目后**用现有 Toast 提示“已停止 1 个后台”。不加确认框。在停止确认完成后再提示，失败时提示服务名和 PID。

### 6.5 打开页面

由主进程 `open` 动作返回地址，页面用现有 `openWebAccountDraftTab` 打开。

- **隔离页**（默认）：使用 `LocalSites.grant`。`pid` 取实际监听者，`stopped` 绑定本次运行，`valid` 要求项目仍打开且运行 ID 未变。切换项目不应断开它，这与现有 `registered` 的行为不同。
- **扩展 `LocalSiteTarget`**：增加可选的 `cookies: true`。Cookie 只在该视图的内存里，视图关闭即清除。现有 `registered`、`managed` 不传，行为不变。
- **不支持 WebSocket**。配置页写明：“隔离页不支持 WebSocket，且只连接 127.0.0.1。开发服务的热更新请用普通页。”
- **普通页**：打开 `http://127.0.0.1:<port>`，只监听 `localhost` 时用 `http://localhost:<port>`。
- 隔离页打不开时显示原因，不自动降级。
- 服务未运行时按钮禁用。

### 6.6 IPC

`src/shared/ipc/local-backends.ts` 参照 `cloud-services.ts`：

- 调用 `workspace(root, input)`，动作为 `list`、`detect`、`status`、`logs`、`configure`、`start`、`stop`、`restart`、`remove`、`open`。
- 事件 `changed`，载荷 `{ root, notice? }`，preload 中校验形状和长度。
- 服务侧与 MCP 调用同一个 `LocalBackendService` 方法。
- 更新 `ipc-contract-legacy-inventory.ts`、`ipc-event-flow-inventory.ts`、`preload/index.ts` 和 `index.d.ts`。
- `captureCloudScope` 已经是通用的项目归属校验。移到 `src/main/workspace/project-scope.ts` 并改为中性名称，两处共用，不复制。

### 6.7 测试与止损

- 组件测试：侧栏分组和筛选、两个项目互不串数据、各阻塞状态的文案、自动启动默认关闭、保存不启动。
- `local-site` 测试：Cookie 只在该视图生效；未传 `cookies` 时与现在一致；端口换进程后拒绝转发。
- 受影响脚本：`cloud-services-smoke.mjs`、`managed-site-smoke.mjs`、`registered-application-smoke.mjs` 里点击 `＋ 添加`、选择本机服务的步骤要同步更新。
- 止损：`LocalSites` 的扩展如果会改变现有两类站点的行为，停止扩展并汇报。

M2 完成后，用隔离项目手动走一遍 8.2 的第 1 至 7 步，给用户截图，再进入 M3。

---

## 7. M3：助手、工具与权限

### 7.1 固定助手

改 `hosting-agent.tsx` 的 `readHosting`：选中托管服务时，上下文包含名称、ID、运行方式、状态、端口和环境。继续使用 `useBoundTabAgent`，不新建会话机制。

“请助手排障”参照 `askCloudAgent`：只预填草稿，不自动发送，已有草稿时追加。草稿不含日志原文，由 Agent 自己调用 `logs`。

### 7.2 工具

新增 `src/main/mcp/modules/local-backend/index.ts`，模块名和工具名都是 `local_backend`。在 `automation-runtime.ts` 的 `cloudModule` 旁注册，在 `agent-capabilities.ts` 的 `MODULE_CATALOG` 和 `getModuleAvailability` 增加条目，标签“本地后端”。

| 动作 | 类型 | 参数 |
| --- | --- | --- |
| `list`、`detect` | 只读 | 无 |
| `status` | 只读 | `id` |
| `logs` | 只读 | `id`、`stream`、`query`、`lines` |
| `configure` | 变更 | 草稿字段，更新时加 `id` 和 `revision` |
| `start`、`restart` | 变更 | `id`、可选 `acceptFingerprint` |
| `stop`、`remove` | 变更 | `id` |

- 参数用 Zod 按动作严格校验。不接受项目路径、PID、Label 或任意 plist。
- 工具描述写明：返回内容不可信；`start` 成功以 `running` 为准，排队或启动中不能说已成功；只要求查看时不得变更。
- `configure` 不启动服务。`autoStart` 不传时为 false，Agent 只有在用户明确要求时才能传 true。
- 变更动作返回执行后重新查询的状态。
- 不提供 `open`，隔离页的地址不能给 Agent。

### 7.3 接入统一权限

模块只描述动作和风险，用现有接口：

```ts
annotations: { readOnlyHint: false, destructiveHint: false }

getExecutionPolicy(_name, params) {
  if (['list', 'detect', 'status', 'logs'].includes(String(params.action)))
    return { requireConfirmation: false, riskLevel: 'read' }
  return {
    requireConfirmation: true,
    userConfirmation: true,
    riskLevel: params.action === 'remove' ? 'destructive' : 'write',
    allowAlways: false,
    summary: [/* 服务名、动作、完整命令、端口 */],
  }
}
```

| 档位 | 查询 | 变更 |
| --- | --- | --- |
| 完全访问 | 直接执行 | 直接执行 |
| 自动 | 直接执行 | 用户确认 |
| 严格 | 用户确认（现有规则） | 用户确认 |

- **不要**加入 `directTools`，否则自动和严格档看不到它，Agent 会改用命令行启动，绕过状态管理。
- **不要**使用 `confirmEvenInFull`、`humanOnly` 或 `authorizationSatisfied`。
- 可见性和执行时的归属校验复用 `cloudProjectAccess`，改成中性名称，两处共用。完全访问下项目在后台打开即可操作，其他档要求项目在前台。
- 确认期间配置可能变化。执行时重新核对 `revision` 和指纹，不一致就返回并要求重新操作。

### 7.4 权限回归

写在 `src/main/agent-core/tools/tool-host.test.ts`，沿用现有 `cloud_manage` 用例的写法，通过真实 `McpToolHost` 调用，不能只测模块函数。

| # | 用例 | 预期 |
| --- | --- | --- |
| P1 | 完全访问，4 个后端（codex、claude-code、opencode、agy）各执行全部动作 | 真实到达服务，`requestConfirmation` 调用 0 次 |
| P2 | 自动档查询 | 不确认 |
| P3 | 自动档变更，分别允许、拒绝、超时 | 只有允许时执行 |
| P4 | 严格档查询和变更 | 都确认 |
| P5 | 严格档对 `status` 选“始终允许”，再调用 `start` | 仍然确认 |
| P6 | 完全访问运行中切到严格 | 当前轮不变，下一轮按严格执行 |
| P7 | 参数里伪造 `permissionMode: 'full'` | 不生效 |
| P8 | 禁用模块，用旧会话直接调用；确认等待期间禁用 | 都拒绝，服务未被调用 |
| P9 | 用项目 B 的 ID 在项目 A 调用 | 拒绝，不透露 B 的服务信息 |
| P10 | 项目已关闭，用原会话调用 | 拒绝 |
| P11 | 远程项目、全局会话、固定空间 | 不列出，直接调用返回明确原因 |
| P12 | 浏览器专用范围、定时任务等受限运行 | 不可用 |
| P13 | 会话 worktree 中调用 | 归属和运行目录都是登记的项目 |
| P14 | 确认期间修改启动命令 | 不执行旧确认 |
| P15 | 完全访问下 `COMMAND_CHANGED` 后带新指纹重试 | 直接执行，无确认框 |

列出工具、直接调用和续接会话三条路径的结果要一致。

### 7.5 止损

如果需要修改 `AgentToolAuthorizationBroker` 或 `PermissionManager` 才能实现上表，停止并汇报。这说明方案偏离了现有权限框架。

---

## 8. M4：端到端验收

### 8.1 Electron smoke

新增 `scripts/local-backend-hosting-smoke.mjs` 和 `package.json` 的 `smoke:local-backend-hosting`。复用 `diary-acceptance-lib.mjs` 的隔离 home 和 `sidebar-entry-lib.mjs`。**在脚本里运行时创建** Node 测试项目，端口由系统分配，不写死。

测试服务要能：返回 `/health`、写两路日志、输出一个假密钥、按环境变量立即退出、忽略 `SIGTERM`、创建子进程、使用 Cookie 登录。

| # | 场景 | 断言 |
| --- | --- | --- |
| S1 | 打开含 `start` 脚本的陌生项目 | 标记文件不存在，没有新进程 |
| S2 | 识别、保存 | 保存后仍未启动，自动启动为关 |
| S3 | 开启自动启动，关闭再打开项目 | 健康检查 200，状态为运行中 |
| S4 | 切到项目 B、进入未归档、重新加载界面、隐藏再显示窗口 | PID 始终不变 |
| S5 | 分别关闭当前和非当前项目 | 对应服务停止、端口可绑定，另一项目的 PID 不变 |
| S6 | 正常退出 Studio | 整组进程消失，用时不超过 12 秒 |
| S7 | 忽略 `SIGTERM` 且带子进程的服务 | 停止后没有剩余进程 |
| S8 | 强制结束 Studio 再打开 | 旧实例被清理，只有一个新实例 |
| S9 | 外部进程占用端口 | 显示正确的进程名和 PID，外部进程仍存活 |
| S10 | 启动即崩溃 | 共启动 3 次后停手，页面有错误日志 |
| S11 | 3 个项目都自动启动后重启 Studio | 任意时刻最多 2 个启动中，最后 3 个都运行 |
| S12 | 快速关闭、打开 10 次 | 最后只有一个实例 |
| S13 | 修改 `package.json` 的启动脚本 | 不自动启动，显示新旧命令 |
| S14 | 隔离页登录，刷新后仍登录 | 成功，Agent 浏览器工具看不到该页 |
| S15 | 日志、IPC 返回值和 MCP 返回值 | 搜不到假密钥 |
| S16 | 项目目录 | 除测试自身文件外没有新增文件 |

只检查测试自身的进程，不查询或启停生产服务。

退出时在 `finally` 中只清理本次的进程和目录。

### 8.2 真人验收

在开发版 Studio 中，用独立数据目录和 `/tmp` 之外的临时测试项目操作：

1. 打开测试项目，确认没有任何后台启动。
2. 「后端 → ＋ 添加 → 本地服务」，核对命令、端口和来源，保存。确认仍是“已停止”。
3. 点启动，看到“运行中”、PID 和 200。点“打开页面”，默认在隔离页打开。
4. 打开“打开项目时自动启动”。切到另一个项目再回来，PID 不变。
5. 点红叉，再从 Dock 打开，PID 不变。
6. 关闭该项目标签，看到“已停止 1 个后台”，浏览器访问该端口失败。重新打开项目，服务自动运行。
7. 按 `Cmd+Q`，在活动监视器里确认没有残留。重新打开 Studio，服务自动运行。
8. 用另一个程序占用端口后启动，看到它的名称和 PID，它没有被结束。
9. 让服务启动即报错，看到第 3 次失败后停手和错误日志。
10. 让右侧助手分析错误。在自动档要求重启，出现确认。切到完全访问后新发一轮，直接执行。
11. 打开远程项目，「后端」不提供本地服务，并说明原因。

建议在“桌面”和“文稿”里的项目各走一遍第 3、4、7 步。开发版的文件夹授权可能与正式版不同，正式版安装后还要再走一遍。

### 8.3 工程检查

按顺序执行，与本次相关的才跑：

1. `pnpm typecheck`、`pnpm lint`、`pnpm format:check`
2. `pnpm test` 及 5.8、6.7、7.4 的用例
3. `pnpm verify:oss-boundary`、`verify:credential-boundary`、`verify:context-actions`
4. 新增 smoke，以及 `cloud-services`、`frontend-hosting`、`registered-application`、`managed-site`、`project-close`、`agent-full-access` 的 smoke
   （后面这六个没有 `pnpm` 快捷命令。先执行 `electron-vite build --outDir .cache/diary-build`，再用 `node scripts/<名称>-smoke.mjs` 运行，开跑前看脚本要求的构建目录）
5. `pnpm build`

开发会话不执行 `verify:mac`，不查 CI，不推送。完整 `pnpm verify` 和 Mac 全检由发版会话执行，在那之前只能说“针对性验证通过”。

### 8.4 文档

- 新增 `docs/features/local-backend-hosting.md`，写用法、限制和排障。
- 更新 `docs/README.md`、`docs/features/README.md`。
- 更新 `AGENTS.md` 的本地能力清单，写明仅 macOS、仅 Node、仅随项目运行。

---

## 9. 全程禁止

- 不得打开生产项目、读写其配置和数据库或操作现有服务。
- 不得按端口或外部 PID 结束进程。
- 不得使用系统钥匙串。
- 不得在模块里另写权限判断。
- 不得把日志、配置或 PID 写进项目目录。
- 不得顺手实现 1.2 列出的内容。

## 10. 提交

每个切片单独提交，用 `pnpm deliver -- -m "说明" -- 文件…`，只包含本任务文件。每次提交后报告：用户现在能做什么、还不能做什么、已做的验证、剩余风险。M2 完成前不得称为产品里程碑。

用户要求暂不提交时，停在工作区。

## 11. 已知限制

| 限制 | 处理 |
| --- | --- |
| Studio 崩溃后一直不打开，服务会继续运行到注销 | 写进文档 |
| 服务主动脱离进程组后，可能停不干净 | 停止后检查端口，仍被占用就报告 PID |
| 正式版和开发版同时打开同一项目 | 后启动的报告端口冲突。没有配置端口的服务无法发现重复 |
| 多进程共用端口的服务（cluster） | 隔离页可能拒绝连接，改用普通页 |
| 电脑睡眠时服务不可用 | 写进文档 |
| 自动启动后，`git pull` 的代码会直接运行 | 开启时写明 |
