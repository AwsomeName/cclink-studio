# CCLink 远程设备与主机：产品与代码实现评估报告

> 评估日期：2026-12-21  
> 评估范围：「设置 → 远程设备与主机 → CCLink 远程服务」及其关联主进程/渲染进程/共享契约，并与同页 CodexHost 远程连接对照。  
> 评估原则：只评估、不改源码；每条结论附代码证据，本仓未找到证据的明确标注「未找到」。

---

## 核心结论（先给判断）

用户感受到的“产品问题很大、异常主机无法删除”不是少了几个操作按钮，而是 **四个结构性缺陷叠加** 的结果：

1. **云端与 Studio 双向缺口，主机只有“生”没有“死”**：本仓库全部云函数调用只有 5 个，**未找到**任何删除主机、解除配对、吊销授权、改名或查询离线原因的云接口、IPC 或 TIM 协议。甚至托管 Agent 报错文案里，Studio 自己都在让桌面用户“去手机 App 删除旧的这台电脑”。
2. **把“目录选择器”直接硬塞进设置页**：设置页没有做主机管理卡片，而是把打开项目弹窗用的 `CclinkPanel` 传了个 `configuration={true}` 直接渲染出来，结果每一行按钮都被 `disabled` 锁死，却还画着可点击的 `>` 箭头，又不得不在列表上方补了一行割裂的“打开远程项目…”。
3. **信息架构方向混乱**：列表标题叫“已配对设备”，视觉上横跨在“我连接其他电脑”和“允许远程访问本机”两栏之上，用户分不清里面是我能控制的主机、控制我的设备还是本机自己；同名重复主机因隐藏了设备 ID、系统和最近在线时间，肉眼完全无法分辨。
4. **违背 `AGENTS.md`“同类产品逻辑必须共用一套实现”**：同一设置页上方，CodexHost 已经通过 `ComputeSlotService` + `HostCard` 实现了重命名、移除、单机检查、诊断、本机识别、去重防护与按机直达打开项目；`ComputeSlotSource` 甚至早就为 `'cclink'` 预留了槽位，但 CCLink 却完全另起炉灶，维护着一套能力残缺的第二实现。

> **跨仓边界提醒**：CCLink 主机登记、配对授权与删除事实属于独立维护的 CCLink 业务云；`chatcc-agent` 属于独立公开仓。Studio 单侧可以立刻修信息架构、账号展示、冗余控件、元信息展示和与 CodexHost 的 UI/模型收敛，但**真正的删除/解绑/释名额/停用自动补建必须由业务云提供接口**，不可在 Studio 侧用“假删除”敷衍。

---

## 一、用户视角的问题清单（按严重度排序）

### P0-1：异常 / 离线 / 重复主机完全无法删除或解除配对

- **截图现象**：6 台设备全部显示“离线”，且出现重复主机，每行右侧只有一个 `>`，没有任何删除、解除配对或清理入口。
- **用户想做什么做不到**：
  - 清理已淘汰、重装系统、改名或重复登记的僵尸主机；
  - 释放云端账号的主机绑定名额（满额时无法再配对新电脑）；
  - 当本机旧配对在云端失效时，在 Studio 内完成闭环修复。
- **代码证据**：
  - `src/renderer/src/features/cclink-remote/CclinkPanel.tsx:206-222`：设备行只渲染了一个 `<button>`（状态点 + 名称/主机名 + `<IconChevronRight />`），无任何操作菜单或删除按钮。
  - `src/shared/ipc/cclink.ts:32-85`、`src/shared/ipc/cclink.ts:338-429`：`CclinkApiContract` 与 `cclinkIpc` 只有 `generateSetupCode`、`listServers`、`connectRealtime`、`browseDirectory`、`openWorkspace` 和会话/文件/权限操作，**未找到**任何删除、移除、解绑或改名主机的 IPC。
  - `src/main/cclink-remote/cclink-remote-service.ts:340-417`、`src/main/cclink-remote/auth-service.ts:73-185`：整个仓库对 `callCclinkCloud` 的全部调用只有 5 个云函数：`desktopSendSmsCode`、`desktopLoginByPhone`、`desktopRefresh`、`generateSetupCode`、`getPairedAgents`。**未找到**删除/解绑设备的云接口调用。
  - `src/shared/cclink.ts:62-135`：TIM 自定义协议 `CclinkMessageType` 中**未找到**解绑或撤权消息类型。
  - `src/main/agent-host/cclink-agent-host-service.ts:529-530`：甚至 Studio 自己的错误文案也直接写死：
    > `'这台电脑以前的配对已在云端失效。请先在手机 App 中删除旧的这台电脑，再清除本机配对后重试。'`

### P0-2：6 台设备全部显示“离线”，但离线原因完全黑盒，且无法单机排查或重连

- **截图现象**：顶部显示“实时连接在线”，下方 6 台设备全部灰点“离线”。用户不知道是远端电脑关机了、Agent 没启动、网络断了、心跳上报失败、还是授权已失效。
- **用户想做什么做不到**：
  - 判断某台主机“上次在线是什么时候”“为什么离线”；
  - 对单台主机点击“检查连接 / 探测”验证它是否真的离线；
  - 区分“正在连接中”与“离线”。
