# 底栏 Git「一键同步（自动拉取 + 推送）」设计说明（agy）

> 日期：2026-12-07\
> 可交互效果图：[mockup.html](./mockup.html)（含交互式底栏仿真、改造前后对比、6 大核心状态卡、主进程流水线图）\
> 相关事实源：[git-source-control.md](../../features/git-source-control.md)、[git-sync-settings.md](../../features/git-sync-settings.md)、[ADR 0026](../../decisions/0026-project-sync.md)

## 1. 结论

针对已有 Git 仓库（如 `air-app`），把底栏 Git 项升级为 **「状态胶囊 + 快捷同步按钮（`⇄`）」双段结构**：

1. **工作区干净时**：点底栏 `⇄` 或弹窗蓝色主按钮，**一键串行执行 `fetch → 安全拉取 → 预检 → 非强推 Push → 重读快照`**，弹窗与底栏实时展示 3 步进度。
2. **工作区有未提交变更时**（如截图 `349 文件 · +37287 -6678*`）：**绝不静默提交或 autostash**，提供主按钮 **`提交并同步…`**，进入紧凑提交确认窗核对信息/大改动后，一次确认跑完 **`提交 → 拉取 → 推送`**。
3. **语义与细节彻底收口**：头部 `↻ 刷新本机`（离线）与上游行 `检查远端`（只读 fetch）彻底分离；修齐 `变更` 行缩进；底栏外显 `↓N ↑M`；底部直达 `项目设置 › Git 同步` 查看最近 10 条同步记录与偏好。

## 2. 一键同步执行流水线与安全不变式

主进程唯一执行入口收敛在 `GitWorkspaceService`（新增受控操作 `sync` 或扩展 `transfer`），严格遵守以下 5 条不变式：

| 阶段 | 动作 | 安全守卫 / 失败回滚 |
| --- | --- | --- |
| **0. 前置守卫** | 校验 `workspacePath` realpath == 仓库根、`activeOperations` 单仓库互斥锁、非 detached、无冲突、已配置 upstream | 脏工作区拒绝直接拉取（必须经「提交并同步…」确认提交） |
| **1. Fetch** | `git fetch --no-tags --no-recurse-submodules` 重算真实 `ahead / behind` | 离线、超时、Token 失效立即终止，保留原本地快照 |
| **2. Pull** | `ahead === 0` 时用 `git merge --ff-only`；分叉时用 `git rebase`（默认，可在本机偏好切为 `merge --no-edit`） | **冲突立即执行 `git rebase --abort` / `git merge --abort` 恢复原位**，绝不留下半成品冲突工作区，返回脱敏冲突文件列表 |
| **3. Guard & Push** | 复用现有 `inspectCclinkStudio*`、共享任务校验与敏感路径检查，通过后 `git push <remote> HEAD:refs/heads/<branch>` | **严禁 `--force`**、不删除远端 ref；Push 失败时保留已成功提交与拉取结果，允许一键重试 |
| **4. 对账与留痕** | 重跑 `getSnapshot` 更新 UI，并写入 `GitSyncEventLog`（本机最近 10 条）与 `checkedAt` | UI 只呈现主进程事实，不靠前端减数猜测 |

## 3. `/grilling` 风险拷问与待确认边界

1. **与旧文档约束冲突，需要正式修订事实源**
   - 现有 [git-source-control.md](../../features/git-source-control.md) §1/§6/§8/§12 写着“首版不做自动 Pull/Merge/Rebase”。本次用户已明确拍板允许做“一键自动拉取加推送”，实现前需同步更新 `git-source-control.md` 并在文档中明确：**仅由用户显式点击触发，冲突自动 `--abort` 回滚，严禁后台自动 Pull/Push，仍不改动 ADR 0026 中“已有 Git 仓库不做后台定时双向同步”的边界**。
2. **分叉时默认用 `rebase` 还是 `merge --no-edit`？**
   - 两者在冲突时都能 `--abort` 无损回滚；
   - `rebase` 保持线性历史（多数代码仓习惯），但在多提交已共享场景需注意不重写已推送提交（由于只对 `upstream..HEAD` 本地未推提交做 rebase，不会重写远端历史，安全性高）；
   - `merge --no-edit` 绝不改写本地 commit hash，适合非纯代码仓。
   - **建议**：默认 `rebase`（只重放未推送提交），在「项目设置 › Git 同步 › 本机偏好」提供 `拉取策略：变基（推荐） / 合并 / 仅快进` 可选。
3. **SSH 上游（`git@github.com:...`）怎么打通？**
   - 现行 `GitExecutor` 硬编码 `IdentityAgent=none` 遵守 `NO_SYSTEM_KEYCHAIN`。若常用代码仓（如 `air-app`）是 SSH remote，建议同步补齐“项目级本机 SSH 私钥文件路径”配置（只存路径、不存口令、不碰钥匙串），否则 SSH 仓库在一键同步时只能诚实降级提示去 Terminal。
4. **顺手必修的既有刷新缺陷**
   - `git-store.ts` 的 `refresh()` 在 `window.focus` 时会误清空 `selectedDiff`；
   - `StatusBar.tsx` 仍在切工作空间时调用旧 `useGitBackupStore.loadWorkspace`；
   - `useGitFetchSchedule` 切换频率会误触发一次 `workspace-enter` fetch。

## 4. 真人端到端验收清单（实现后使用）

1. **干净工作区一键同步**：本地仓库制造 `↑2 ↓3`（无冲突），点击底栏 `⇄ ↓3 ↑2`，观察 3 步实时进度，完成后 `↑/↓` 归零、远端与本地 HEAD 一致、同步记录新增成功条目。
2. **脏工作区「提交并同步…」**：修改文件并制造 >500 行删除，确认底栏弹窗出现大改动提醒；点「提交并同步…」勾选核对后一次跑完提交 → 拉取 → 推送。
3. **分叉冲突自动回滚**：本地与远端修改同一文件同一行并提交，点一键同步；确认自动中止并回滚（`git status` 干净无冲突标记、本地提交保留），弹窗列出冲突文件。
4. **部分成功断点重试**：提交成功后断开网络/失效 Token，确认明确提示“本地提交已保留、推送失败”，恢复后点「重试一键同步」成功。
5. **SSH 与离线降级**：SSH 未配私钥时诚实提示不崩溃；离线时本地查看变更和本地提交照常可用。
