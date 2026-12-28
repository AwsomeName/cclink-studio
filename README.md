<div align="center">

<img src="resources/icon.png" alt="CCLink Studio" width="88" height="88" />

# CCLink Studio

**本地优先的全领域 AI 桌面工作台，也是一人公司（OPC）的日常经营底座。**<br />
把文档、真实网页、3D 结构、电路、视频与公司账目放进同一套协作空间，与 AI 对着真实对象交互共创，并按需长出你自己的工作能力与业务应用。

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
  <a href="#快速开始">快速开始</a>
  ·
  <a href="#工程架构与设计取舍">架构与取舍</a>
  ·
  <a href="#其他补充">其他补充</a>
</p>

> **本地优先 · 免费免登录** · **面向全行业而非仅限编程** · **BYO AI（使用你自己的账号或 API）**

</div>

<br />

![CCLink Studio 单窗口跨模态闭环动态演示：对照芯片 PDF 手册审阅 KiCad 电路板、双向定位修复 DRC、一键导出制造包、切入同窗口真实浏览器填单并在付款前暂停交由人工拍板](docs/images/readme/workbench-hero.gif)

<div align="center">
  <sub><strong>单窗口跨模态闭环演示（100% 脱敏合成数据，真实 Studio 界面风格）</strong>：从对照 PDF 芯片手册审板、跑本机 KiCad DRC、导出 Gerber 制造包，到同窗口内嵌真实浏览器自动上传填参并在付款前暂停交由本人拍板——全程一窗到底。</sub>
</div>

---

## 为什么是 CCLink Studio，而不是 VSCode / Codex / Claude？

CCLink Studio 并不是要替代 Codex 或 Claude——恰恰相反，它直接接入并编排它们。我们要解决的是**现有工具架构本身跨不过去的断层**：

| 常见工具                                 | 它的强项             | 难以跨越的架构局限                                                                                                                                                                                     | CCLink Studio 的解法                                                                                            |
| ---------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **VSCode 等代码 IDE**                    | 写代码、插件生态成熟 | 架构围绕纯文本源码设计，**无法原生集成独立、多账号隔离的真实浏览器**；而现实工作大量发生在网页里（阿里云/腾讯云后台部署、政务/企业系统填报、内容平台发布、板厂打样下单），只能反复切屏、截图、复制粘贴 | 把多账号 Session 隔离的真实 Chromium 作为一等标签融进工作台，与本地文件同窗共生，网页操作全程可见、随时人工接管 |
| **传统硬件 / 结构等专业软件**            | 专业编辑与工业标准   | 诞生于前 AI 时代，封闭架构包袱重，很难把 AI 原生带进设计画布，外挂聊天框也读不懂现场几何与走线                                                                                                         | 原生内置 3D STEP 装配检视/建模、KiCad 原理图/PCB 编辑与 Altium 只读导览，重度规则校验委托本机引擎实测           |
| **纯终端 / 纯对话 AI（Codex / Claude）** | 改代码、跑命令极强   | 缺少面向非代码专业对象的可视化现场；面对 PCB 铜层、3D 剖面、PDF 芯片手册、网页表单或公司流水时，专家难以精准指位介入，新手更看不懂过程                                                                 | 直接复用你本机的 Codex / Claude / agy，补齐跨模态可视化作业现场与硬底线人工护栏，让人机对着真实对象协同         |

### 源于 Linux「一切皆文件」的统一工作台架构

无论是代码、文档、PDF 芯片手册、电路板（`.kicad_pcb`）、3D 结构件（`.step`）、结构化工作（`.work.md`），还是真实网页标签，本质上都有明确的文件或可核验对象承载。CCLink Studio 用一套统一工作台打破它们之间的壁垒：