- **代码证据**：
  - `src/main/cclink-remote/cclink-remote-service.ts:421-438`：`server.status` 完全被动采信 `getPairedAgents` 返回的静态字符串（`item.status === 'online' || item.status === 'connecting' ? item.status : 'offline'`）；虽然同时解析了 `lastSeen: timestamp(item.last_seen)` 与 `os: text(item.os)`，但 UI 根本没有展示。
  - `src/renderer/src/features/cclink-remote/CclinkPanel.tsx:216`：只判断 `server.status === 'online' ? '在线' : '离线'`，连云端已经区分的 `'connecting'` 状态都被强行显示成 `'离线'`（对比 `CclinkPairingDialog.tsx:236-240` 正确映射了 `'连接中'`）。
  - `src/main/cclink-remote/cclink-remote-service.ts:3273-3299`：`refreshOnlineMetadata()` 只对 `server.status === 'online'` 的主机发 `server_meta_request`，对离线主机从不探测。
  - `src/main/agent-host/cclink-agent-host-service.ts:285-291`：注释明确指出：`"Online as" only confirms IM login. The remote list depends on the separate presence report`——即便远端 Agent 实际在跑且已登录 IM，只要云端 presence 心跳上报失败，`getPairedAgents` 也会报离线，而 Studio 给不出任何排查线索。
  - 对比同页 CodexHost：`src/renderer/src/components/settings/compute-slots/compute-slots-view.ts:19-31` 区分了 11 种节点状态（`not-probed`、`online`、`probing`、`offline`、`unreachable`、`timeout`、`not-ready`、`auth-failed`、`host-key-failed`、`incompatible`、`degraded`），并在 `CodexHostHostsPanel.tsx:321-340` 展示明确错误原因 `detail` 与逐步 `diagnostics`。

### P0-3：同名设备（`appledeMacBook-Pro.local` 出现两次）肉眼完全无法区分，也无法改名或查看详情

- **截图现象**：列表中出现两台名称完全相同的 `appledeMacBook-Pro.local`，副标题也完全相同（`appledeMacBook-Pro.local · 离线`），没有任何区分字段，也没有改名或详情入口。
- **用户想做什么做不到**：
  - 分辨哪一条是当前在用的这台 Mac、哪一条是重装/重置后残留的旧记录；
  - 给常用主机起可读备注名（如“公司 MacBook Pro”“家里台式机”），而不是满屏 `.local` 主机名；
  - 查看 `agent_id`、操作系统、Agent 版本、最近在线时间、已打开的工作空间等基础元信息。
- **代码证据**：
  - `src/main/cclink-remote/cclink-remote-service.ts:426-427`：`name` 默认回退到 `hostname`，`hostname` 也回退到 `name`，导致两行文字经常完全重复（例如主标题 `appledeMacBook-Pro.local`，次标题又是 `appledeMacBook-Pro.local · 离线`）。
  - `src/renderer/src/features/cclink-remote/CclinkPanel.tsx:213-218`：未展示 `server.id` 尾码、`server.os`、`server.lastSeen`、`server.agentVersion`（对比 `CclinkPairingDialog.tsx:231-244` 反而展示了 `hostname`、`os`、`connecting` 和 `server.id.slice(-8)`——连同一功能域内部的两个组件展示标准都不一致）。
  - 全仓库**未找到** CCLink 主机改名或主机详情面板实现。

### P1-1：“已配对设备”语义混淆，控制端/被控端两个方向混在同一个视觉容器里，且无“本机”识别

- **截图现象**：同一个 `.rd-card` 里，上方通栏叫“已配对设备”，下方左右两栏分别是“我连接其他电脑”和“允许远程访问本机”。用户看一眼根本分不清：
  1. 上面 6 台是“我能控制的电脑”，还是“控制过我的手机/电脑”，还是两者混在一起？
  2. 列表里的 `appledeMacBook-Pro.local` 是不是我此刻正在用的这台电脑？
  3. 如果我开启右下角“允许远程访问本机”，谁能控制我？怎么查看和撤销？
- **用户想做什么做不到**：
  - 清楚区分“出站（我控别人）”和“入站（别人控我）”两个权限方向；
  - 一眼识别列表里哪一台是“本机”；
  - 在被控端看到“目前有几台/哪些设备有权控制这台电脑”。
- **代码证据**：
  - `src/renderer/src/components/settings/RemoteDevicesSection.tsx:30-46`：`<CclinkPanel configuration />` 横跨在 `.rd-columns`（左：我连接其他电脑，右：`CclinkAgentHostPanel` 允许远程访问本机）正上方，视觉层级暗示上方列表统管两个方向。
  - `src/main/cclink-remote/cclink-remote-service.ts:403-422`：实际上 `getPairedAgents` + `item.current_device_paired === true` 只返回**当前 Studio 可控制的被控端 Agent**，绝不包含控制本机的手机/其他 Studio；但 UI 仍泛称为“已配对设备”（`CclinkPanel.tsx:191`）。
  - `src/main/agent-host/cclink-agent-checks.ts:12-21`：`localAuthorization()` 读取 `chatcc status --json` 后，明确注释 `Keep IDs, environment, paths and other CLI fields out of the host status`，直接丢弃了本机 Agent 的 `agent_id` 和 `paired_clients` 列表，连 `paired_clients.count` 都不返回给 UI！因此：
    - Studio 无法把本机 Agent 的 `agent_id` 与上方列表比对来标出“本机”（对比 CodexHost 在 `CodexHostHostsPanel.tsx:257-259` 明确标出 `本机` / `本机回环` / `远程`）；
    - 被控端卡片上也完全看不到有多少台设备有权访问本机。
  - `docs/design/cclink-host-pairing/README.md:36` 与 `CclinkPanel.tsx:90,139`：文档明确记录“当前获取设备列表可能为已登记客户端补建同账号配对”，意味着用户只是在另一台电脑登了同一个手机号，账号历史上配对过的所有老机器都会自动涌入列表，进一步加剧“这些设备从哪来的、我根本没配对过它”的困惑。

