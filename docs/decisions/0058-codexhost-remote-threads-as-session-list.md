# ADR 0058：CodexHost 远程项目列出远端全部用户会话

- 状态：accepted（2026-12-15 用户确认方向：默认展示远端当前项目的全部正常用户会话，并能接续）。
- 修订 [ADR 0045](./0045-codexhost-remote-workspace.md) 的 §3（会话索引）、§4（借用作用域的核对方法）、§6（方法放行）、§7（同步），并撤销其「不做：列出 Codex Desktop 的全部历史会话」。0045 其余决定不变。
- 协议依据：[CodexHost 0.41.0 会话协议实测](../research/codexhost-thread-list-test-2026-12-15.md)。

## 用户验收目标

> 在主机 B 的 Codex Desktop 里建一个项目会话。主机 A 的 Studio 打开这个远程项目，直接看到该会话，能查看历史并继续发送；回到 B 能看到 A 追加的消息。全程是同一个 Thread。

## 问题

0045 让会话列表只来自本机 `codexhost/sessions.json`，即 Studio 自己建过的会话。同一个远程项目在 Codex Desktop、CodexHost Web、手机或另一台 Studio 上的会话都看不到，跨设备接续不成立。

实测还发现两件 0045 没有覆盖的事：

1. **Codex 的每个 Thread 同一时间只允许一个进程写入。** 独立运行的 Codex Desktop 打开着某个会话时，CodexHost 发送会得到 `already has an active writer`；反过来，CodexHost 载入了会话，Desktop 也写不进去。
2. **`snapshot` 不是只读的。** 它会让 Host 先 `thread/resume`，从而占住写入权，闲置约 10 分钟后才释放。用 snapshot 逐个预览列表，会把用户在 B 上的会话逐个锁住。

## 决策

### 1. 列表来自 `thread/list`，CodexHost 是唯一事实源

- 调用 `thread/list{cwd, sortKey:'updated_at', sortDirection:'desc', archived:false}`，每页 50 条，用 Host 返回的游标继续加载。列表显示 Host 给出的标题、时间和状态，不限制创建客户端。
- 本地文件只承担三种职责：
  - `sessions.json`：来源标记（哪些由本机 Studio 创建）和它们的运行时；
  - `session-notes.json`：Studio 侧的改名、备注、归档和隐藏；
  - `remote-threads.json`：上次列表的缓存（标题、时间、运行时，每个工作空间最多 100 条，0600），只在离线或首次请求返回前使用，并在界面上标明。
- 不再使用 `manifest.projects[].threadIds` 作列表：它只含登记过的会话，实测 8 条对 26 条。
- Host 不支持 `thread/list` 时，回退到本机 Studio 创建的会话，并说明原因。

### 2. 只显示当前项目的用户会话

- 由 Host 按 `cwd` 过滤（Host 能处理尾部斜杠、大小写和符号链接别名）。返回的 `cwd` 与工作空间路径不同时，先用一个不存在的目录探测 Host 是否真的执行过滤；没有执行就只接受完全相同的路径。
- 排除：`ephemeral`、有 `parentThreadId` 或 Agent 角色的子线程、`source` 为子 Agent、`threadSource` 不是 `user` 的线程、没有标题也没有首条消息的原生线程（文件树临时钥匙属于此类），以及 Studio 自己的 Bot、定时任务和连通性测试会话。
- 渲染层给的会话 id 必须已在某个工作空间的列表或 Studio 索引里，否则主进程拒绝；读取时再次核对 Thread 的 `cwd`。

### 3. 查看不占写入权，发送才占

- 先 `thread/read`。Host 没有载入（`notLoaded`）时，用 `thread/turns/list` 读内容；已经载入时才用 `snapshot`，因为审批和提问只在快照里。
- 文件作用域核对 `cwd` 时同样改用 `thread/read`。
- 发送前读一次 `snapshot`（此时取得写入权），并据此判断：
  - 另一端持有写入权 → `BUSY_ELSEWHERE`，提示到那一端切换到别的会话或退出，草稿保留；
  - 已有一轮在执行 → `BUSY`，由界面放入队列。Host 会把并发的第二条消息并入当前一轮，不能直接发；
  - 当前权限不是只读或工作区写入，或 Host 没有说明权限 → `UNATTENDED`，告诉用户 AI 可能不逐次审批，确认后才发送，每个会话在 Studio 一次运行中只问一次。
- 始终对原 Thread 调用 `turn/start`，不 fork、不复制、不新建。

### 4. 同步：事件为主，轮询兜底

- CodexHost 内发生的变化走现有事件流。
- 独立的 Codex Desktop 写入**不产生事件**，所以在有打开的 CodexHost 工作空间且在线时，每 5 秒用 `useStateDbOnly` 读列表前 10 条，每 60 秒完整读第一页。只有变化的会话才通知渲染层。工作空间关闭或离线时停止。
- 另一端正在执行时，Host 把这一轮报告成 `interrupted` 且没有结束时间。最近有活动的显示为「可能正在另一端执行」，不显示成「已中断」，并随轮询刷新直到结束。

### 5. 方法放行的变化

只读类增加 `thread/list`、`thread/read`、`codexhost/thread/ownership/list`。对话类不变。仍然禁止删除、归档、改名远端 Thread 和修改权限。

## 考虑过的替代方案

