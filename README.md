<div align="center">

<img src="resources/icon.png" alt="CCLink Studio" width="88" height="88" />

# CCLink Studio

**面向全领域的一人公司（OPC）AI 桌面工作台——把文档、网页、3D 结构、电路、视频、账目与公司经营放进同一套左中右协作空间，让你和 AI 对着真实专业对象交互共创，并按需自定义自己的工作能力与业务应用。**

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
  <a href="#核心交互与重点能力">重点能力</a>
  ·
  <a href="#工程架构与设计取舍">架构与取舍</a>
  ·
  <a href="#快速开始">快速开始</a>
  ·
  <a href="#其他补充">其他补充</a>
</p>

> **本地优先 · 免费免登录** · **面向全行业而非仅限编程** · **BYO AI（使用你自己的账号或 API）**

</div>

<br />

![CCLink Studio 左中右三栏全领域协作概念动态演示：3D 结构设计、KiCad 电路画板、可见网页发布与 OPC 自定义能力](docs/images/readme/workbench-architecture.gif)

<div align="center">
  <sub><strong>概念动态演示（纯虚构脱敏示例）</strong>：同一套「顶栏多空间 + 左栏资源清单 + 中栏全类型可视化与作业台 + 右栏 Agent 交互控制台」，横跨 3D、电路、内容发布与一人公司经营。</sub>
</div>

---

## 核心交互与重点能力

### 1. 左中右三栏：让专家随时干预、让小白边看边学

CCLink Studio 不是“文件列表 + 聊天框”的编程 IDE，也不是把需求丢进黑盒“等 AI 吐完结果就结束”的生成器。AI 的产出水平高度取决于人的审美与经验，因此我们把真实专业对象和执行过程完整摊开在一套三栏工作台里：

- **左侧栏（资源与能力清单）**：上半区是当前项目的能力入口与常驻「全部」抽屉（可固定、隐藏、排序或新建能力）；下半区随能力动态切换成对应资源清单（文件树、任务文件树、交办清单、网页与账号库、日历/计划或应用目录）。
- **中间区域（全类型资源查看器 + 专业能力作业平台）**：支持多标签、左右分屏与网页拆出独立窗口。进入专业任务时自动分为**上下两区**——上半区展示真实可视化对象（3D 装配与剖面、PCB 铜层与走线、可见网页、视频时间线、文档或账目），下半区展示进度步骤、核验证据与操作按钮，并与上方对象**双向点击定位高亮**。
- **右侧栏（Agent 对话交互控制入口）**：在这里 `@` 挂载项目文件、PDF 手册、网页或实测图，切换不同本机 AI 后端（算力位）与权限档位；运行中可继续排队追问，所有风险确认与人工拍板都在这里完成，随时可停止或接管。

![人机交互式、协作式生成闭环：专家随时干预与新人可视化学习](docs/images/readme/human-ai-loop.gif)

<div align="center">
  <sub><strong>人机交互式协作闭环（概念动效）</strong>：不覆写原件、不藏进黑盒——专家把关精调，新人直观学习。</sub>
</div>

- **给有经验的专家（精准指位 + 随时亲手接管）**：在 3D 表面点一下「告诉 Agent 这里」直接带入坐标，改完叠加对比「改前 / 改后」剖面余厚再另存 `V2.step`；看 AI 逐器件、逐走线画 KiCad PCB，满意保留，不满意一键撤销或按 `X` 亲自推挤绕线；挂载器件 PDF 手册让 AI 返回原页截图核对引脚；网页任务全程可见，遇细节随时伸手接管。
- **给跨界者与新人小白（可视化学习现场）**：不必先啃透一堆昂贵重软件就能在中间直接看懂 3D 实体、Altium 原理图交互高亮导览、PCB 飞线与 DRC 报错位置、分步发布状态与等待原因，看不懂的地方在右侧随问随学。

---

### 2. 面向全行业、全领域的跨模态专业作业

代码只是这里处理的众多材料之一。工作台在同一套交互框架下承载多领域专业对象，并把外围重工具委托为后台引擎：

