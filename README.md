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
  <a href="#为什么是-cclink-studio而不是-vscode--codex--claude">为什么是它</a>
  ·
  <a href="#核心能力详解">核心能力</a>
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

![CCLink Studio 真实风格交互动态演示：3D 结构设计、KiCad 电路画板、文档与可见网页分屏发布、一人公司经营总台与多后端算力位](docs/images/readme/workbench-hero.gif)

<div align="center">
  <sub><strong>工作台全景动态演示（脱敏虚构演示数据，1:1 真实界面风格）</strong>：同一套「左栏资源与能力清单 + 中栏全类型查看与作业台 + 右栏 Agent 交互控制台」，无缝承接跨行业专业现场。</sub>
</div>

---

## 为什么是 CCLink Studio，而不是 VSCode / Codex / Claude？

CCLink Studio 并不是要替代 Codex 或 Claude——恰恰相反，它直接接入并驾驭它们。我们要解决的是**现有工具架构本身解决不了的断层问题**：

| 常见工具 | 它的强项 | 难以跨越的架构局限 | CCLink Studio 的解法 |
| --- | --- | --- | --- |
| **VSCode 等代码 IDE** | 写代码、插件生态成熟 | 架构围绕纯文本源码设计，**无法原生集成独立、多账号隔离的真实浏览器**；现实中大量工作发生在网页里（阿里云/腾讯云部署、政务/企业系统填报提交、电商/内容平台运营），只能反复切屏、截图、复制粘贴 | 把真实 Chromium 浏览器作为一等标签原生融进工作台，与本地文件和 AI 同屏共生，网页操作全程可见、随时人工接管 |
| **传统硬件/结构/专业软件** | 专业编辑与工业标准 | 诞生于前 AI 时代，封闭架构包袱重，很难把 AI 原生融入设计现场，强加侧边栏也只是外挂聊天框 | 原生内置 3D STEP 预览/建模、KiCad 原理图/PCB 编辑与 Altium 导览，把专业对象直接摊开在 AI 眼前协作，重校验委托后台引擎 |
| **纯终端 / 对话 AI（Codex / Claude）** | 改代码、跑命令极强 | 缺少统一的可视化专业作业现场；面对 PCB 铜层、3D 剖面、PDF 芯片手册、网页表单或账目时，人看不到过程，专家难精准介入、新手看不懂学不会 | 直接复用你本机的 Codex / Claude / agy，补上**左栏清单 + 中栏可视化作业台 + 右栏交互控制**，让人机在同一现场协同共创 |

### 源于 Linux「一切皆文件」的统一设计理念

无论是代码、文档、PDF 芯片手册、电路板（`.kicad_pcb`）、3D 外壳结构（`.step`）、工作任务（`.work.md`），还是真实网页现场，本质上都有明确的文件或对象来描述。我们的出发点，就是**打破不同软件与文件类型之间的壁垒**：

- **左侧栏（资源与能力清单）**：统一组织项目里的所有文件、手册、任务、网页账号与自定义能力；
- **中间区域（全类型资源查看 + 专业能力作业平台）**：在同一个窗口里原生、可视化地打开并操作**任何类型的文件与真实网页**（进入作业模式时自动分「上可视化对象 / 下进度与核验证据」两区，上下双向高亮定位）；
- **右侧栏（Agent 对话交互控制入口）**：由 AI 读取并协同操作左栏原料与中栏现场，运行中可排队追问，关键节点随时由人介入拍板。

> **一个直观例子**：哪怕是一个硬件新手去嘉立创打板——在同一个 Studio 窗口里，**中栏**打开本地原理图/PCB 与芯片 PDF 手册对照，**右栏**让 AI 随时帮读芯片手册、核对引脚与生产资料，再切到同一窗口内的**真实浏览器标签**，由 AI 根据本地原理图与生产文件在打板网站分步填写参数、上传核验。**全流程可视化、全在一个窗口内完成、遇到选型/确认/付款人可以随时伸手介入**——这是任何单一的 VSCode、Codex 或 Claude 都无法提供的体验。

