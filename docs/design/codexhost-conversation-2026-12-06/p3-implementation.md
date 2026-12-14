# CodexHost 远程项目 P3

> **现状（2026-12-14）：部分真机验收已补做，** 见 [P4 实现记录末尾](p4-implementation.md)；跨两台电脑、Claude Code 对话和提问卡片的真实触发，未见补验记录。

## 实现与协议边界

源码依据为本机 npm 缓存的平台包 0.37.1。协议、CLI 权限和取消语义均为源码核对，未实测。[核对记录](../../research/codexhost-local-test-2026-12-06.md)

- 用户复制对端登录链接，在添加主机或更新连接弹窗点击粘贴。主进程读取剪贴板，renderer 仅持有预览编号和脱敏结果。手填模式同样由主进程粘贴令牌。原位更新先验证 manifest 和机器身份，沿用机器卡片、项目和会话索引；旧记录缺少设备标识时仅允许更新相同地址。
- 本机发现、读取本机 ready 文件和本机登录链接仍只认 loopback。本机凭据不能用于远程接入。另一台电脑可使用受支持的局域网、Tailscale 或 HTTPS 地址，公网明文 HTTP 被拒绝。
- 跨机可选清单项目或手填绝对路径。仅本机允许浏览主目录和提前检查手填路径，原因是 dirs 返回的目录可能是符号链接。跨机通过匹配项目的历史会话或按指定 cwd 建立的临时作用域读文件，主进程限制目标和返回的真实路径；若项目根本身是别名且真实路径落在字面根外，须用对端真实绝对路径打开。文件树、预览、搜索、下载均保持只读。仅支持 POSIX 目录。
- 每台机器复用一条事件流。重连接续 epoch/after，收到 hello 后刷新快照。快照只含最近五轮，主进程按游标补齐并去重，短时复用历史页，重连后重新读取。单次历史回填上限 64 页、16 MiB，异常或超限在 UI 提示，读取失败保留已有画面。401 停止重试，可在会话横幅更新当前机器链接。
- Claude Code 由远端 plugins/list 和 inspect 核验，就绪才允许建会话，权限模式固定 default。菜单可刷新。Studio 本地 Claude 和 Bot 不参与。外部审批仅呈现单次允许和拒绝；拒绝按 Host 提供的 schema 应答。只有原生 cancel 标注停止本轮。
- 提问卡片支持文本、单选、多选及允许的补充回答。主进程复核仍待处理的问题、epoch、必答项及可选值，再提交回答。私密或无法解释的问题引导至 Web；卡片等待、消失及轮次结束均以 Host 快照为准。

## 三步真人验收（待执行）

准备两台互通的电脑。A 运行本分支 Studio；B 运行 CodexHost 0.37.1 并开启远程连接。B 的测试项目准备普通文本、图片和指向项目外的符号链接，使用可丢弃的测试文件验证审批。准备远端可运行且已登录的 Claude Code CLI、agy CLI，以及可对照的未安装 Claude Code 环境。凭据只通过剪贴板传递。

1. 在 B 复制登录链接，在 A 的「设置 → 远程设备与主机 → 添加主机」点击粘贴并验证。选 B 的项目，打开文本和图片，搜索并下载一个文件；手填路径也应能打开，根外链接应被拒绝。开启对话后要求修改测试文件，分别拒绝和允许。断开 A 网络至少 20 秒，观察重连中、离线；在 B 的 Web 同一 Thread 继续六轮并记下各轮内容。恢复 A 网络后核对已连接、轮次数量、顺序、内容和唯一性。另重启 B 的 Host 核对 reset 恢复，并切换 A 本地项目编辑、启动 Terminal。
2. 在 B 重新生成远程令牌，在 A 的原会话发消息。看到令牌失效后点击「更新登录链接」，先用其他机器的链接确认被拒，再粘贴 B 的新链接。核对卡片、打开的项目和会话 id 保持一致，历史仍可见，下一句正常发送。不要将链接、令牌或文件内容复制到测试记录。
3. 在 A 新建会话并刷新 AI 状态。在未装 CLI 的对端确认 Claude Code 置灰，在已就绪的 B 选择 Claude Code。让它使用交互式提问工具给出选项并追问文本，填写后提交；确认 Web 同步、轮次推进。分别在 Claude Code 和 agy 请求一个需审批的工具操作，先拒绝再请求并仅本次允许，核对工具效果及最终轮次状态；原生 Codex 的 cancel 应标为拒绝并停止本轮。再在 Web 抢先回答或重启 Host，旧卡不能重复应答。

## 验证边界

以上三步未在真实 Studio 与 Host 组合上执行。CLI 登录状态、权限提示、代理静默断流时延、长历史与大文件延迟、系统剪贴板和保存弹窗、日志及诊断包的实机脱敏均待验证。系统报告断网或事件流明确断开后开始计算离线时间；只丢弃 TCP 包且系统仍报告联网时，等待流空闲超时可长于 20 秒。

## 工程验证结果

- `pnpm typecheck`、`pnpm lint`、改动文件的 Prettier 检查与 `git diff --check` 通过。
- 最终全量 `pnpm test --maxWorkers=2 --testTimeout=20000` 为 5126 通过、19 跳过、1 失败。其中 CodexHost、连接剪贴板与会话界面相关 94 项全部通过。IPC 清单和本地 ACP 取消用例在最终全量运行中通过。
- 唯一失败为既有 Claude 子进程凭证隔离测试，期望退出码 0，实际 71。独立运行系统 sandbox-exec 的空操作也得到 sandbox_apply: Operation not permitted。应用的凭证隔离逻辑未作调整。

## 改动文件

- `docs/decisions/0045-codexhost-remote-workspace.md`
- `docs/design/codexhost-conversation-2026-12-06/p3-implementation.md`
- `docs/research/codexhost-local-test-2026-12-06.md`
- `scripts/codexhost-paste-link-smoke.mjs`
- `src/main/codexhost/codexhost-client.ts`
- `src/main/codexhost/codexhost-connection-store.ts`
- `src/main/codexhost/codexhost-remote-provider.test.ts`
- `src/main/codexhost/codexhost-remote-provider.ts`
- `src/main/codexhost/codexhost-session-ipc.ts`
- `src/main/codexhost/codexhost-session-projection.ts`
- `src/main/codexhost/codexhost-session-service.test.ts`
- `src/main/codexhost/codexhost-session-service.ts`
- `src/main/codexhost/codexhost-slot-adapter.ts`
- `src/main/compute-slots/compute-slots-clipboard.test.ts`
- `src/main/compute-slots/compute-slots-ipc.ts`
- `src/main/runtime/core-services.ts`
- `src/renderer/src/components/settings/compute-slots/CodexHostConnectionDialog.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostAgentPanel.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostInteractionCard.test.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostWorkspacePicker.tsx`
- `src/renderer/src/features/codexhost-workspace/codexhost-session-store.ts`
- `src/shared/codexhost-session.ts`
- `src/shared/ipc/codexhost-workspace.ts`
- `src/shared/ipc/compute-slots-contract.ts`
- `src/shared/ipc/compute-slots.ts`
