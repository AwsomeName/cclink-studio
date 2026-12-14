# CodexHost 远程项目 P2

> **现状（2026-12-14）：真机验收已补做，** 一台电脑上 P1 与 P2–P4 脚本通过，见 [P4 实现记录末尾](p4-implementation.md)。下文“待执行”是写作时的状态。

## 协议证据与实现边界

本轮未连上研究记录中的本机服务。五种请求和大小边界均对照 0.37.1 安装包内的 Web 服务代码和本机留存的协议源码实现，本轮没有真实 Host 返回样本。临时 Thread 的行为沿用既有补测 13–18。[协议记录](../../research/codexhost-local-test-2026-12-06.md)

- 选择器按需列出本机 Host 主目录下的文件夹。主进程校验目录真实路径；主目录内手填路径在打开前校验，外部绝对路径沿用 P1 打开方式，由首次创建作用域验证。
- Host 的搜索接口只返回路径。Studio 额外遍历只读文件树、核验 stat、读取 UTF-8 文本取得行号。每次最多检查 200 项、读取 16 MiB、返回 100 个命中，略过 .git、node_modules 和超过 2 MiB 的内容。达到预算或部分文件不可访问时显示部分结果。
- 文件预览和下载复用 Provider 的作用域；令牌和保存目的路径留在主进程。文本上限 2 MiB，图片上限 10 MiB，下载上限 64 MiB。超限预览与二进制显示文件信息。下载先选择位置，用带真实路径与版本的 readBytes 分段比对下载内容，校验长度和远端版本后用同目录临时文件替换目的文件。
- 没有历史会话时，自动创建只看文件的临时 Thread；「刷新文件树」可重试。历史 Thread 须匹配项目 cwd。规格修正 1 取消了借用祖先目录以及对应提示条。

## 三步真人验收（待执行）

1. 在本机 Host 的主目录下准备一个未列入项目清单的目录，里面放一个子目录和文件。进入 Studio 的 CodexHost 选项目页，点击「浏览目录…」，逐级进入该目录；应只看到文件夹。选「打开此目录」，对话关闭时也应看到文件树。到 Host Web 查看会话列表，确认没有空会话。手填主目录下不存在的目录应看到错误。用外部编辑器新增文件，再点「刷新文件树」，应看到新增项。
2. 在项目放置一个文件，其文件名和正文分别含有两个不同关键词；把正文关键词放在可视区以外。分别搜索两个词，点击文件名命中应打开对应只读文件，点击正文命中应滚动到高亮行。同一文件中换选另一命中行，已有标签应定位到新行。
3. 依次打开 PNG、小型二进制文件和超过 2 MiB 的文本；应分别看到图片、二进制占位、超大小占位。先取消一次下载，确认没有新文件；再选择明确的本机保存位置，用本机比较工具对照源文件，确认字节一致。检查诊断和日志是否含测试正文或鉴权信息；检查时只记录匹配数量。

## 未验证

尚未在真实 Studio 与运行中的 Host 组合上执行以上三步；系统保存弹窗、实际图片显示、滚动定位、Web 会话可见性、诊断包内容和断线恢复仍待真人验收。跨机与 Office 预览不在本轮范围内。

## 工程验证

- 最终工作树通过 pnpm typecheck、pnpm lint、全部变更文件的 Prettier 检查以及 git diff --check。
- 全量测试第二次运行（3 个 worker）为 5111 通过、19 跳过、2 失败。既有 local-acp-backend 取消用例随后独立复跑通过；Claude 子进程凭证隔离用例在当前 macOS 沙箱内退出码为 71。直接启动空的系统 sandbox-exec 测试也被 sandbox_apply 拒绝。两次全量运行均未全绿。
- 最终受影响测试和 ACP 复跑共 77 项通过，其中 Provider、协议和查看器三个测试文件共 22 项。此前两个超时的 IPC 清单、用量统计测试独立复跑通过。

## 改动文件

- `docs/design/codexhost-conversation-2026-12-06/p2-implementation.md`
- `docs/research/codexhost-local-test-2026-12-06.md`
- `src/main/codexhost/codexhost-client.ts`
- `src/main/codexhost/codexhost-file-protocol.test.ts`
- `src/main/codexhost/codexhost-remote-provider.test.ts`
- `src/main/codexhost/codexhost-remote-provider.ts`
- `src/main/codexhost/codexhost-workspace-ipc.ts`
- `src/preload/index.ts`
- `src/renderer/src/components/sidebar/Sidebar.tsx`
- `src/renderer/src/components/workbench/WorkbenchContent.tsx`
- `src/renderer/src/features/cclink-remote/RemoteFileTree.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostDirectoryDialog.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostFileSearch.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostFileViewer.test.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostFileViewer.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostWorkspacePicker.tsx`
- `src/renderer/src/stores/tab-store.ts`
- `src/renderer/src/types/index.ts`
- `src/shared/codexhost-workspace.ts`
- `src/shared/ipc/codexhost-workspace.ts`
