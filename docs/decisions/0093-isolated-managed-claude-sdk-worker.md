# ADR 0093：按需下载并在独立子进程中运行 Claude Agent SDK

- 状态：accepted（2026-12-26，用户确认；阶段 1–5 代码与工程门禁已实现，待真机端到端验收）
- 日期：2026-12-26
- 负责人：CCLink Studio Maintainers
- 修订范围：
  - 修订 [ADR 0007](0007-managed-claude-runtime.md) 中“保持 `@anthropic-ai/claude-agent-sdk` 随完整 App 打包”的决定；
  - 修订 [ADR 0008](0008-managed-runtime-resources.md) 中“下载的 JavaScript 一律不执行”的约束，仅对固定版本的 `@anthropic-ai/claude-agent-sdk` 增加隔离执行窄例外（同 [ADR 0059](0059-cclink-agent-managed-download-follow-latest.md) 的隔离原则，但**强制精确锁定版本与哈希，不跟随 `latest`**）；
  - 补充 [ADR 0050](0050-two-claude-lanes-and-local-agent-credentials.md) 与 [ADR 0051](0051-managed-claude-runtime-default.md)：维持两条 Claude 通道的物理隔离，并强化缺失组件的主动提示与一键补装。
- 保留范围：ADR 0007/0050/0051 的状态所有权、认证隔离、`NO_SYSTEM_KEYCHAIN`、不自动静默下载与“组件缺失不阻断本地工作台”红线。

## 问题

1. **许可与再分发冲突**：CCLink Studio 为 `GPL-3.0-only` 开源桌面应用。当前 `@anthropic-ai/claude-agent-sdk@0.3.211` 的 `LICENSE.md` 为 Anthropic 专有许可（`All rights reserved`），仍位于 `package.json` 的 `dependencies` 中并随 `app.asar` 打包分发，且被 Electron 主进程直接 `import()`。这同时存在：
   - 随开源安装包再分发专有包的授权风险（ADR 0007/0051 已记录 Anthropic 书面授权尚未归档）；
   - GPL-3.0-only 主进程同地址空间动态加载专有 JS 库的许可冲突。
2. **产品体验与隔离诉求**：
   - 用户希望保留接近“零配置 / 零安装”的体验：**缺组件时在入口直接主动提示并支持一键安装**，而不是等到发送消息失败才报错；
   - 必须保证 **Studio 内置 Claude（Studio Key 通道）** 与 **用户自行安装的 Claude Code / Claude 桌面版自带 Claude Code（本机 Claude 通道）** 在可执行路径、配置目录、环境变量、进程与文件系统沙箱上彻底隔离；
   - 需兼顾现有精确会话分支（`forkSession` / `getSessionMessages`）、本机额度探针与 `chatcc-agent` 宿主机托管（ADR 0059）的平滑演进。

## 决策

### 1. 从仓库与安装包彻底移除 `@anthropic-ai/claude-agent-sdk`

- 从 `package.json`（`dependencies` / `devDependencies`）、`pnpm-lock.yaml` 与 `app.asar` 中完全移除 `@anthropic-ai/claude-agent-sdk` 及其平台包条目。
- 主进程内建立自有的 `ClaudeTransport` 接口与本地 TypeScript 协议类型定义；任何主进程、preload、renderer 代码都不得 `import` 或 `require` `@anthropic-ai/claude-agent-sdk`。
- 保留 `@anthropic-ai/sdk`（已核实为 MIT 许可）。

### 2. 将 `claude-sdk` 纳入 `RuntimeComponentManager` 固定目录按需安装