- **左栏（资源与能力清单）**：集中组织当前空间的文件、手册、结构化任务、隔离网站账号与自定义能力入口；
- **中栏（全类型查看 + 上下联动专业作业台）**：在同一窗口内原生打开任意专业文件与真实网页；**进入专业作业模式后自动上下分区**——上方操作可视化实体或分屏现场，下方实时呈现核验步骤、DRC/几何实测证据，支持**上下双向点击高亮定位**；
- **右栏（Agent 交互控制台）**：AI 同时读取左栏资料与中栏现场协同执行，运行中支持排队追问，触及确认与付款底线自动停下交给人拍板。

> **就像上方首屏动效演示的「硬件新手嘉立创打板闭环」**：哪怕第一次画板，也能在同一个 Studio 窗口里**中栏**分屏对照本地 PCB 与芯片 PDF 手册，**右栏**让 AI 核对引脚与最小丝印间距、调用本机 KiCad 跑通 DRC 并导出 Gerber 制造包，随后直接切到同窗口内的**真实浏览器标签**上传制造包、按手册推荐填好板厚与沉金工艺，并在**提交订单与付款前自动暂停**交由本人确认。**全流程可视化、零切窗、人随时可伸手接管**——这是单一 VSCode、Codex 或 Claude 无法提供的完整闭环。

对**有经验的专家**，AI 干重活打底稿，你随时点选 3D 曲面指位、按 `X` 接管 PCB 推挤布线、看剖面余厚再另存新版本；对**跨界者与新人**，不用先啃透一堆昂贵重软件，看着高亮导览、焊盘定位和分步回执，不懂就在右栏追问，在真实项目里边干边学。

---

## 核心能力详解

### 1. 3D 结构设计：STEP 装配调试与 AI 参数化自由建模

不再靠纯文字猜尺寸——直接在画布加载真实 `STEP` 实体，对着曲面、铰链轴线和剖面标尺与 AI 交互改版。

![CCLink Studio 3D 结构设计界面：可穿戴眼镜镜腿与铰链走线槽 STEP 叠加对比、剖面 A-A 壁厚标尺、点选曲面告诉 Agent 与 OpenCascade 几何复核](docs/images/readme/feature-3d-cad.png)

- **点选曲面直接指挥 AI**：在镜腿或外壳表面点击「告诉 Agent 这里」，自动附带精确三维坐标与卡尺实测参考图；支持曲面开槽、直线/弯曲走线槽、静态合盖干涉、铰链开合角度与跨铰链软线包络检查。
- **原件只读 + 叠加剖面对比**：所有修改先生成候选版本（`V2.step` / `V3.step`），支持「改前 / 改后 / 叠加对比 / 剖面标尺」核对壁厚变化，绝不静默覆写原件。
- **AI 参数化自由建模**：内置 OpenCascade WASM（`replicad`），在限时限内存独立 Worker 线程中运行参数化脚本生成可制造 `STEP`，自动校验闭合有效实体并输出实测包围盒与体积差。
- _能力边界_：复杂整机公差链与量产拔模仍需结构工程师最终签核；系统复核以 OpenCascade 有效实体检查与实测几何数据为准。

> 相关文档：[STEP 结构设计](docs/features/step-product-design.md) · [AI 自由建模](docs/features/ai-free-modeling.md)

---

### 2. 电子电路设计（EDA）：KiCad 原生画板与 Altium 只读导览

把原理图、PCB 铜层画布、芯片 PDF 手册和硬件生产检查放进同一现场，让 AI 协助布线审板，同时保留硬件工程师 100% 的手动控制权。

![CCLink Studio 电子电路设计界面：KiCad 原生 PCB 画布、QFN/LQFP 焊盘引脚阵列、板层控制、底部 DRC 告警双向高亮定位与 PDF 手册核对](docs/images/readme/feature-eda-pcb.png)

