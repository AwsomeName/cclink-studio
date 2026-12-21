# ADR 0050：两套 Claude 并行，本机 Agent 用自己的登录

- 状态：accepted（2026-12-10）。沙箱收窄与本机 Claude 通道已实现（待真人验收）。
- 修订：ADR 0007、0022、0049 中关于凭证沙箱的表述；`AGENTS.md` 的 NO_SYSTEM_KEYCHAIN 适用范围。
- 不修订：ADR 0003（Studio 自己的凭证用本地明文文件）、ADR 0011（发布签名钥匙串边界）。

## 背景

2026-12-09，提交 `27d1814b`（v0.2.64 起）在共享启动器 `claude-process-launch.ts` 里新增
`(deny mach-lookup (global-name "com.apple.SecurityServer"))`，目的是堵住内置 Claude 读取钥匙串的
漏洞。Codex 也经这个启动器运行。macOS 校验 HTTPS 证书要用到 SecurityServer，
因此 Codex 的所有联网请求失败。Codex 0.174 读取登录（`account/read`）时会先联网查询账号路由，
于是在握手阶段就报 `RPC -32603 workspace routing discovery failed`，导致本地 Agent 全部不可用。
当时的测试只在本机回环地址上初始化 Claude，没有发出真实的 HTTPS 请求，所以没有发现。

另外，用户确认要两套 Claude 并行：Studio 内置的一套，加上本机自带、用用户自己登录的一套。

## 决定

### 1. 两套 Claude 通道

| 通道 | 认证 | 配置与会话目录 | 凭证沙箱（macOS） |
| --- | --- | --- | --- |
| Studio 内置 Claude（现有） | 只用 Studio 保存的 Provider API Key；缺 Key 拒绝，鉴权失败不回退订阅 | `userData/agent-runtime/claude-api` | 保留：禁止 `/usr/bin/security`、securityd/secd、钥匙串目录、`~/.claude`、`~/.claude.json` |
| 本机 Claude（我的登录） | 用户本机 `claude` CLI 自己的登录（含 Pro/Max 订阅），Studio 不读取、复制、展示或迁移其凭证 | CLI 自己的默认目录（`~/.claude`） | 不加 |

- 两套通道彼此独立、可以同时使用，在会话里明确显示是哪一套。内置 Claude 的会话不能变成本机
  Claude 的会话，反过来也不行；鉴权失败也不能互相回退。
- 本机 Claude 使用用户本机已安装的 CLI，Studio 不下载、不登录、不退出。
- 定时任务自动选择（ADR 0023）暂时不变，仍只考虑 Codex 和内置 Claude。本机 Claude 由用户手动选择。
- 依次检查常用 CLI 路径、登录 shell 和 Claude 桌面版带有 .verified 的最高版本。子进程继承用户环境，移除 CCLINK_*、ELECTRON_* 和 CLAUDECODE，直接启动 CLI。认证失败时提示在终端运行 `claude auth login`；桌面版自带的 CLI 不在 PATH 里，提示中给出它的完整路径。

### 2. 本机 Agent 用自己的登录，不加凭证沙箱

Codex 与本机 Claude 都是用户自己安装的 CLI，用的是它们自己的登录。Studio 不再用凭证沙箱
包裹 Codex app-server。Codex 原有的账号与配置检查（ADR 0022 的 ChatGPT 文件登录、官方提供商）
暂时保持不变。

### 3. 不再拦截 SecurityServer

共享凭证规则 `macCredentialDenyRules` 不再拒绝 `com.apple.SecurityServer`，避免拦截后联网全部失败。
Bot 命令沙箱（ADR 0049）同时禁止网络，它自己额外拒绝 SecurityServer，保护强度不变。

### 4. NO_SYSTEM_KEYCHAIN 的适用范围

这条规则约束 Studio 自己的代码和进程：Studio 不调用钥匙串 API、不运行 `security`、
不读取或迁移钥匙串数据。用户本机安装的 Agent CLI（Codex、本机 Claude）怎么保存自己的登录，
由 CLI 自己负责，不受这条规则约束，Studio 也不为此限制它们。

## 后果

- 修复 v0.2.64 至 v0.2.67 中新版 Codex 在 Studio 里无法启动的问题。
- 内置 Claude 少了 SecurityServer 这一层拦截，回到 v0.1.135 到 v0.2.63 的保护水平：
  仍拦截 securityd/secd、`security` 命令和钥匙串目录，另有私有 PATH 中的无凭证探测程序，
  以及 `CLAUDE_*` / `ANTHROPIC_*` 环境变量清理。
- Codex app-server 不再运行在 Studio 的 Seatbelt 里。ADR 0049 中“嵌套沙箱”的前提不再适用于主进程启动的
  Codex，但单层命令沙箱和项目指令读取的现有实现继续保留，后续可以单独评估是否简化。
- 验收：在 Codex 0.174 的 macOS 上，Studio 新建 Codex 会话能正常对话，定时任务能选中 Codex；
  内置 Claude 用 Studio Key 能对话，Key 无效时不回退订阅。

## 本机 Claude 额度

2026-12-21 用户确认将本机 Claude 订阅接入与 Codex 相同的主动刷新流程，保留对话自动更新。

- 底栏刷新、额度弹窗与完整看板共用本机节点探测。沿用节点的并发合并、取消和 Agent 运行结束后的限频刷新。启动和读取快照不发请求。
- Studio 通过本机 Claude 官方 CLI 的 SDK 控制请求 `get_usage` 获取订阅窗口。输入流不发送消息，禁用工具、Hooks、外部 MCP 和会话保存。只读查询不继承模型 API 的地址、密钥和提供商覆盖。CLI 使用自己的登录。Studio 不读取系统钥匙串或 Claude 凭证文件，不直接请求 OAuth 或用量 HTTP 接口。
- 主动查询的百分比与本机对话 `rate_limit_event` 的比例分别转换后更新同一份快照。查询期间收到的对话数据按窗口优先。仅持久化使用百分比、重置时间和观察时间。内置 Claude 的按量 API 继续隔离。
- SDK 查询接口属实验性能力。超时、版本不支持或未返回有效窗口时保留上次记录并提示查询状态，继续接受对话更新。没有安装 CLI 且无历史记录时不展示卡片。取消不写入本轮查询结果。