| 领域 | 当前已在 Studio 内落地的核心能力 | 边界与说明 |
| --- | --- | --- |
| **3D 结构设计** | **STEP 装配调试**（整机对齐、点选表面指挥 AI、曲面开槽与走线槽、静态合盖干涉、镜腿开合与软线检查、改前/改后叠加对比）；**AI 自由建模**（内置 OpenCascade WASM 参数化生成可制造 STEP，保留版本链与实测尺寸/体积差）。 | 复杂整机干涉与制造公差仍需人工复核；建模以 OpenCascade 有效实体校验与实测尺寸为准。 |
| **电子电路（EDA）** | **KiCad 原生原理图与 PCB 编辑器**（摆封装、画板框、实时绕行/推挤布线、铺铜与禁布区、实时观看 AI 画板并支持录屏，保存时后台调用本机 KiCad 跑 DRC 与生产导出）；**Altium & Gerber 只读预览**（按层开关、器件搜索与交互式高亮导览）。 | 规则校验、覆铜填充与制造导出委托本机已安装的 KiCad（未装仍可编辑保存并标明未校验）；Altium 坚持只读预览。 |
| **文档、办公与网页** | Tiptap 所见即所得 + CodeMirror 源码双模式 Markdown（自动保存、冲突保护、AI 配图）；PDF / Word / Excel / PPTX 预览；语音输入与 Kokoro 离线朗读；内嵌 Chromium、多账号 Session 隔离与按需 Playwright 自动化。 | Office 文档为只读预览；浏览器默认关闭调试端口，敏感提交与验证码强制交还人工。 |
| **视频创作与内容运营** | **宣发视频工作台**（稿件拆分镜与口播、素材管理、云视频 API 逐次付费确认、本机 FFmpeg 合成 MP4）；**分步可观测文章发布**（逐项呈现准备、核验、图文、保存与公开页核验，支持断点恢复）、手机真机已安装 App 投递与作品运营只读采集。 | 视频合成依赖本机 FFmpeg；文章公开发布必须具备具体账号与文章授权。 |
| **工程、云、数据与真机** | 真实交互式 `node-pty` 终端（对话代码块一键跑并接管输入）、左下角 Git 状态与私有同步、本地只读数据源、Cloudflare Worker 状态/日志/审查部署、通过 ADB + scrcpy 直连用户自有 USB/Wi-Fi Android 真机。 | Android 仅连自有真机，不下载 SDK 或模拟器；数据源当前为只读查询。 |

> **面向未来的全学科延展**：统一的三栏架构（专业对象可视化 + 底层求解器/引擎适配器 + 可复核运行证据 + 右侧 AI 协助）天然面向更广阔的科学和工程领域。仓库中已起草 **AI 芯片（忆阻器/SPICE）**、**仿生大脑（连接组/神经回路仿真）** 与 **机器人远程仿真（Isaac Sim / MuJoCo / ROS）** 的设计方案（当前处于设计阶段，尚未实现），未来亦可继续延展至 **蛋白质、生化与材料** 等专业场景。

---

### 3. 三层由浅入深的「能力自定义」体系

软件不该把每个行业的工作流写死在固定菜单里。CCLink Studio 提供三层递进的自定义机制，让你把自己的经验沉淀成可复用工具：

![三层由浅入深的能力自定义体系：入口编排、自定义工作模式、沙箱业务应用](docs/images/readme/custom-capabilities.png)

<div align="center">
  <sub><strong>三层能力自定义（纯示意图）</strong>：从整理项目布局，到沉淀工作模式，再到直接在本地 Git 沙箱里长出自己的业务应用。</sub>
</div>

1. **自定义项目能力布局**：在左上角「全部」里按需固定、隐藏、拖拽排序当前项目的能力入口，硬件研发、写作运营、公司经营各自独立记忆布局，不丢失后台状态。
2. **自定义可复用工作能力（`新建能力`）**：基于「供应商比选」「逐条评审」等结构化模板，自定义字段、必填项、交期/预算上限与排序偏好（如“镜架选厂”“试戴反馈”“周会复盘”）。既可**纯本地零模型运行**，也可请 AI 协助调规则和给建议；改规则只影响后续新工作，历史每一轮仍锁定为独立 `.work.md` 留存原报价与决策理由。
3. **自定义个人应用与项目业务页面**：在启用本地 Git 的「我的空间」或本地项目里，直接让**专用定制 Agent**编写并热加载属于自己的业务页面和看板（无需重新打包 Studio），并按需托管已核验的本地后台服务。源码由主进程锁定保护——普通 Agent 与 Bot 无法篡改，可执行代码变更必须经隔离预览并由本人确认后才生效和授予数据权限，改坏随时一键切回默认。

---

### 4. 三层人机协作与一人公司（OPC）全周期平台

