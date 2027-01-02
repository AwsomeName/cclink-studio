---
name: cclink-release
description: 开发会话只提交本地 main。只有独立发版会话负责同步、推送、CI 修复与正式发布。
---

# CCLink Studio 同步与发布

## 开发收尾

1. 所有开发会话在本地 main 完成任务，先做本任务必要的针对性验证，核对差异和文件归属。用户明确要求不提交时不提交。
2. 用 `pnpm deliver -- -m "说明" -- 文件…` 直接提交本地 main。只列本任务文件，排除混合改动、凭证和私人文件。报告本地 SHA 后结束。
3. 开发会话不拉取、不推送、不等待 Mac、不查询、触发、跟踪或修复 CI，不发版。不得为自己的提交启动后台检查或安排后续提醒。不运行 `--resume`、`verify:mac` 或历史提交补检。旧的 `--repair` 参数也只做本地提交。

以下操作只由用户指定的独立发版会话执行。同步请求到同步结束，只有明确要求发布时继续正式发版。

## 同步代码

1. 用 `git remote get-url origin` 核对目标为 `AwsomeName/cclink-studio`，用 `git status -sb` 查看分支、暂存区和工作区。提交或推送 `main` 前检查 `git rev-parse --git-common-dir` 返回目录下的 `cclink-release.lock`，与正式脚本及其他 worktree 共用同一把锁。写入锁被占用时等它释放，再重新获取远端并核对差异。单独的 `studio-publisher.lock` 在脚本层仅排斥其他发布，但从冻结范围到收尾完成，其他会话一律不得合并或提交到 `main`，包括等待检查和云端打包期间。
2. 获取远端分支和标签。用 `git log --left-right --oneline HEAD...origin/main` 复核双方独有提交，核对未登记提交、未提交文件、隔离工作树和补丁。保留其他会话的在途改动，禁止代为暂存。
3. 仅同步时运行 `node scripts/release/sync-main.mjs`。脚本获取最新远端，远端领先则仅快进，本地领先则对已登记提交集中验证并一次推送，最后核对两端 SHA。双方分叉或存在覆盖风险时保留现场并报告，未经授权不得合并或强推。仅同步请求到此结束。
4. 正式发布时，若远端领先，先通过同步入口快进并复核新源码，再重新启动正式入口。若本地领先，正式入口会统一检查和推送，无需先单独推送。

## CI 检查与修复

只有独立发版会话跟踪候选源码 SHA 的 main push CI 和 Mac 完整检查。失败时由该会话定位日志并负责修复。代码问题按任务路径用 `pnpm deliver` 提交修复，重新核对范围后对新候选集中验证。运行机故障恢复后可重试原检查。禁止让各开发会话分别盯自己的 CI 或补跑历史 SHA。

## 正式发布