- 在 [claude-runtime-catalog.ts](../../src/main/runtime-components/claude-runtime-catalog.ts) 中新增固定版本、强校验的 `claude-sdk` 制品记录（首批固定版本）：
  - 包名：`@anthropic-ai/claude-agent-sdk`
  - 版本：`0.3.211`
  - Tarball URL：`https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-0.3.211.tgz`
  - Tarball integrity：`sha512-JhbLu6o1v2g9fjqkO+LDNPWrE0bgd9UeRQQ41JBGouAgows3KyPPYgU2WU0q7M2onuwQxR5plGDpas01F+oaUA==`
  - 允许解包的文件白名单（仅 3 个文件，拒绝其他文件、路径越界与符号链接；不运行 npm CLI 或任何安装脚本；不安装 `peerDependencies`，已实测 `sdk.mjs` 仅依赖 Node 内置模块）：
    - `package/package.json`
    - `package/sdk.mjs`（SHA-256：`a66a151410072ee506ee1e8ec0afcfe00e1d0674643e3e31650f8108c3a6af6c`，约 919KB）
    - `package/LICENSE.md`
- npm 下载统一走 Studio 代理。Electron 主进程就绪后用 `net.fetch` 请求 `registry.npmjs.org`，官方源连接失败、15 秒内未收到响应头、HTTP 错误或传输中断时回落到 `registry.npmmirror.com`。Electron 43 的 `net.fetch` 不返回手动重定向目标，因此镜像使用同一默认会话的 `net.request`，最多跟随 3 跳，仅允许 HTTPS 下的 `registry.npmmirror.com` 和 `cdn.npmmirror.com`。
- 全程仅允许 HTTPS 白名单地址。固定目录中的包 SHA-512、提取文件 SHA-256 和适用的 macOS 签名校验保持不变，超限或校验失败立即终止。独立更新的 `chatcc-agent` 也共用这条下载链路，其 `latest` 版本和完整性摘要来自实际响应的官方源或镜像元数据。
- 安装位置：`<userData>/runtime-components/claude-sdk/<version>/`（不可变版本目录，App 覆盖升级时校验复用，不重下；与 `<userData>/runtime-components/claude-runtime/<version>/` 分目录存放）。

### 3. 独立子进程 Worker 隔离运行（方案 2B）

- Studio 在构建产物中提供一个独立的轻量 Worker 入口（如 `out/main/claude-sdk-worker.mjs`），由主进程以 `process.execPath` + `ELECTRON_RUN_AS_NODE=1` 拉起为独立子进程。
- 主进程仅通过自有 stdio NDJSON / JSON-RPC 协议与 Worker 通信，不与 `sdk.mjs` 共享进程地址空间：
  - 主进程 → Worker：`query.start`、`query.user_message`（含图片附件与运行中 `supplement`）、`query.close_input`、`query.get_context_usage`、`query.abort`、`control.supported_commands`、`control.get_usage`、`session.fork`；
  - Worker → 主进程：流式事件转发、`stderr` 摘要，以及双向回调 RPC `hook.pre_tool_use`（支持超时与 `updatedInput`）和 `permission.can_use_tool`（支持用户审批等待、`updatedInput` 与 `deny`）。
- 生命周期与防孤儿：
  - Worker 启动后**立刻删除 `process.env.ELECTRON_RUN_AS_NODE`**，严禁透传给 `claude` 子进程；
  - 监听父进程 stdin/IPC 断开，断开后在 1–2 秒内强制终止其拉起的 `claude` 子进程并自行退出；
  - 主进程 `abort()` 达到退出宽限上限时，先要求 Worker 强杀 `claude`，再终止 Worker 本身。

### 4. 内置 Claude 与 Claude 桌面版（本机 Claude）的 5 层彻底隔离

1. **可执行文件路径隔离**：Worker 强制要求调用方显式传入绝对路径 `executablePath` 并校验；禁止 `sdk.mjs` 在缺路径时自动扫描 `PATH` 或本机安装目录。
   - 内置 Claude（Studio Key）：固定 `<userData>/runtime-components/claude-runtime/<version>/claude`；
   - 本机 Claude（我的登录）：固定由 `detectLocalClaudeForOwnLogin()` 解析的用户 CLI 或 `~/Library/Application Support/Claude/claude-code/.../claude`。