### P1-2：设置页每行主机被 `disabled` 锁死却仍画着右箭头 `>`，“打开远程项目…”入口与设备行割裂

- **截图现象**：列表上方单独多出一行文字“浏览远程目录请使用打开项目入口。 [打开远程项目…]”，而下面 6 行设备每行最右边都画着一个 `>` 箭头，看起来像能点进去看详情或选目录，实际上点不动。
- **用户想做什么做不到**：
  - 在某台在线主机行上直接点“打开这台主机的远程项目”，或点进去看主机详情；
  - 理解为什么带 `>` 箭头的行永远不能点，必须回到上方点一个无样式的小按钮去弹另一个弹窗再选一次同一台主机。
- **代码证据**：
  - `src/renderer/src/components/settings/RemoteDevicesSection.tsx:31`：以 `<CclinkPanel configuration />` 传入 `configuration = true`。
  - `src/renderer/src/features/cclink-remote/CclinkPanel.tsx:210`：`<button disabled={configuration || server.status !== 'online'}>`——**在设置页里，哪怕设备在线，`disabled` 也恒为 `true`**！但第 219 行依然无条件渲染 `<IconChevronRight size={13} />`。
  - `src/renderer/src/features/cclink-remote/CclinkPanel.tsx:198-204`：在 `configuration` 模式下插入 `<p>浏览远程目录请使用打开项目入口。<button onClick={() => useWorkspaceOpenStore.getState().showRemote()}>打开远程项目…</button></p>`，甚至没给该按钮传 `serverId`（尽管 `workspace-open-store.ts:41` 已经支持 `showRemote(serverId)`），也没配任何按钮样式 class。
  - 对比同页 CodexHost：`CodexHostHostsPanel.tsx:266-277` 直接在每张在线主机卡上提供 `打开远程项目` 主按钮，点击后传入 `initialMachineId` 一步直达该主机项目列表。

### P1-3：账号区显示冰冷的 `"User"`，与顶栏不一致；且“退出”无二次确认直接断链

- **截图现象**：CCLink 区域顶部显示 `"User / 实时连接在线 / 退出"`。
- **用户想做什么做不到**：
  - 确认自己当前登录的是哪个手机号/账号（与顶栏显示的 `CCLink · 尾号` 对不上）；
  - 防止误触“退出”导致正在进行的远程会话与终端被立刻切断。
- **代码证据**：
  - `src/renderer/src/features/cclink-remote/CclinkPanel.tsx:177-179`：优先渲染 `state.session.user?.nickname || state.session.user?.phone || 'CCLink 用户'`。
  - `src/main/cclink-remote/auth-service.ts:299`：`nickname: text(src.nickname ?? src.name)` 原样透传云端返回的 `nickname`；当云端为新注册/未设昵称账号返回默认占位值 `"User"` 时（见测试夹具 `src/shared/ipc/event-payload.test.ts:87`：`nickname: 'User'`），界面就直接显示 `"User"`，完全不显示脱敏手机号。
  - 对比右上角顶栏入口 `src/renderer/src/features/cclink-remote/CclinkAccountEntry.tsx:46,153`：顶栏统一展示圆形头像 + `CCLink · 尾号 XXXX` / `手机号尾号 XXXX`，两处展示同一账号却长相完全不同。
  - `src/renderer/src/features/cclink-remote/CclinkPanel.tsx:186`：`<button type="button" onClick={() => void state.logout()}>退出</button>`，**无任何二次确认**，点击瞬间清 Session 并断开 TIM；而 `CclinkAccountEntry.tsx:160-184` 明确设有“退出本机账号？”二次确认弹窗，提醒用户“请先保存远程工作”。

### P1-4：“允许远程访问本机”区域同时出现开关和“开启托管”按钮（功能 100% 重复），且缺少本机重置/撤权出口

- **截图现象**：右下角“允许远程访问本机”右上角有一个处于“未开启”状态的 Toggle 开关，下方又并排多出一个“开启托管”按钮。
- **用户想做什么做不到**：
  - 困惑“开关”和“开启托管”有什么区别（是不是开开关不够、还得再点一次按钮？）；
  - 当托管 Agent 授权过期或云端失效时，在 UI 内安全地重置本机托管状态或解除本机配对。
- **代码证据**：
  - `src/renderer/src/features/cclink-remote/CclinkAgentHostPanel.tsx:92-105`：Toggle 的 `onChange` 在开启时执行 `if (next) setConfirming(true)`。
  - `src/renderer/src/features/cclink-remote/CclinkAgentHostPanel.tsx:121-129`：当 `!status.enabled && !confirming` 时，又渲染了一个 `开启托管` 按钮，其 `onClick` 也是 `() => setConfirming(true)`——两个控件触发完全同一条分支。
  - `src/main/agent-host/cclink-agent-checks.ts:28-36`：当本机 Agent 凭证过期或云端授权失效时，错误提示要求用户去终端执行 `chatcc reset`；但根据 `docs/decisions/0059-cclink-agent-managed-download-follow-latest.md:33`，Studio 托管的 Agent 安装在 `userData/agent-host/versions`，**不写入 npm 全局目录**，目标用户（甚至本机没装 Node）根本没有 `chatcc` 全局命令可执行！
  - `src/shared/ipc/cclink-agent-host.ts:48-55`：只提供 `getStatus/enable/disable/pair/checkForUpdate/restart`，没有 `reset/unpair` 能力。

