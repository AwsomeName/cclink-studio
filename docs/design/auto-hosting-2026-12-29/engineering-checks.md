# 自动化前后端托管一期工程验证

2026-12-29，基线 `b73ac9a1e`，分支 `codex/auto-hosting-phase1`。本记录只覆盖开发会话的本地检查。真实 Cloudflare 和模型验收留在[验收表 §4](development-plan.md#4-验收)。

## 用户复验

1. 在普通本地项目 A 选择「前端 → 添加页面」，输入 `web/demo.html`。在「源码」中修改，点「用浏览器预览」。核对预览更新、源码和预览各一个标签、左侧只有一行。切换窄屏和桌面，再重启检查恢复。
2. 登记本地开发地址，重复打开、修改地址、移除登记。核对地址变更后打开新页面，移除不删除文件。登记地址会完整写入项目的 `.cclink-studio/frontends.json`，不要填带凭证的地址。助手上下文省略查询串和片段。
3. 切换前端、后端、普通文件和另一个项目 B，核对两个专属会话、草稿和服务列表的归属。手动切换会话应生效。普通 HTML 使用既有文件工具，受保护的 `应用/` 仍由专用 Agent 修改。
4. 从「后端 → Cloudflare」配置独立测试账户，关联指定 Worker，核对版本、流量、日志和用量。取消一次审查，确认无新增运行。再次审查并提交一次，核对工作流、健康检查与流量版本。回滚一次，核对版本和运行数。打开另一份审查后切去 B 再返回，旧审查不可用。
5. 在「后端 → 本机后台服务与任务」检查原有依赖、留驻选项、启动和停止、任务取消。Google Cloud Run 只能阅读二期说明。

## 单测和静态检查

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm typecheck:web
pnpm exec eslint src/renderer/src/features/hosting/HostingSidebar.test.tsx
pnpm exec eslint $(git diff --name-only --diff-filter=AMR b73ac9a1e | grep -E '^src/.*\.tsx?$')
git diff --check b73ac9a1e
pnpm exec vitest run --maxWorkers=2 --testTimeout=60000 --hookTimeout=60000 ActivityBar.test capability-layout.test ui-store.test tab-store.test tab-workspace.test close-tab.test src/renderer/src/features/tab-recovery personal-diary-navigation.test src/renderer/src/features/hosting src/renderer/src/features/cloud-services src/main/cloud-services src/main/project-frontends src/main/ipc/ipc-contract.test.ts src/renderer/src/features/agent-conversations WritingPage.test VideoEditor.test tab-context-actions.test SourceTextEditor.test open-local-path.test use-workbench-bounds.test WorkbenchContent.test ContentPresentationBar.test tool-host.test automatic-access-policy.test space-protection.test personal-space-access.test settings-domain-sync-adapters.test src/main/personal-app src/renderer/src/features/personal-app workspace-state.test workspace-state-codec.test browser-view-bounds.test WorkspaceSettingsForm.test agent-permission-mode-menu.test
STUDIO_SPACE_NATIVE=1 VITE_SESSION_LAYOUT_CHROME=1 pnpm exec vitest run --maxWorkers=1 --testTimeout=60000 --hookTimeout=60000 space-protection.test project-sessions-remote.test project-frontends WorkbenchContent.test src/renderer/src/features/personal-app
pnpm exec vitest run --testTimeout=60000 HostingSidebar.test
```

- Node 和 Web 类型检查通过。受影响的 TypeScript 文件 ESLint 通过，新增的侧栏测试也已单独核对。修改的 12 个脚本通过 Node 语法检查。
- 95 个文件，1314 项通过，7 项按默认配置跳过。启用原生权限与 Chrome 检查后，7 个文件 70 项通过，覆盖上述全部跳过项，并包含新增的受保护目录创建测试。真实 Codex 配置测试不发送模型请求。
- 单独补测后端侧栏，1 个文件 1 项通过。三个服务只发出本地列表请求，其他项目的变更不触发读取，切走后未完成的查询不覆盖新项目。多轮结果有重复，不相加。
- 权限核对覆盖固定会话工具列表和调用、完全访问生产目标模拟派发、自动与严格档、切档后下一轮、禁用、跨项目 ID 和目录保护。旧的严格绑定结构拒绝额外平台字段。Google 没有可调用的提供方。

## Electron 场景

```sh
export CAP_SMOKE_DIR="$PWD/.cache/hosting"
pnpm smoke:sidebar-nav
export DIARY_BUILD="$PWD/.cache/diary-build"
node scripts/frontend-hosting-smoke.mjs
node scripts/cloud-services-smoke.mjs
node scripts/nav-entries-smoke.mjs
node scripts/registered-application-smoke.mjs --navigation
node scripts/project-app-smoke.mjs
node scripts/workspace-tasks-smoke.mjs
node scripts/custom-workspace-smoke.mjs
node scripts/custom-work-smoke.mjs
node scripts/promotion-writing-smoke.mjs
node scripts/managed-site-smoke.mjs
CCLINK_STUDIO_SMOKE_RUN_DIR="$CAP_SMOKE_DIR/dev-ui" node scripts/ui-smoke.mjs --activity-bar-only
CCLINK_STUDIO_SMOKE_RUN_DIR="$CAP_SMOKE_DIR/dev-toolbar3" node scripts/ui-smoke.mjs --browser-toolbar-only
for name in restore tab-recovery media-production; do
  CCLINK_STUDIO_SMOKE_RUN_DIR="$CAP_SMOKE_DIR/dev-$name" node "scripts/$name-smoke.mjs"
done
```

- 侧栏、项目入口、原自定义空间、后台任务、视频、推广写作通过。自定义能力的旧布局迁移、重置、旧版结果和重启恢复均通过，核对了临时打开和常驻两种状态。工作台启动恢复 4/4，最近关闭恢复 7/7，活动栏 3/3，浏览器工具栏 5/5。最后一组在改名期间遇到 Vite 旧路径，重试又发生启动超时，停止并行构建后单独复跑通过。侧栏曾等待推广稿选中超时，最终构建复跑通过。
- 项目应用复跑通过。换仓库地址后从前端侧栏进入，核对原批准失效及重新批准后的恢复。普通项目与自定义空间的 Git 场景使用隔离临时仓库和本地模拟传输。旧空间验证了取消切换时保留草稿、浏览器和当前目录，坏源码保留可用版本，前端与本机后台操作分离。
- 前端在真实 Electron 中验过创建、双标签复用、源码保存、390px 视口、页内导航、超宽内容、手调 30% 后恢复适宽、桌面宽度和重启。核对了 Chromium 视口、页面缩放和 visual scale。登记地址使用回环 HTTP 测试服务器。
- 云服务使用真实 Electron、主进程和隔离的 Git 项目，Cloudflare 与 GitHub 返回模拟响应。首次设置回到向导、关联、取消、切项目导致审查失效、部署、脱敏日志筛选、用量、草稿、回滚与 Google 只读说明通过。累计派发依次为 0、1、2。没有操作真实云账号或工作流。
- 已登记应用的导航模式覆盖系统进程与部署核对、复用原前端标签和仅连接服务。缺少预构建的 `LOCAL_APP_FIXTURE`，未运行带业务登录的完整模式。
- 托管站点脚本因未配置 `MANAGED_URL` 在第 25 行校验失败。此脚本需要已授权的真实 GitHub 适配仓库和对应发布包，未执行真实下载、安装、独立数据库和启停验收。

## 合入检查

- ADR 0104 保留 proposed 状态。旧客户端可能不认识新标签。保留旧布局和云服务记录样本，以便升级回归。
- 与 HTML 自定义能力分支协调侧栏、常驻顺序、Tab 和最近关闭恢复、工作台内容、IPC 清单、preload、运行时装配和工具授权测试。保留其独立的信任校验，避免把自定义能力页面当作普通 HTML 自动启动。
- 真实模型修改、真实测试 Worker 的平台回执、健康检查和回滚仍需单独验收。开发期间本地 main 继续前进，合入前复核 ui-store、对应测试和统一导航文档。仅验证指定的本地范围，未查询 CI 或执行整机发版检查。