对**有经验的专家**，AI 干重活打底稿，你随时点选 3D 表面指位、按 `X` 接管 PCB 推挤布线、看剖面对比再另存新版本；对**跨界者与新人小白**，不用先啃透一堆昂贵重软件，看着中间的高亮导览、飞线定位和分步清单，不懂就在右侧问 AI，在真实项目里边干边学。

---

## 核心能力详解

### 1. 3D 结构设计：STEP 装配调试与 AI 参数化自由建模

不再靠纯文字猜尺寸——直接在中间画布加载真实 `STEP` 实体，对着几何表面和剖面与右侧 AI 交互迭代。

![CCLink Studio 3D 结构设计界面：STEP 叠加对比、点选表面告诉 Agent、OpenCascade 几何复核与任务进度](docs/images/readme/feature-3d-cad.png)

- **点选表面直接指挥 AI**：在 3D 外壳或镜腿表面点击「告诉 Agent 这里」，自动带上精确空间坐标与参考实测图；支持曲面开槽、直线/弯曲走线槽、静态合盖干涉、镜腿开合角度与跨铰链软线检查。
- **原件只读 + 叠加对比**：所有改动先生成候选版本（`V2.step` / `V3.step`），支持「改前 / 改后 / 叠加对比 / 剖面视图」核对壁厚与尺寸，绝不偷偷覆写原件。
- **AI 参数化自由建模**：内置 OpenCascade WASM（`replicad`），一句话让 AI 写参数化脚本生成可制造 `STEP`，在限时限内存独立线程中运行并输出实测包围盒与体积差，每轮保留完整版本链。
- *边界说明*：复杂整机全量干涉与制造公差仍需人工工程复核；以 OpenCascade 有效实体检查与实测几何数据为准。

> 相关文档：[STEP 结构设计](docs/features/step-product-design.md) · [AI 自由建模](docs/features/ai-free-modeling.md)

---

### 2. 电子电路设计（EDA）：KiCad 原生画板与 Altium 只读导览

把原理图、PCB 画布、器件手册和生产检查放进同一个窗口，让 AI 协助布线与审板，同时保留硬件工程师 100% 的手动控制权。

![CCLink Studio 电子电路设计界面：KiCad 原生 PCB 实时布线、图层控制、DRC 告警双向定位与 PDF 手册核对](docs/images/readme/feature-eda-pcb.png)

- **KiCad 原生原理图与 PCB 编辑**：直接在 Studio 内摆封装、画任意板框、按 `X` 实时绕行/推挤布线、按 `V` 打过孔换层、绘制铺铜与禁布区；实时观看 Agent 逐器件逐走线画板（支持专注模式与录屏）。
- **待审阅变动 + 手册对照**：挂载器件 PDF 手册后，AI 可核对引脚并返回原页截图；AI 走线先进入「待审阅队列」，满意一键保留，不满意撤销或直接按 `X` 亲手推挤微调。
- **后台引擎校验 + Altium 只读导览**：按 `⌘S` 在后台调用本机 KiCad 运行 DRC、铺铜填充并导出 Gerber / 钻孔 / BOM / 坐标（未安装 KiCad 时仍可查看、编辑与保存，并标明未经校验）；Altium 与 Gerber 支持按层开关、元件搜索和交互式原理图高亮导览。

> 相关文档：[KiCad 原理图](docs/features/kicad-schematic-editor.md) · [KiCad 电路板](docs/features/kicad-board-editor.md) · [Altium 预览](docs/features/altium-readonly-preview.md)

---

### 3. 文档、内嵌可见浏览器、宣发视频与可观测发布

资料查阅、文档写作、网页操作、视频创作和内容发布全部同屏分栏协作，彻底告别黑盒脚本与十几个窗口来回切屏。