### P2-1：刷新体验与跨协议联动断层

- **截图现象**：顶部总栏有“检查全部连接”，CCLink 区域又有一个无文字的小刷新图标；刷新时没有反馈，不知道数据是几分钟前还是刚刚拉取的。
- **用户想做什么做不到**：
  - 打开设置页自动看到最新在线状态，或点顶部“检查全部连接”一键刷新全部远程主机；
  - 在另一台电脑刚启动托管 Agent 后，本机自动感知上线，不必反复手动戳小图标。
- **代码证据**：
  - `src/renderer/src/components/settings/compute-slots/CodexHostHostsPanel.tsx:73-77`：顶部主标题旁“检查全部连接”按钮只刷新 CodexHost 节点（`hosts.map((node) => node.nodeId)`），完全不刷新 CCLink 设备。
  - `src/renderer/src/features/cclink-remote/CclinkPanel.tsx:48-50`：挂载时只调 `state.initialize()`，不调 `state.refreshServers()`；若此前已在后台建立实时连接，切进设置页看到的可能是很久以前的旧快照。
  - `src/renderer/src/features/cclink-remote/CclinkPanel.tsx:192` + `src/renderer/src/stores/cclink-store.ts:311-323`：`refreshServers()` 不设 loading 状态、不记录 `lastRefreshedAt`，用户点了刷新图标看不出是否正在请求、何时结束。
  - `src/main/cclink-remote/cclink-remote-service.ts` 全文**从未**调用 `emitRealtime({ type: 'server', ... })`，且 `src/renderer/src/stores/cclink-store.ts:606-660` 的 `handleRealtimeEvent` 根本不处理 `event.type === 'server'`——主机上线/下线没有任何实时推送。

---

## 二、代码实现与架构问题分析

### 1. 状态所有者分散且存在“死契约”

当前 CCLink 远程设备相关事实分散在 4 个互不连通的所有者里：

| 事实 | 当前所有者 | 位置与问题 |
| --- | --- | --- |
| 账号 Session、控制端 `deviceId` | `CclinkAuthService` | `src/main/cclink-remote/auth-service.ts:278-288`（持久化在 `cclink-device.json`） |
| 已配对主机列表与在线状态 | `CclinkRemoteService.servers`（内存 `Map`） | `src/main/cclink-remote/cclink-remote-service.ts:158,382-446`。不持久化、无刷新时间戳、无错误详情、无实时更新事件 |
| 本机托管 Agent 启停与版本 | `CclinkAgentHostService` | `src/main/agent-host/cclink-agent-host-service.ts:35-69`。用 1.5s 轮询驱动 UI（`CclinkAgentHostPanel.tsx:41`），与 `CclinkRemoteService` 完全零通信 |
| 本机被控端 `agent_id` 与已授权客户端 | `~/.chatcc`（Agent 自管） | `cclink-agent-checks.ts:12-21` 主动丢弃了 `agent_id` 和 `paired_clients` 详情，Studio 侧看不到也用不了 |

同时存在一处明显的**死契约**：
- `src/shared/ipc/cclink.ts:88` 定义了 `CclinkRealtimeEvent['type']` 包含 `'server'`，并在 `src/shared/ipc/event-payload.test.ts:314`、`src/preload/event-boundary.test.ts:113` 写了单测；
- 但在真实运行时，`cclink-remote-service.ts` 从未发送 `type: 'server'` 事件，`cclink-store.ts:606-660` 也从未消费它。

### 2. 设备列表来源、刷新与在线判定链路核实

- **唯一列表来源**：`CclinkRemoteService.refreshServerList()`（`cclink-remote-service.ts:395-445`）调用云函数 `getPairedAgents`（传 `user_id`、`auth_token`、`client_im_user_id`），仅保留 `item.current_device_paired === true` 的条目。
- **在线判定逻辑**：
  1. 唯一判据是云端返回的 `item.status`（`'online'` / `'connecting'` / 其他一律映射 `'offline'`，`cclink-remote-service.ts:429`）。
  2. `serverForBrowse()`（`cclink-remote-service.ts:448-451`）与 `validateWorkspace()`（`cclink-remote-service.ts:3361-3363`）都强依赖内存缓存的 `server.status === 'online'`。
  3. 当云端心跳滞后或误判离线时，Studio 既不会通过 TIM 发探针二次核验，也不允许用户对单台机器发起探测。
  4. 当 `refreshServers()` 抛出异常时，`cclink-store.ts:320` 直接执行 `set({ servers: [], error: ... })` **清空整个列表**（而 CodexHost 在 `compute-slot-service.ts:335-345` 明确保护了“探测失败不清空上次观测到的节点”）。
- **云端接口核实结论**：
  - 全仓库通过 `callCclinkCloud` 调用的云接口仅 5 个：`desktopSendSmsCode`、`desktopLoginByPhone`、`desktopRefresh`、`generateSetupCode`、`getPairedAgents`。
  - **未找到**任何删除主机、解除配对、吊销授权、重命名主机、查询主机离线原因或查询被控端已授权客户端的云接口或 TIM 协议。

### 3. 重复设备（如两台 `appledeMacBook-Pro.local`）的成因分析

