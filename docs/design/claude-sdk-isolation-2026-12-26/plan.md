# Claude Agent SDK 隔离按需加载（方案 2B）分阶段改造清单

- 对应 ADR：[ADR 0093](../../decisions/0093-isolated-managed-claude-sdk-worker.md)（`accepted`）
- 当前状态：阶段 1–5 工程实施、Studio 代理与 `npmmirror` 回落、及自动化门禁已提交本地 `main`；产品完成仍待下述 5 项真人端到端验收全部通过。
- 日期：2026-12-26
- 目标：在不随 Studio 打包分发 `@anthropic-ai/claude-agent-sdk` 的前提下，通过独立子进程隔离运行、主动缺失提示一键安装以及 5 层路径与沙箱隔离，完整保留内置 Claude、本机 Claude（含 Claude 桌面版）和 `chatcc-agent` 的全部能力。

---

## 一、用户可执行的端到端验收目标（产品完成标准）

只有以下 5 项在真实打包应用中全部跑通，才算本轮产品交付完成（工程门禁与单测通过仅计为工程准备度）：

1. **新安装一键启用内置 Claude**：空白 `userData` 启动后工作台直接可用并主动提示缺失组件；点一次「安装并启用」装齐 `claude-sdk + claude-runtime`，完成对话、MCP 工具调用、权限审批、中途停止和任意回复精确分支。
2. **本机 Claude（含 Claude 桌面版）免下 240MB 闭环**：在已装 Claude 桌面版、未装 Studio 240MB 运行时的 Mac 上，切到「本机 Claude」立即看到“缺少 Claude 适配组件（约 1MB）”提示条，点一键安装（<2 秒）即可发消息、刷额度、列 `/` 命令和精确分支。
3. **老用户升级增量补装**：保留旧的 240MB `managed-claude-runtime` 目录，升级后启动即主动提示仅补装 ~1MB `claude-sdk`，补装后直接可用，不重复下载 240MB。
4. **双通道全层面隔离核验**：内置 Claude 运行时验证被 macOS `sandbox-exec` 拦截访问 `~/.claude`、钥匙串与 `~/Library/Application Support/Claude`；本机 Claude 正常使用自身登录且不读写 `<userData>/agent-runtime/claude-api`。
5. **远程访问与离线降级**：开启 `chatcc-agent` 时正常复用 `userData` 下 `claude-sdk`；断网且未装 `claude-sdk` 时 Codex、编辑器、浏览器、Terminal 零阻断。

---

## 二、分阶段实施清单

> **前置门禁**：
>
> 1. 用户正式确认 [ADR 0093](../../decisions/0093-isolated-managed-claude-sdk-worker.md) 后再开始工程编码；
> 2. 阶段 4（主动提示条与组件管理 UI 改版）实施前，必须先按产品交付纪律提交界面逻辑与可查看原型并获确认。

### 阶段 1：`claude-sdk` 目录制品与强校验下载（工程基础）

**目标**：让 `RuntimeComponentManager` 独立管理固定版本 `claude-sdk@0.3.211`，与 240MB `claude-runtime` 解耦。

- 扩展 [claude-runtime-catalog.ts](../../../src/main/runtime-components/claude-runtime-catalog.ts)：登记 `@anthropic-ai/claude-agent-sdk@0.3.211` 的固定 tarball URL、SHA-512 integrity、允许白名单（`package/package.json`、`package/sdk.mjs`、`package/LICENSE.md`）与 `sdk.mjs` SHA-256。
- 扩展 [runtime-component-manager.ts](../../../src/main/runtime-components/runtime-component-manager.ts)：
  - 新增 `getManagedClaudeSdkStatus()`、`installManagedClaudeSdk()`、`repairManagedClaudeSdk()`、`resolveManagedClaudeSdk()`；
  - 原子暂存目录 + 白名单解包 + 拒绝符号链接/路径穿越 + SHA-256 复核；
  - 在内置 Claude 的「安装并启用」编排中串联 `ensureClaudeSdk -> ensureClaudeRuntime`，若已有 240MB runtime 仅补装 1MB SDK。
- 扩展共享 IPC 契约（`src/shared/ipc/runtime-components.ts`、`src/shared/claude-runtime.ts`）：新增 `CLAUDE_SDK_MISSING` 错误码与 SDK 就绪投影字段。
- **阶段验证**：单测覆盖 integrity 篡改、SHA-256 篡改、非法文件/符号链接拒绝、增量补装与 App 替换复用。

### 阶段 2：`ClaudeTransport` 抽象、`claude-sdk-worker` 与 5 层隔离加固

**目标**：建立主进程与独立 Worker 的双向通信层，同时补齐内置 Claude 对 Claude 桌面版目录的沙箱隔断。

- 新增主进程自有协议类型 `src/main/agent-core/runtime/claude-transport-types.ts`（完全脱离 `@anthropic-ai/claude-agent-sdk` 类型依赖）。
- 新增独立 Worker 入口 `src/main/agent-core/runtime/claude-sdk-worker.ts`（electron-vite 构建输出为 `out/main/claude-sdk-worker.mjs`）：
  - 启动即 `delete process.env.ELECTRON_RUN_AS_NODE`；
  - 强制校验显式传入的绝对路径 `executablePath`，禁止 SDK 自动回退扫描；
  - 动态 `import(pathToFileURL(sdkPath))`；
  - 完整承载 `query` 流、动态 `supplement` 输入队列、`PreToolUse` / `canUseTool` 双向回调 RPC、`getContextUsage`、`supportedCommands`、`get_usage`、`forkSession` / `getSessionMessages`；
  - 监听父进程 stdin/IPC 关闭，1–2 秒内强杀子进程并自退。
