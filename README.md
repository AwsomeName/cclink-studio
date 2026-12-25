<div align="center">

<img src="resources/icon.png" alt="CCLink Studio" width="88" height="88" />

# CCLink Studio

**本地优先的开源 AI 桌面工作台——以项目为中心，让文档、网页、终端、工程工具与多后端 Agent 同台协作。**

<p>
  <strong>简体中文</strong> | <a href="README_EN.md">English</a>
</p>

[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-2563eb.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/AwsomeName/cclink-studio?label=Release&color=16a34a)](https://github.com/AwsomeName/cclink-studio/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-macOS%20Apple%20Silicon-111827.svg)](https://github.com/AwsomeName/cclink-studio/releases/latest)
[![Electron](https://img.shields.io/badge/Electron-43-47848F.svg)](https://www.electronjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6.svg)](https://www.typescriptlang.org/)

<p>
  <a href="https://github.com/AwsomeName/cclink-studio/releases/latest"><strong>下载 macOS 安装包</strong></a>
  ·
  <a href="#重点能力">重点能力</a>
  ·
  <a href="#架构与设计取舍">架构与设计取舍</a>
  ·
  <a href="#快速开始">快速开始</a>
  ·
  <a href="#其他补充">其他补充</a>
</p>

> **本地能力永久免费且免登录** · **BYO AI（使用你自己的账号或 API）** · **远程服务按需开启**

</div>

<br />

![CCLink Studio v0.3.40 工作台全景动态演示：文件树、Markdown 编辑、源码标签、真实本地终端与能力全景面板](docs/images/readme/workbench-tour.gif)

<div align="center">
  <sub><strong>实机动态演示（v0.3.40，隔离演示项目）</strong>：在同一个工作台内浏览本地文件树、编辑 Markdown、并排查看源码、在真实本地 PTY 执行命令，并一键展开「全部」能力抽屉。</sub>
</div>

---

## 重点能力

### 1. 文档、内嵌浏览器与真实终端同台协作

把查资料、写文档、看代码和跑命令留在同一个项目工作空间里，上下文随手挂载，不必在十几个窗口间来回切换。

- **Markdown 与多格式工作区**：基于 Tiptap / ProseMirror 的所见即所得与 CodeMirror 源码编辑，支持自动保存、外部修改冲突保护、本地图片管理，以及 PDF / XLSX / PPTX 只读预览。
- **内嵌 Chromium 与按需 Playwright 自动化**：参考网页与草稿标签页并排管理；需要自动化操作时，在可见窗口与授权边界内执行 Playwright，支持多账号 Session 隔离与原图级网页截图。
- **真实交互终端与 Git**：内置 `node-pty` 本地 Terminal，支持从对话代码块一键执行并切到终端接管输入；左下角集成 Git 状态、Diff、提交推送与项目同步。
- **语音输入与本地朗读**：支持语音转写及基于 Kokoro 的本地离线朗读（Markdown、网页选区与对话消息统一入口）。

![CCLink Studio 多项目工作空间、内嵌浏览器与右侧 Agent 会话](docs/images/readme/browser-workspace.jpg)

<div align="center">
  <sub>真实工作台（v0.1.134）：顶部切换多项目，左侧管理文件树，中央用内嵌浏览器阅读参考网页，右侧保持 Agent 协作。</sub>
</div>

<br />

<table>
  <tr>
    <td width="50%">
      <img src="promotion/assets/screenshots/studio-writing.jpg" alt="Markdown 编辑器与 Agent 协作" />
      <br />
      <sub><strong>文档与 Agent 共享上下文</strong>（演示截图，v0.1.118）：本地文件、Markdown 草稿与待发送指令同屏展开。</sub>
    </td>
    <td width="50%">
      <img src="docs/images/readme/conversation-terminal.png" alt="对话代码块一键运行并接入真实终端" />
      <br />
      <sub><strong>代码块直连本地 PTY</strong>（Electron 验收截图，v0.1.131）：命令在真实终端运行，等待输入时可直接接管。</sub>
    </td>
  </tr>
</table>

> 相关文档：[文档编辑器](docs/features/document-editor.md) · [浏览器自动化](docs/features/browser-automation.md) · [会话代码块运行命令](docs/features/conversation-command-run.md) · [本地朗读](docs/features/local-tts.md) · [统一上下文操作](docs/features/context-action-system.md) · [可配置快捷键](docs/features/configurable-keybinding-system.md)

---

### 2. 多后端 Agent、算力位与结构化协作

支持多套本机 Agent 后端自由切换、算力位菜单与额度池观测、待发送消息队列及 Token 用量分析；并在此之上提供项目级 Bot 与可复用工作模式。

![CCLink Studio v0.3.40 多后端 Agent 算力位切换与全局设置动态演示](docs/images/readme/agent-slots-demo.gif)

<div align="center">
  <sub><strong>实机动态演示（v0.3.40，隔离演示环境）</strong>：新建项目会话并起草指令 → 展开底部多后端算力位选择器 → 进入全新「服务商与密钥」「外观」「编辑器」设置页。</sub>
</div>

<br />

| Agent 后端 | 接入方式与凭证来源 | 隔离与特点 |
| --- | --- | --- |
| **本机 Codex（默认）** | 连接本机已安装的 Codex CLI 及自有账号额度 | 新建本地会话默认后端；缺失 CLI 或认证异常时明确报错，不静默回退 |
| **Studio 内置 Claude** | 在 `设置 > Agent` 自配服务商、API 地址与 API Key | 凭证独立存本机文件，支持 `managed` / `system` / `custom` Runtime |
| **本机 Claude** | 调用本机已安装的 `claude` CLI 及其自身登录 | 与内置 Claude 完全隔离，Studio 不读取或复制其凭证 |
| **本机 agy** | 接入本机 Antigravity CLI，支持算力位菜单与接手 | 支持文件读写、命令执行、重启后续聊与额度池状态展示 |
| **OpenCode** | 按需配置接入的外部 Agent 后端 | 统一纳入组件与会话生命周期管理 |

- **Bot 与交办**：在项目内创建持续负责事务的 Bot，约定目标和完成条件后持续推进，卡住时交回用户决策（当前自动执行仅支持调研类交办）。
- **工作模式与任务文件**：内置五种短工作（`.work.md`）与长期任务（`.longterm.md`），并支持自定义逐条评审与供应商比选模式。
- **模型用量统计**：按工作空间、类别与模型维度分析已观测的调用次数与 Token 消耗。

> 相关文档：[Agent 系统](docs/features/agent-system.md) · [Bot 与交办](docs/features/ai-employees.md) · [工作模式](docs/features/work-modes.md) · [自定义工作模式](docs/features/custom-work-modes.md) · [模型用量](docs/features/model-usage.md)

---

### 3. 硬件、EDA、3D 与 Android 真机协同

把软硬件工程现场装进同一套工作台，让图纸、结构件、真机画面与项目文档共用 Agent 分析能力。

- **KiCad 原理图与 PCB 编辑**：在 Studio 内直接绘制原理图、布局布线、运行 ERC / DRC 并导出生产文件（校验与导出调用本机 KiCad；未装 KiCad 时仍可查看、编辑与保存，并标明未经校验）。
- **Altium & Gerber 只读预览**：缩放、平移、按层查看板图与元件信息，对照图纸让 Agent 梳理连接关系与工程资料。
- **STEP 3D 与自由建模**：查看 STEP 结构件、曲面开槽与 AI 辅助建模。
- **Android 真机与本地数据源**：通过 `@yume-chan/adb` + `scrcpy` 连接用户自有 USB / Wi-Fi ADB 真机；支持只读查询本机配置的数据源。

![CCLink Studio Altium PCB 只读预览：板图、尺寸标注和右侧 Agent 项目解读](docs/images/readme/pcb-agent.jpg)

<div align="center">
  <sub>真实工作台（v0.1.134）：Altium PCB 只读预览与右侧 Agent 项目解读并排展示（图纸只读，不含电路编辑、规则检查或制造校验）。</sub>
</div>

> 相关文档：[Altium 图纸预览](docs/features/altium-readonly-preview.md) · [KiCad 原理图](docs/features/kicad-schematic-editor.md) · [KiCad 电路板](docs/features/kicad-board-editor.md) · [STEP 结构设计](docs/features/step-product-design.md) · [Android 真机](docs/features/agent-device.md) · [数据源](docs/features/data-sources.md)

---

### 4. 三大固定空间、效率导航与可观测内容运营

左侧导航支持一键收展与「全部」能力抽屉，顶栏提供全局搜索（本地文件 + 硬件/网络搜索源）与命令面板；内置三个高频固定空间，与本地项目复用同一套工作空间切换、会话绑定与现场恢复引擎：

| 固定入口 | 核心用途 |
| --- | --- |
| **我的空间** | 个人笔记与记忆、日常提醒、饮食记录、科技日报 |
| **我的公司** | 公司经营与账目、内容独立创作、分步可观测文章发布、手机真机已安装 App 投递、已发布作品的只读运营数据采集 |
| **项目管理** | 只读查看已连接的研发总览、产品与项目详情、每日 Markdown 项目文档、GitHub 提交与发布进度 |

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/readme/navigation-and-themes.gif" alt="左侧导航一键收展、全局搜索、命令面板与外观设置动态演示" />
      <br />
      <sub><strong>效率导航与个性化（实机动态演示，v0.3.40）</strong>：项目首页、左栏导航一键收展、全局搜索、命令面板与外观主题/缩放设置。</sub>
    </td>
    <td width="50%">
      <img src="artifacts/article-day192-20260922/toutiao-plan-result.jpeg" alt="文章发布分步执行计划与公开页面核验" />
      <br />
      <sub><strong>可观测文章发布（历史实测，v0.1.94）</strong>：分步展示执行状态、等待原因与公开页面核验结果（实际发布需账号与文章授权）。</sub>
    </td>
  </tr>
</table>

> 相关文档：[个人与公司空间](docs/features/personal-company-spaces-product-design.md) · [项目管理](docs/design/project-management-2026-12-16/README.md) · [文章发布执行协议](docs/features/article-publishing-observable-execution-protocol.md) · [左侧导航](docs/features/unified-left-navigation.md) · [项目同步](docs/features/project-sync-product-design.md)

---

### 5. 跨机与远端协同（按需启用）

| 通道 | 是否需要 CCLink 登录 | 核心能力与边界 |
| --- | --- | --- |
| **Hosts / SSH 与远程桌面** | 不需要 | 集中管理本机与 SSH 主机、导入 `~/.ssh/config`、打开远程 SSH 终端与 noVNC 远程桌面标签页 |
| **CodexHost 远程项目** | 不需要 | 配对连接你自己的 CodexHost，打开远端项目、浏览/搜索/预览/下载文件（远程文件只读）、对话、审批、停止与只读终端挂载 |
| **CCLink 托管远程服务** | 按需登录 | 账号登录与远程连接解耦；连接已配对的远程 Agent（开源端见 [`AwsomeName/agent`](https://github.com/AwsomeName/agent)），提供远程文件读写、远程会话与远程 PTY |

> 相关文档：[CodexHost 远程项目与对话](docs/features/codexhost-integration.md)

---

## 架构与设计取舍

### 进程边界与工作空间模型

CCLink Studio 严格启用 `contextIsolation` 并禁用 `nodeIntegration`。渲染进程不直连 Node.js 或文件系统；所有跨进程操作经 `preload` 白名单与 Zod 契约校验后，统一交由主进程完成状态读写与权限裁决。

```mermaid
flowchart LR
  subgraph Renderer["Renderer 进程 (React 19 + TypeScript + Zustand)"]
    UI["工作台 UI · Markdown(Tiptap) · 预览 · Agent 面板 · 终端视图"]
  end

  subgraph Preload["Preload 边界 (contextBridge + Zod 契约)"]
    Bridge["类型化白名单 API · 不暴露 Token / UserSig"]
  end

  subgraph Main["Electron Main 进程 (唯一权限与状态裁决层)"]
    Local["本地服务: FS · Git · Terminal(node-pty) · Browser(CDP) · ADB · TTS"]
    Agents["Agent 宿主: Codex · 内置/本机 Claude · agy · OpenCode · MCP 授权"]
    Remote["可选远端域: Hosts/SSH · CodexHost · CCLink Remote"]
  end

  UI <--> Bridge
  Bridge <--> Local
  Bridge <--> Agents
  Bridge <--> Remote
```

<table>
  <tr>
    <td width="50%">
      <img src="promotion/assets/graphics/capability-map.png" alt="CCLink Studio 围绕工作空间的能力关系示意" />
      <br />
      <sub><strong>单一工作空间事实源</strong>：本地文件、Markdown、浏览器、终端与 Agent 围绕同一份工作空间上下文运转，状态按空间隔离恢复。</sub>
    </td>
    <td width="50%">
      <img src="promotion/assets/graphics/workflow.png" alt="从资料归位到可修改成果的四步协作流" />
      <br />
      <sub><strong>可核验协作闭环</strong>：材料归位 → 明确范围 → 授权内工具执行 → 检查结果并落盘回本地项目。</sub>
    </td>
  </tr>
</table>

### 关键设计取舍

CCLink Studio 遵循 [`docs/architecture.md`](docs/architecture.md) 中的工程约束，在产品与工程上做出了以下明确取舍：

| 取舍维度 | 我们的选择 | 为什么这样做 |
| --- | --- | --- |
| **本地优先 vs. 云端绑定** | 本地能力 100% 免费免登录，单仓库直接启动；远程服务仅在明确进入时按需启用 | 避免登录墙、云服务波动或账号失效打断日常本地工作；桌面端不承担云端收费安全边界 |
| **统一权限 vs. 模块各自设防** | 所有 Agent 后端与 UI 共用主进程同一套权限逻辑与业务服务 | 保证「完全访问 / 自动 / 严格」三档行为在列工具、调用、续接和实际执行上完全一致，杜绝模块私加第二套白名单 |
| **同类逻辑复用 vs. 入口分叉** | 本地项目与三大固定空间、本地与远程会话共用同一套状态管理、上下文菜单与恢复机制 | 业务差异仅用配置与策略表达，不维护两套并行实现，降低状态串仓和行为不一致风险 |
| **凭证安全（`NO_SYSTEM_KEYCHAIN`）** | 不读写系统钥匙串（`safeStorage` / Keychain）；应用凭证存在权限收紧的本机文件，本机 CLI 凭证完全由各 CLI 自管 | 兼顾开源本地可运行与双通道隔离，消除频繁钥匙串弹窗与跨工具凭证污染（[ADR 0011](docs/decisions/0011-release-signing-runtime-keychain-boundary.md) · [ADR 0050](docs/decisions/0050-two-claude-lanes-and-local-agent-credentials.md)） |
| **薄安装包 vs. 全量内置** | 安装包不内置 Claude Runtime，首次使用按需安装 Studio 托管的固定版本 | 控制安装包体积、解耦桌面发版与 Runtime 升级，并保留 `managed` / `system` / `custom` 切换自由（[ADR 0010](docs/decisions/0010-thin-runtime-package.md) · [ADR 0051](docs/decisions/0051-managed-claude-runtime-default.md)） |
| **可观测核验 vs. 黑盒自动执行** | 浏览器自动化按需接管（默认关闭调试端口）；文章发布拆为真实事件驱动的小步骤并核验页面结果 | 防止静默失败、误操作或 Agent 口头宣称成功；关键写入、公开发布与越界操作保留明确人工确认点 |
| **专有工具边界** | Android 仅连自有 USB/Wi-Fi 真机，不下载 SDK 或模拟器；Altium 坚持只读预览，KiCad 校验导出委托本机 KiCad | 专注工作台集成与 AI 协作，不重复造重量级外围工具链，缺失外设/工具时优雅降级不阻断启动 |

### 核心技术栈

| 层级 | 技术选型 |
| --- | --- |
| 桌面与构建 | Electron 43 · electron-vite · Vite · pnpm |
| 前端与状态 | React 19 · TypeScript 5（严格模式）· Zustand |
| 编辑与预览 | Tiptap / ProseMirror · CodeMirror 6 · xterm.js · Three.js · PDF.js |
| 自动化与设备 | Playwright over CDP · `node-pty` · `@yume-chan/adb` + `scrcpy` + `agent-device` |
| 契约与离线语音 | `@modelcontextprotocol/sdk` · Zod · `sherpa-onnx-node`（Kokoro TTS） |

---

## 快速开始

### 方式 A：直接下载 macOS 安装包（Apple Silicon）

前往 [GitHub Releases](https://github.com/AwsomeName/cclink-studio/releases/latest) 下载最新的 `cclink-studio-<version>-arm64.dmg`。

- 正式 Release 在受保护的 GitHub Actions 环境中完成 Developer ID 签名与 Apple 公证。
- 启动后免登录即可使用全部本地能力，并支持应用内稳定通道检查更新。

### 方式 B：从源码运行

**环境要求**：`macOS 13+` · `Node.js 20+` · `pnpm 9+`（仓库声明 `pnpm@11.5.0`）

```bash
git clone https://github.com/AwsomeName/cclink-studio.git
cd cclink-studio
pnpm install
pnpm dev
```

使用内置脚本管理后台开发进程（`pnpm studio:start` 会在缺少 `node_modules` 时先自动安装依赖）：

```bash
pnpm studio:start    # 启动或重启后台开发进程
pnpm studio:status   # 查看运行状态
pnpm studio:logs     # 查看日志
pnpm studio:stop     # 停止进程
```

---

## 其他补充

### 环境配置与运行时说明

<details>
<summary><strong>Agent 后端与 Runtime 配置细节</strong></summary>

- **默认后端（本机 Codex）**：需本机已安装兼容版本 Codex CLI 并完成登录；缺失或不支持的认证方式会明确报错，不自动切换到其他后端。
- **Claude 双通道隔离**：
  - **Studio 内置 Claude**：在 `设置 > Agent` 配置服务商、API 地址与 API Key；API Key 由主进程 `CredentialService` 保存到 `userData/credentials/credentials.json`，不写入工作空间、普通设置或诊断日志。
  - **本机 Claude**：使用本机已安装的 `claude` 与你自己的登录，Studio 不读取或复制其凭证。
- **按需安装 Runtime**：新安装默认使用 Studio 管理的固定版本（`managed`），首次使用需在 `设置 > 组件管理` 点击「安装并启用」。
- 参考文档：[ADR 0022](docs/decisions/0022-codex-default-local-runtime.md) · [ADR 0050](docs/decisions/0050-two-claude-lanes-and-local-agent-credentials.md) · [Codex 验收](docs/testing/codex-default-local-agent.md) · [Claude 认证隔离](docs/testing/claude-auth-isolation.md)。

</details>

<details>
<summary><strong>Android 真机环境说明</strong></summary>

- 仅支持用户自有 USB 或 Wi-Fi ADB 真机；不下载 Android SDK、不创建 AVD、不启动模拟器，也不依赖托管设备服务。
- 本机没有 `adb` 时应用照常启动，Android 能力降级为不可用，并提示连接本机已有 `adb` 或配置 `ANDROID_HOME` / `ANDROID_SDK_ROOT`。

</details>

<details>
<summary><strong>完整能力边界与独立组件说明</strong></summary>

CCLink Studio 是 CCLink 唯一的 GPL-3.0-only 开源桌面应用。本仓库支持单仓独立运行，不依赖任何外部私有仓库或托管配置；云端服务与远程 Agent（[`AwsomeName/agent`](https://github.com/AwsomeName/agent) / npm `chatcc-agent`）独立维护与发布。

| 能力域 | 状态 | 边界说明 |
| --- | --- | --- |
| 本地工作空间、文件与固定入口 | 免费本地 | 目录读写、三栏布局与状态恢复、我的空间 / 我的公司 / 项目管理 |
| 文档编辑器与多格式预览 | 免费本地 | Markdown（Tiptap + CodeMirror）、自动保存、PDF / XLSX / PPTX 预览 |
| 内嵌浏览器与 Playwright 自动化 | 免费本地 | Electron Chromium，在用户监视与授权边界下按需接管 |
| 多后端本地 Agent / Bot / 工作模式 | 免费本地 | 默认本机 Codex，支持两套 Claude / 本机 agy / OpenCode；Bot 自动执行目前仅支持调研类 |
| 终端、Git 与本地朗读 | 免费本地 | 本地 PTY 免登录；Git 状态/提交/同步；Kokoro 离线 TTS |
| KiCad / Altium / STEP / 数据源 / Android | 免费本地 | KiCad 校验导出需本机 KiCad；Altium 只读；Android 仅自有真机 |
| Hosts / SSH / noVNC / CodexHost | 可选免登录 | 连接用户自有主机与 CodexHost（CodexHost 远程文件只读，无远程 PTY） |
| CCLink 远程账号、文件、会话与 PTY | 可选内置域 | 仅在用户主动登录并连接时启用，故障不阻断本地工作台 |
| 桌面支付、WebDAV、托管设备服务 | 不包含 | 云端计费/授权边界由云服务独立执行，签名与公证仅在受保护 Release runner 运行 |

</details>

### 本地验证、打包与仓库结构

```bash
# 类型检查、代码规范、单测、边界校验与构建
pnpm verify

# 独立桌面壳冒烟检查（无登录状态下验证本地核心闭环）
pnpm smoke:standalone

# 本地生成 Apple Silicon arm64 验收包（ad-hoc 签名，产出位于 dist/）
pnpm package:local
```

> 本地打包产物名固定为 `CCLink Studio 开源版`，不包含 Developer ID 签名、Apple 公证或生产发布配置。详见 [`docs/ops/package-target-check.md`](docs/ops/package-target-check.md) 与 [`docs/ops/local-smoke-check.md`](docs/ops/local-smoke-check.md)。

```text
cclink-studio/
├── docs/                  # 架构宪法、ADR 决策记录、功能设计与验收文档
├── scripts/               # 开发启动、冒烟测试、边界校验与本地/正式发布脚本
├── src/
│   ├── main/              # Electron 主进程、本地服务、Agent 宿主与可选远端域
│   ├── preload/           # contextBridge 白名单 API 暴露层
│   ├── renderer/          # React 工作台界面与前端状态管理
│   └── shared/            # 跨进程共享 IPC 契约与 Zod Schema
├── electron-builder.yml   # 开源本地打包配置（不含官方发布凭证）
└── package.json
```

### 文档导航

| 方向 | 推荐阅读 |
| --- | --- |
| **架构与贡献** | [完整文档索引](docs/README.md) · [架构设计与架构宪法](docs/architecture.md) · [开发指南](docs/development.md) · [ADR 决策索引](docs/decisions/README.md) · [S0–S4 稳定化记录](docs/stabilization.md) |
| **核心工作台** | [文档编辑器](docs/features/document-editor.md) · [浏览器自动化](docs/features/browser-automation.md) · [Agent 系统](docs/features/agent-system.md) · [统一上下文操作](docs/features/context-action-system.md) · [可配置快捷键](docs/features/configurable-keybinding-system.md) |
| **空间、硬件与远端** | [个人与公司空间](docs/features/personal-company-spaces-product-design.md) · [KiCad 原理图](docs/features/kicad-schematic-editor.md) · [Altium 预览](docs/features/altium-readonly-preview.md) · [CodexHost 集成](docs/features/codexhost-integration.md) · [Android 真机](docs/features/agent-device.md) |
| **安全、测试与发布** | [本地凭证边界](docs/features/local-credentials.md) · [本地冒烟检查](docs/ops/local-smoke-check.md) · [本地打包检查](docs/ops/package-target-check.md) · [OSS 发布手册](docs/ops/oss-release-runbook.md) |

### 许可证

本项目基于 [GNU General Public License v3.0 only (GPL-3.0-only)](LICENSE) 开源。
