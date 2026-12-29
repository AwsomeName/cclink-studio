# ADR 0103：项目内 HTML 自定义能力（左栏可选、中栏 HTML 与双模式真实 Agent）

- 状态：accepted（2026-12-29 用户确认交互原型并进入分阶段实施）
- 日期：2026-12-29
- 关联：[ADR 0035](0035-work-modes-and-task-files.md)、[ADR 0072](0072-project-app.md)、[ADR 0081](0081-project-home-and-app-tabs.md)、[ADR 0083](0083-workspace-capabilities.md)
- 产品逻辑：[自定义能力（HTML 三栏工作台）产品逻辑](../features/custom-capabilities-product-logic.md)

## 问题

当前自定义工作模式（`src/renderer/src/features/work-task/custom/`）将“新建能力”硬编码为 `quote`（供应商比选）和 `review`（逐条评审）两种模板，并在渲染进程维护了独立的 `localStorage` 规则库、正则改写（`localEdit`）、无工具文本调用和 `ReviewBoard` 专用视图。这带来三个结构性问题：

1. 固定模板无法满足多样化项目工作场景，用户仍受限于预设字段与固定页面。
2. 私有无工具聊天通道绕开了 Studio 统一的真实 Agent 会话、工具系统和权限体系，形成第二套弱化实现。
3. 若允许用户在能力中自由编写 HTML/CSS/JS 自定义左栏与中栏，必须明确沙箱隔离、桥接协议、文件存储、双模式 Agent 写边界、版本回滚和信任门禁，不能直接注入主渲染进程，也不能另起第二套互不兼容的安全基础设施。

## 决策

1. **下线模板化自定义实现**：移除 `quote` / `review` 固定模板新建流程、`localEdit` 正则、无工具文本生成、专用 `ReviewBoard` 和 `localStorage` 规则库（`studio.review.v1:`）。历史已落盘的 `mode: 'custom'` `.work.md` 保留只读/原文 Markdown 查看与导出兼容。
2. **项目内文件化存储（单一事实源）**：
   - 每个自定义能力落盘在所属本地项目的 `.cclink-studio/capabilities/<capabilityId>/` 目录，包含：
     - `capability.json`：稳定 ID、名称、版本元信息、是否启用自定义左栏（`hasSidebar`）、默认数据路径约定；
     - `instructions.md`：给「工作模式」Agent 的做法与验收规则说明；
     - `main.html`：必选，中间区域 HTML/CSS/JS 入口（可引用同目录下静态资源）；
     - `sidebar.html`：可选，左栏自定义 HTML 入口；缺失或未启用时，左栏由 Studio 宿主渲染默认工作列表。
   - 业务工作数据落盘在项目内可读文件（如能力数据目录或 `.work.md`），主进程文件服务与能力服务为唯一数据与状态中介，禁止以 `localStorage` 作为业务或定义事实源。
3. **主进程隔离视图与安全基线（复用 `PersonalView` 隔离模型）**：
   - `main.html` 与可选的 `sidebar.html` 均由主进程在独立隔离视图（`WebContentsView` + 独立内存 `session` partition + 专用自定义协议 `studio-capability://<viewKey>/...`）中加载，沿用 `src/main/personal-app/personal-view.ts` 的硬安全配置：`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true`、`disableDialogs: true`、`webgl: false`，拦截所有 `window.open`、`will-navigate`、`will-frame-navigate`、`will-attach-webview` 与默认下载。
   - 默认严格 CSP 仅允许加载当前能力目录内的静态资源（`default-src 'self' 'unsafe-inline'`，禁止 `http:`/`https:` 外网脚本、样式、请求与 `eval`）；不引入离线 React 编译器，直接运行原生 HTML/CSS/JS。
   - 能力目录随 Git 同步到新机器或外部修改后，首次渲染前须通过**本机可信哈希登记（存 `userData`，不入库）**校验：本机定制模式写入自动更新可信哈希；外部来源或哈希变化时展示明确的风险确认卡片，经用户显式信任后方可执行 HTML，拒绝则仅允许以源码/数据文件查看。
