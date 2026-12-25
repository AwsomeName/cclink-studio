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
  <a href="#核心能力">核心能力</a>
  ·
  <a href="#2-多后端-agent-与算力位">多后端 Agent</a>
  ·
  <a href="#5-跨机与远端协同">跨机与远端</a>
  ·
  <a href="#快速开始">快速开始</a>
  ·
  <a href="#文档导航">文档导航</a>
</p>

> **本地能力永久免费且免登录** · **BYO AI（使用你自己的账号或 API）** · **远程服务按需开启**

</div>

<br />

![CCLink Studio v0.3.40 工作台全景动态演示：文件树、Markdown 编辑、源码标签、真实本地终端与能力全景面板](docs/images/readme/workbench-tour.gif)

<div align="center">
  <sub><strong>实机动态演示（v0.3.40，隔离演示项目）</strong>：在同一个窗口内浏览文件树、编辑 Markdown、并排查看源码、在真实本地 PTY 执行命令，并一键展开左侧「全部」能力抽屉。</sub>
</div>

---

## 为什么选择 CCLink Studio

大多数 AI 工具只提供一个聊天框，而真实工作分散在文件树、文档、浏览器、终端、原理图与多台设备之间。CCLink Studio 把这些现场整合进同一个桌面工作台：

| 设计支柱 | 你能得到的体验 |
| --- | --- |
| **以工作空间为中心** | 打开任意本地目录即成项目工作空间，内置「我的空间」「我的公司」「项目管理」三大固定入口；文件树、标签页、布局与会话状态按工作空间隔离并自动恢复。 |
| **上下文就在手边** | 当前编辑的 Markdown、打开的网页、终端输出、PCB 图纸、数据源记录均可直接挂载给 Agent；对话里的 shell 代码块可一键送入真实本地终端运行并接管输入。 |
| **Local-First，零厂商锁定** | 单仓库独立运行，不强绑定任何云账号；多套本机 Agent 后端自由切换，凭证仅存于本机（不依赖系统钥匙串），远程能力全部按需开启且失败不影响本地使用。 |

<table>
  <tr>
    <td width="50%">
      <img src="promotion/assets/graphics/capability-map.png" alt="CCLink Studio 围绕工作空间的能力关系示意" />
      <br />
      <sub><strong>围绕工作空间组织一切</strong>：文件、Markdown、内嵌浏览器、本地终端与 Agent 共享同一份项目现场。</sub>
    </td>
    <td width="50%">
      <img src="promotion/assets/graphics/workflow.png" alt="从资料归位到可修改成果的四步协作流" />
      <br />
      <sub><strong>四步可核验协作流</strong>：材料归位 → 明确范围 → 授权内工具协作 → 检查并保存回本地项目。</sub>
    </td>
  </tr>
</table>

---

## 核心能力

### 1. 文档、内嵌浏览器与真实终端一体化

把资料查阅、文档写作、代码与命令执行放在同一个窗口内完成，不必在十几个应用之间来回切屏。

- **Markdown 与多格式工作区**：基于 Tiptap / ProseMirror 的所见即所得与 CodeMirror 源码编辑，支持自动保存、外部修改冲突保护、本地图片管理，以及 PDF / XLSX / PPTX 只读预览。
- **内嵌 Chromium 与按需 Playwright 自动化**：参考网页与草稿标签页并排展示；需要自动化操作时，在可见窗口与用户权限边界内调用 Playwright，支持多账号 Session 隔离与网页截图。
- **交互式本地终端与 Git**：内置基于 `node-pty` 的本地 Terminal，支持在会话代码块中直接运行命令并切回终端交互输入；内置左下角 Git 状态、Diff、提交推送与项目同步。
- **语音输入与本地朗读**：内置语音转写及基于 Kokoro 的本地离线 TTS 朗读，支持 Markdown、网页选区与对话消息朗读。

![CCLink Studio 多项目工作空间、内嵌浏览器与右侧 Agent 会话](docs/images/readme/browser-workspace.jpg)

<div align="center">
  <sub>真实工作台（v0.1.134）：顶部切换项目，左侧浏览文件，中央用内嵌浏览器阅读参考网页，右侧随时与 Agent 讨论。</sub>
</div>

<br />