- **Studio 侧已证事实**：
  - `cclink-remote-service.ts:421-438` 以 `agent_id` 为唯一键存入 `Map`，不对 `hostname` 做合并；`name` 缺失时回退为 `hostname`。因此只要云端返回两条不同 `agent_id`、相同 `hostname` 的记录，Studio 就会原样展示为两条肉眼一模一样的行。
  - `cclink-agent-host-service.ts:529-530` 与 `cclink-agent-checks.ts:28-29` 表明：当一台电脑执行 `chatcc reset`、清理 `~/.chatcc`、重装系统、或以新身份重新配对时，会产生新的 `agent_id`，而旧的 `agent_id` 留在云端不会自动消失（报错文案直接提示 `Delete the old server` / “请先在手机 App 中删除旧的这台电脑”）。
  - `docs/design/cclink-host-pairing/README.md:36,39` 也佐证了两件事：① 同账号新设备获取列表时云端可能自动补建历史主机的配对；② 已知可能出现“多台同名主机”。
- **跨仓未证部分（需在业务云与 `chatcc-agent` 仓核实）**：
  - 本仓**未找到** `chatcc-agent` 生成 `agent_id` 的具体策略，也**未找到** CCLink 业务云在 `pair` / `getPairedAgents` 时是否按硬件指纹做幂等去重或自动清理长期失联僵尸记录。

### 4. 与 CodexHost 主机实现的分叉对照（违背 AGENTS.md 共用实现原则）

`AGENTS.md` 明确规定：“**相同定位的产品逻辑禁止维护两套代码……发现已有重复实现时，本次涉及的共同行为应收敛到同一实现。**”

更具讽刺意味的是，**代码原本已经为统一做好了准备，却半途而废**：
- `src/shared/compute-slots.ts:11`：`export type ComputeSlotSource = 'local' | 'cclink' | 'codexhost' | 'ssh'`
- `src/main/compute-slots/compute-slot-service.ts:39`：`const SOURCE_ORDER: ComputeSlotSource[] = ['local', 'cclink', 'codexhost', 'ssh']`
- `src/renderer/src/components/settings/compute-slots/compute-slots-view.ts:11`：`cclink: 'CCLink'`
- 但到了 `src/main/runtime/core-services.ts:650-665`，`ComputeSlotService` 只注入了 `[LocalSlotAdapter, codexHostAdapter]`，**从未实现 `CclinkSlotAdapter`**，也从未把 CCLink 主机纳入统一主机视图。

完整分叉对照表：

| 维度 | CodexHost 主机（现行） | CCLink 主机（现行） | 是否应收敛 |
| --- | --- | --- | --- |
| 列表状态所有者 | `CodexHostConnectionStore` → `ComputeSlotService` | `CclinkRemoteService.servers`（内存 Map） | 底层源保持各自独立；**聚合投影层应收敛** |
| 设置页主机 UI | 独立 `HostCard`（`CodexHostHostsPanel.tsx:214-354`） | 复用目录选择器 `CclinkPanel` + `configuration` 开关 | **必须收敛**为同一套 `HostCard` 视图 |
| 方向拆分 | 明确分成「允许其他电脑连接本机」与「我连接的其他电脑」 | 列表横跨两栏上方，方向混淆 | **必须收敛**为清晰的出站/入站双区 |
| 本机识别 | 自动检测并标 `本机` / `本机回环` / `远程` | 无本机识别 | **应收敛**（通过比对本机 Agent ID） |
| 单机操作 | 打开远程项目、重命名、检查连接、更新连接、移除、查看诊断 | 全部缺失（整行 `disabled`） | **必须收敛**（由 `capabilities` 声明差异） |
| 重复机器防护 | 校验 `origin` + `manifest.nodeId`，拦截重复并引导更新原卡 | 无去重、无同名提醒 | **应收敛**（UI 同名告警 + 推动云端指纹去重） |
| 失败保护 | 探测失败保留上次节点与观测时间 | 刷新失败清空 `servers: []` | **必须收敛**（失败保留旧快照并标失效态） |
| 添加主机弹窗 | `<div className="cs-overlay">`（`CodexHostConnectionDialog.tsx`） | 原生 `<dialog className="cc-pair">`（`CclinkPairingDialog.tsx`） | 已有 Tab 切换壳，但底层两套弹窗样式/焦点实现，建议统一外壳 |
| 顶部「检查全部连接」 | 只查 CodexHost | 不被触发 | **必须收敛**（登录且在线时一并刷新 CCLink） |
| 打开项目选择器 | `CodexHostMachineStep.tsx`（含在线状态、项目数、离线详情与重试） | `CclinkWorkspacePicker`（简陋列表、离线无原因） | 建议统一卡片信息密度与离线排查体验 |

### 5. 架构宪法逐条拷问（`$grill-me` 审查）

- **宪法第 1 条（单一产品边界）**：当前满足“未登录不阻断本地能力、进设置不自动登记设备”。后续收敛主机列表时，**必须守住这条红线**：未登录 CCLink 时，统一主机列表不得触发云请求，只展示 CodexHost 主机和轻量的“登录/连接 CCLink”入口。
- **宪法第 5 条（契约先于实现）**：删除/解绑/改名等新能力必须先定义 shared IPC contract + Zod 校验 + 业务云固定契约版本，禁止前端用本地过滤假装“云端已删除”。
- **宪法第 6 条（状态只有一个所有者）**：统一列表只能做**无状态聚合投影 + 命令路由**；CodexHost 凭据仍归 `CodexHostConnectionStore`，CCLink 授权与主机列表事实仍归 `CclinkRemoteService`（最终事实源在业务云），本机托管进程仍归 `CclinkAgentHostService`。
- **宪法第 7 条（破坏性删除与权限变更须显式人工确认）**：删除/解绑主机、吊销授权、重置本机配对、退出 CCLink 账号均属于权限/破坏性操作，**全部必须有清晰说明影响范围的二次确认弹窗**（当前 `CclinkPanel.tsx:186` 退出无确认属于违规缺陷）。
- **宪法第 8 条（可观测性）**：主机离线、心跳失败、刷新失败、删除失败必须给出结构化原因与最后观测时间，不得只展示一个灰点“离线”。