#### 三个协作层级：即时对话 → 任务文件 → Bot 长期交办
- **普通对话（随时协作）**：你说一步、AI 做一步，适合即兴问答、查资料、配合改文档或画板。
- **任务即文件（`.work.md` / `.longterm.md`）**：短工作（做完即止）与周期值守（定时或随提交触发）直接就是项目里的可读 Markdown 文件，可归档、进 Git、离开 Studio 也能读懂；在 Studio 里打开则自动展开为上下分区的专业作业台。
- **Bot 与交办（对结果负责到底）**：Agent 是干活的，Bot 是负责人。每个项目可建多个长期 Bot，先签范围与验收标准的约定卡，再按依赖续用或新开执行会话持续推进与补查，只在需要你拍板或遇卡点时才在右栏亮出待决卡（*注：通用交办模板引擎仍在推进中，目前 Bot 自动执行限于调研类交办*）。

#### 一人公司（OPC）空间版图 + BYO 多后端与跨机协同

![一人公司 OPC 全领域工作台版图：我的空间、我的公司、项目管理、跨领域项目与多后端/跨机延展](docs/images/readme/opc-ecosystem.png)

<div align="center">
  <sub><strong>一人公司（OPC）工作台版图（纯示意图）</strong>：顶栏三大固定空间 + 任意跨领域专项项目 + 多后端算力与按需跨机延展。</sub>
</div>