<table>
  <tr>
    <td width="50%">
      <img src="promotion/assets/screenshots/studio-writing.jpg" alt="Markdown 编辑器与 Agent 协作" />
      <br />
      <sub><strong>文档与 Agent 同屏协作</strong>（演示截图，v0.1.118）：本地文件树、Markdown 草稿与上下文挂载。</sub>
    </td>
    <td width="50%">
      <img src="docs/images/readme/conversation-terminal.png" alt="对话代码块一键运行并接入真实终端" />
      <br />
      <sub><strong>代码块直连本地 PTY</strong>（Electron 验收截图，v0.1.131）：程序等待输入时，可直接切到中央 Terminal 接管。</sub>
    </td>
  </tr>
</table>

相关文档：[文档编辑器](docs/features/document-editor.md) · [浏览器自动化](docs/features/browser-automation.md) · [会话代码块运行命令](docs/features/conversation-command-run.md) · [本地朗读](docs/features/local-tts.md) · [统一上下文操作](docs/features/context-action-system.md) · [可配置快捷键](docs/features/configurable-keybinding-system.md)

---

### 2. 多后端 Agent 与算力位

CCLink Studio 不绑定单一模型厂商，也不替你代持模型服务。所有 Agent 后端在主进程走同一套权限与工具授权体系，支持算力位菜单切换、额度池观测、待发送消息队列与模型用量分析。

![CCLink Studio v0.3.40 多后端 Agent 算力位切换与全局设置动态演示](docs/images/readme/agent-slots-demo.gif)

<div align="center">
  <sub><strong>实机动态演示（v0.3.40，隔离演示环境）</strong>：右侧新建会话与提示词输入 → 展开底部多后端算力位选择器 → 浏览全新的「服务商与密钥」「外观」「编辑器」设置页。</sub>
</div>

<br />

| 后端 | 定位与凭证来源 | 隔离与说明 |
| --- | --- | --- |
| **本机 Codex（默认）** | 连接本机已安装的 Codex CLI，使用其自有登录与账号额度 | 新建本地会话默认后端；缺少 CLI 或认证无效时明确提示，不静默回退 |
| **Studio 内置 Claude** | 在 `设置 > Agent` 配置 API 地址与 API Key，独立于本机 Claude 登录 | 凭证存于应用 `userData/credentials/credentials.json`；支持 `managed` / `system` / `custom` Runtime |
| **本机 Claude** | 调用本机已安装的 `claude` 及其自身登录（含订阅） | 与内置 Claude 完全隔离，Studio 不读取、不复制其凭证 |
| **本机 agy** | 接入本机 Antigravity CLI，支持算力位菜单切换、额度池观测与接手 | 支持常规读写与命令执行、重启后续聊 |
| **OpenCode** | 按需配置与使用的外部 Agent 后端 | 统一纳入组件与会话管理 |

除日常对话外，还提供结构化协作形态：

- **Bot 与交办**：在项目内创建持续负责事务的 Bot，约定目标与完成条件后推进任务、卡住时向用户请示（当前自动执行仅支持调研类交办）。
- **工作模式与任务文件**：内置五种短工作（`.work.md`）与长期任务（`.longterm.md`），并支持在本地项目自定义逐条评审或供应商比选模式。
- **模型用量与诊断**：按工作空间、类别与模型维度统计已观测的调用与 Token 消耗。

相关文档：[Agent 系统](docs/features/agent-system.md) · [Bot 与交办](docs/features/ai-employees.md) · [工作模式](docs/features/work-modes.md) · [自定义工作模式](docs/features/custom-work-modes.md) · [模型用量](docs/features/model-usage.md)

---

### 3. 硬件、EDA、3D 与真机设备

不止服务软件研发，也能在同一工作台里协同处理硬件原理图、电路板、结构件与 Android 真机。

- **KiCad 原理图与 PCB 编辑**：直接在 Studio 内打开并编辑 KiCad 原理图与电路板，支持布局布线、ERC / DRC 与生产文件导出（校验与导出调用本机 KiCad；未安装 KiCad 时仍可查看、编辑和保存，并标明未经校验）。
- **Altium & Gerber 只读预览**：直接缩放、平移和切换 PCB 图层，对照板图与 Agent 梳理元件、连接关系和项目资料。
- **STEP 结构件与 3D 建模**：支持 STEP 结构预览、曲面开槽与 AI 辅助自由建模。
- **Android 真机连接 & 本地数据源**：通过 `@yume-chan/adb` 与 `scrcpy` 连接用户自有 USB / Wi-Fi ADB 真机（不下载 SDK、不创建模拟器）；支持只读查询用户本机配置的数据源。

![CCLink Studio Altium PCB 只读预览：板图、尺寸标注和右侧 Agent 项目解读](docs/images/readme/pcb-agent.jpg)