2. **Worker 进程不跨通道复用**：内置 Claude 与本机 Claude 绝不共用同一个常驻 Worker 进程；每个会话轮次或控制请求按通道独立拉起 Worker（规避 `sdk.mjs` 内 `forkSession` / `getSessionMessages` 读取进程级 `process.env.CLAUDE_CONFIG_DIR` 导致的串线）。
3. **配置与环境变量隔离**：
   - 内置通道 Worker 仅接收 `buildClaudeProcessEnvironment()` 脱敏后的环境（清空继承的 `ANTHROPIC_*`、`CLAUDE_*`、`CLAUDECODE`，固定 `CLAUDE_CONFIG_DIR=<userData>/agent-runtime/claude-api`，`settingSources: []`）；
   - 本机通道 Worker 仅接收 `buildOwnLoginClaudeEnvironment()`（清空 `CCLINK_*`、`ELECTRON_*`，保留用户自身登录与 `~/.claude`）。
4. **macOS 沙箱加固（补齐现网缺口）**：内置通道在 Worker 内的 `spawnClaudeProcess` 继续包裹 `/usr/bin/sandbox-exec`（拒绝 `/Library/Keychains`、`~/Library/Keychains`、`~/.claude`、`~/.claude.json`、`/usr/bin/security`、`securityd/secd`）与 `guardAgentCommand`，并**新增拒绝读写 `~/Library/Application Support/Claude`**，在操作系统层物理隔断 Claude 桌面版的所有配置、凭证、缓存与内置二进制目录。
5. **只读静态文件边界**：两条通道以及 `chatcc-agent` 仅共享经过 SHA-256 校验的只读 `sdk.mjs` 文件副本；绝不向 `~/.claude` 或 `~/Library/Application Support/Claude` 写入任何 Studio 文件。

### 5. 「缺即主动提示 + 一键安装」交互策略（不自动静默下载）

- 底层将 `claude-sdk`（~1MB）与 `claude-runtime`（~240MB）拆为独立校验制品，但前台尽量减少用户概念负担：
  1. **新安装首次进入工作台**：沿用现有 [use-component-setup-onboarding.ts](../../src/renderer/src/bootstrap/use-component-setup-onboarding.ts) 引导进入「组件管理」（不阻断工作台）；内置 Claude 的「安装并启用」按钮在一次点击内连续安装并校验 `claude-sdk + claude-runtime`，无需用户分两次操作或填写任何路径。
  2. **旧用户升级（已有 240MB `claude-runtime`，仅缺 ~1MB `claude-sdk`）**：将 `COMPONENT_SETUP_PAGE_VERSION` 升至 `3`（在检测到用户已选 Claude 通道或默认 managed 且缺 `claude-sdk` 时触发一次引导）；同时在 Agent 面板顶部直接展示缺失提示条与「一键补装（约 1MB）」按钮，**不重下 240MB 二进制**。
  3. **切换到「本机 Claude（含 Claude 桌面版）」**：只要当前选中该通道且本地缺 `claude-sdk`，**立刻在输入框上方显示主动提示条**“缺少 Claude 适配组件（约 1MB）· [一键安装]”，不等发送失败再报错；点击后仅下载 1MB `claude-sdk`，**不下载 240MB `claude-runtime`**。
  4. **远程访问 `chatcc-agent`（ADR 0059）**：[cclink-agent-host-runtime.ts](../../src/main/agent-host/cclink-agent-host-runtime.ts) 改为指向 `<userData>/runtime-components/claude-sdk/0.3.211`；在设置页远程访问卡片上若缺 `claude-sdk` 直接提示并提供同一键安装入口，缺失时仅降级远程 Claude 能力，不影响远程终端与文件读写。
- 所有下载均由用户显式点击触发，绝不在启动或后台静默联网下载；断网时清晰提示且 Codex / Editor / Browser / Terminal / Android 等全部本地能力完整可用。

