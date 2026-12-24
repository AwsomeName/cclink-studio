# CodexHost 首次克隆技术报告

2026-12-24 · Codex 实测 · Claude Opus 5.6 独立审查实验设计、脚本及脱敏结果

**更正：本文只验证了同机自建接收器。** 测试程序预置密钥，通过本机进程通信发送测试帧，再代填会话身份。257 字节是测试帧的长度。实验没有通过真实 CodexHost 跨机投递 Token，也不能证明必须修改 Host。更新的证据见[原版 Host 实测与三方复核](native-host-review.md)。

## 早期假设

保留[原型](index.html)。用户选远程主机、父目录，填 GitHub HTTPS 地址，确认子目录，点「克隆并打开」。Studio 已连接 GitHub 且有可用凭据时免填，未连接时只弹一次临时 Token 窗口，公开仓库可以跳过。CCLink 登录状态与此无关。SSH 和其他域名不接收 GitHub Token。

1. Studio 主进程复用[现有 GitHub 凭据入口](../../../src/main/git-backup/git-backup-service.ts)，把本次授权经已验证对端身份的加密连接交给选定的可信 Host。没有安全连接时不发送凭据。
2. Host 在内存中暂存 Token，绑定设备、会话、仓库和目标目录。AI 只调用 `clone_once(taskId)`。Host 从实际调用上下文核对身份，按统一权限规则执行，任务号只能消费一次。AI 不能改地址、路径或 Git 参数。
3. Host 向 Git 的 [GIT_ASKPASS](https://git-scm.com/docs/gitcredentials) 程序通过专用管道提供凭据。Git 直连源站，仓库内容无需经 Studio 中转。成功、失败、取消或等待超时均释放临时凭据。等待任务启动的时限与大仓库下载时限分开。
4. Host 返回实际目标、来源、分支和提交号。Studio 复用目录打开和 Git 状态回读。断线只查原任务，打开失败只重试打开。首次克隆结束后不自动同步。

## 实测结果

macOS 同机隔离运行，CodexHost 0.55.0、原生 Codex、Electron Studio、Node 22.22.2、Git 2.50.1。源站是回环 HTTPS 静态 Git 仓库，要求 HTTP Basic 认证。使用随机测试值和临时证书，全程未使用真实 GitHub Token。

| 验证项 | 观察结果 |
| --- | --- |
| 真实 AI 触发 | 严格模式下直接写测试请求被拒。改为先请求审批，测试程序核对会话、轮次和完整命令，经 Studio 仅允许一次。Codex 执行 `/bin/sh request.sh <任务号>`，退出码为 0。 |
| 认证与流量 | 初次未认证请求返回 401，之后 6 次请求通过认证。源站返回 16,782,668 字节内容，含 16 MiB 随机文件。单个加密授权帧为 257 字节，未计连接、审批、会话和状态流量。 |
| 克隆完整性 | origin、分支 `pilot`、完整 HEAD 和文件逐字节一致。工作树干净，`git fsck --full` 通过。本次 HEAD 为 `862d5d2f936a80f52d540d560a0266a4f6d40164`。 |
| Studio 打开 | 通过现有「检查并打开」进入子目录，底栏显示 `pilot`，远程 Git 回读的 HEAD 一致。父目录未激活为项目。 |
| 凭据可见性 | 真实会话投影、3 个隔离日志文件、接收器回包、Git 标准错误及测试目标目录未检出测试值或 Basic 编码。Git 启动参数和环境未含明文测试值。接收器解密缓冲区已清零。 |
| 离线拒绝路径 | 错误凭据两次 401，跨端口重定向未跟随。伪造会话、错误编号、附加地址或路径、过期任务、目录重名均未触达源站。重名目录原文件保留。并发重复调用和结束后重放均被拒绝。 |
| 取消 | 大文件开始传输后取消，确认 Git 进程组退出，仅清理实验新建的目标。两套实验的临时目录均已回收。 |

数字说明仓库数据和凭据可以分开传输。16 MiB 样本只验证了数据路径，尚未测量 GB 级吞吐、弱网恢复或 Git LFS。

## Claude Opus 复核及接入边界

Claude Code 返回的模型为 `claude-opus-5-6`。Opus 复核后给出的裁决是「方案可行，有条件通过；现有版本不能直接用」。Codex 同意。以下三点决定正式接入范围。

- **专用工具是这套实验的依赖。** 实验用请求文件传递公开编号，由测试程序补入会话身份，再交给独立接收进程。正式工具必须由 Host 认证调用者并锁定目标。实验文件桥接不能进入产品。沿用 [ADR 0085](../../decisions/0085-codexhost-workspace-git.md) 的只读限制，另行评审用户发起的首次克隆写入，禁止借普通对话执行任意命令来代替。
- **加密保护传输，可信 Host 仍能接触明文。** 实验复用 [RelayChannel](../../../src/main/codexhost/relay-v2-channel.ts) 编解码，密钥由实验预置并通过本机 IPC 交给接收器。未验证真实 Relay 握手。任务结束不会撤销 GitHub 原令牌，也不会缩小它原有的权限。优先用[限单仓、只读、有期限的令牌](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)。本次检查不覆盖同权限进程、管理员、全部内存副本、交换区或崩溃转储。
- **上线前的验收动作。** 两台机器通过真实加密连接，用 Studio 已连接和临时输入两种方式分别克隆 GitHub 私有仓库，验证 Git 智能 HTTP、大文件、第二会话抢用、目录替换、断线与进程中断。确认只打开目标项目，来源和提交一致，重连无重复克隆，原任务不能再调用。未支持的 Host 保留原目录打开流程。

## 复现

在 Studio 仓库根目录运行。第一条只需本机 Node、Git、OpenSSL 和回环端口。第二条需安装项目依赖、CodexHost 及已登录的 Codex，会发起真实模型调用。此处 `--offline` 用于 Studio 测试环境，不能阻止独立 Codex 访问模型服务。测试驱动只允许指定的临时命令一次。每次运行都会生成新仓库，提交号会变化。

```sh
node --experimental-transform-types docs/design/codexhost-git-clone-2026-12-24/clone-proof.mjs
CCLINK_STUDIO_SMOKE_RENDERER_PORT=38748 node --experimental-transform-types docs/design/codexhost-git-clone-2026-12-24/live-clone-proof.mjs --offline --live-view --live-codex
```

可查阅[接收器和异常用例](clone-proof.mjs)与[真实 Studio 会话测试](live-clone-proof.mjs)。两者仅用于验证，未改动应用、远端主机软件或正式权限规则。