![CCLink Studio 左右分屏协作界面：Markdown 所见即所得编辑、可见 Chromium 浏览器隔离账号发布与分步可观测计划](docs/images/readme/feature-docs-web.png)

- **Markdown 双模式与多格式预览**：Tiptap 所见即所得 + CodeMirror 源码编辑，自动保存、外部修改冲突保护、本地图片与 AI 配图；内嵌只读预览 PDF / Word / Excel / PPTX；内置语音输入与 Kokoro 本地离线朗读。
- **内嵌真实 Chromium 与全局账号库**：多账号独立 Session 隔离，先正常登录再一键原地保存为正式账号（不掉线不重登）；支持标签拆出独立窗口；Playwright 自动化按需接管且全程在可见页面执行。
- **可观测文章发布与视频工作台**：发布任务拆解为真实事件驱动的细步骤（账号与原稿核验 → 正文与图片 → 保存草稿 → 人工确认发布 → 公开页复核），支持断点恢复、手机真机已安装 App 投递与已发布作品运营读数采集；宣发视频支持稿件拆分镜/口播、素材管理、云视频按次确认与本机 FFmpeg 合成。
- **真实终端与工程工具**：内置 `node-pty` 本地 Terminal，支持从对话代码块一键执行并在程序等待输入时切入终端接管；左下角集成 Git 状态、Diff、提交与私有仓库双向同步；支持本地数据源只读查询、Cloudflare Worker 审查部署和自有 USB/Wi-Fi Android 真机直连。

> 相关文档：[文档编辑器](docs/features/document-editor.md) · [浏览器自动化](docs/features/browser-automation.md) · [文章发布执行协议](docs/features/article-publishing-observable-execution-protocol.md) · [本地朗读](docs/features/local-tts.md) · [会话代码块运行命令](docs/features/conversation-command-run.md)

---

### 4. 三层自定义「能力」与本地 Git 沙箱业务应用

软件不该把每个行业的工作方法写死在固定菜单里。在 CCLink Studio 里，你可以按自己的工作习惯和业务逻辑，由浅入深定制属于自己的能力与业务应用：

![CCLink Studio 三层能力自定义动态演示：L1 全部能力抽屉布局编排、L2 自定义供应商比选工作模式、L3 本地 Git 沙箱业务看板与源码保护](docs/images/readme/feature-custom-capability.gif)

1. **L1 · 按项目自定义能力布局**：点左上角「全部」查看全部适用能力，按需固定、隐藏或拖拽排序——让硬件项目常驻结构与电路，公司项目常驻账目与发布，只改当前工作空间布局，绝不丢失后台任务或自动扩权。
2. **L2 · 自定义可复用工作能力（`新建能力`）**：基于「供应商比选」「逐条评审」等结构化模板，自定义字段、必填项、交期/预算上限与排序规则（如“镜架选厂”“试戴反馈”“周会复盘”）。支持**纯本地零模型运行**，也可请 AI 给建议；修改规则只影响之后新建的工作，每轮锁定保存为独立 `.work.md` 留存原始数据与决策理由。
3. **L3 · 在本地 Git 沙箱里长出自己的业务应用**：在启用本地 Git 的「我的空间」或本地项目中，由右侧**专用定制 Agent**直接编写并热加载属于你的业务页面与多前端看板（无需重新打包 Studio），并按需托管已核验的本地后台服务。源码由主进程锁定保护——普通 Agent 与 Bot 均无法篡改；涉及新可执行逻辑或读取真实资料时，先用示例数据隔离预览，经你核对改动并显式授权后才启用，随时可一键切回基础首页。

> 相关文档：[项目能力与自定义侧栏](docs/features/workspace-capabilities.md) · [自定义工作模式](docs/features/custom-work-modes.md) · [工作模式与任务文件](docs/features/work-modes.md)

---

### 5. 一人公司（OPC）经营总台、Bot 交办与多后端算力位