- **我的空间（个人底座）**：个人笔记与记忆、日记及自动聚合的事务进展、提醒、饮食、科技日报与个人专属应用。
- **我的公司（OPC 经营总台）**：真实卡点总览（不编造虚构健康分，直达原始凭证）、业务项目关联、月度流水与凭证账目、独立创作与分步可观测发布、作品运营采集、客户与售后。
- **项目管理（研发总览）**：只读汇总多项目进展、每日 Markdown 日志、GitHub 提交与发布追踪，选中资料直接向右侧 AI 提问。
- **多后端 AI（BYO AI）与三条跨机通道**：
  - 本机支持 **Codex（默认）**、**Studio 内置 Claude**、**本机 Claude**、**本机 agy**、**OpenCode**，算力位自由切换且凭证严格隔离；缺失或认证异常明确提示，绝不静默改消费其他账号额度。
  - 按需开启 **Hosts / SSH 与 noVNC 远程桌面（免登录）**、**CodexHost 远程项目（免登录，远程文件只读）**、**CCLink 托管远程服务（按需手机号登录，连接开源远程 Agent [`AwsomeName/agent`](https://github.com/AwsomeName/agent)）**。

---

## 工程架构与设计取舍

### 进程隔离与单一事实源

CCLink Studio 严格开启 `contextIsolation`、禁用 `nodeIntegration`。界面（Renderer）无法直接碰文件系统、子进程或密钥；所有调用必须经类型化 `preload` 白名单和运行时 Schema 校验后，交由主进程完成唯一的状态读写与权限裁决。

```mermaid
flowchart LR
  subgraph Renderer["Renderer 进程 (React 19 + TypeScript + Zustand)"]
    UI["左栏清单 · 中栏全类型查看与作业台 · 右栏 Agent 控制台"]
  end

  subgraph Preload["Preload 边界 (contextBridge + 运行时 Schema 校验)"]
    Bridge["最小白名单 API · 绝不暴露 Token / UserSig / 凭证原文"]
  end

  subgraph Main["Electron Main 进程 (唯一状态所有者与权限裁决层)"]
    Local["本地服务: FS · Git · Terminal(node-pty) · Browser(CDP) · EDA/3D · ADB · TTS"]
    Agents["AI 宿主: Codex · 两套 Claude · agy · OpenCode · Bot 运行时 · 统一权限与审核"]
    Remote["按需远端域: Hosts/SSH · noVNC · CodexHost · CCLink Remote"]
  end

  UI <--> Bridge
  Bridge <--> Local
  Bridge <--> Agents
  Bridge <--> Remote
```

### 六条核心设计取舍（我们坚持什么、刻意不做什么）

| 设计维度 | 我们的选择 | 背后的原因 |
| --- | --- | --- |
| **本地优先，无登录墙** | 全部本地能力永久免费免登录，单仓库即可运行；远程服务完全按需启用，断网或云端故障不影响本地工作 | 个人与一人公司的资产和日常工作不能被云账号、网络波动或平台锁死 |
| **绝不读写系统钥匙串** | 应用运行时严禁调用 macOS Keychain / `safeStorage`；自配 API Key 存于权限收紧的本机文件，绝不窥探或复制本机 Codex / Claude CLI 凭证 | 消除频繁钥匙串弹窗、防止跨工具凭证污染，确保开源本地构建开箱即跑 |
| **一套权限 + 单一状态所有者** | 所有 Agent 后端与 UI 共用主进程同一套权限体系（严格 / 自动 / 完全访问，自动档支持无工具独立 AI 审核）；本地/远程与三大固定空间复用同一套切换、恢复、菜单与快捷键机制 | 防止模块私设第二份白名单或维护两套并行代码，杜绝状态分叉和前后端覆盖 |
| **不信 AI 口头汇报，人工底线不可绕过** | 画板、3D 重建、发布与部署均由真实工具回执和核验结果驱动状态；验证码、付款、法律声明、账号权限变更和范围外破坏性删除强制交由人工处理 | 让自动化既能省力又不会失控；原件只读保护 + 原子落盘，失败绝不留烂摊子 |
| **薄安装包 + 重工具按需解耦** | 不把庞大生态全塞进安装包：托管 Claude Runtime、OCCT WASM、scrcpy 按需安装固定版本；KiCad / FFmpeg / adb 委托本机；缺什么只降级对应能力 | 控制安装包体积，避免任一外围工具缺失拖垮整个工作台启动 |
| **防串仓与防遮挡硬机制** | 多项目切换带代次校验并拒绝过期回包；浏览器自动化任务强绑定「工作空间 + 会话 + 运行 + 标签 + 账号 Profile」；主进程独占浏览器原生视图裁剪保护线 | 解决多项目高并发切换下后台 AI 写错目录、操错网页标签或原生层遮挡顶部标签栏的真实痛点 |

### 核心技术栈

| 层级 | 技术选型 |
| --- | --- |
| 桌面与构建 | Electron 43 · electron-vite · Vite · pnpm |
| 前端与状态 | React 19 · TypeScript 5（严格模式）· Zustand |
| 专业视图与编辑 | Tiptap / ProseMirror · CodeMirror 6 · Three.js · OpenCascade (`replicad`) · xterm.js · PDF.js |
| 自动化、设备与语音 | Playwright over CDP · `node-pty` · `@yume-chan/adb` + `scrcpy` · `sherpa-onnx-node`（Kokoro TTS） |
| 协议与校验 | `@modelcontextprotocol/sdk` · Zod · `@novnc/novnc` |

---

## 快速开始

### 方式 A：下载安装包（macOS Apple Silicon）

前往 [GitHub Releases](https://github.com/AwsomeName/cclink-studio/releases/latest) 下载最新的 `cclink-studio-<version>-arm64.dmg`。

- 正式 Release 在受保护的 GitHub Actions 环境中完成 Developer ID 签名与 Apple 公证。
- 安装后免登录即可使用全部本地能力，并在应用内检查稳定通道更新。

### 方式 B：从源码运行

**环境要求**：`macOS 13+` · `Node.js 20+` · `pnpm 9+`（仓库声明 `pnpm@11.5.0`）

```bash
git clone https://github.com/AwsomeName/cclink-studio.git
cd cclink-studio
pnpm install
pnpm dev
```

也可以使用项目内置脚本管理后台开发进程（`pnpm studio:start` 会在缺少 `node_modules` 时自动安装依赖）：

```bash
pnpm studio:start    # 启动或重启后台开发进程
pnpm studio:status   # 查看运行状态
pnpm studio:logs     # 查看日志
pnpm studio:stop     # 停止进程
```

---

## 其他补充

### 环境与能力边界说明

<details>
<summary><strong>Agent 后端与 Runtime 说明</strong></summary>

- **默认后端（本机 Codex）**：需本机已安装兼容版本 Codex CLI 并完成登录；缺失或认证无效时明确提示，不自动回退消耗其他后端。
- **Claude 双通道隔离**：
  - **Studio 内置 Claude**：在 `设置 > Agent` 配置服务商、API 地址与 API Key，凭证保存在 `userData/credentials/credentials.json`，不进入工作空间、普通设置或诊断日志。
  - **本机 Claude**：直接调用你本机已安装的 `claude` 及其自身登录，Studio 不读取或复制其凭证。
- **按需安装 Runtime**：安装包不内置 Claude Runtime；新安装默认指向 Studio 托管的固定版本（`managed`），首次使用在 `设置 > 组件管理` 点击「安装并启用」即可。
- 参考：[Codex 验收](docs/testing/codex-default-local-agent.md) · [Claude 认证隔离](docs/testing/claude-auth-isolation.md) · [本地凭证边界](docs/features/local-credentials.md)。

</details>

<details>
<summary><strong>外部工具依赖与优雅降级（KiCad / FFmpeg / Android）</strong></summary>

- **KiCad**：未安装本机 KiCad 时，仍可在 Studio 内查看、编辑与保存原理图和电路板，但会标明未经 DRC/规则校验；安装后自动启用完整校验与生产导出。
- **FFmpeg**：用于宣发视频合成导出，缺失时仅影响成片合成，不影响稿件与分镜编辑。
- **Android 真机**：仅支持用户自有 USB 或 Wi-Fi ADB 真机，不下载 Android SDK、不创建模拟器；缺少 `adb` 时应用照常启动，设备能力自动降级并给出配置指引。

</details>

<details>
<summary><strong>完整开源定位与不迁移范围</strong></summary>

CCLink Studio 是 CCLink 唯一的 GPL-3.0-only 开源桌面应用，支持单仓独立运行。云端业务服务与远程 Agent（[`AwsomeName/agent`](https://github.com/AwsomeName/agent) / npm `chatcc-agent`）独立维护和发布。本仓库不包含桌面支付、WebDAV 同步、本地能力付费门控、通用第三方插件市场或托管设备农场；远程服务授权由云端强制执行，签名与公证仅在受保护的 Release runner 中运行。

</details>

### 本地验证、打包与仓库结构

```bash
# 类型检查、代码规范、边界校验、单元测试与构建
pnpm verify

# 独立桌面壳冒烟检查（无登录状态下验证本地核心闭环）
pnpm smoke:standalone

# 本地生成 Apple Silicon arm64 验收包（ad-hoc 签名，产出位于 dist/）
pnpm package:local
```

> 本地打包产物名固定为 `CCLink Studio 开源版`，不含 Developer ID 签名、Apple 公证或生产发布配置。详见 [`docs/ops/package-target-check.md`](docs/ops/package-target-check.md) 与 [`docs/ops/local-smoke-check.md`](docs/ops/local-smoke-check.md)。

```text
cclink-studio/
├── docs/                  # 架构宪法、决策记录、功能设计与验收文档
├── scripts/               # 开发启动、冒烟测试、边界校验与本地/正式发布脚本
├── src/
│   ├── main/              # Electron 主进程、本地服务、AI 宿主与按需远端域
│   ├── preload/           # contextBridge 白名单 API 暴露层
│   ├── renderer/          # React 工作台 UI（左栏清单 / 中栏作业台 / 右栏控制台）
│   └── shared/            # 跨进程共享 IPC 契约与 Zod Schema
├── electron-builder.yml   # 开源本地打包配置（不含官方发布凭证）
└── package.json
```

### 文档导航

| 方向 | 推荐阅读 |
| --- | --- |
| **架构与贡献** | [完整文档索引](docs/README.md) · [架构说明与宪法](docs/architecture.md) · [开发指南](docs/development.md) · [决策记录索引](docs/decisions/README.md) · [稳定化记录](docs/stabilization.md) |
| **核心协作与自定义** | [项目能力与自定义侧栏](docs/features/workspace-capabilities.md) · [自定义工作模式](docs/features/custom-work-modes.md) · [工作模式与任务文件](docs/features/work-modes.md) · [Bot 与交办](docs/features/ai-employees.md) · [Agent 系统](docs/features/agent-system.md) |
| **跨领域与 OPC 空间** | [文档编辑器](docs/features/document-editor.md) · [浏览器自动化](docs/features/browser-automation.md) · [STEP 结构设计](docs/features/step-product-design.md) · [KiCad 原理图](docs/features/kicad-schematic-editor.md) · [KiCad 电路板](docs/features/kicad-board-editor.md) · [个人与公司空间](docs/features/personal-company-spaces-product-design.md) |
| **远端、安全与发布** | [CodexHost 集成](docs/features/codexhost-integration.md) · [Android 真机](docs/features/agent-device.md) · [本地凭证边界](docs/features/local-credentials.md) · [本地冒烟检查](docs/ops/local-smoke-check.md) · [OSS 发布手册](docs/ops/oss-release-runbook.md) |

### 许可证

本项目基于 [GNU General Public License v3.0 only (GPL-3.0-only)](LICENSE) 开源。