- **KiCad 原生原理图与 PCB 编辑**：直接在 Studio 内摆封装、画板框、按 `X` 实时绕行/推挤布线、按 `V` 打过孔换层、绘制铺铜与禁布区；可实时观看 Agent 逐器件逐走线画板（支持专注视图与录屏）。
- **待审阅变动队列 + 手册原页对照**：挂载器件 PDF 手册后，AI 核对引脚并返回原页定位；AI 新增走线先留在「待审阅队列」不直接改盘，满意一键保留，不满意随时撤销或按 `X` 手动推挤微调。
- **后台 KiCad 引擎实测 + Altium 只读导览**：按 `⌘S` 在后台调用本机 KiCad 运行 DRC、重填铺铜并导出 Gerber / 钻孔 / BOM / 贴片坐标（未安装 KiCad 时仍可查看、编辑与保存，并明确标注未经 DRC 校验）；Altium 与 Gerber 支持按层显隐、位号搜索与交互式原理图导览。

> 相关文档：[KiCad 原理图](docs/features/kicad-schematic-editor.md) · [KiCad 电路板](docs/features/kicad-board-editor.md) · [Altium 预览](docs/features/altium-readonly-preview.md)

---

### 3. 文档、内嵌可见浏览器、宣发视频与可观测发布

资料阅读、文档写作、真实网页操作、视频分镜与内容发布同窗分栏推进，告别黑盒无头脚本与十几个窗口来回切换。

![CCLink Studio 左右分屏协作界面：Markdown 所见即所得编辑、隔离账号可见 Chromium 浏览器与完整 7 步可观测发布执行计划](docs/images/readme/feature-docs-web.png)

- **Markdown 双模式与多格式本地预览**：Tiptap 所见即所得 + CodeMirror 6 源码编辑，自动保存、外部修改冲突保护、本地图片与 AI 配图；内嵌只读预览 PDF / Word / Excel / PPTX；支持语音输入与 Kokoro 本地离线朗读。
- **内嵌真实 Chromium 与全局隔离账号库**：多账号独立 Session 隔离，先正常登录网页再一键原地保存为正式账号（不掉线、不重登）；支持标签拆出独立窗口；Playwright 自动化按需介入且全程在可见页面执行。
- **可观测文章发布与宣发视频工程**：
  - _文章发布_：由 `WebAffair` 作为唯一状态源驱动真实细步骤（账号核验 → 原稿校验 → 正文写入 → 配图零破图核验 → 保存草稿 → 本人确认发布 → 公开页回访复核），支持断点恢复、自有 Android 真机已安装 App 投递与已发布作品只读运营读数采集（_注：逐步可观测执行协议与草稿核验已落地，多平台公开发布闭环正按平台分批真机验收中_）。
  - _宣发视频_：支持从稿件生成口播/分镜工程与素材绑定（_云端视频 Provider 按次确认与本机 FFmpeg 成片导出链路已接入代码，当前优先打磨首步口播闭环_）。
- **本地终端、数据源、Cloudflare 与真机直连**：内置 `node-pty` 真实终端（支持从对话代码块一键运行并在交互等待输入时直接接管）、左下角 Git 状态/Diff/私有仓同步、本地数据源只读查询、已关联 Cloudflare Worker / Pages / D1 状态与日志查看（支持对已接入受保护 GitHub Actions 工作流的 Worker 执行审查部署与回滚），以及自有 USB/Wi-Fi Android 真机控制。

> 相关文档：[文档编辑器](docs/features/document-editor.md) · [浏览器自动化](docs/features/browser-automation.md) · [文章发布执行协议](docs/features/article-publishing-observable-execution-protocol.md) · [本地朗读](docs/features/local-tts.md) · [会话代码块运行命令](docs/features/conversation-command-run.md)

---

### 4. 三层自定义「能力」与本地 Git 沙箱业务应用

软件不该把千行百业的工作方法写死在固定菜单里。在 CCLink Studio 中，你可以按自己的行业习惯由浅入深定制能力与专属应用：

![CCLink Studio 三层能力自定义动态演示：L1 全部能力抽屉编排、L2 自定义供应商比选工作模式、L3 本地 Git 沙箱业务看板与主进程源码保护](docs/images/readme/feature-custom-capability.gif)