### 6. 状态所有者与权限边界

| 事实                                                                                  | 唯一所有者                                                                          |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `claude-sdk` 与 `claude-runtime` 的允许目录、安装记录、哈希校验与进度                 | 主进程 `RuntimeComponentManager`                                                    |
| 内置 Claude 的 selection、active runtime 与可用性错误码                               | 主进程 `ClaudeRuntimeManager`                                                       |
| Worker 子进程生命周期、RPC 派发与取消强杀                                             | 主进程 `ClaudeSdkBridge`（经由 `ClaudeTransport`）                                  |
| 工具授权、审批决策、权限档位（完全访问/自动/严格）与 `PreToolUse` / `canUseTool` 裁决 | 现有主进程 `AgentBridge` / `McpToolHost`（Worker 只转发请求，**绝不自做权限决策**） |
| 界面提示条与组件管理状态展示                                                          | renderer 只做主进程状态投影并触发受校验 IPC                                         |

### 7. 诊断与 CI 守卫调整

- 诊断信息暴露 `claudeSdkInstalled`、`claudeSdkVersion`、`claudeSdkSha256Verified` 与最近一次 Worker 启动/退出错误摘要（脱敏，不含 API Key）。
- [verify-claude-native-scheduling.mjs](../../scripts/verify-claude-native-scheduling.mjs) 不再读取 `node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts`；改为在升级固定目录版本时使用离线工具清单校验 + 运行时 `initialize` 探测核验（保留对 `CLAUDE_NATIVE_SCHEDULING_TOOLS` 与 `loop` Skill 禁用的强门禁）。
- `verify:package-boundary` 新增门禁：断言打包后的 `app.asar` 与 `package.json` 不含 `@anthropic-ai/claude-agent-sdk`。

## 不变量

1. `package.json`、`pnpm-lock.yaml` 与正式安装包 `app.asar` 中绝不含 `@anthropic-ai/claude-agent-sdk` 代码或二进制。
2. Electron 主进程、preload 与 renderer 绝不直接 `import()` / `require()` 任何按需下载的第三方 JS。
3. 权限判断、工具门控与审批仍在主进程统一执行；Worker 只是无状态的传输执行器。
4. 内置 Claude 在 macOS 上绝对无法读取或写入 `/Library/Keychains`、`~/Library/Keychains`、`~/.claude`、`~/.claude.json` 与 `~/Library/Application Support/Claude`。
5. 未安装 `claude-sdk` 或断网时，Studio 启动与非 Claude 能力零阻断。

## 备选方案

1. **方案 1（完全移除 SDK，自研 stdio CLI 协议直连 `claude`）**：
   - 优势：GPL-3.0-only 边界最干净，无独立进程加载专有 JS 的灰区，且本机 Claude 用户零额外下载。
   - 暂未作为首选的原因：需要洁净室重写未公开控制协议及本地 `.jsonl` 精确分支逻辑，并自行跟进用户本机新版 Claude Code 的控制协议漂移，且无法继续为 `chatcc-agent` 提供 SDK 副本。
   - **保留退路**：本方案在主进程引入的 `ClaudeTransport` 抽象接口将刻意与 SDK 内部结构解耦，若未来需要零争议合规或上游停止 npm 分发，可直接以纯 CLI 传输层替换 `ClaudeSdkBridge` 而不改业务层。
2. **方案 2A（按需下载后在主进程动态 `import()`）**：
   - 拒绝：GPL 主进程与专有 JS 同进程直接链接，合规风险高且扩大主进程供应链攻击面。
3. **维持现状（随 `app.asar` 打包 SDK）**：
   - 拒绝：持续存在专有代码再分发与 GPL-3.0-only 直接冲突风险。

## 风险与影响