---

## 三、产品方案建议

### 1. 理想的信息架构：「按用户意图分方向，按来源做筛选」

把「设置 → 远程设备与主机」从“按协议切碎、各写各的 UI”升级为**清晰的 3 层结构**：

1. **顶部总栏**：标题「远程设备与主机」+ 全局动作「检查全部连接」（同时刷新 CodexHost 与已连接的 CCLink）+「＋ 添加主机」（统一多协议入口）+「查看运行时额度 ↗」。
2. **核心区块一：我连接的远程主机（出站 / 控制端视角）**
   - 这是用户最常管理的对象：**所有我能打开项目、发起对话的远程电脑**。
   - **默认建议统一展示 CodexHost 与 CCLink 主机**（支持按 `全部 / CodexHost / CCLink` 和 `全部 / 在线 / 离线异常` 筛选）；CCLink 账号状态收为该区块内的一条轻量状态条（未登录时只占一行，不干扰免登录用户；已登录时显示 `CCLink · 尾号 XXXX`、实时连接状态、设备名额与带确认弹窗的退出入口）。
   - 如果检测到多条同名主机（如两台 `appledeMacBook-Pro.local`），在列表上方给出非阻断提示条，引导用户按设备 ID 尾码与最近在线时间甄别并清理旧记录。
   - *备选方案*：若用户更倾向协议物理分区（上 CodexHost、下 CCLink），也必须让两个区**共用完全同一套 `HostCard` 组件、状态徽章、详情展开与操作模型**，并彻底移除“跨两栏的已配对设备”错位布局。我们在交互原型中提供了**一键切换两种布局**供直观对比。
3. **核心区块二：允许其他设备连接本机（入站 / 被控端视角）**
   - 明确收口“别人如何连到我这台电脑”：
     - **CodexHost 本机入口**：保持现有局域网 / 官方加密中转双入口与登录链接复制。
     - **CCLink 本机托管 Agent**：
       - **删除重复的“开启托管”按钮**，只保留标题行右侧一个明确的 Toggle 开关（关闭→开启弹一次确认，开启后出现“输入配对码”主动作）；
       - 在卡片内展示本机 Agent 身份摘要（`本机设备 ID 尾码` + `已授权控制端数量`，如“已授权 2 台设备可访问本机”）；
       - 在“管理 Agent”折叠区补充**「重置本机配对」**（需强二次确认，明确告知会清除本机 `~/.chatcc` 配对与会话，解决让用户手敲不存在的 `chatcc reset` 的死胡同）。
4. **底部折叠区**：保持现有「局域网目录共享（Studio 电脑配对）」。

### 2. 每行 CCLink 主机卡片的完整信息与动作

彻底废弃 `CclinkPanel configuration` 里的禁用 `<button>` + 死箭头 `>`，改用与 CodexHost 对齐的 `HostCard`：

- **标题行**：
  - 主名称（支持备注名，默认主机名）
  - 协议徽章：`CCLink`（或 `CodexHost`）
  - 身份徽章：若匹配本机托管 Agent ID，标 `本机`；若存在同名主机，标 `同名 #1 / #2` 或直接高亮 ID 尾码
  - 状态胶囊：`在线` / `连接中` / `离线` / `心跳超时` / `授权失效` / `探测中`
- **次行元信息**（一眼区分同名设备）：
  - `主机名`（仅当与显示名不同时展示，避免 `foo / foo` 重复）
  - `系统`（如 `macOS 15.2` / `Ubuntu 22.04`）
  - `ID 尾码`（如 `ID …9f3a`）
  - `Agent 版本`（如 `v0.8.52`）
  - `最近在线`（如 `3 分钟前` / `47 天前` / `从未上线`）
- **行内操作按钮**：
  - **打开远程项目**（主按钮；在线可用，直接跳到该主机的目录选择；离线禁用并在 tooltip/详情说明原因）
  - **检查状态**（刷新该主机状态；有云端探测能力时支持单机探活）
  - **详情**（展开面板：完整 `agent_id` 可复制、OS、Agent 版本、最近心跳、离线原因诊断、已打开的远程项目数、快速排查建议/重新配对指引）
  - **重命名**（内联编辑，明确标明“同步到 CCLink 账号”或“仅本机显示名”）
  - **删除 / 解绑**（危险操作按钮，弹出明确告知语义与影响范围的确认弹窗）

### 3. “删除”的三种语义拆解与业务云接口需求

CCLink 与 CodexHost 的本质区别在于：**CodexHost 是点对点本地保存链接，删除只是删本机记录；CCLink 是中心化云账号授权，主机事实在业务云**。因此必须把“删除”的语义钉死，绝不能含糊：