<div align="center">
  <sub>真实工作台（v0.1.134）：Altium PCB 只读预览与右侧 Agent 项目解读并排展示（不含电路编辑、规则检查或制造校验）。</sub>
</div>

相关文档：[Altium 图纸预览](docs/features/altium-readonly-preview.md) · [KiCad 原理图](docs/features/kicad-schematic-editor.md) · [KiCad 电路板](docs/features/kicad-board-editor.md) · [STEP 结构设计](docs/features/step-product-design.md) · [Android 真机](docs/features/agent-device.md) · [数据源](docs/features/data-sources.md)

---

### 4. 三大固定空间、效率导航与可观测内容运营

左侧导航支持一键收展与「全部」能力面板，顶栏内置全局搜索（支持本地文件与硬件/网页搜索源）与命令面板，并固定提供三个高频工作入口，与普通本地项目共享同一套工作空间切换、会话绑定与现场恢复机制：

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
      <sub><strong>可观测文章发布（历史实测，v0.1.94）</strong>：分步展示执行状态、等待原因与公开页面核验结果（实际发布需用户账号与文章授权）。</sub>
    </td>
  </tr>
</table>

相关文档：[个人与公司空间](docs/features/personal-company-spaces-product-design.md) · [项目管理](docs/design/project-management-2026-12-16/README.md) · [文章发布执行协议](docs/features/article-publishing-observable-execution-protocol.md) · [左侧导航](docs/features/unified-left-navigation.md) · [项目同步](docs/features/project-sync-product-design.md)

---

### 5. 跨机与远端协同

所有远程与跨机能力均为**可选模块**，按需启用；未配置、离线或远端异常时，本地工作台始终完整可用。