4. **最小化宿主桥接协议（`window.studioCapability`）**：
   - 通过隔离 `preload` 向左/中栏视图暴露受控的只读/受限桥接对象，所有调用经主进程按 `(workspaceIdentity, capabilityId, viewGeneration)` 核验归属与生命周期：
     - **状态与选区同步**：`getState()` / `setState(patch)` / `onStateChange(cb)`，由主进程持有当前能力的瞬时 UI 状态与选中项（左栏与中栏共享同一状态总线，并向右侧工作 Agent 投影当前选区上下文）；
     - **受控数据访问**：仅允许读写能力 manifest 声明的当前项目内数据文件（强制 `realpath` 围栏校验，拒绝越出项目根、拒绝读写 `.git`、凭据目录、能力自身源码或其他未声明敏感路径；单文件与批量大小设上限）；
     - **触发工作 Agent**：`sendToWorkAgent(payload)` 仅能将结构化选区与意图预填或经用户显式点击投递到右侧「工作模式」会话，不得静默触发外部副作用或自动审批；
     - **错误上报**：捕获视图内 `error` / `unhandledrejection` 上报主进程，供宿主展示错误条并提供“回滚上一版”或“发给定制 Agent 修复”。
5. **右侧真实双模式 Agent 与会话隔离**：
   - 右侧接入 Studio 统一 Agent Runtime 与主进程统一权限体系，每个能力维护两个独立会话槽位（按 `workspaceIdentity + capabilityId + mode` 持久化，切换工作空间或切能力时严格隔离，丢弃迟到回包）：
     - **定制模式（`design`）**：默认工作焦点与写策略收窄到当前能力目录 `.cclink-studio/capabilities/<capabilityId>/`；写文件前由主进程自动在 `userData` 或临时备份区保留轻量版本快照（保留最近 N 版，支持一键恢复上一版），写入成功后自动重载受影响视图并刷新可信哈希；默认不修改业务数据文件。
     - **工作模式（`work`）**：每次运行由主进程注入该能力的 `instructions.md` 与当前左/中栏选区快照作为上下文，严格遵循当前项目在主进程中的统一权限档位（完全访问 / 自动 / 严格档），不得以“自定义能力”名义绕过确认或私自降为只读；当工作 Agent 改动了能力关注的数据文件时，主进程通过文件监听或显式刷新通知左/中栏更新。
6. **边界与现行 ADR 关系**：
   - 与 [ADR 0083](0083-workspace-capabilities.md) 衔接：自定义能力在左上角能力选择器与「全部」目录中与内置能力共用稳定身份（`custom-html:<id>`）、固定/排序/隐藏与待确认聚合逻辑。
   - 与 [ADR 0081](0081-project-home-and-app-tabs.md) 边界清晰：「应用」承载独立标签页的完整前端工程/托管站点；「自定义能力」承载绑定三栏工作台的轻量 HTML 能力。两者共用主进程隔离视图安全标准，不共用业务状态机，不互相接管首页。
   - 仅限本地工作空间启用；CCLink 与 CodexHost 远程项目明确降级为不可运行自定义 HTML（保留只读查看项目内文件）。

## 不变量

- **主渲染进程零污染**：自定义 HTML 绝不以 `dangerouslySetInnerHTML`、`iframe` 同源脚本或共享 `window.cclinkStudio` 的方式注入主窗口渲染进程。
- **权限单一事实源**：HTML 页面和 `instructions.md` 永远不能签发、扩大或修改 Agent 权限；所有工具调用、文件写入、命令执行与外部提交统一走主进程权限引擎与既有人工确认闸门。
- **双模式严格隔离**：定制会话与工作会话不共享消息历史；切换模式、切换能力或切换工作空间时，旧视图和旧异步回包必须失效。
- **数据独立于界面**：业务数据以可读文件存储在项目内，HTML 报错、被撤信或能力被删除时，业务文件不丢失且可直接在 Studio 普通编辑器打开。
- **无外部运行依赖**：本地离线即可创建和运行 HTML 能力，不要求联网、不要求登录 CCLink、不依赖外部 CDN 或强制要求初始化 Git 才能新建（无 Git 时同样靠主进程本地快照支持回滚）。