- **`codexhost/thread/catalog/read`**（Web 侧栏用）：按原生游标返回整台电脑的行，还要自己筛项目，信息暴露更多。放弃。
- **发送被占用时自动 fork 一个新会话**：会得到新的 Thread ID，违反接续目标。放弃。
- **手动导入会话**：多一步操作，也会形成第二份会话清单。放弃。
- **事件触发、不轮询**：看不到独立 Codex Desktop 的变化。放弃。

## 风险

- 写入权由 Codex 控制，Studio 无法主动释放。A 发送之后，CodexHost 会继续持有该会话约 10 分钟；这期间 B 的独立 Codex Desktop 能读到内容，但不能发送。通过 CodexHost 启动的 Desktop 与 Host 共用写入者，不受影响。
- Codex Desktop 放在独立 worktree 里的会话，`cwd` 不等于项目目录，不会出现在列表里。
- Studio 内部会话靠提示词开头识别；另一端 Studio 版本不同时可能漏掉个别内部会话。

## 回收

Host 将来提供按项目的变更事件时，删除轮询。Host 提供释放写入权的方法时，在一轮结束后主动释放。

## 修订：协作派生按父子展示（2026-12-25，用户确认）

用 `codexhost delegate` 派出的子会话是用户可以打开、续聊和审批的正式会话。它们挂在父会话下面，不再与父会话平铺。

### 实测（CodexHost 0.55.0，只读）

- `thread/list` 和 `thread/read` 有 `parentThreadId` 字段，但派生会话的值也是 `null`。`ownership/list` 与 `inspect` 不含父会话。
- `codexhost/thread/tree/read` 返回 `parents`（子 → 父）和 `handoffs`。当时的 14 条父子关系与 CodexHost CLI 的记录全部一致，最深两层。关系变化时有 `codexhost/thread/tree/changed` 事件。
- `parents` 只含派生记录。Codex 原生子 Agent 不在其中。Host 会省略在它那边置顶的子会话。
- 由外部程序发起的派生（CLI 中显示为 `client:<name>`）**在这个通道没有返回**。
- 独立 worktree 中的派生会话不会出现在项目的 `thread/list` 里，但可以按 ID `thread/read`。

### 决定

- 只读类增加 `codexhost/thread/tree/read`。这是归属的唯一依据，不按标题、时间或目录猜测。方法不存在或读取失败时，列表照常显示，只是不分组。
- 关系先转成不透明的会话键再交给渲染层。渲染层拿不到原始 Thread ID、父会话以外的整机关系和 worktree 路径。关系只留在内存，不写入 `remote-threads.json`。
- §2 的过滤不放宽。带 `parentThreadId` 的线程，仅当它与 Host 派生记录中的父会话相同才显示。`ephemeral`、子 Agent 角色和来源、文件树临时线程仍然隐藏。
- 「worktree 会话不出现在列表里」仅对派生会话例外：Host 记录的父会话已在本项目列表中，且目录是 CodexHost 为同名仓库建的 worktree，才按 ID 读取。每次最多 30 条。渲染层只收到 worktree 名称。
- 展示时先合并接手，再挂派生，所以父会话换算力位后子会话不会断开。多层派生只缩进一级，孙会话标出直接父会话。父行收起时显示待确认、运行中、未读或派生数量。
- 父会话已归档或不在当前列表时，子会话独立成行并标「派生」。Host 没有返回关系的外部派生会话显示为普通会话。

### 已知限制

- 重启或离线时，在重新核实关系前，相关会话会暂时分行显示。
- 用 `CODEXHOST_WORKTREES_DIR` 改过位置的 worktree 不识别。
- 本地会话和 CCLink 远程会话目前没有派生关系的数据来源。它们使用同一分组模型，将来有数据即可显示。

## 修订：项目会话派生展示以 3 层为限（2026-12-27，用户确认）

本节取代上一节中「多层派生只缩进一级，孙会话标出直接父会话」的展示规则。先合并接手、再按实际派生关系分组的顺序不变。

- **最多缩进两级。** L1 主会话在顶层，L2 一级派生缩进一级，L3 二级派生缩进两级。L4 及更深会话与 L3 对齐，归入所属 L2 分支。行尾用短签标出直接父会话的实际层级，例如 L4 显示 `↳ L3`，悬停可查看直接父会话。
- **两级独立折叠（2027-01-01 修订）。** L1 和有后代的 L2 默认折叠，只有用户点箭头或摘要才改变选择。新派生、置顶和任务状态变化不触发展开。搜索或状态筛选只临时展开命中路径。手动选择仅保留在内存中。收起后，右侧胶囊统计全部隐藏后代，按「待确认 > 运行中 > 未读 > N 派生」显示优先级最高的一项及数量。
- **分支排序与筛选。** L2 分支按自身及全部后代中的最高置顶序、最新时间排序。搜索或状态筛选命中 L3 或更深会话时，保留「L1 → L2 → 命中会话」并展开对应分支。
- **跳转与窄栏。** 顶部关联条展示从根会话到直接父会话的完整路径，各级均可跳转。跳转和选中会话均保留列表的折叠状态。左栏宽度小于 240px 时收紧缩进并隐藏次要短签，优先保留标题。
- **共用实现。** 左栏 `ProjectSessionsDock` 与右栏 `ProjectSessionList` 共用 `session-groups` 投影、`SessionGroupView` 视图和展开状态。显示层级封顶不改变直接父子关系，整组归档时仍先归档后代，再归档父会话。
