# CCLink Studio

**以项目为中心，和 AI 在同一个本地工作台里完成工作。**

[![GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS-lightgrey)](https://github.com/AwsomeName/cclink-studio)
[![Electron](https://img.shields.io/badge/Electron-43.1-47848F)](https://www.electronjs.org/)

[下载 macOS Apple Silicon 版](https://github.com/AwsomeName/cclink-studio/releases/latest) · [从源码启动](#快速开始) · [功能文档](#文档)

打开本地目录，边看资料、边写文档，与 Agent 协作处理手头的工作。本地工作台免费，免 CCLink 登录；模型使用你自己的账号或 API，远程服务按需登录。

![CCLink Studio：多项目工作空间、本地文件树、内嵌浏览器和右侧 Agent 会话列表](docs/images/readme/browser-workspace.jpg)

*真实工作台（v0.1.134）：顶部切换项目，左侧管理文件，中央阅读网页，右侧保留会话。点击图片可查看完整界面。*

## 在一个工作空间里完成工作

### 文档就在手边，Agent 共享工作上下文

从本地文件树打开 Markdown，直接编辑并保存。把当前文档、文件或任务资源提供给 Agent，让讨论围绕实际材料展开。新建本地会话默认使用 Codex，也可选择 Studio 内置 Claude（自配 API）或本机 Claude（你自己的登录）；文件访问与工具操作沿用 Studio 的授权边界。

![CCLink Studio Markdown 编辑器：本地文件、文档与 Agent 协作](promotion/assets/screenshots/studio-writing.jpg)

*文档演示截图（v0.1.118）：本地 Markdown 与待发送的 Agent 指令。*

[文档编辑](docs/features/document-editor.md) · [Agent 系统](docs/features/agent-system.md)

### 查资料与写作，不必离开工作台

浏览器与文档作为标签页并排管理。打开参考网页、切回草稿，或把网页作为 Agent 的操作目标；需要自动化时，在用户监视与权限约束下使用 Playwright。

[浏览器自动化](docs/features/browser-automation.md)

### 打开 PCB，图纸与讨论并排看

直接查看 Altium 原理图、PCB 与工程引用，无需离开工作空间。支持缩放、平移和 PCB 图层切换；在同一界面里对照图纸与 Agent 的分析，梳理元件、连接和项目资料。

![CCLink Studio Altium PCB 只读预览：板图、尺寸标注和右侧 Agent 项目解读](docs/images/readme/pcb-agent.jpg)

*真实工作台（v0.1.134）：PCB 预览与 Agent 解读并排展示。图纸只读，不包含电路编辑、规则检查或制造校验。*

KiCad 工程可以直接在 Studio 里编辑：画原理图、摆放和布线、运行 ERC/DRC、导出生产文件。ERC/DRC、保存校验和导出需要本机装有 KiCad；没装时仍可查看、编辑和保存，但会标明未经校验。

[Altium 图纸预览](docs/features/altium-readonly-preview.md) · [KiCad 原理图](docs/features/kicad-schematic-editor.md) · [KiCad 电路板](docs/features/kicad-board-editor.md)

### 文章发布，看得见每一步

围绕原稿、账号和目标平台组织发布任务，把执行步骤、等待原因及核验结果显示在工作台里。发布后继续检查平台页面，保留可查看的执行与结果记录。

![CCLink Studio 文章发布：分步执行计划、公开页面图片核验及 Agent 执行记录](artifacts/article-day192-20260922/toutiao-plan-result.jpeg)

*历史实测截图（v0.1.94）：一条头条发布任务的步骤与公开页面核验记录。实际发布需要对应账号和文章授权。*

[发布执行与核验](docs/features/article-publishing-observable-execution-protocol.md)

### 对话里的命令，接到真实终端

在支持的本地会话中，直接运行代码块里的 shell 命令，再从同一代码块查看对应终端。程序需要输入时，切到 Terminal 接管，不必反复复制命令。

![CCLink Studio 会话命令：右侧代码块的查看终端入口与中央交互式 Terminal](docs/images/readme/conversation-terminal.png)

*真实 Electron 验收截图（v0.1.131）：演示程序等待输入，用户在 Terminal 输入后得到回显。会话内容使用测试夹具，命令在真实本地 PTY 中执行。*

[会话代码块运行命令](docs/features/conversation-command-run.md)

### 还可以做什么

| 场景 | 你可以做的事 |
| --- | --- |
| 把事情交给 Bot | 在项目里新建 Bot，约定目标和完成条件后由它持续推进，卡住时再找你；目前自动执行只支持调研类。[Bot 与交办](docs/features/ai-employees.md) |
| 选择项目能力 | 点左上角「全部」查找并打开能力，固定常用项、调整顺序。交办和 Bot 保留直达入口。本地项目可新建逐条评审或供应商比选。[左侧导航](docs/features/unified-left-navigation.md) · [自定义工作模式](docs/features/custom-work-modes.md) |
| 继续已有工作 | 从项目找回工作和成果。硬件生产和周期值守可从「全部」或命令面板打开。[工作模式与任务文件](docs/features/work-modes.md) |
| 管理个人、公司和项目资料 | 从「我的空间」「我的公司」处理日常资料，从「项目管理」只读查看已连接的研发汇总。[个人与公司](docs/features/personal-company-spaces-product-design.md) · [项目管理](docs/design/project-management-2026-12-16/README.md) · [项目同步](docs/features/project-sync-product-design.md) |
| 查看模型用量 | 查看已观测的调用与 Token 用量，按工作空间、类别和模型分析。[模型用量](docs/features/model-usage.md) |
| 连接自己的设备与数据 | 连接 USB / Wi-Fi ADB Android 真机，或只读查询用户配置的数据源。[Android](docs/features/agent-device.md) · [数据源](docs/features/data-sources.md) |
| 继续远程工作 | 按需登录 CCLink，连接已配对的远程 Agent，使用远程文件、会话和 Terminal；本地工作台独立可用。 |
| 连接自己的 CodexHost | 免 CCLink 登录，打开另一台电脑上的项目，浏览文件（只读），并与那里的 Agent 对话、审批和停止。[CodexHost](docs/features/codexhost-integration.md) |

<details>
<summary>项目定位与完整能力边界</summary>

CCLink Studio 是 CCLink 唯一桌面 App。这个仓库承载可以从源码直接运行的本地工作台，以及可选的 CCLink 远程客户端配套。本地工作空间、Agent、浏览器、Markdown 编辑、Terminal、数据源和 Android 始终免费且不要求登录。

CCLink 云服务和远程 Agent runtime 仍由各自既有部署与 NPM 发布链路承接；本仓库不内置服务秘密、支付、签名、公证或发布凭证。

## 能力边界

| 能力                                   | Studio 状态  | 说明                                                                        |
| -------------------------------------- | ------------ | --------------------------------------------------------------------------- |
| 内嵌浏览器 + Playwright 自动化         | 保留         | Electron 内嵌 Chromium，Agent 可在用户监视下操作网页。                      |
| Markdown 编辑器                        | 保留         | Tiptap/ProseMirror，本地文件读写。                                          |
| 本地 Agent 面板                        | 保留         | 新本地会话默认 Codex；可选内置 Claude（自配 API）或本机 Claude（自己登录）。 |
| Bot 与交办                             | 本地能力     | Bot 归属项目并持续负责交办；当前自动执行只支持调研类交办。                  |
| KiCad 原理图与电路板                   | 本地能力     | 在 Studio 内编辑；本机 KiCad 只作后台引擎。                                 |
| CodexHost 远程项目                     | 可选         | 连接用户自己的 CodexHost，不需要 CCLink 登录；远程文件只读。                |
| 本地文件和工作空间                     | 保留         | 本地目录浏览、文件读写、workspace state 恢复。                              |
| 统一上下文操作                         | 保留         | 右键、键盘和命令入口复用同一命令事实源，按对象贡献操作并提供脱敏诊断。      |
| Terminal                               | 本地与远程   | 本地 shell 免登录；远程 PTY 只通过绑定工作空间的 CCLink adapter 接入。      |
| 数据源只读查询                         | 保留         | 本地配置用户自有数据源，不内置官方云。                                      |
| Android 真机连接                       | 保留本地能力 | 通过用户自有 USB 或 Wi-Fi ADB 真机运行。                                    |
| CCLink Account / Device / Message 网络 | 可选内置域   | 只在用户打开远程入口后登录、连接；失败不影响本地能力。                      |
| 远程工作空间、文件和 Agent 会话        | 可选内置域   | 支持文件读写与远程 Agent；复用统一 Workspace、Tab 和 Terminal 生命周期。    |
| 订阅、配额和付费安全边界               | 云服务负责   | 客户端只能显示提示；当前付费门禁尚未经服务端闭环验证。                      |
| 桌面支付、WebDAV、托管设备服务         | 不迁移       | 云端部署与远程 Agent NPM 独立；签名、公证只在受保护的 Release runner 执行。 |

</details>

## 快速开始

```bash
git clone https://github.com/AwsomeName/cclink-studio.git
cd cclink-studio
pnpm install
pnpm dev
```

也可以使用项目脚本独立启动/重启后台开发进程：

```bash
pnpm studio:start
pnpm studio:status
pnpm studio:logs
pnpm studio:stop
```

`pnpm studio:start` 是本地实测入口，会在缺少 `node_modules` 时先安装依赖，然后重启后台开发进程并输出状态。等价脚本入口是 `bash scripts/studio.sh start`。

本地打包入口：

```bash
pnpm package:local
```

Studio 本地打包只生成 `dist/` 下的 Apple Silicon arm64 验收产物，产品名固定为
`CCLink Studio 开源版`。本地包使用 ad-hoc 签封，不包含 Developer ID
签名、公证、上传或生产 API 注入，也不会修改版本号。打包前后的目标校验见
[`docs/ops/package-target-check.md`](docs/ops/package-target-check.md)。

本仓库默认启动不依赖 `cclink-dev`、`chat-cc/deploy` 或 `chat-cc/Agent`。缺少 CCLink 服务配置时，远程入口明确降级，但本地功能仍完整可用。

验证本地桌面壳是否可独立使用：

```bash
pnpm smoke:local
pnpm smoke:ui
pnpm smoke:workflow
pnpm smoke:restore
pnpm smoke:standalone
```

冒烟检查会启动 Electron、连接真实 renderer，并验证无登录状态下的本地身份、设置、文件系统、浏览器、Agent 状态、Terminal、Android 降级路径、统一上下文操作、本地工作区、Markdown 保存、Terminal cwd 闭环，以及 `lastWorkspacePath` 启动自动恢复。`pnpm smoke:standalone` 会串联全部本地桌面壳冒烟。

### 系统要求

- macOS 13+
- Node.js 20+
- pnpm 9+

### Android

Android 能力只面向用户自有 USB 或 Wi-Fi ADB 真机。CCLink Studio 不下载 Android SDK、不创建 AVD、不启动模拟器，也不依赖托管设备服务。

本地没有 `adb` 时，应用仍应正常启动；设备能力会降级为不可用，并提示连接本机已有 Android SDK/adb 或设置 `ANDROID_HOME` / `ANDROID_SDK_ROOT`。

### Agent

CCLink Studio 不提供模型服务。新建本地会话默认连接本机 Codex，使用 Codex 自己的
ChatGPT 文件登录与账号额度；需要本机已安装兼容版本并完成登录。缺少 CLI 或不支持的
认证方式会明确报错，不自动切换到其他后端。已有 Claude 会话保留原绑定。

Claude 有两套，彼此独立，在首条消息前从 Agent 选择器切换，鉴权失败不会互相回退：

- **Studio 内置 Claude**：需要在 `设置 > Agent` 配置模型提供商、API 地址和 API Key，不使用本机
  Claude 的订阅登录。
- **本机 Claude**：使用你本机已安装的 `claude` 和它自己的登录（含订阅），Studio 不读取或复制其凭证。

内置 Claude 可以选择 `managed`、`system` 或 `custom` Runtime 来源。
API Key 由主进程 `CredentialService` 保存到
Electron `userData/credentials/credentials.json`，不会写入工作空间、普通设置或
诊断日志。

安装包不包含 Claude Runtime（[ADR 0010](docs/decisions/0010-thin-runtime-package.md)）。新安装默认使用
Studio 管理的固定版本（`managed`），需要在 `设置 > 组件管理` 点击“安装并启用”后才能使用；
已有安装保留原来的选择（[ADR 0051](docs/decisions/0051-managed-claude-runtime-default.md)）。

当前默认后端与认证边界见 [ADR 0022](docs/decisions/0022-codex-default-local-runtime.md) 和
[ADR 0050](docs/decisions/0050-two-claude-lanes-and-local-agent-credentials.md)；
实测范围见 [Codex 验收](docs/testing/codex-default-local-agent.md) 与
[Claude 认证隔离](docs/testing/claude-auth-isolation.md)。

## 仓库结构

```text
cclink-studio/
├── docs/                  # 当前架构、开发和功能文档
├── scripts/               # 本地开发和本地打包脚本
├── src/
│   ├── main/              # Electron 主进程与本地服务
│   ├── preload/           # contextBridge 白名单 API
│   ├── renderer/          # React 工作台 UI
│   └── shared/            # 跨进程共享 contract
├── electron-builder.yml   # Studio 本地打包配置，不包含生产发布凭证
└── package.json
```

## 相关实现位置

当前不存在额外拆分出的云端或 Agent 独立项目。

以下是维护者机器上的相关仓库，运行本仓库不需要它们：

- `cclink-dev`：迁移期只读参考与云端/发布运维工作区，不拥有第二套桌面源码或发布入口。
- `/Users/apple/Desktop/chat-cc/deploy`：CCLink 云函数和账号体系。
- `/Users/apple/Desktop/chat-cc/Agent`：CCLink Agent runtime。

## 文档

- [完整文档索引](docs/README.md)
- [架构设计与架构宪法](docs/architecture.md)
- [已关闭的稳定化阶段](docs/stabilization.md)
- [开发指南](docs/development.md)
- [本地冒烟检查](docs/ops/local-smoke-check.md)
- [浏览器自动化](docs/features/browser-automation.md)
- [Agent 系统](docs/features/agent-system.md)
- [文档编辑器](docs/features/document-editor.md)
- [统一上下文操作系统](docs/features/context-action-system.md)
- [数据源](docs/features/data-sources.md)
- [Android agent-device](docs/features/agent-device.md)
- [CodexHost 远程项目与对话](docs/features/codexhost-integration.md)
- [Runtime 组件（已交付）与能力插件（已暂停）](docs/features/runtime-components-and-capability-plugins.md)
- [Runtime 组件与能力插件开发方案（已暂停）](docs/features/runtime-components-and-capability-plugins-development-plan.md)

## 许可证

CCLink Studio 开源桌面壳使用 [GPL v3](LICENSE) 许可证。