1. **L1 · 按项目自定义能力布局**：点左上角「全部」打开能力抽屉，按需固定、隐藏或拖拽排序——让硬件项目常驻「结构设计 / 硬件生产」，公司空间常驻「账目 / 推广」，只改当前空间布局，不丢后台任务、不自动扩权。
2. **L2 · 自定义可复用工作模式（`+ 新建能力`）**：基于「供应商比选」「逐条评审」等结构化模板自定义字段、必填项、交期/预算红线与排序规则（如“镜架选厂”“试戴评审”）。支持**纯本地零模型筛选**（敏感报价不出本机），也可请 AI 辅助分析；改规则只作用于后续新工作，历史每轮独立锁定为 `.work.md` 留存原始数据与入围理由。
3. **L3 · 在本地 Git 沙箱里长出自己的业务应用**：在启用本地 Git 的「我的空间」或本地项目中，由**专用空间定制 Agent**编写并热编译专属业务看板与多页面应用（无需重新打包 Studio），并可托管已核验的本地后台服务。应用源码受主进程写保护，普通 Agent 与 Bot 均不可篡改；涉及新可执行逻辑或读取真实资料时，先在示例数据下隔离预览，经你核对改动范围并显式授权后才读取真实数据，随时可一键回退基础首页。

> 相关文档：[项目能力与自定义侧栏](docs/features/workspace-capabilities.md) · [自定义工作模式](docs/features/custom-work-modes.md) · [工作模式与任务文件](docs/features/work-modes.md)

---

### 5. 一人公司（OPC）经营总台、Bot 长期交办与多后端算力位

顶栏左侧常驻 **「我的空间」「我的公司」「项目管理」「主机」** 四大固定入口，与右侧任意本地/远程项目共用同一套底层切换与现场恢复机制，同时保持数据目录与权限严格隔离。

![CCLink Studio 一人公司经营总台与多后端算力位切换界面：真实待处理卡点、月度流水逐笔确认、Bot 待决卡与隔离算力位菜单](docs/images/readme/feature-opc-slots.png)

- **我的空间（个人底座）**：个人笔记与长期记忆、日记聚合进展、提醒、饮食记录、科技日报与个人沙箱小应用。
- **我的公司（OPC 经营总台）**：首页直列真实的「需要我处理」事项，不虚构综合健康分，每条均可下钻到原始回单、草稿或交办现场；覆盖月度银行/票据流水导入与 AI 分类建议（人工逐笔确认后才计入正式净收支）、业务项目归集、经营决策卡、宣发推广与客户售后。
- **项目管理（多项目研发总览）**：只读聚合多项目进展、每日 Markdown 项目日志与 GitHub 提交/发布记录，选中资料直接向右侧 AI 提问。
- **三层任务粒度：即时对话 → `.work.md` 任务文件 → 项目 Bot 长期交办**：短工作保存在 `.work.md`。周期检查统一由[定时任务](docs/features/scheduled-tasks.md)管理，历史 `.longterm.md` 可按普通 Markdown 打开；项目 **Bot** 先签范围、读写目录与联网上限约定卡，按依赖编排会话持续推进与补查，只在需要人拍板时弹待决卡（_注：通用交办模板引擎持续扩展中，当前 Bot 自动执行覆盖调研类交办_）。
- **BYO 多后端算力位与严格凭证隔离**：支持 **本机 Codex（默认）**、**Studio 内置 Claude**（自配 API Key）、**本机 Claude**（自有 CLI 登录）、**本机 agy** 与 **OpenCode**。**任一后端未安装或认证失效时明确报错，绝不静默回退偷跑其他账号额度；仅在你主动配置了算力位接力顺序、且经核验确认当前额度池已耗尽时，才按序自动接手。**

> 相关文档：[个人与公司空间](docs/features/personal-company-spaces-product-design.md) · [Bot 与交办](docs/features/ai-employees.md) · [Agent 系统](docs/features/agent-system.md) · [模型用量](docs/features/model-usage.md)

---

### 6. 主机（Hosts）中心与按需跨机协同