- 新增主进程桥接层 `src/main/agent-core/runtime/claude-sdk-bridge.ts`：按通道/请求独立起 Worker（内置通道与本机通道绝不共用常驻 Worker），负责序列化、回调派发、超时与强杀回收。
- **沙箱加固**（[claude-process-launch.ts](../../../src/main/agent-core/runtime/claude-process-launch.ts)）：
  - 将 `~/Library/Application Support/Claude` 加入 `macCredentialPaths()`，确保内置 Claude 沙箱物理拒绝读写 Claude 桌面版目录；
  - 让 Worker 复用同一套 `spawnClaudeProcess` / `spawnOwnLoginClaudeProcess` / `guardAgentCommand` 逻辑（共用实现，不维护两份沙箱规则）。
- **阶段验证**：真实子进程集成测试覆盖流式输出、图片、`supplement`、`PreToolUse` + `canUseTool`、`abort` 强杀防孤儿、以及内置通道被拒绝读取 `~/Library/Application Support/Claude` 与 `~/.claude`。

### 阶段 3：主进程业务切换与 `chatcc-agent` 适配

**目标**：全部业务调用切到 `ClaudeSdkBridge`，主进程业务代码零引用 `@anthropic-ai/claude-agent-sdk`。

- 切换 5 处主进程调用：
  1. [local-claude-code-backend.ts](../../../src/main/agent-core/backends/local-claude-code-backend.ts)
  2. [claude-control-query.ts](../../../src/main/agent-core/runtime/claude-control-query.ts)（连带覆盖 `listNativeCommands()` 与 [local-claude-probe.ts](../../../src/main/compute-slots/local-claude-probe.ts)）
  3. [claude-model-connection-test.ts](../../../src/main/agent/claude-model-connection-test.ts)
  4. [conversation-branch.ts](../../../src/main/agent/conversation-branch.ts)（移除原 `worker_threads` 内 `resolve('@anthropic-ai/claude-agent-sdk')`，统一走隔离 `ClaudeSdkBridge.forkSession()`）
  5. [prompt-suggestion.ts](../../../src/main/agent-core/backends/prompt-suggestion.ts)（改用本地协议类型）
- 切换 `chatcc-agent` 宿主机复制源（[cclink-agent-host-runtime.ts](../../../src/main/agent-host/cclink-agent-host-runtime.ts)、[cclink-agent-package.ts](../../../src/main/agent-host/cclink-agent-package.ts)）：从 `<userData>/runtime-components/claude-sdk/0.3.211` 读取（缺失时优雅降级并向状态暴露缺少 Claude 适配组件，不再指向 `app.asar`）。
- **阶段验证**：现有 Claude 后端单测、统一授权回归（完全访问/自动/严格/切档/越界拒绝）、会话分支测试与 `chatcc-agent` 宿主测试全部通过。

### 阶段 4：主动缺失提示交互（先确认原型，再实施 UI）

**目标**：落地「缺即主动提示 + 一键安装」，覆盖新装、老用户增量补装、本机 Claude 与远程访问。

- **4A（原型确认门禁）**：先由 agy 实采当前 Studio「组件管理」、Agent 面板顶部状态区与「远程访问」卡片界面，绘制并确认以下 3 处提示交互原型后再动 UI 代码：
  1. **Agent 面板顶部主动提示条**：当选中「内置 Claude」缺 SDK/Runtime，或选中「本机 Claude」缺 1MB SDK 时，无需发送即刻显示原因 + 一键安装/补装按钮 + 进度反馈；
  2. **组件管理页**：内置 Claude 行合并展示总体就绪状态（同时标注 1MB 适配组件与 240MB 运行时的真实子状态，老用户仅缺 1MB 时按钮文案为「补装适配组件（约 1MB）」）；
  3. **设置 → 远程访问卡片**：缺 `claude-sdk` 时直接提示并提供同一键补装按钮。
- **4B（实现与引导升级）**：
  - 将 [use-component-setup-onboarding.ts](../../../src/renderer/src/bootstrap/use-component-setup-onboarding.ts) 的 `COMPONENT_SETUP_PAGE_VERSION` 升至 `3`（仅在缺失必要组件时触发一次引导）；
  - 复用 `RuntimeComponentManager` 单一状态源，renderer 不自判文件存在。
- **阶段验证**：组件管理 UI smoke、Claude 权限/隔离 UI smoke 与人工界面核验。

### 阶段 5：彻底移除包依赖、更新门禁与打包验收

**目标**：从仓库、锁文件和正式安装包彻底清零 `@anthropic-ai/claude-agent-sdk`。

- 从 [package.json](../../../package.json) 移除 `@anthropic-ai/claude-agent-sdk` 并更新 `pnpm-lock.yaml` 与 `pnpm-workspace.yaml`。
- 更新 [verify-claude-native-scheduling.mjs](../../../scripts/verify-claude-native-scheduling.mjs) 及配套单测：不再依赖 `node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts`，改为对照已登记的工具清单快照 + 托管版本升级核验脚本。
- 更新受影响的 smoke/stage 脚本（`stage-claude-runtime.mjs`、`smoke-claude-runtime.mjs`、`model-usage-smoke.mjs`、`cclink-agent-host-smoke.mjs`、`claude-auth-isolation-ui-smoke.mjs`）。
- 增强 `scripts/package-boundary.test.mjs`：新增硬门禁断言 `package.json` 与打包后的 `app.asar` 中不得出现 `@anthropic-ai/claude-agent-sdk`。
- **阶段验证**：
  - 工程门禁：`pnpm verify` 与受影响 smoke 全绿；
  - 产品验收：按本文第一节 5 项真人端到端验收逐条执行并归档证据。
