# 本地会话委派：架构评审结论与完整补齐路线（2026-12-28）

> 关联决策：[ADR 0099](../../decisions/0099-local-session-delegation.md)｜验收基线：[README.md](./README.md)
> 评审来源：Architecture Advisor (Carbon) 独立评估 + 风险校核｜状态：**用户已全部采纳，进入整体方案设计与分里程碑交付**

---

## 一、大方向结论：为什么不“全面切到 CodexHost”，而是在 Studio 补齐核心能力？

1. **架构宪法与零依赖启动红线（ADR 0006、`docs/architecture.md`）**
   - Studio 必须保证单仓库、开箱即用、免外部常驻依赖；主进程 Agent 域是本地会话、工具循环、权限与终态的唯一运行事实源。
   - 若“装了 CodexHost 走 CodexHost，没装走 Studio”，会形成两套本地会话实现，违反「同类产品逻辑必须共用一套实现」。
2. **本地工具链与统一权限不可割裂（ADR 0045 / 0062 / 0066）**
   - Studio 本地会话挂载内嵌浏览器（Playwright CDP）、文档编辑、CAD（KiCad/Gerber）、Android ADB、数据源、WebAffair 等全套本地 MCP 工具，并由 `PermissionManager` + `AgentToolAuthorizationBroker` 统一执行三档授权。
   - CodexHost 远程/接管模式无法统一承接这套本地 MCP 工具和三档授权（ADR 0066 已在 12-25 移除 CodexHost 本地接手）。强行双向回调会制造双主与审批冲突。
3. **存储、分段交接与 Bot 生态延续性（ADR 0057、Bot Supervisor）**
   - 本地会话采用单会话分片存储，支撑多 AI 后端无缝分段交接和项目 Bot 督导；外迁至 CodexHost 会打断现有存储与协作链路。
4. **工程性价比**
   - 现有 `src/main/session-delegation/` 仅约 980 行，且 `src/main/bot-supervisor/bot-worktree-manager.ts`（326 行）已实现安全 Git Worktree 管理。体验差距集中在编排层，增量补齐成本远低于更换底座。

---

## 二、逐项能力取舍与约束

| # | 能力项 | 阶段 | 决策与落地约束 |
|---|---|---|---|
| 1 | **`studio_delegate_list`**（同项目会话发现） | P0 | 只读列出同一 `workspaceKey` 下未归档普通用户会话（ID、标题、harness、状态、父子关系），严格排除 Bot / 交办 / 专用会话。 |
| 2 | **`studio_delegate_watch`**（显式监听 & `watch-all` 聚合） | P0 | `start/send` 新增 `watch?: boolean`（默认 `true`）；新增 `studio_delegate_watch(sessionIds, mode: 'all' \| 'each', unwatch?)`。支持监听同项目已有会话；`all` 模式等全部终态后聚合叫醒 1 次（任一失败或待用户处理提前触发）。 |
| 3 | **叫醒配额与异常熔断**（重构原 5 次硬上限） | P0 | 用户在父会话主动发言重置配额；`watch-all` 聚合计 1 次；单轮自动叫醒上限放宽至 **12～15 次**；引入异常熔断（连续 2 次子会话 `failed` 或短窗口如 2 分钟内自动叫醒 > 4 次立即熔断转系统通知）。 |
| 4 | **子会话提问 & 父会话代答** | P0 | 不新增独立 `answer` 工具。本机 Codex/Claude 已有技术问题直接文本输出结束本轮的机制；只需在 `origin: 'session-delegation'` 委派轮次下对内置 Claude 也禁用 `AskUserQuestion`，统一由子会话文本提问 → 叫醒父会话 → 父会话 `studio_delegate_send` 代答。权限审批卡仍严守宪法，仅真人可处理。 |
| 5 | **子会话独立 `worktree` 隔离** | P1 | 将 `BotWorktreeManager` 下沉为公共 `WorkspaceWorktreeService` 复用；`studio_delegate_start` 支持可选 `worktree`（分支短名）与可选 `base`，快照返回 `{ path, branch, base }`，不自动合并。**关键边界**：必须统一 worktree 路径与主仓库的同项目归属核验，并明确生命周期/清理策略，避免残留孤儿分支；侧栏展示 worktree 徽章，不新增顶层项目条。 |
| 6 | **同项目对等互派（A ↔ B）** | P1 | 解耦“新建子会话树（仍限 3 层防窗口裂变）”与“已有普通会话互发 `send`/`watch`”；运行时改用**在途等待环检测**防死锁。**关键边界**：参与互派的会话链路必须**共享同一份自动叫醒配额与速率熔断**，防止双 AI 无用户干预下无限乒乓烧额度。 |
| 7 | **跨重启提示（不自动自启）** | P1 | 退出回收子进程、重启绝不自动启动 AI（跨重启长监督归项目 Bot Supervisor）。普通会话仅对 `outcome === 'restart'` 的记录在父会话展示静态续接提示条，由用户手动点击触发汇总。 |

---

## 三、交付与协作治理模式

1. **整体开发方案**：由 Opus 基于仓库最新代码产出分里程碑的详细技术与验收方案（落盘至本目录 `implementation-plan.md`）。
2. **方案验收**：派独立 Codex 核对代码事实、接口可行性、安全与边界漏洞，提出修订意见并完成方案定稿，经 agy 确认后进入开发。
3. **逐里程碑监工流水线**：由指定 Opus 担任监工，按里程碑顺序推进：
   - 每个里程碑派一个**全新 Codex** 完成开发、针对性测试与本地 `main` 提交（`pnpm deliver`）；
   - 开发完成后，监工派一个**全新 Codex** 做独立验收并修复发现的问题（**仅限 1 轮**）；
   - 验收闭环后继续下一里程碑，直至 P0 + P1 全部补齐。
4. **工作区纪律**：工作区若存在其他会话的未提交改动，所有任务必须只触碰和提交本任务清单内的文件，严禁动用无关文件，严禁 fetch / pull / push 或查询 CI。