所有跨机与远端通道均为按需可选模块；未配置、断网或远端休眠时，本地工作台始终完整可用。

![CCLink Studio 主机管理中心界面：真实 HostsSidebar、只读导入 ssh config、跨项目保活 SSH 终端、CodexHost 只读聚合与主机运维助手](docs/images/readme/feature-hosts-hub.png)

| 协同通道                    | 是否需要 CCLink 登录 | 已落地能力与诚实边界                                                                                                                                                                                                                                                                                                                                   |
| --------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **主机（Hosts）中心与 SSH** | 不需要               | 顶栏固定入口集中管理本机与 SSH 主机、只读解析 `~/.ssh/config`（绝不写配置或复制私钥）、一键免密公钥配置、可选密码经环境变量 `sshpass -e` 安全注入、打开**跨主机/跨项目后台保活**的远程 SSH 终端，并按主机可控开启「交给 AI」（生产保护主机逐次人工确认）。_注：`noVNC` 远程桌面当前通过工作台标签栏按需独立打开，尚未并入主机概览页（规划于二期收口）_ |
| **CodexHost 远程项目**      | 不需要               | 配对连接你自建的 CodexHost，在顶栏打开远端项目浏览/搜索/预览/下载文件（远程文件只读，修改由远端 Agent 执行）；支持**远端对话、审批、停止、终端片段挂载，以及直连主机上的远程交互终端**（_Relay v2 中转与局域网共享目录不提供远程终端；Bot 不使用远端算力位_）                                                                                          |
| **CCLink 托管远程服务**     | 按需手机号登录       | 顶栏账号登录与「连接远程服务」严格解耦；配对开源远程 Agent（[`AwsomeName/agent`](https://github.com/AwsomeName/agent)）实现有边界的远程文件读写、远程会话与远程 PTY（_Studio 客户端与协议门禁已就绪，按在线配对远程 Agent 实际声明的能力启用_）                                                                                                        |

> **面向更广学科的延展**：这套「专业实体可视化 + 底层求解器/引擎适配器 + 可复核实测证据 + 右栏 AI 协同」底座同样适合更广泛的理工与生命学科。仓库中已起草 **AI 芯片（忆阻器/SPICE）**、**仿生大脑（连接组仿真）** 与 **机器人远程仿真（Isaac Sim / MuJoCo / ROS）** 设计稿（设计阶段，尚未实现），未来亦可向 **蛋白质结构、生化与新材料** 持续延展。

---

## 快速开始

### 方式 A：下载安装包（macOS Apple Silicon）

前往 [GitHub Releases](https://github.com/AwsomeName/cclink-studio/releases/latest) 下载最新的 `cclink-studio-<version>-arm64.dmg`。

- 正式 Release 在受保护的 GitHub Actions 环境中完成 Developer ID 签名与 Apple 公证。
- 安装后免登录即可直接使用全部本地能力，并支持应用内稳定通道检查更新。

### 方式 B：从源码运行（4 行启动）

**环境要求**：`macOS 13+` · `Node.js 20+` · `pnpm 11`（推荐启用 `corepack` 自动匹配仓库 `packageManager: pnpm@11.5.0`，或使用 `pnpm 9+`）

```bash
git clone https://github.com/AwsomeName/cclink-studio.git
cd cclink-studio
pnpm install
pnpm dev
```

也可使用内置脚本管理后台开发进程（缺少 `node_modules` 时会自动执行安装）：

```bash
pnpm studio:start    # 启动或重启后台开发进程
pnpm studio:status   # 查看运行状态
pnpm studio:logs     # 查看实时日志
pnpm studio:stop     # 停止后台进程
```

---

## 工程架构与设计取舍

### 进程隔离与单一事实源

CCLink Studio 强制开启 `contextIsolation: true`、禁用 `nodeIntegration: false`。渲染进程无法直连文件系统、子进程或凭证文件；一切调用必须通过类型化 `preload` 白名单与运行时 Zod Schema 校验，由主进程统一承担状态所有权与权限裁决。

```mermaid
flowchart LR
  subgraph Renderer["Renderer 进程 (React 19 + TypeScript + Zustand)"]
    UI["左栏资源与能力清单 · 中栏上下联动专业作业台 · 右栏 Agent 控制台"]
  end

  subgraph Preload["Preload 边界 (contextBridge + 运行时 Schema 校验)"]
    Bridge["最小类型化白名单 API · 绝不暴露 Token / UserSig / 凭证原文"]
  end

  subgraph Main["Electron Main 进程 (唯一状态所有者与统一权限裁决层)"]
    Local["本地服务: FS · Git · Terminal(node-pty) · Browser(CDP) · EDA/3D · ADB · TTS"]
    Agents["AI 宿主: Codex · 两套 Claude · agy · OpenCode · Bot 运行时 · 统一授权与独立审核"]
    Remote["按需远端域: Hosts/SSH · 独立 noVNC · CodexHost · CCLink Remote"]
  end

  UI <--> Bridge
  Bridge <--> Local
  Bridge <--> Agents
  Bridge <--> Remote
```

### 六条核心设计取舍

| 设计维度                                       | 我们的工程选择                                                                                                                                                                           | 背后的原因                                                                 |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **本地优先，无登录墙**                         | 全部本地能力免费免登录、单仓库直接启动；远程服务按需开启，断网或云故障绝不阻断本地工作台                                                                                                 | 个人与一人公司的核心资产和日常作业不能被云账号、网络波动或外部平台锁死     |
| **绝不读写系统钥匙串（`NO_SYSTEM_KEYCHAIN`）** | 运行时严禁调用 macOS Keychain / `safeStorage` / `security`；Studio 自配凭证存于 `userData` 权限收紧文件，且绝不读取或复制本机 Codex / Claude CLI 自有凭证                                | 彻底消除钥匙串弹窗骚扰与跨工具凭证污染，确保开源本地构建开箱可运行         |
| **统一权限裁决 + 同类逻辑共用一套内核**        | 所有 Agent 后端与 UI 共用主进程同一套权限逻辑（严格 / 自动 / 完全访问，自动档支持无工具独立 AI 审核）；固定空间、本地项目与远程项目共用同一套切换、现场恢复与命令底座                    | 杜绝模块私设第二份白名单或维护两套分叉代码，防止状态错乱与越权             |
| **只信实测回执，人工底线不可绕过**             | 画板 DRC、3D 实体重建、文章发布与部署均由真实工具回执和核验结果驱动；验证码、付款、公开发布、账号权限变更与越界删除强制暂停由人接管                                                      | 让自动化既省力又可审计；原件只读保护 + 原子落盘，失败不留脏状态            |
| **薄核心 + 重依赖分级解耦**                    | 托管 Claude Runtime 移出安装包、按需下载固定版本；OpenCascade WASM 与 `scrcpy` 随包内置保底并支持组件页独立校验与修复；`KiCad` / `FFmpeg` / `adb` 委托本机安装，缺失时仅优雅降级对应能力 | 兼顾安装包体积控制、核心开箱可用与外部大型工具链的灵活解耦                 |
| **防串仓与原生视图防遮挡硬机制**               | 工作空间切换携带代次令牌丢弃过期回包；浏览器自动化强绑定「空间 + 会话 + 运行 + 标签 + 隔离账号」；主进程独占浏览器原生视图顶部保护线                                                     | 根治多项目高频切换下后台任务写串目录、操错网页标签或原生层遮挡标签栏的问题 |

### 核心技术栈

| 层级               | 技术选型                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| 桌面与构建         | Electron 43 · electron-vite · Vite · pnpm                                                         |
| 前端与状态         | React 19 · TypeScript 5（严格模式）· Zustand                                                      |
| 专业视图与编辑     | Tiptap / ProseMirror · CodeMirror 6 · Three.js · OpenCascade (`replicad`) · xterm.js · PDF.js     |
| 自动化、设备与语音 | Playwright over CDP · `node-pty` · `@yume-chan/adb` + `scrcpy` · `sherpa-onnx-node`（Kokoro TTS） |
| 协议、校验与远端   | `@modelcontextprotocol/sdk` · Zod · `@novnc/novnc`                                                |

---

## 其他补充

### 环境配置与边界说明

<details>
<summary><strong>Agent 后端、算力位接力与组件管理说明</strong></summary>

- **本机 Codex（默认）**：调用本机已安装并完成登录的兼容 Codex CLI。
- **Claude 双通道严格隔离**：
  - **Studio 内置 Claude**：在 `设置 > Agent` 配置服务商、API 地址与 API Key，凭证独立保存在 `userData/credentials/credentials.json`（不进工作空间与日志）；安装包不内置 Claude Runtime，首次使用在 `设置 > 组件管理` 按需下载固定托管版本即可。
  - **本机 Claude**：调用本机 `claude` CLI 及其自身登录，Studio 绝不读取或复制其凭证。
- **本机 agy 与 OpenCode**：支持接入本机 `agy`（可用于对话算力位及 Bot 委托步骤）与 `OpenCode` 外部后端，均走主进程同一套权限裁决。
- **明确报错与按序接力边界**：当前选中后端缺失或认证无效时直接明确报错，绝不静默切换消耗其他后端；仅在用户主动配置算力位接力顺序且经额度核验确认当前池耗尽时，才按序自动接手。
- **内置组件校验与修复**：随包内置的 OpenCascade WASM 与 `scrcpy` 可在 `设置 > 组件管理` 中独立核验完整性与一键修复。
- 参考：[Codex 验收](docs/testing/codex-default-local-agent.md) · [Claude 认证隔离](docs/testing/claude-auth-isolation.md) · [本地凭证边界](docs/features/local-credentials.md)。

</details>

<details>
<summary><strong>外部本机工具依赖与优雅降级（KiCad / FFmpeg / Android / sshpass）</strong></summary>

- **KiCad**：未安装本机 KiCad 时，仍可在 Studio 内查看、编辑与保存原理图和 PCB（明确标示未经规则校验）；安装本机 KiCad 后自动解锁后台 DRC、铺铜填充与制造包导出。
- **FFmpeg**：用于宣发视频成片合成导出；缺失时不影响稿件、口播与分镜工程编辑。
- **Android 真机**：仅支持用户自有 USB 或 Wi-Fi ADB 真机（不下载 Android SDK、不建模拟器）；缺少 `adb` 时应用正常启动，设备能力自动降级并给出指引。
- **sshpass（可选）**：仅在为主机配置了可选 SSH 登录密码时用于环境变量免交互注入（`sshpass -e`）；使用系统 SSH 公钥免密无需安装，缺失时自动退化为在终端内手动输入密码。

</details>

<details>
<summary><strong>完整开源定位与不纳入范围</strong></summary>

CCLink Studio 是 CCLink 唯一的 GPL-3.0-only 开源桌面应用，单仓即可完整构建与运行。CCLink 业务云与远程 Agent（[`AwsomeName/agent`](https://github.com/AwsomeName/agent) / npm `chatcc-agent`）独立维护发布。本仓库不包含桌面支付、WebDAV 同步、本地能力付费墙、开放第三方插件市场或托管设备农场；远程服务权益由云端强制校验，Developer ID 签名与 Apple 公证仅在受保护的 Release runner 临时环境中执行。

> **第三方可选实时通信组件说明**：CCLink 托管远程通道使用的腾讯 IM SDK（`@tencentcloud/chat`，非 GPL-3.0 开源组件）**不纳入本仓库依赖，也不随安装包分发**。仅当用户主动开启并确认连接 CCLink 托管远程服务时，Studio 才从 npm 官方源（超时自动回退 npmmirror 镜像）按需下载固定版本，经 SHA-512 / SHA-256 完整性校验后在独立子进程中隔离运行；用户可随时在 `设置 > 组件管理` 一键卸载。未安装该组件时，全部本地能力以及 SSH / CodexHost 远程能力均完整可用。

</details>

### 本地验证、打包与仓库结构

```bash
# 类型检查、代码规范、开源边界校验、单元测试与构建
pnpm verify

# 独立桌面壳冒烟检查（无登录状态下验证本地核心闭环）
pnpm smoke:standalone

# 本地生成 Apple Silicon arm64 验收包（ad-hoc 签名，产出位于 dist/）
pnpm package:local
```

> 本地打包产物名称固定为 `CCLink Studio 开源版`，仅做 ad-hoc 签名，不含 Developer ID 签名、Apple 公证或生产发布配置。详见 [`docs/ops/package-target-check.md`](docs/ops/package-target-check.md) 与 [`docs/ops/local-smoke-check.md`](docs/ops/local-smoke-check.md)。

```text
cclink-studio/
├── docs/                  # 架构宪法、ADR 决策记录、功能设计与验收文档
├── scripts/               # 开发启动、冒烟测试、开源边界校验与发布脚本
├── src/
│   ├── main/              # Electron 主进程、本地服务、AI 宿主与按需远端域
│   ├── preload/           # contextBridge 最小白名单 API 暴露层
│   ├── renderer/          # React 工作台 UI（左栏清单 / 中栏上下联动作业台 / 右栏控制台）
│   └── shared/            # 跨进程共享 IPC 契约与 Zod Schema
├── electron-builder.yml   # 开源本地打包配置（不含官方发布凭证）
└── package.json
```

### 文档导航

| 方向                  | 推荐阅读                                                                                                                                                                                                                                                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **架构与贡献**        | [完整文档索引](docs/README.md) · [架构说明与宪法](docs/architecture.md) · [开发指南](docs/development.md) · [决策记录索引](docs/decisions/README.md) · [稳定化记录](docs/stabilization.md)                                                                                                                                                               |
| **核心协作与自定义**  | [项目能力与自定义侧栏](docs/features/workspace-capabilities.md) · [自定义工作模式](docs/features/custom-work-modes.md) · [工作模式与任务文件](docs/features/work-modes.md) · [Bot 与交办](docs/features/ai-employees.md) · [Agent 系统](docs/features/agent-system.md)                                                                                   |
| **跨领域与 OPC 空间** | [文档编辑器](docs/features/document-editor.md) · [浏览器自动化](docs/features/browser-automation.md) · [STEP 结构设计](docs/features/step-product-design.md) · [KiCad 原理图](docs/features/kicad-schematic-editor.md) · [KiCad 电路板](docs/features/kicad-board-editor.md) · [个人与公司空间](docs/features/personal-company-spaces-product-design.md) |
| **远端、安全与发布**  | [CodexHost 集成](docs/features/codexhost-integration.md) · [Android 真机](docs/features/agent-device.md) · [本地凭证边界](docs/features/local-credentials.md) · [本地冒烟检查](docs/ops/local-smoke-check.md) · [OSS 发布手册](docs/ops/oss-release-runbook.md)                                                                                          |

### 配套移动端客户端（iOS / iPadOS & Android）

桌面端全部本地能力均免登录独立可用；若你按需开启了 CCLink 托管远程服务，还可通过配套移动端在外出或离开电脑时随时查看与接续任务：

- **iPhone / iPad（iOS / iPadOS）**：在 Apple App Store 搜索 **CCLink** 下载安装。
- **Android**：前往 [CCLink 官网（cclink.woniucoder.cn）](https://cclink.woniucoder.cn/) 下载安装。

### 联系与交流

如果你对全领域人机协作、一人公司（OPC）工作流、自定义能力或行业场景扩展有任何想法、建议或合作意向，欢迎交流：

- **微信**：`464065503`
- **GitHub Issues**：[提交问题反馈与功能建议](https://github.com/AwsomeName/cclink-studio/issues)

### 许可证

本项目基于 [GNU General Public License v3.0 only (GPL-3.0-only)](LICENSE) 开源。