| 语义 | 实际效果 | 解决什么问题 | 风险与陷阱 | 建议定位 |
| --- | --- | --- | --- | --- |
| **A. 仅本地隐藏**（Studio 本地 ignore list） | 只在当前电脑隐藏该行；云端记录、主机名额、手机端列表、远端授权**全部不变** | 只能“眼不见为净” | **高风险误导**：不释放主机名额、换设备/手机又出现、无法修 `AGENT_IDENTITY_REPAIR_REQUIRED`。如果叫“删除”就是欺骗用户 | **不建议作为正式删除方案**。仅在业务云短期无法排期时可讨论是否做显式“隐藏离线旧设备”折叠区，绝不冒充删除 |
| **B. 解除本机关联**（Unbind Current Client ↔ Agent） | 撤销“当前这台 Studio 控制该主机”的配对关系；该主机仍保留在账号下供手机或其他电脑使用 | 某台公共/副机 Studio 不再需要控制这台主机 | **关键暗雷**：`docs/design/cclink-host-pairing/README.md:36` 提到 `getPairedAgents` 当前可能为同账号客户端自动补建配对——如果云端不记录显式解绑状态，下次刷新又会复活！ | 作为**次要选项**提供，前置条件是业务云明确不再对该设备自动补建 |
| **C. 云端删除主机并吊销授权**（Delete Agent / Revoke All） | 从 CCLink 账号下彻底移除该 `agent_id`，**释放主机名额**，吊销该主机在云端的凭证与所有客户端配对（等同手机 App“删除主机”） | **真正解决用户痛点**：清理报废/异常/重复主机、释放名额、打通“删旧主机→重配”闭环 | 影响账号下所有控制端（手机+其他 Studio）；如果远端电脑仍在跑旧 Agent，下次需重新配对 | **推荐作为主操作「删除主机」**（确认弹窗中清晰列出影响，并可并列提供 B 作为温和选项） |

#### 需要 CCLink 业务云（及本机 Agent 适配）提供的最小接口清单

按 `AGENTS.md`「跨仓协作」，以下变更需先在私有协作仓登记并固定契约版本，Studio 侧保持对旧云端的降级兼容：

1. **【必需 P0】删除主机 / 吊销授权**：`deletePairedAgent`（或 `removeAgent`）
   - 入参：`{ user_id, auth_token, client_im_user_id, agent_id, scope: 'account_agent' | 'current_device' }`
   - 行为：
     - `scope: 'account_agent'`：删除该主机记录、吊销 Agent 凭证、解除所有客户端对该 `agent_id` 的配对、释放主机名额；
     - `scope: 'current_device'`：仅解除当前 `client_im_user_id` 与 `agent_id` 的配对，且标记为显式解绑，**禁止 `getPairedAgents` 再次自动补建**。
   - 返回：`{ removed: boolean, revoked_client_count?: number, quota_used?: number, quota_limit?: number }`
2. **【必需 P0】增强 `getPairedAgents` 返回字段**（向后兼容增量字段）：
   - `agent_version`、`paired_at`、`last_heartbeat_at`（区分“最近心跳”与 `last_seen`）、`offline_reason`（枚举如 `heartbeat_timeout` / `graceful_shutdown` / `token_expired` / `never_connected`）、`paired_client_count`、`machine_fingerprint`（脱敏哈希，用于识别同机重复注册）。
3. **【建议 P1】主机改名**：`renamePairedAgent`
   - 入参：`{ user_id, auth_token, client_im_user_id, agent_id, name }`（长度 1–64），跨端同步显示名。
   - *降级方案*：云端未提供前，Studio 可先提供本地备注名（类似 CodexHost，明确提示“仅修改本机显示名称”），云端上线后迁移。
4. **【建议 P1】账号信息与设备名额摘要**：
   - 在 `desktopLoginByPhone` / `desktopRefresh` 或 `getPairedAgents` 中返回当前账号的控制端名额与主机名额（如 `client_quota: { used, limit }`、`agent_quota: { used, limit }`），避免用户满额撞墙才知道。
5. **【Studio 本地即可做，无需改 Agent】读取本机托管 Agent 的只读身份摘要**：
   - `cclink-agent-checks.ts:12-21` 已经拿到了 `chatcc status --json` 的完整输出；只要在主进程内部额外提取**非敏感摘要**（`agent_id` 尾码或用于比对的稳定 ID、`paired_clients.count`，不泄露 token/路径），就能立刻实现：① 列表中标注“本机”；② 被控端显示“已授权 N 台设备”。

### 4. 与 CodexHost 主机列表的统一实施路径

遵守 `AGENTS.md`“同类产品逻辑必须共用一套实现”和架构宪法第 6 条（状态只有一个所有者），建议分两步演进：

1. **前端与投影契约先统一（Studio 独立可交付）**：
   - 定义共享的 `RemoteHostItem` 视图模型（含 `transport: 'codexhost' | 'cclink'`、`id`、`displayName`、`hostname`、`thisMachine`、`status`、`statusDetail`、`meta`、`capabilities: { canOpen, canProbe, canRename, canUpdateAuth, canRemove, removeMode }`、`diagnostics`）。
   - 提取通用 `RemoteHostCard` 组件，由 CodexHost 与 CCLink 共用，彻底消除 `CclinkPanel configuration` 的禁用列表与 `>` 死箭头。
   - 统一顶部「检查全部连接」同时触发 CodexHost 探测与 CCLink `refreshServers()`（仅在 CCLink 已连接时），且 CCLink 刷新失败保留旧列表并显示错误条，不再清空列表。
   - 统一账号显示（屏蔽默认占位昵称 `"User"`，回退显示 `CCLink · 尾号`）与退出二次确认弹窗（与 `CclinkAccountEntry` 共用同一确认组件）。
   - 去掉 `CclinkAgentHostPanel` 重复的“开启托管”按钮。