## 备选方案

1. **继续扩展 `quote/review` 结构化模板**：开发成本最低，但每新增一种交互都要改 Studio 源码发版，无法满足用户自由定制诉求，已否决。
2. **无模板通用文档工作台（仅规则说明 + 普通 `.work.md`）**：无新沙箱复杂度，但无法自定义左栏和中间区域的专属交互与可视化界面，不符合用户对左/中栏可定制的明确需求。
3. **复用项目应用 React 离线编译管线（方案 3）**：表达力强但每次修改需经过 `compiler.cjs` 转译且强耦合 Git 保护与 React 工程结构，对轻量三栏工作台过重，且与「应用（ADR 0081）」定位重叠。

## 风险与影响

- **沙箱与桥接面逃逸风险**：若 `preload` 暴露过宽的读写接口或允许动态脚本越权读写能力源码，可能破坏隔离。缓解：强制 `realpath` 路径围栏、声明式数据路径限制、只允许定制模式改能力源码、陌生仓库首次打开需显式信任。
- **双视图布局与焦点管理复杂度**：Electron `WebContentsView` 叠层在悬浮菜单、弹窗、分栏拖拽、窗口缩放和侧栏收起时需要与主渲染器精确同步矩形区域并避让浮层（`floating-surface-registry`）。缓解：复用现有 `PersonalView` 与浏览器视图的边界同步与浮层隐藏协议，在原型与实现阶段重点做叠层回归测试。
- **HTML 质量波动与报错体验**：AI 生成的原生 HTML/JS 可能存在语法错误或状态不同步。缓解：内置自动快照回滚 + 运行时错误捕获 + 一键发回定制 Agent 修复，并向定制 Agent 提供简洁清晰的 `window.studioCapability` API 规范文档。

## 迁移计划

1. [交互原型](../design/custom-capabilities-html-2026-12-29/) 已确认，按[开发计划](../features/custom-capabilities-development-plan.md)实施。
2. 原型与本 ADR 经用户确认后分阶段实施：
   - **阶段 1（底座与隔离）**：主进程 `CustomCapabilityService`、文件落盘结构、哈希信任表、快照回滚与隔离 `WebContentsView` + `window.studioCapability` 桥接。
   - **阶段 2（双模式 Agent 与三栏装配）**：接入定制模式/工作模式真实 Agent 会话、左栏可选回退默认列表、新建能力无模板流程与能力目录集成。
   - **阶段 3（旧模板退场与兼容）**：下线 `quote/review` 模板创建、`ReviewBoard` 与 `localEdit`，保留旧 `custom` `.work.md` 只读/原文降级打开，迁移回归测试。

## 回收或复审条件

- 若 `WebContentsView` 双槽位叠层在弹窗避让、拖拽缩放或高分屏下出现难以收敛的渲染/输入焦点缺陷，复审降级为受限隔离 `iframe`（独立 origin + `sandbox="allow-scripts"` + `MessageChannel` 经主进程转发）或仅中栏使用 `WebContentsView`。
- 若后续需要支持跨项目复用/个人全局能力库或受控外部 API 访问，须另行修订本 ADR 评审跨项目信任边界与授权模型。

## 验证

- **安全与隔离**：验证自定义 HTML 无法访问 `window.cclinkStudio`、无法发起外网请求、无法通过 `../` 或符号链接越出允许数据范围、陌生仓库未信任前不执行脚本。
- **三栏联动与双模式**：在真实本地项目验证零模板新建、左栏/中栏状态联动、工作模式 Agent 真实读写文件并触发界面刷新、定制模式改坏 HTML 后一键回滚与一键修复。
- **权限回归**：覆盖完全访问、自动档、严格档与切档下一轮，确认自定义能力未绕过或私自降级统一权限体系。
- **旧数据兼容与生命周期**：验证历史旧模板 `.work.md` 降级可读不报错；切换工作空间、重启应用、隐藏/删除能力后无视图泄漏或状态串扰。
