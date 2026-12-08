# ADR 0046：会话 Agent 委派 agy，按项目授权文件夹

- 状态：accepted（2026-12-08 用户确认"在哪个项目就给哪个文件夹的权限"及"允许运行命令"）
- 日期：2026-12-08
- 依据：[会话 Agent 委派本机 agy · 方案](../design/agy-delegation-2026-12-07/README.md)
- 修订 [ADR 0030](./0030-curated-acp-runtimes-agy.md)：新增一种 agy 用途"会话委派"，只在该用途下放开项目文件夹。0030 对 Owner/Bot 纯文本步骤的规定不变。
- 不修改 ADR 0006：仍是固定实现的单一工具，不做通用多 Agent 编排。

## 用户验收目标

> 用户在本地工作空间 A 的会话里说"让 agy 评估一下这个目录"。agy 直接读到 A 里的文件给出评估；让 agy 修改 A 里的一份文档，文件被改写，会话里能看到改了哪些文件。让 agy 在 A 里运行一条命令（如列出文件或跑测试），命令在 A 目录下执行并在结果里列出。让 agy 去改工作空间 A 以外的文件，被拒绝并在结果里说明。切到工作空间 B 再委派，agy 只能碰 B。

## 决策

1. **授权范围 = 发起委派的会话所在的本地工作空间根目录。** 由主进程根据父会话的 `WorkspaceRef` 解析，不接受工具入参里的路径。远程工作空间（CCLink / CodexHost）和没有工作空间的全局会话不可委派，返回 `AGY_NO_LOCAL_WORKSPACE`。
2. **agy 的工作目录改为该项目根目录**（替代 `userData/acp-workspaces/` 下的空目录）。Owner/Bot 纯文本步骤仍用空目录，不受影响。
3. **权限请求按路径判定**（`session/request_permission`，依据 `toolCall.kind` 与 `toolCall.locations`）：
   - `read` / `search`：agy 在工作区内本来就不请求权限，照常执行。工作区外的读取请求一律拒绝。
   - `edit` / `delete` / `move`（仅 `edit` 模式）：所有 `locations` 经 `realpath` 规范化后都在项目根目录内 → 允许一次；任一位置在外、或没有给出位置 → 拒绝。符号链接按真实路径判断，与文件服务的 `OUTSIDE_WORKSPACE` 规则一致。
   - `execute`（运行命令）：`edit` 模式下允许，工作目录为项目根目录；`review` 模式下拒绝。**用户已接受的残余风险**：命令只能限定从项目目录启动，无法阻止命令本身读写项目外文件或联网；Studio 不做命令内容白名单。
   - `fetch` / 联网搜索：agy 不请求权限，照常执行；在工具说明和设置里提示。
   - 被拒绝的请求不再整轮取消（0030 的纯文本规则只对纯文本用途生效），而是拒绝该次操作、记入结果，让 agy 继续。
4. **不使用** `--dangerously-skip-permissions`、auto、accept-edits；每次放行都由 Studio 按上面规则逐条决定。
5. **一次只有一个写者。** 委派工具同步等待，父会话 Agent 在此期间不运行；同一会话同时只允许一个在途委派。
6. **结果回报改动。** 工具结果附 agy 改动的文件列表（来自已放行的 `edit/delete/move`）和运行过的命令，不只是文字回复。
7. **模式与开关。** 每次委派由会话 Agent 在入参里选 `review`（只读）或 `edit`（可在项目内改文件、运行命令）；用户说"评估/看看"用 `review`，明确要求"改/做/跑"才用 `edit`。设置里只有一个"允许会话 Agent 委派给 agy"开关，默认开，说明：agy 能读写当前项目文件夹、能在项目目录下运行命令，内容会发往 Antigravity 云端。不另设只读开关。

## 诊断

`agent.delegation.agy` 增记 `workspaceKey`、`permissionDecisions`（kind、判定、是否在根目录内，不记路径正文以外的内容）、`changedFiles` 数量、`commandsRun` 数量与退出码。命令正文只在结果中返回给会话，不写入诊断日志（可能含凭证）。不记 task/context/reply 正文。