2. **主进程适配与云端闭环（跨仓协同后交付）**：
   - 实现 `CclinkSlotAdapter`（或统一 `RemoteHostRegistry` 聚合层，不复制凭据），让 `ComputeSlotService` / 设置页 / 打开项目选择器共享同一份主机目录投影。
   - 接入业务云 `deletePairedAgent`、`renamePairedAgent` 和增强的 `getPairedAgents` 字段；并在云端未就绪时按能力位清晰降级（显示“当前云服务版本暂不支持删除主机”而非静默失败或假删）。
   - 补齐 `CclinkAgentHostService.resetLocalPairing()`，用托管包内自带的 `cli.js reset`（经用户强确认后执行）取代让用户手敲 `chatcc reset`。

---

## 四、本地交互原型说明

已产出可交互暗色原型：[mockup.html](file:///Users/apple/Desktop/cclink-dev/cclink-studio/docs/design/cclink-remote-hosts-review-2026-12-21/mockup.html)（单文件，数据全部模拟，未改任何应用源码）。

原型已按用户决定收敛为**唯一分区布局**：
- **按协议分区 + 共用 HostCard**：页面分为「CodexHost 远程主机」「CCLink 远程主机（我控制的电脑）」「允许其他设备连接本机」三个分区；两个远程主机分区共用同一套 `HostCard` 组件与同一组动作顺序（打开远程项目 / 检查连接 / 重命名 / 详情 / 移除），差异仅通过能力位表达。
- **仅使用真实数据源字段**：CCLink 主机只呈现 `getPairedAgents` 当前实际返回的 `agent_id`、`name`、`hostname`、`os`、`status`（`online` / `connecting` / `offline`）、`last_seen`；离线主机仅显示“离线 · 最后在线 X 天前”，`connecting` 显示“连接中”；不包含无来源的离线原因、最后心跳推测或账号名额。
- **场景预设切换**：
  1. `复现截图现状（6台全离线+重名）`（含两台同名 `appledeMacBook-Pro.local`，其中本机记录标记为“这台电脑”并从可连接远程主机中区分）
  2. `混合在线态（在线 / 连接中 / 离线）`（验证在线、连接中、离线及本机区分展示）
  3. `云接口未就绪（禁用删除 · 手机 App 删除）`（验证业务云删除接口待核实时，CCLink「移除」按钮禁用并提示“请在 CCLink 手机 App 删除”，不做本地隐藏）
- **交互验证点**：
  - 本机标识为「这台电脑」并与上方可连接远程主机分离，结合同名主机提示与 ID 尾码区分重名旧记录；
  - CCLink 账号区显示手机号尾号（替代 `"User"`），退出提供二次确认弹窗；
  - 点击「详情」查看 `agent_id`、主机名、系统、状态与协议能力；点击「重命名」体验内联改名；
  - 点击 CCLink「移除」体验删除语义对比弹窗（“从 CCLink 账号删除主机” vs “仅本机不再连接”，均标注“待确认”并注明业务云删除接口待核实）及 CodexHost 本地移除确认弹窗；
  - 「允许其他设备连接本机」中 CCLink 托管只保留右上角一个开关（删去重复的“开启托管”按钮），并在「管理本机 Agent」提供带强确认勾选的「重置本机配对」。

---

## 五、需要用户决定的问题

在进入正式跨仓登记与开发前，以下 6 项产品边界需要你拍板：

1. **信息架构：主机列表“完全合并”还是“分区但同卡”？**
   - **选项 A（推荐）**：顶部一个「我连接的远程主机」统一列表展示 CodexHost + CCLink（带来源筛选徽章），下方「允许其他设备连接本机」收口入站托管。心智最简、完全消除双套列表。
   - **选项 B**：保留 CodexHost 与 CCLink 两个区块，但共用同一套 `HostCard` 交互、去掉跨两栏的列表布局。
2. **CCLink “删除主机”的默认语义与云接口空窗期策略？**
   - **选项 A（推荐）**：推动业务云提供 `deletePairedAgent`，主操作默认为**云端彻底删除主机并释放名额**，确认弹窗内同时可选“仅解除本机关联”；云接口上线前**不做假删除**，诚实提示暂不支持或引导去手机端。
   - **选项 B**：在等待云接口期间，先在 Studio 做一个“隐藏长期离线设备”的本地折叠区（不叫删除、不释放名额），云接口到位后再开放真正删除。
3. **同账号“自动补建配对”行为是否同步收口？**
   - 现有业务云在 `getPairedAgents` 时可能为新登录设备自动补建账号下全部历史主机的配对（`docs/design/cclink-host-pairing/README.md:36`）。如果不关闭或增加显式解绑标记，“仅解除本机关联”会在下次刷新复活，且新设备登录就会看到满屏历史僵尸机。**是否同意一并纳入本次跨仓变更？**
4. **主机改名的归属：云端同步 vs 先做本地别名？**
   - **选项 A（推荐）**：业务云增加 `renamePairedAgent`，改名跨手机和所有 Studio 同步。
   - **选项 B**：Studio 先支持仅本机生效的显示别名（与 CodexHost 一致），不依赖业务云排期。
5. **被控端是否允许在 Studio UI 内“重置本机托管配对”？**
   - 当前托管 Agent 授权损坏时会让用户去终端敲不存在的 `chatcc reset`。**是否同意**在「管理 Agent」里增加带强确认的「重置本机配对」按钮（调用托管包自身 `reset` 清理 `~/.chatcc`）？
6. **账号展示规范**：
   - 是否确认把设置页 CCLink 账号区统一为 `CCLink · 手机号尾号`（当云端昵称为空或等于默认占位符 `"User"` 时不直接显示 `"User"`），并复用右上角账号入口的退出二次确认弹窗？

2026-12-21 用户决定：分区展示，共用主机卡