- **法律边界透明度**：本方案消除了随安装包再分发 Anthropic 专有 SDK 的风险，并切断了主进程同地址空间链接，但在最严格的 FSF GPL 解释下，独立专用 Worker 子进程加载专有 JS 仍存在一定讨论灰区。若未来需要完全零争议，应切换到备选方案 1。
- **三层进程树复杂度**：`Main → Worker (ELECTRON_RUN_AS_NODE) → sandbox-exec → claude` 增加了一跳 IPC 序列化和进程回收复杂度，必须在真实中断、崩溃与超时场景下做防孤儿回归。
- **首次联网依赖**：从未安装过 `claude-sdk` 的离线机器，即便本机已有 Claude 桌面版，首次使用前也需联网一次拉取 ~920KB 适配包（此后永久离线复用）。
- **版本升级协同**：升级固定 `claude-sdk` 版本仍需随 Studio 发版更新目录哈希与兼容验证，不支持无审批热更新。

## 迁移计划

- 不迁移、不改写用户既有设置（`system` / `custom` / `managed`）、API Key、会话记录与 `~/.claude`。
- 已有 `managed-claude-runtime@2.1.211` 的老用户升级后，复用现有 240MB 二进制，仅需一键补装 ~920KB `claude-sdk@0.3.211`。
- 按 [分阶段改造清单](../design/claude-sdk-isolation-2026-12-26/plan.md) 分 5 个阶段受控实施；涉及 Agent 面板主动提示条与组件管理交互调整的阶段，按产品交付纪律**先确认界面逻辑与原型再改应用 UI**。

## 回收或复审条件

- 若 Anthropic 修改 `@anthropic-ai/claude-agent-sdk` 的 npm 分发条款、移除单文件自包含特性、或开源社区/法务审查要求彻底移除专有 SDK 包装：保留 `ClaudeTransport` 契约，直接切换为备选方案 1（纯 `claude` CLI stdio 协议）。
- 若需支持第二个可独立执行的下载 JS 包：必须另写 ADR，不得沿用本窄例外。

## 验证

- **自动化门禁**：
  - `verify:package-boundary` 确认 `app.asar` 与 `package.json` 不含 `@anthropic-ai/claude-agent-sdk`；
  - `RuntimeComponentManager` 单测覆盖 `claude-sdk` 的 SHA-512 / SHA-256 校验失败、路径穿越、符号链接拒绝、原子回滚与 App 覆盖升级复用；
  - `ClaudeSdkBridge` / `claude-sdk-worker` 集成测试覆盖流式消息、图片附件、运行中 `supplement`、`PreToolUse` / `canUseTool` 双向回调、`getContextUsage`、`supportedCommands`、`get_usage`、`forkSession`、超时取消与父进程断连防孤儿；
  - 统一授权回归（完全访问 / 自动 / 严格 / 切档下一轮 / 禁用与越界拒绝）；
  - 隔离测试验证内置 Claude 进程无法访问 `~/.claude`、钥匙串与 `~/Library/Application Support/Claude`，且 `ELECTRON_RUN_AS_NODE` 未泄露给 `claude` 子进程。
- **真人端到端验收（缺一不可）**：
  1. 空白 `userData` 启动正式签名包：工作台无阻断启动，进入后直接看到缺失提示；一键安装后内置 Claude 完成真实对话、MCP 工具调用、权限确认、中断与精确分支；
  2. 已安装 Claude 桌面版的 Mac（不装 240MB managed runtime）：切到「本机 Claude」立即看到 1MB 适配组件提示条，一键安装后完成真实对话、额度刷新与精确分支，确认未下载 240MB 运行时，且内置 Claude 沙箱拒绝访问 Claude 桌面版目录；
  3. 老用户升级（已有 240MB runtime、无 `claude-sdk`）：启动直接提示补装 1MB，补装后立即恢复对话且不重下 240MB；
  4. 开启远程访问 `chatcc-agent`：确认复用了 `userData` 中的 `claude-sdk`，不依赖 `app.asar` 内副本；
  5. 断网且无 `claude-sdk` 启动：本地 Codex、编辑器、浏览器、Terminal 全部正常。
