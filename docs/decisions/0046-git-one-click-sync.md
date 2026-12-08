# ADR 0046 · 底栏 Git 一键同步

2026-12-07 · 已接受

手动管理 Git 的用户希望在 Studio 内把当前分支和已有上游同步。用户选择 merge，以保留已经创建的本地提交及其标识。

- 用户显式点击「一键同步」后，GitWorkspaceService 锁定当前仓库，检查分支和上游，fetch 后根据实际历史执行快进或 `git merge --no-edit`，随后向上游分支执行普通 push 并重读状态。检查远端只执行 fetch，刷新本机只读取本地状态。
- 工作区有改动时，用户在现有提交确认窗核对文件及大改动提醒。确认后在同一把锁内先提交，再同步。单独提交仍可离线使用。
- 合并冲突时先读取冲突路径，再执行 `git merge --abort`，核对工作区和合并前的 HEAD。推送失败时保留已完成的提交和拉取，允许重试。Studio 不执行强推、rebase 或 autostash。
- 底栏支持 HTTPS 上游。github.com 的 HTTPS 认证复用 Studio 设置中的 GitHub 凭证。SSH 上游提示使用 Terminal。同步记录复用 GitSyncEventLog，不保存凭证、文件正文或提交信息。
- 本决策只覆盖手动 Git 的显式操作。后台只读检查沿用已有偏好，一键同步不增加任何后台拉取或推送，项目同步沿用 ADR 0026。