顶栏左侧常驻 **「我的空间」「我的公司」「项目管理」** 三大固定空间，与右侧任意跨领域专项项目共用一套底层切换与现场恢复引擎，但数据目录严格隔离，让一个人像经营完整公司一样管理个人积累、研发交付与商业账目。

![CCLink Studio 一人公司经营总台与多后端算力位切换界面：真实卡点总览、月度账目核对、Bot 交办与多后端算力菜单](docs/images/readme/feature-opc-slots.png)

- **我的空间（个人底座）**：笔记与个人记忆、日记及自动聚合的事务进展、提醒、饮食、科技日报与个人自定义应用。
- **我的公司（OPC 经营总台）**：先列出真实的「需要我处理」卡点，不虚构健康分，每条直达原始流水凭证、稿件或交办现场；支持月度流水导入与 AI 分类建议（人工逐笔确认）、业务项目归集、经营决策卡、内容发布运营与客户售后。
- **项目管理（研发总览）**：只读汇总多项目进展、每日 Markdown 项目日志与 GitHub 提交/发布，选中资料直接向右侧 AI 提问。
- **三层协作粒度：对话 → `.work.md` 任务文件 → Bot 长期交办**：普通对话随问随做；短工作（`.work.md`）与周期值守（`.longterm.md`）落为项目可读文件可进 Git；项目 **Bot** 对一件事负责到底，先签范围与验收约定卡，按依赖续用或新开执行会话推进与补查，只在需要人拍板时弹待决卡（*注：通用交办模板引擎正在推进，目前 Bot 自动执行限于调研类*）。
- **BYO 多后端算力位**：支持 **本机 Codex（默认）**、**Studio 内置 Claude**（自配 API Key）、**本机 Claude**（自有 CLI 登录）、**本机 agy**、**OpenCode**，底部算力位菜单随时切换并观测额度池；所有后端凭证严格隔离，异常时明确提示、绝不静默切换消费其他账号。

> 相关文档：[个人与公司空间](docs/features/personal-company-spaces-product-design.md) · [Bot 与交办](docs/features/ai-employees.md) · [Agent 系统](docs/features/agent-system.md) · [模型用量](docs/features/model-usage.md)

---

### 6. 跨机与多主机协同（全部按需启用）

所有跨机与远端能力均为可选模块；未配置、断网或远端异常时，本地工作台始终完整可用。

![CCLink Studio 主机管理中心界面：集中管理 SSH 主机、CodexHost 局域网直连、noVNC 远程桌面与远程项目入口](docs/images/readme/feature-hosts-hub.png)