发版门禁见仓库根目录 [AGENTS.md 的发版执行效率](../../../AGENTS.md#发版执行效率)。[正式脚本](../../../scripts/oss-release.mjs) 负责版本提交、Tag、推送及调度。

1. 用户要求等其他会话完成时，先核对相关会话的实际完成状态和提交范围。命令无法感知尚未调用交付入口的任务。核对 `pnpm deliver -- --status` 与远端，记录源码 SHA、当前版本和目标 Tag。正式入口先对已登记的本地提交合并执行专项检查，再集中推送。只有发版会话跟踪 Linux CI、Mac 全检并负责修复失败，未登记时停止。逐项报告已推送、未推送、检查中或失败、仅有补丁的范围。核对 `outputs/` 中的独立补丁和隔离工作树，补丁名称不能证明已合入。等待源码检查期间允许开发会话继续本地提交。若候选被接替或发生漂移，停下并重新核对新增提交、工作区、远端和标签，再按授权从最新 main 运行正式入口，不能自动混入未审阅内容。已有发布运行时继续跟踪，避免从另一副本重复发布。
2. 默认执行 `pnpm release -- --patch --yes`；用户指定版本时执行 `pnpm release -- --version X.Y.Z --yes`。脚本要求同一源码 SHA 的 Linux CI 和本机 Mac 完整检查都成功。缺少 Mac 结果时自动补跑，已有结果直接复用。正式发布仅签名打包作业申请 GitHub Mac，不重复本地打包或下载 DMG。需额外验证时按 AGENTS.md 的例外说明原因和价值。
3. 按调度返回的运行 ID 跟踪 `release-oss.yml` 到终态。核对工作流提交为调度时远端 main、构建源码为远端 Tag 对应的版本提交，以及同 Tag 的 Release 已公开且为稳定版。按[工作流](../../../.github/workflows/release-oss.yml)核对资产，包括 arm64 DMG、构建记录、校验和及更新 Manifest。从 Release 资产读取 DMG 下载地址。
4. 回报版本、源码与版本提交、Release 页面和直接下载链接。收尾时必须回到用户的主工作目录（`git worktree list` 第一项），用 `git status -sb` 和 `package.json` 确认它检出最新本地 `main` 且包含本次版本提交。不一致或同步有冲突时，明确报告“发版收尾未完成”并列出冲突文件，禁止改名 `main` 或把目录留在备份分支；并行产生的后续提交与本次 Tag 分开报告。临时目录在创建时就安排 `trap` 或 `finally` 清理并按 AGENTS.md 核实回收结果。

## 临时克隆与等树候选

能从主目录 `main` 直接发布就直接发布。仅独立发版会话因合并历史或未登记提交不能通过 [`pending()`](../../../scripts/release/delivery.mjs) 校验时，可按以下例外重新登记已审阅的净差异。禁止强推、改写 Tag 或绕过脚本护栏。

1. 克隆与主仓不共享锁。开始前同时核对主仓 Git 公共目录的 `cclink-release.lock`、`studio-publisher.lock`、`studio-mac.lock`，其他 `/private/tmp/cclink-release-*` 运行目录及排队、运行中的 `release-oss.yml`。有发布就跟踪原运行，其他占用等释放后复核，不抢锁。
2. 记录主工作目录 `primary`，按正式发布第 1 步审阅提交归属、净差异及未纳入内容，冻结其 `main` 完整 SHA 为 `F`。从正式仓库克隆 `main` 到 `/private/tmp/cclink-release-<runId>/source`（手工发版自拟唯一 runId），核对 `origin` 的拉取和推送地址均为 GitHub 的 `AwsomeName/cclink-studio`，不得指向本地路径。
3. 在克隆根目录用 `git fetch --no-tags "$primary" "$F"` 取冻结对象。刷新 `origin/main` 并记为 `R`，确认干净的 `main` 正指向 `R`。`git merge-base --is-ancestor "$R" "$F"` 必须成功，否则停止，列出远端独有提交并请示处理分叉。远端漂移须重新审阅。
4. 用 `git restore --source="$F" --worktree -- .` 只还原工作区，不预暂存。将 `git diff --no-renames --name-only -z "$R" "$F" --` 按 NUL 分隔读入数组 `files`，每条仓库相对路径一个参数，删除保留原路径，改名列旧、新两条。先用 `pnpm deliver -- --plan -- "${files[@]}"` 核对基线为 `R`、树为 `F^{tree}`。空差异、受保护路径（`.git`、`.env`、`.env.*`、`.pnpm-store`、`node_modules`、`.cache`、`outputs`）、现存非普通文件或入口拒绝时停止并报告，不得漏项或伪造回执。
5. 一次执行 `pnpm deliver -- -m "登记等树发布候选" -- "${files[@]}"`，由 `commitLocal` 提交并写回执。核对 `pnpm deliver -- --status` 仅有一笔已登记的本地候选，`git show -s --format=%P HEAD` 必须只输出 `R`，`git rev-parse "HEAD^{tree}"` 必须等于 `git rev-parse "${F}^{tree}"`。不符即停。
6. 正式命令、专项检查、双端门禁及修复均从该克隆执行。修复用 `pnpm deliver` 另交，复核增量后按正式发布第 2–3 步对新 SHA 重新通过 Linux CI 和 Mac 全检。
7. 公开成功后回到原 `primary`，获取并核对 Tag 和版本提交全 SHA `V`。全程不切换、改名或重置主目录分支。记录 `H=$(git rev-parse HEAD)`，预演 `T=$(git merge-tree --write-tree "$H" "$V")`，成功后审阅 `git diff "$H" "$T"`，确认只引入修复与版本变化。用下列命令持主仓写锁复核、合并、核对树并提交，锁内禁止再调用 `pnpm deliver`。

   ```bash
   node --input-type=module - "$H" "$V" "$T" <<'NODE'
   import { execFileSync } from 'node:child_process'
   import { existsSync } from 'node:fs'
   import { mainLock, withLock } from './scripts/release/coordination.mjs'
   const [h, v, tree] = process.argv.slice(2)
   const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd()
   const check = ok => { if (!ok) throw Error('发版收尾未完成') }
   await withLock(mainLock(git('rev-parse', '--git-common-dir')), { kind: 'release' }, () => {
     check([h, v, tree].every(x => /^[a-f0-9]{40}$/.test(x)))
     check(git('worktree', 'list', '--porcelain', '-z').split('\0')[0] === 'worktree ' + process.cwd())
     check(git('branch', '--show-current') === 'main' && git('rev-parse', 'HEAD') === h)
     for (const op of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer','BISECT_LOG'])
       check(!existsSync(git('rev-parse', '--git-path', op)))
     git('diff', '--cached', '--quiet')
     git('merge', '--no-ff', '--no-commit', v)
     check(git('rev-parse', 'HEAD') === h && git('rev-parse', 'MERGE_HEAD') === v && git('write-tree') === tree)
     git('commit', '--no-edit')
     check(git('show', '-s', '--format=%P %T', 'HEAD') === [h,v,tree].join(' '))
   })
   NODE
   ```

   预演或锁内操作失败即停，保留现场和克隆，报告“发版收尾未完成”及冲突文件。实际合并冲突时保留索引与 `MERGE_HEAD`，异常交由 `withLock` 的 `finally` 释放锁，不手删锁。成功后按正式发布第 4 步核对分支、提交和版本，确认合回前的本地提交及版本提交均为 `main` 祖先后才回收本次目录。仍有未合回的独有提交时保留克隆，报告路径、大小和 SHA。

## 中断与重试

- **等待超时或连接中断**：先查远端 Tag、该 Tag 的 Actions 运行和公开 Release。仍在运行就接着监控；已经成功且资产齐全就交付链接。
- **版本推送前失败**：核对两端 SHA、已有本地版本提交及 Tag。源码 CI 失败先定位失败步骤，区分测试失败和 runner 等基础设施故障。根据原因修复或重跑原 CI，再对通过的 SHA 发布。保留独有提交和 Tag；若需破坏性清理，先取得确认。
- **Tag 已推送、发布未完成**：确认 Tag 指向预期提交且没有活跃运行。调度失败或临时故障已恢复时，用 `pnpm release -- --dispatch-only vX.Y.Z --yes` 重试原 Tag。若 `macos-15` 因容量不足未分配运行机，优先在该重试命令中加 `--macos-26` 切换托管 Apple Silicon 镜像。修复工作流后重试时，构建记录的 `sourceSha` 必须等于原 Tag 的版本提交，`releaseWorkflowSha` 必须等于复核过的工作流提交。源码修复需要新的提交与版本；已公开 Tag 保持原指向。
- 同一阻塞连续失败两次时，按项目止损规则汇报失败步骤、日志链接和可行的替代路径。

接下来三次正式发布在交付消息中简记因 HEAD 漂移重启的次数、重复本地验证次数、临时目录残留。单列可查到的 CI、runner 或公证等待时间，用于复核流程效率。
