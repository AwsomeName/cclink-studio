# “我的空间”全机访问：开发方案与进度（交接用）

> 决策见 [ADR 0060](../decisions/0060-personal-space-full-machine-access.md)，要求与验收见[开发要求](personal-space-full-access-development.md)。
> 接手者先读本页“当前进度”，再看 `git status` 和 `git diff`。不得修改 ADR；前提不成立时停下报告。

## 开发方案

1. 用真实本机 Codex 验证两个前提（`danger-full-access` + `untrusted` 仍请求审批；恢复旧会话时沙箱可放开也可收回）。
2. 主进程在 `agent-ipc.ts` 的用户发送入口签发运行级授权，经 `AgentBridge` 进入 `ToolExecutionContext`；Bot、短工作等运行丢弃它。
3. `FileService` 消费授权：放开范围，禁止写 `userData`。
4. Codex、Claude 两个后端消费授权：沙箱、边界核对、补丁、路径检查、提示词。
5. 设置项 `personalSpaceFullAccess`（默认开）、权限菜单开关、诊断字段。
6. 自动测试、`pnpm verify`、真实应用 9 步验收。

## 当前进度

| 步骤         | 状态     | 说明                                                                                             |
| ------------ | -------- | ------------------------------------------------------------------------------------------------ |
| 1 前提验证   | 完成     | 两个前提都成立，见记录                                                                           |
| 2 签发       | 代码完成 | `src/main/agent/personal-space-access.ts`；`agent-ipc.ts` 签发，`agent-bridge.ts` 对受限运行丢弃 |
| 3 文件服务   | 代码完成 | `src/main/fs/machine-access.ts`；`file-service.ts`、`relocation-batch.ts`、搬移日志              |
| 4 两个后端   | 代码完成 | Codex 沙箱与核对、Claude 路径检查、两者提示词                                                    |
| 5 设置与界面 | 代码完成 | 权限菜单开关、设置页勾选、首次提示、诊断“文件范围”                                               |
| 6 测试与验收 | 进行中   | 自动门禁通过；Codex 真实应用 9 步通过；本机 Claude 未登录，待验收                                |

## 剩余工作

1. 用户登录本机 Claude 后，在工作树执行 `node scripts/personal-space-full-access-smoke.mjs claude`（需先 `pnpm build`）。脚本使用隔离的数据和“我的空间”，会真实调用模型。
2. 内置 Claude：配置了 Studio Key 时，按开发要求的验收表手动做一遍。
3. 用户确认后提交并合入 `main`；主目录 `docs/` 下的 ADR 0060、开发要求和本页一起提交。未经用户要求不要提交、推送或发版。

## 记录

- 2026-12-16：开工。
- **代码位置**：工作树 `/Users/apple/Desktop/cclink-studio-worktrees/personal-space-full-access`，分支 `feat/personal-space-full-access`，起点 `489a53a0`。未提交的改动都在那里。
- **文档位置**：ADR 0060、开发要求和本页在主目录 `docs/` 下，未提交；合并代码时一起提交。
- ADR 0061（“自动”档由独立 AI 审核风险操作）在开工后合入 `main`。ADR 0060 已对齐：删除类不再一律弹确认，按权限模式处理。
- 前提验证（真实 Codex 0.178.0-alpha.5，临时目录）：`danger-full-access` + `untrusted` 下，命令和补丁都发来审批；拒绝 `rm` 后文件仍在；`curl` 可联网。恢复旧会话时，沙箱随新参数从目录内放开到全机，也能从全机收回到目录内。注意必须等旧进程退出再恢复，否则报 `already has an active writer`。
- 设计定稿：授权放在 `trustedWorkspace.machineAccess = { protectedRoots }`，由主进程签发。各模块已统一传递 `trustedWorkspace`，所以文件服务无需新增第二条通道。`protectedRoots` 目前只有 `userData`，只挡写入。
- 搬移日志的坑：旧校验发现工作空间外的路径会把整个日志判为损坏。全机搬移的条目现在带 `machineAccess: true`，只对它放宽；普通条目不变。
- 界面端 `fileTreeRelocationProjection` 只刷新本工作空间内的目录，否则跨目录搬移会一直停在“待恢复”。
- 已知限制：`editor_move` 用 rename，不能跨磁盘卷；跨卷时 Agent 需用命令。CAD、`agy` 委派等自带目录检查的模块未放开。
- `pnpm verify` 各步通过（6492 个测试）。本机 ESLint 会超出 Node 默认 2GB 堆，需加 `NODE_OPTIONS=--max-old-space-size=6144`，与本次改动无关。
- 复查补漏：改名和移到废纸篓原来只查父目录，获授权后可把 Studio 数据目录的上级整个移走；已在 `validateEntryPath` 统一拦住。
- AI 审核与确认卡片：获授权时告诉审核员用户已允许全机范围；卡片显示工作空间外的完整路径（原来只显示文件名）。
- 2026-12-16 Codex 真实验收（隔离数据，真实模型）：9 步全部通过，含自动档 AI 审核删除、确认档拒绝后文件仍在、关闭后原会话收回、重启后恢复、普通项目仍受限。第 7 步中 Codex 自行放弃、没有真正调用文件工具；工具本身会拦住由第 8 步和单元测试证明。
- 本机 Claude：`auth status` 显示未登录，验收未能进行；目前只有自动测试覆盖。
- 完整测试有一轮出现 2 个失败（`ipc-contract` 5 秒超时、`codex-recovery-ipc` 临时目录清理），均为机器繁忙所致，整套重跑 6492 个全过。
- 已知不足（原有行为，未改）：命令行删除的确认卡片写“脚本或命令内容已隐藏”，用户看不到删的是哪个文件。全机范围下影响更大，建议另行决定。
