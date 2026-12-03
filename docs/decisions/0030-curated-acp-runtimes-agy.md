# ADR 0030：固定 ACP 运行时清单，首个接入 Antigravity CLI（agy）

- 状态：accepted（2026-11-29 用户确认"接入 agy"）
- 补充 ADR 0028（停用 Codex ACP，保留 ACP 协议客户端）与 ADR 0027（Owner 按工作类型选运行时）；对 ADR 0006"不做通用 Agent 平台"只做命名、固定实现的最小例外。

## 本机验证（2026-11-29，agy 1.5.18，Studio 同款 ACP 客户端，空临时工作区）

| 行为 | 结果 |
| --- | --- |
| 握手 | `agy acp` 报告 `Antigravity ACP Server 1.5.18`、协议 1；支持 session resume/close/load；登录方式含 `oauth-personal` |
| 写文件、执行命令、读工作区外文件 | 先发 `session/request_permission`；拒绝后不执行 |
| 读工作区内文件、联网搜索 | **不请求权限**，直接执行 |
| 取消 | `session/cancel` 后返回 `cancelled` |
| 换进程恢复会话 | `session/resume` 成功，上下文保留 |
| 可选模型 | Gemini 4、Gemini 3.8 Flash，也有 Claude 与 GPT-OSS |

## 决策

- ACP 运行时只来自固定档案，每份档案写明可执行文件查找位置、握手身份、最低版本、登录探测与允许用途；不开放"填任意启动命令"。
- agy 档案：
  - 启动 `agy acp --disable-telemetry`，按 `~/.local/bin/agy`、`/opt/homebrew/bin/agy`、`/usr/local/bin/agy`、`PATH` 查找；握手名须为 `Antigravity ACP Server`，版本 ≥ 1.5.0。
  - 登录由用户在终端运行 `agy` 完成，Studio 不读取、不保存 agy 凭证；就绪探测运行 `agy models`（不发模型请求），提示未登录即视为未就绪。
  - **只用于纯文本回合**（Owner 派出的步骤）。不出现在 Agent 面板运行时菜单；非纯文本回合直接拒绝。
  - 每个会话使用 Studio 自建的空工作区（`userData/acp-workspaces/` 下），因此"工作区内读取"读不到用户文件。
  - 纯文本回合里出现任何工具调用（含不请求权限的读取与联网搜索）即取消本轮并报错；所有权限请求一律拒绝。只用默认模式，绝不使用 `--dangerously-skip-permissions` 或 auto/accept-edits 模式。
- 运行时绑定新增 `{ kind: 'acp', implementationId: 'agy' }`；ADR 0028 的停用规则只针对 `codex-acp`。
- Owner 运行时分工可选 agy；选择原因与实际运行时照常写入分工与工作记录。

## 用户验收

1. Owner 设置的运行时分工里能选 Antigravity（agy）；未登录时选它，新会话按备选顺序改用其他运行时并写明原因。
2. 检索取证首选 agy 时，Owner 派出的执行会话由 agy 回复，分工显示 Antigravity（agy）。
3. agy 在步骤里尝试调用工具时，这一轮被停止并显示原因，不会读到用户文件。

## 后续

独立意见要求"模型系列不同"而不是"运行时不同"（agy 也能跑 Claude），在实现独立构思步骤时落实。