| 通道 | 是否需要 CCLink 登录 | 核心能力与边界 |
| --- | --- | --- |
| **Hosts / SSH 与远程桌面** | 不需要 | 集中管理本机与 SSH 主机、导入 `~/.ssh/config`、一键免密配置、打开远程 SSH 终端与 `noVNC` 远程桌面标签页（支持切项目保活） |
| **CodexHost 远程项目** | 不需要 | 配对连接你自己的 CodexHost，打开远端项目浏览/搜索/预览/下载文件（远程文件只读），支持远端对话、审批、停止与只读终端挂载 |
| **CCLink 托管远程服务** | 按需手机号登录 | 账号登录与连接解耦；连接已配对的开源远程 Agent（[`AwsomeName/agent`](https://github.com/AwsomeName/agent)），提供远程文件读写、远程会话与远程 PTY |

> **面向未来的全学科延展**：统一的三栏架构（专业对象可视化 + 底层求解器/引擎适配器 + 可复核运行证据 + 右侧 AI 控制）天然适合承载更广泛的专业学科。仓库中已起草 **AI 芯片（忆阻器/SPICE）**、**仿生大脑（连接组/神经回路仿真）** 与 **机器人远程仿真（Isaac Sim / MuJoCo / ROS）** 的设计方案（设计阶段，尚未实现），未来亦可继续向 **蛋白质、生化与材料** 等领域扩展。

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

### 六条核心设计取舍

| 设计维度 | 我们的选择 | 背后的原因 |
| --- | --- | --- |
| **本地优先，无登录墙** | 全部本地能力永久免费免登录，单仓库直接启动；远程服务按需启用，断网或云故障不阻断本地 | 个人与一人公司的资产和日常工作不能被云账号、网络波动或平台锁死 |
| **绝不读写系统钥匙串** | 应用运行时严禁调用 macOS Keychain / `safeStorage`；自配 API Key 存于受限本机文件，绝不窥探或复制本机 Codex / Claude CLI 凭证 | 消除频繁钥匙串弹窗、防止跨工具凭证污染，确保开源本地构建开箱即跑 |
| **一套权限 + 单一状态所有者** | 所有 Agent 后端与 UI 共用主进程同一套权限体系（严格 / 自动 / 完全访问，自动档支持无工具独立 AI 审核）；本地/远程与固定空间复用同一套切换、恢复、菜单与快捷键机制 | 防止模块私设第二份白名单或维护两套并行代码，杜绝状态分叉与前后端覆盖 |
| **不信 AI 口头汇报，人工底线不可绕过** | 画板、3D 重建、发布与部署均由真实工具回执和核验结果驱动状态；验证码、付款、法律声明、账号权限变更与范围外破坏性删除强制由人工处理 | 让自动化既省力又可控；原件只读保护 + 原子落盘，失败绝不留半成品 |
| **薄安装包 + 重工具按需解耦** | 托管 Claude Runtime、OCCT WASM、scrcpy 按需安装固定版本；KiCad / FFmpeg / adb 委托本机；缺什么只降级对应能力 | 控制安装包体积，避免任一外围工具缺失拖垮整个工作台启动 |
| **防串仓与防遮挡硬机制** | 多项目切换带代次校验并丢弃过期回包；浏览器自动化强绑定「工作空间 + 会话 + 运行 + 标签 + 账号 Profile」；主进程独占浏览器原生视图保护线 | 解决多项目并发切换下后台 AI 写错目录、操错网页标签或原生层遮挡标签栏的痛点 |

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
- 安装后免登录即可使用全部本地能力，并支持应用内稳定通道检查更新。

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

---

## 其他补充

### 环境配置与边界说明

<details>
<summary><strong>Agent 后端与 Runtime 说明</strong></summary>

- **默认后端（本机 Codex）**：需本机已安装兼容版本 Codex CLI 并完成登录；缺失或认证无效时明确提示，不自动回退消耗其他后端。
- **Claude 双通道隔离**：
  - **Studio 内置 Claude**：在 `设置 > Agent` 配置服务商、API 地址与 API Key，凭证保存在 `userData/credentials/credentials.json`，不进入工作空间、普通设置或诊断日志。
  - **本机 Claude**：直接调用本机已安装的 `claude` 及其自身登录，Studio 不读取或复制其凭证。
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

### 移动端客户端（iOS / iPadOS & Android）

除了 macOS 桌面工作台，CCLink 也提供配套移动端客户端，方便在外出或离开电脑时随时查看与接续任务：

- **iPhone / iPad（iOS / iPadOS）**：在 Apple App Store 搜索 **CCLink** 即可下载安装。
- **Android**：前往 [CCLink 官网（cclink.woniucoder.cn）](https://cclink.woniucoder.cn/) 下载安装。

### 联系与交流

如果你对全领域人机协作、一人公司（OPC）工作流、自定义能力或行业场景扩展有任何想法、建议或合作意向，欢迎直接联系：

- **微信**：`464065503`
- **GitHub Issues**：[提交问题反馈与功能建议](https://github.com/AwsomeName/cclink-studio/issues)

### 许可证

本项目基于 [GNU General Public License v3.0 only (GPL-3.0-only)](LICENSE) 开源。