| 通道 | 是否需要 CCLink 登录 | 主要能力与边界 |
| --- | --- | --- |
| **Hosts / SSH 与远程桌面** | 不需要 | 集中管理本机与 SSH 主机、导入 SSH 配置、打开远程终端与 noVNC 远程桌面标签页 |
| **CodexHost 远程项目** | 不需要 | 配对连接你自己的 CodexHost，打开远端项目、浏览/搜索/预览/下载文件（远程文件只读）、对话、审批、停止与只读终端挂载 |
| **CCLink 托管远程服务** | 按需登录 | 账号登录与远程连接解耦；连接已配对的远程 Agent（开源端见 [`AwsomeName/agent`](https://github.com/AwsomeName/agent)），提供远程工作空间文件操作、远程会话与远程 PTY |

相关文档：[CodexHost 远程项目与对话](docs/features/codexhost-integration.md)

---

## 技术栈与安全架构

CCLink Studio 严格启用 `contextIsolation` 并禁用 `nodeIntegration`。渲染进程不得直连 Node.js 或文件系统，所有跨进程调用均经 `preload` 白名单与 Zod 契约校验后交由主进程服务执行。

```mermaid
flowchart LR
  subgraph Renderer["Renderer 进程 (React 19 + TypeScript + Zustand)"]
    UI["工作台 UI · Markdown(Tiptap) · 预览 · Agent 面板 · 终端视图"]
  end

  subgraph Preload["Preload 边界 (contextBridge + 类型化契约)"]
    Bridge["白名单 API · 不暴露 Token / UserSig"]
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

| 层级 | 核心技术 |
| --- | --- |
| 桌面与构建 | Electron 43 · electron-vite · Vite · pnpm |
| 前端框架 | React 19 · TypeScript 5（严格模式）· Zustand |
| 编辑与可视化 | Tiptap / ProseMirror · CodeMirror 6 · xterm.js · Three.js · PDF.js |
| 自动化与设备 | Playwright over CDP · `node-pty` · `@yume-chan/adb` + `scrcpy` + `agent-device` |
| 协议与语音 | `@modelcontextprotocol/sdk` · Zod · `sherpa-onnx-node`（Kokoro TTS） |

---

## 快速开始

### 方式 A：下载安装包（macOS Apple Silicon）

前往 [GitHub Releases](https://github.com/AwsomeName/cclink-studio/releases/latest) 下载最新的 `cclink-studio-<version>-arm64.dmg`。

- 正式 Release 在受保护的 GitHub Actions 环境中完成 Developer ID 签名与 Apple 公证。
- 启动后即可免登录使用全部本地能力，并在应用内检查稳定通道更新。

### 方式 B：从源码运行

**环境要求**：`macOS 13+` · `Node.js 20+` · `pnpm 9+`（仓库声明 `pnpm@11.5.0`）

```bash
git clone https://github.com/AwsomeName/cclink-studio.git
cd cclink-studio
pnpm install
pnpm dev
```

使用内置脚本管理后台开发进程（`pnpm studio:start` 会在缺少 `node_modules` 时自动安装依赖）：

```bash
pnpm studio:start    # 启动或重启后台开发进程
pnpm studio:status   # 查看运行状态
pnpm studio:logs     # 查看日志
pnpm studio:stop     # 停止进程
```

### 环境配置说明

<details>
<summary><strong>Agent 后端与 Runtime 说明</strong></summary>

- **默认后端（本机 Codex）**：需本机已安装兼容版本 Codex CLI 并完成登录；缺失或未登录时会明确提示，不自动切换到其他后端。
- **Claude 双通道隔离**：
  - **Studio 内置 Claude**：在 `设置 > Agent` 配置模型提供商、API 地址与 API Key；API Key 由主进程 `CredentialService` 写入 `userData/credentials/credentials.json`，不进入工作空间、普通设置或诊断日志。
  - **本机 Claude**：使用本机已安装的 `claude` 与你自己的登录，Studio 不读取或复制其凭证。
- **薄安装包策略**：安装包不内置 Claude Runtime（[ADR 0010](docs/decisions/0010-thin-runtime-package.md)）。新安装默认指向 Studio 托管的固定版本（`managed`），首次使用需在 `设置 > 组件管理` 点击“安装并启用”（[ADR 0051](docs/decisions/0051-managed-claude-runtime-default.md)）。
- 详见 [ADR 0022](docs/decisions/0022-codex-default-local-runtime.md)、[ADR 0050](docs/decisions/0050-two-claude-lanes-and-local-agent-credentials.md)、[Codex 验收](docs/testing/codex-default-local-agent.md) 与 [Claude 认证隔离](docs/testing/claude-auth-isolation.md)。

</details>

<details>
<summary><strong>Android 真机环境说明</strong></summary>

- 仅支持用户自有 USB 或 Wi-Fi ADB 真机；CCLink Studio 不下载 Android SDK、不创建 AVD、不启动模拟器，也不依赖托管设备服务。
- 本机缺少 `adb` 时，应用照常启动，Android 能力自动降级为不可用，并提示配置本机 `ANDROID_HOME` / `ANDROID_SDK_ROOT`。

</details>

---

## 本地打包、验证与仓库结构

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

---

## 能力边界与项目定位

<details>
<summary><strong>展开查看完整能力边界与独立组件说明</strong></summary>

CCLink Studio 是 CCLink 唯一的 GPL-3.0-only 开源桌面应用。本仓库支持单仓独立运行，不依赖任何外部私有仓库或托管服务配置；云端服务与远程 Agent（[`AwsomeName/agent`](https://github.com/AwsomeName/agent) / npm `chatcc-agent`）独立维护与发布。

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
| 凭证与安全 | 本地文件 | 遵守 `NO_SYSTEM_KEYCHAIN`（不读写系统钥匙串），凭证仅存本机受限目录 |
| 桌面支付、WebDAV、托管设备服务 | 不包含 | 云端计费/授权边界由云服务独立执行，签名与公证仅在受保护 Release runner 运行 |

</details>

---

## 文档导航

| 方向 | 推荐阅读 |
| --- | --- |
| **架构与贡献** | [完整文档索引](docs/README.md) · [架构设计与架构宪法](docs/architecture.md) · [开发指南](docs/development.md) · [ADR 决策索引](docs/decisions/README.md) · [S0–S4 稳定化记录](docs/stabilization.md) |
| **核心工作台** | [文档编辑器](docs/features/document-editor.md) · [浏览器自动化](docs/features/browser-automation.md) · [Agent 系统](docs/features/agent-system.md) · [统一上下文操作](docs/features/context-action-system.md) · [可配置快捷键](docs/features/configurable-keybinding-system.md) |
| **空间、硬件与远端** | [个人与公司空间](docs/features/personal-company-spaces-product-design.md) · [KiCad 原理图](docs/features/kicad-schematic-editor.md) · [Altium 预览](docs/features/altium-readonly-preview.md) · [CodexHost 集成](docs/features/codexhost-integration.md) · [Android 真机](docs/features/agent-device.md) |
| **安全、测试与发布** | [本地凭证边界](docs/features/local-credentials.md) · [本地冒烟检查](docs/ops/local-smoke-check.md) · [本地打包检查](docs/ops/package-target-check.md) · [OSS 发布手册](docs/ops/oss-release-runbook.md) |

---

## 许可证

本项目基于 [GNU General Public License v3.0 only (GPL-3.0-only)](LICENSE) 开源。
