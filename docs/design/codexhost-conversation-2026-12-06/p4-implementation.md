# CodexHost 远程项目 P4

> **现状（2026-12-14）：一台电脑上的真机验收已通过，见文末。** 下文“待执行”是写作时的状态；未验项以文末为准。

## 源码核对与实现

0.37.1 的 Office 服务支持 doc/docx、xls/xlsx、ppt/pptx，转换器和跨机代理默认超时分别为 60 和 65 秒。缺服务、引擎未就绪、转换失败和超时均可降级。[源码核对，未实测](../../research/codexhost-local-test-2026-12-06.md)

- 从树打开 Office 文件时，主进程复用 P2 的文件作用域、stat 和真实路径围栏。源文件与转换结果均沿用 P2 二进制预览的 10 MiB 上限，响应流也限制总大小。返回的真实路径、版本、字节数、结束标志与 PDF 文件头通过检查后才交给已有 PDF.js 查看器。原件下载沿用 64 MiB 上限。
- 同一 epoch 内，快照追加的用户消息显示「同步追加」。首次加载历史无角标。旧审批从新快照消失后显示审批标题与结束提示。按规格第一部分修正 2，界面不猜测使用 Web 还是手机，也不凭卡片消失推断同意或拒绝。结果未知时可直接刷新当前项目文件树。清理会话时主进程再次确认远端报告 Thread 不存在，再移除 Studio 本地索引。
- 设置内的框架报告和完整诊断复用主进程日志快照入口，按配置顺序显示每台 Host 的连接状态、最近 manifest 版本、事件流 epoch（无游标时取 manifest）、文件与 Office 能力、当前监听周期的重试次数。未取得的信息显示问号。报告采集仅访问已有状态，版本和 epoch 校验格式，机器别名、地址、路径、消息、命令和文件字节均不参与格式化。

## 两步真人验收（待执行）

1. 在 Host 0.37.1 的测试项目放入含两页内容的 DOCX、XLSX、PPTX、损坏的 Office 文件、超过 10 MiB 的文件和指向项目外文件的符号链接。用 Studio 打开该远程项目，逐个点击前三个文件，核对内容、翻页和缩放。打开损坏文件、超限文件，再用缺转换引擎的主机打开正常文件；核对失败原因和「下载到本机」，下载原件后比对。根外链接不得显示内容。切至本地项目，确认编辑器仍可工作。
2. 在 Studio 的同一远程会话与 Web 或手机之间切换，用无敏感信息的唯一测试字符串分别标记消息、需审批的命令和测试文件。在另一端追加消息和应答待审批，观察 Studio 同步标识、审批标题及无法重复应答。断网后重连并核对状态及重试计数；遇到「结果未知」时点击刷新并对照文件树。在「设置 → 运行状态与诊断」刷新、复制脱敏报告，私下搜索测试字符串和当前令牌片段，只记录命中数量，预期全为零；核对版本、epoch、能力和连接状态。最后在 Web 删掉该测试会话，Studio 清理本地索引后重启，确认该条目消失且其他会话仍在。

## 未实测与未验证

以上两步尚未在真实 Studio、Host 和第二个客户端上执行。跨机转换耗时、真实 Office 排版和字体、缺引擎错误、保存弹窗、同步先后顺序、重连计数与实际导出包的零泄露仍需真人验收。缺少客户端来源字段时，同步角标只能确认快照发生变化。

## 工程验证

- `pnpm typecheck`、`pnpm lint`、改动文件的 Prettier 检查和 `git diff --check` 通过。
- 全量 `pnpm test --maxWorkers=2 --testTimeout=20000` 为 5132 通过、19 跳过、1 失败。失败项是既有 Claude 子进程凭证隔离测试；本环境中独立运行系统 sandbox-exec 空操作亦返回 71（sandbox_apply: Operation not permitted）。
- CodexHost 文件、会话、界面和诊断相关定向运行 106 项通过；诊断源故障隔离补测及 Provider 复查 23 项通过，两组有重叠。

## 改动文件

- `docs/design/codexhost-conversation-2026-12-06/p4-implementation.md`
- `docs/research/codexhost-local-test-2026-12-06.md`
- `src/main/codexhost/codexhost-client.ts`
- `src/main/codexhost/codexhost-file-protocol.test.ts`
- `src/main/codexhost/codexhost-remote-provider.test.ts`
- `src/main/codexhost/codexhost-remote-provider.ts`
- `src/main/codexhost/codexhost-session-ipc.ts`
- `src/main/codexhost/codexhost-session-service.test.ts`
- `src/main/codexhost/codexhost-session-service.ts`
- `src/main/codexhost/codexhost-session-store.ts`
- `src/main/ipc/diagnostics-ipc.test.ts`
- `src/main/ipc/diagnostics-ipc.ts`
- `src/main/runtime/core-services.ts`
- `src/preload/index.ts`
- `src/renderer/src/components/workbench/PdfPreview.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostAgentPanel.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostFileViewer.tsx`
- `src/renderer/src/features/codexhost-workspace/codexhost-session-store.test.ts`
- `src/renderer/src/features/codexhost-workspace/codexhost-session-store.ts`
- `src/renderer/src/features/diagnostics/framework-diagnostic-report.test.ts`
- `src/renderer/src/features/diagnostics/framework-diagnostic-report.ts`
- `src/renderer/src/features/diagnostics/unified-diagnostic-report.ts`
- `src/shared/codexhost-session.ts`
- `src/shared/codexhost-workspace.ts`
- `src/shared/diagnostics.ts`
- `src/shared/ipc/codexhost-workspace.ts`

## 本机真机验收记录（2026-12-09，Claude）

环境：隔离安装的 CodexHost 0.37.1（127.0.0.1:4410，独立数据目录），真实 Studio（electron-vite build）。

- P1 看文件 `scripts/codexhost-remote-workspace-smoke.mjs`：7/7 通过。
- P1 对话 `scripts/codexhost-remote-conversation-smoke.mjs`：9/9 通过（真实 Codex：拒绝停轮、允许写入、Web 追加同步、停止、重启 Studio 恢复、CodexHost 退出 15 秒内离线、本地照常）。审批卡文案断言已更新为 P3 的新文案。
- P2–P4 `scripts/codexhost-p2-p4-smoke.mjs`：12/12 通过（目录浏览只显示文件夹、手填不存在目录被拒、文件名与正文搜索跳行、图片、二进制与 3 MiB 占位、下载取消不落盘且字节一致、刷新文件树、docx 真实渲染为 PDF、Claude Code 未装 CLI 时置灰、诊断含 CodexHost 状态且无令牌和正文、令牌不进 renderer）。
- 验收中修复：「浏览目录」弹窗原为无样式原生 dialog（左上角白框），已改为与应用一致的模态样式。
- Office 引擎由 CodexHost 首次使用时自行下载；下载完成前显示「对端正在下载 Office 渲染引擎」并保留下载按钮。

仍未验证：两台电脑之间的连接与断网恢复、远端装 Claude Code CLI 后的对话、提问卡片与外部 AI 审批的真实触发、临时 Thread 在 CodexHost Web 会话列表中不可见（未打开 Web 界面核对）。小问题：小项目里含链接文件时搜索也会提示「仅显示已扫描范围内的结果」。
