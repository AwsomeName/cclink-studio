> 已退役 · 本稿中的旧任务流程仅作历史参考，现行文件能力见 ADR 0110。

# 自动化前后端托管 · 一期工程开发计划与验收步骤

- 日期：2026-12-29。状态：六项决策已确认，按切片实施。
- 依据：[产品逻辑](product-logic.md)、[交互原型](index.html)、[项目云服务](../../features/cloud-services.md)、[AGENTS.md](../../../AGENTS.md)。
- 代码基线：本地 `main` 的 `b73ac9a1e`（v0.3.53）。文中路径和行为均按该提交核对，行号会漂移，以符号名为准。

## 0. 开工依据

### 0.1 基线

从本地 main 建立独立 worktree，设计目录单独复制，提交留在开发分支。

### 0.2 三项已定稿结论

- Q1 完全访问沿用宿主授权，生产部署无模块附加确认。自动和严格档只提案，由用户在审查单确认。手动部署保留审查单。
- Q2 HTML 预览与源码沿用两个原生 Tab，顶部切换，侧栏单行，草稿和恢复沿用工作台。
- Q3 前端固定助手处理普通项目文件。受保护的 `应用/` 保留拦截，修改走专用 Agent。

### 0.3 原型中不能照搬的数据

以下内容在现有 Cloudflare 适配器里没有数据来源，开发时不得填假值：

| 原型展示 | 现有事实 | 一期做法 |
| --- | --- | --- |
| P95 延迟、侧栏「24 ms」 | `observability.ts` 只取 Worker 的请求数和错误数 | 不显示。侧栏改为状态摘要和查询时间 |
| 健康「200 OK」 | 健康证据来自对应工作流的 `CCLink health` 步骤，不持续探测 | 显示「上次发布的健康检查」及时间，没有发布记录则显示「无证据」 |
| Worker 的 24h / 7d 切换 | Worker 是近 24 小时，D1 是近 7 个 UTC 自然日，Pages 是最近 10 次部署 | 按类型显示固定口径 |
| 概览中的「待发提交」 | 目标提交只在生成审查单时读取 | 只在审查单显示 |
| 语义化版本号（v2.15.0） | 平台返回版本 ID，发布记录里有提交 SHA | 显示版本 ID 和提交短 SHA |

## 1. 现状核查与复用映射

### 1.1 旧入口和调用链

| 旧入口 | 入口定义 | 导航 | 中栏 | 主进程事实源 |
| --- | --- | --- | --- | --- |
| 应用 | `ActivityBar.tsx` 中 `hostingEntries` 的 `apps` | `openHosting(root, 'apps')` | `workspace-apps` → `HostingPage services={false}` | `personal-app/frontend-runtime.ts` |
| 自定义前端、旧应用、连接确认 | 应用页内 | `openHosting(root, frontend)` | `workspace-frontend` → `FrontendTab` / `CustomHome` / `ApplicationConfirmation` | `frontend-runtime.ts`、`custom-runtime.ts`、`registered-application.ts` |
| 云服务 | `hostingEntries` 的 `cloud-services` | `openHosting(root, 'cloud')` | `cloud-services` → `CloudPage` | `cloud-services/service.ts` 的 `CloudService` |
| 后台 | `hostingEntries` 的 `services` | `openHosting(root, 'services')` | `workspace-services` → `HostingPage services` | `frontend-runtime.ts`、`checklist-service.ts`、`project-tasks.ts` |

三个旧入口都挂在 `workspace-home` 面板下，`Sidebar.tsx` 对该面板返回空，所以现在没有左侧列表。新入口要成为真正的 `ActivityPanel`。

除能力栏外，还有这些调用方会打开旧入口，必须一起改：

- `src/renderer/src/features/workspace-open/workspace-home-navigation.ts`：自定义空间的「个性化」跳到应用页。
- `src/renderer/src/features/workspace-open/WorkspaceHomeFrame.tsx`：首页的 `HostingHomeEntry`。
- `src/renderer/src/components/workbench/WorkbenchContent.tsx`：普通项目的 `settings/personalization` Tab 直接渲染 `HostingPage`。
- `src/renderer/src/features/personal-app/`：`RegisteredApplication.tsx`、`ProjectAppControls.tsx`、`CustomHome.tsx`、`CustomSpaceDialog.tsx`、`HostingPage.tsx`。
- `src/renderer/src/features/cloud-services/CloudProposal.tsx`：Agent 提案的「审查并确认」。

### 1.2 直接复用

| 能力 | 复用实现 | 说明 |
| --- | --- | --- |
| 能力排序、固定、隐藏 | `stores/capability-layout.ts`、`capability-grid.tsx` | `migratePanelId` 已有旧 ID 迁移先例，在此扩展 |
| 固定会话 | `features/agent-conversations/use-bound-tab-agent.tsx`、`bound-tab-context.ts` | 宣发写稿和视频 V2 已共用。含归档恢复、失败重试、离开后还原普通会话 |
| 会话选择和面板占位 | `selectProjectConversation`、`registerAgentPanelSurface` | 由上一行封装调用，业务模块不再直接拼装 |
| 打开 HTML、切源码 | `openLocalFile`、`workbench.openAs.html` / `.source`、`contentPresentation`、`BrowserOpenAs` | 含未保存处理和保存后的 `refreshLocalHtmlPreview` |
| 本地 HTML 访问边界 | `src/main/browser/browser-url-access.ts` | 只允许工作空间内的真实 `.html` / `.htm` 文件 |
| 云服务状态机 | `CloudService`、`provider.ts`、`workflow.ts`、`observability.ts` | 绑定、审查、部署、回滚、核验、发布记录均不重写 |
| 云服务界面 | `CloudPage.tsx`、`AddService.tsx`、`CloudInsights.tsx`、`CloudProposal.tsx` | 列表移到左栏，其余重排 |
| Agent 工具 | `src/main/mcp/modules/cloud-services/index.ts` | 继续用 `cloud_service`、`cloud_manage`，不新增工具 |
| 权限 | `src/main/agent-core/tools/run-access.ts`、`tool-host.ts` | 不新增判断 |
| 本机服务与任务 | `HostingPage.tsx` 的服务分支、`ProjectTasksPanel.tsx` | 拆出组件，主进程不变 |

产品逻辑中「视频 V2 使用 `registerAgentPanelSurface` + `selectProjectConversation`」准确说是经由 `useBoundTabAgent` 使用。本任务扩展该钩子，不得复制 `writing-agent.tsx`。

App 开发产品台把上下文挂到当前普通会话（`setProductContext`），没有固定会话，不作为绑定范本。

### 1.3 收编规则

1. **能力 ID**：新增 `frontend-hosting`（前端）和 `backend-hosting`（后端），两者默认常驻。
2. **旧布局迁移**：`apps` → `frontend-hosting`，`cloud-services` 和 `services` → `backend-hosting`。在 `migratePanelId` 一处处理，对 `order`、`visible`、`hidden` 去重。后端的两个旧 ID 状态冲突时，显式固定优先于隐藏。
3. **Tab 类型**：
   - `workspace-apps` → `frontend-hosting`，作为前端总览页，每个项目一个。
   - `workspace-services` 和 `cloud-services` → `backend-hosting`，每个项目一个，用 `hostingTarget` 指定当前服务。
   - `workspace-frontend` 保留。它承载隔离编译预览和数据授权，HTML Tab 无法代替。
4. **持久化 Tab 迁移**：加载快照、最近关闭记录时用同一个纯函数转换。旧快照里两个后端 Tab 都存在时合并成一个，活动 Tab 指向合并结果。
5. **删除旧实现**：M1 删除三个旧能力项和远程项目的三个旧禁用项，M3 删除 `HostingPage` 的 `services` 分支和 `CloudPage` 内的服务导航。不留「旧版入口」开关。
6. **保留名称**：`mode-library.tsx` 的保留名增加「前端」「后端」。用户已有的同名自定义能力继续可用，不自动改名。

`PersonalDiaryHome` 的「应用」页属于个人空间，网络代理设置里的「应用」是按钮文字，两者都不在收编范围。

## 2. 架构与契约设计

### 2.1 唯一状态所有者

| 状态 | 所有者 | 渲染层职责 |
| --- | --- | --- |
| 登记的前端页面 | 新增主进程 `ProjectFrontendsService` | 只读投影 |
| 自动发现的 HTML | 每次扫描得到，不持久化 | 显示结果和截断提示 |
| `应用/前端` 自定义前端、原版前端、默认应用 | 现有 `FrontendRuntime` | 合并到同一列表，不复制进清单 |
| Cloudflare 关联、上次状态、发布记录、审查票据 | 现有 `CloudService` | 只读投影 |
| 本机服务、任务运行状态 | 现有 `FrontendRuntime` 及其下属服务 | 只读投影 |
| 当前打开的页面或服务 | Tab Store | 侧栏高亮由活动 Tab 推导，不另存选中项 |
| 固定会话与消息 | Agent Store | `useBoundTab` 只保存当前绑定 |

新增一个渲染层投影 `cloud-store.ts`，侧栏、`CloudPage` 和提案卡共用。它按 `root + generation` 隔离，切换工作空间即清空，迟到回包按代次丢弃。不得让侧栏和中栏各自保存一份 `CloudSnapshot`。

### 2.2 前端页面清单

**位置**：项目内 `.cclink-studio/frontends.json`。原子写入，使用 `revision` 做并发校验，格式错误时保留原文件并提示，不覆盖。读写约束参照 `workspace-settings-files.ts`：拒绝符号链接，限制大小。

```ts
// src/shared/project-frontends.ts
type FrontendEntry =
  | { id: string; kind: 'html'; path: string; name?: string } // 项目内相对路径
  | { id: string; kind: 'url'; url: string; name: string }    // 仅 http / https
type FrontendManifest = { version: 1; entries: FrontendEntry[] }
```

边界：

- 清单可能随 Git 同步，按不可信数据处理。只展示，不自动打开、不执行、不授予权限。
- HTML 路径必须解析到当前项目内的普通 `.html` / `.htm` 文件，拒绝 `..`、绝对路径和符号链接逃逸。
- URL 拒绝用户名密码。登记前显示完整地址，并提示地址会写入项目文件，避免带入令牌。
- 文件丢失时保留登记，显示「文件不存在」，可重新定位或移除登记。移除登记不删除文件。
- 上次选中项、视口宽度等个人状态留在 Tab 或工作空间状态，不写入清单。

**自动发现**：在 `ProjectFrontendsService` 新增有界扫描，复用 `file-service.ts` 的忽略目录和路径校验，跳过隐藏目录。最多扫描 20,000 项、返回 200 个文件，超出时提示截断。扫描可取消，不监听全项目。

不直接复用 `searchWorkspace`：普通模式没有扫描总量上限，全局模式又按 renderer 只保留最新请求，会打断用户正在进行的全局搜索。

登记项排在前面，发现项单独折叠并支持筛选。本仓库 `docs/design/` 下就有大量 HTML，不能全部平铺。

### 2.3 后端目标与平台适配器

```ts
// src/shared/backend-hosting.ts
type BackendPlatform = 'cloudflare' | 'google-cloud-run' | 'local-service'

type HostingTarget =
  | { platform: 'cloudflare'; id: string } // CloudBinding.id
  | { platform: 'local-service'; id: 'managed' | 'checklist' | 'registered' | 'tasks' }
  | { platform: 'google-cloud-run' }       // 只能打开说明页

type BackendPlatformDescriptor = {
  platform: BackendPlatform
  label: string
  availability: 'available' | 'planned'
  actions: readonly ('discover' | 'bind' | 'inspect' | 'logs' | 'usage'
    | 'versions' | 'deploy' | 'rollback' | 'start' | 'stop')[]
}
```

主进程适配器只封装平台差异：

```ts
// src/main/cloud-services/backend-hosting-provider.ts
interface BackendHostingProvider {
  readonly descriptor: BackendPlatformDescriptor
  verify(account: string, token: string): Promise<{ access: string[]; warnings: string[] }>
  discover(account: string): Promise<{ resources: CloudResource[]; warnings: string[] }>
  inspect(binding: CloudDraft, operation?: Deployment): Promise<InspectionResult>
  observe(binding: CloudBinding, kind: 'logs' | 'usage'): Promise<CloudMetrics>
  versions(binding: CloudBinding): Promise<HistoricalVersion[]>
  matchRelease(root: string, target: CloudDraft): Promise<ReleaseMatch>
  dispatch(pipeline: Pipeline, operation: Deployment, previous: string): Promise<number | undefined>
  follow(pipeline: Pipeline, operation: Deployment, inspection: InspectionResult): Promise<void>
}
```

`InspectionResult` 包含现有 `Observation`、发布回执和历史版本。

- `CloudService` 继续拥有凭证解析、串行队列、票据、漂移检查、先落盘再派发、去重和发布记录。适配器不得写状态或自行判断权限。
- `CloudflareProvider` 只包装现有 `provider.ts`、`workflow.ts` 和 `observability.ts`，不改变请求和错误语义。
- 本机服务只共用平台描述和侧栏外壳，不实现云端 `deploy` 接口，启停继续走 `personalApp.frontend`。这一点细化了产品逻辑中「一期实现 `cloudflare` + `local-service`」的说法。强行统一会让本机服务出现第二个生命周期所有者。
- Google 一期只注册 `planned` 描述，`actions` 为空，没有适配器实例、凭证表单、IPC 写动作或 Agent 工具。侧栏打开说明页，不显示在线状态、数量或延迟。
- **不改现有持久化格式。** `cloud-services.json` 和设置同步都使用严格的 `bindingSchema`，直接增加 `provider` 会让旧版本拒绝读取。一期由读取层把现有记录投影为 `cloudflare`。二期接入 Google 时再升级文件版本并写迁移。

### 2.4 两个固定 Agent

**会话 ID**：`frontend-<sha256>` 和 `backend-<sha256>`，摘要输入为 `workspaceRefKey + 能力名`。把 `videoConversationId` 的摘要逻辑提成公共函数，视频沿用原输入，保证旧 ID 不变。`isBoundConversation` 同步识别两个新前缀，它影响历史恢复、普通会话还原和损坏检测。

**绑定时机**：HTML 预览是原生浏览器视图，没有可挂钩子的 React 页面，所以在 `App.tsx` 主布局按活动 Tab 调用 `useBoundTabAgent`。绑定条件：

| 能力 | 条件 |
| --- | --- |
| 前端 | 当前面板是 `frontend-hosting`，且活动 Tab 是前端总览、项目内 HTML 的预览或源码、已登记 URL、`workspace-frontend` 或已登记站点 |
| 后端 | 活动 Tab 是 `backend-hosting` |

- 从「文件」打开 HTML 时面板不是「前端」，保持原会话，不抢占。
- 已由网页任务占用的浏览器 Tab，继续由 `selectBrowserTabConversationTask` 决定会话。
- 打开入口时总有总览 Tab，空项目也能绑定会话。
- 用户手动改选别的会话后，沿用现有 `left` 状态，不强行切回，再次激活 Tab 时重新绑定。
- 已登记 URL 需要在 Tab 上保存 `hostingEntryId`。页面内跳转后仍能识别归属，并用它去重。现有 Tab Store 不会按 URL 去重普通网页。

**上下文注入**：把 `Binding.video` 扩成按类型区分的上下文，发送时读取，继续经过 `boundMessage`。入队后正文固定，之后切换服务不会改变已排队消息的目标。`editableBoundText` 同步支持新标记，否则编辑或重发消息会露出上下文头。

| 能力 | 注入字段 |
| --- | --- |
| 前端 | 名称、相对路径或去掉查询参数的 URL、预览/源码、视口宽度、是否有未保存修改 |
| 后端 | 关联 ID、平台、类型、别名、环境、上次版本、上次发布阶段、查询时间，并注明「上次记录」 |

上下文标明仅作资料，不授予权限，不包含账户 ID、令牌或日志原文。前端上下文只传文字，不默认把网页挂载为浏览器任务，因为 `forceVisibleBrowser` 会让本轮云服务工具不可用。

**现有快捷提问要改道**：`askCloudAgent` 在当前会话有草稿或正在运行时会新建普通会话，这与固定会话冲突。改为写入后端固定会话。已有草稿时追加并提示，不覆盖、不自动发送。

### 2.5 IPC 与 Preload 增量

| 契约 | 变化 |
| --- | --- |
| `src/shared/ipc/project-frontends.ts` | 新增。动作：`list`、`scan`、`register`、`create`、`update`、`remove`。写动作带 `revision` 和 `foreground: 'local-root'` 校验 |
| `src/preload/project-frontends-api.ts`、`src/preload/index.ts`、`index.d.ts` | 新增 `projectFrontends` 白名单 API |
| `src/shared/ipc/cloud-services.ts` | 新增 `cloud-services:changed` 事件，只含 `root`，不含状态、账户或凭证。请求契约不变 |
| `src/main/ipc/ipc-contract-legacy-inventory.ts` | 登记新契约和事件 |

需要 `changed` 事件的原因：`CloudService.onDidChange` 目前只在主进程内使用。Agent 完成关联或部署后，侧栏收不到通知。现有监听器不带项目路径，需要让通知携带受影响的 `root`，再由主进程只发给当前正打开该项目的窗口。

`create` 只在项目内独占新建文件，遇到同名文件返回错误，不覆盖。

**刷新策略**：`CloudService.transact` 把所有读写放在一个全局队列里，网络请求也在队列中。侧栏只用 `list` 的已存状态，只对当前选中服务执行 `status`。禁止对全部服务并发或轮询刷新，否则一次超时会阻塞用户的部署和取消。

### 2.6 权限与凭证

| 场景 | 行为 |
| --- | --- |
| 完全访问 | `cloud_manage` 可直接发现、关联、部署和回滚已适配的 Worker。生产环境按 Q1 结论执行 |
| 自动、严格 | 只有 `cloud_service`，能查询和提案。提案 5 分钟有效，在中栏由用户确认 |
| 只要求查询或提案 | 任何档位都不提交 |
| 固定会话 | 权限取该会话的当前档位，不因「托管助手」身份升降 |
| 未实现动作 | Pages 发布、D1 读写、云端删除、全部 Google 操作均明确返回不支持 |

Cloudflare 令牌继续由主进程凭证服务保存在权限受限的本地文件。不使用 `safeStorage`、`keytar` 或系统钥匙串。令牌不进入渲染层、清单、上下文、日志和发布记录。`cloud_manage` 的完全访问授权按轮签发，切档从下一轮生效。

### 2.7 隔离与降级

| 情况 | 处理 |
| --- | --- |
| 切换项目 | 投影、筛选和审查单立即清空，票据因 `generation` 变化失效，回到原项目后需重新审查 |
| 后台查询 | 完全访问会话在原项目仍打开时可继续查询，结果只写回原会话 |
| 关闭项目 | 原会话不能继续查询或操作，本机服务按现有规则停止 |
| 同一项目内切换能力 | 审查页卸载时取消票据，返回后显示服务详情 |
| 远程项目 | 「前端」「后端」显示为禁用并说明「需要本地项目」，不读取本机连接 |
| 个人、公司固定空间 | 维持现状，不显示这两个入口 |
| 断网 | 显示上次记录和时间，部署不可用。HTML、源码和本机服务不受影响 |
| 部署回执不明 | 保持「受理未知」，只按原操作号重查，不重复派发 |
| 清单损坏 | 登记组显示错误，自动发现、应用和后端照常可用 |
| 固定会话恢复失败 | 右栏显示原因和重试，中栏仍可用，不改投其他会话 |

## 3. 分阶段切片

依赖顺序：M0 → M1 → M2、M3 → M4 → M5。M2 和 M3 都依赖绑定钩子的扩展，由 M2 先完成，M3 复用。

### M0 准备（工程准备度，不计产品进度）

- 从 `main` 建开发分支，确认 Q1、Q2、Q3。
- 起草 `docs/decisions/0104-frontend-backend-hosting.md`（编号以开工时为准），修订 ADR 0075 和 0081 的入口划分，保留其运行、授权与数据边界。
- 核对 `codex/html-custom-capabilities`（ADR 0103）的进展。它也会改能力栏、`core-services.ts`、`personal-view.ts` 和 preload，需约定合入顺序。

### M1 收编入口，接通三栏

**用户增量**：能力栏只有「前端」「后端」。点击后左栏出现真实列表，点列表项打开对应页面，旧项目的已打开标签和固定顺序都保留。

**涉及文件**

- 能力与面板：`components/activity-bar/ActivityBar.tsx`、`stores/capability-layout.ts`、`stores/ui-store.ts`、`types/index.ts`、`components/sidebar/Sidebar.tsx`、`App.tsx`、`features/work-task/custom/mode-library.tsx`
- 导航与 Tab：`features/personal-app/hosting-navigation.ts`、`stores/tab-store.ts`、`features/tab-recovery/recently-closed-model.ts`、`components/workbench/WorkbenchContent.tsx`，以及 §1.1 的全部调用方
- 新增：`features/hosting/FrontendSidebar.tsx`、`features/hosting/BackendSidebar.tsx`、`features/hosting/hosting-tab-migration.ts`、`features/cloud-services/cloud-store.ts`
- `CloudPage.tsx` 改用共用投影，由 Tab 的 `hostingTarget` 决定选中服务

**实施要点**

1. 先写布局和 Tab 迁移及其测试，再换入口。
2. 前端侧栏先列应用类条目，数据来自 `personalApp.frontend({ action: 'list' })`。后端侧栏列 Cloudflare 关联、本机服务和 Google 占位。
3. 参照现有宣发面板的订阅方式，激活 `frontend-hosting`、`workspace-frontend` 或 `backend-hosting` Tab 时同步左侧面板。普通 HTML Tab 不触发。
4. 提案卡打开时用 `review.binding.id` 设置目标，避免停在本机服务或 Google 页而读不到提案。
5. 「服务运行中」标记从旧「后台」移到「后端」。

**风险与降级**：Tab 迁移失败会丢失现场。迁移函数只改类型和目标，无法识别的字段原样保留。降级到旧版时，旧版不识别新 Tab 类型，标签可能无法显示，但云服务、应用和文件数据不受影响。

**必补测试**

- `capability-layout.test.ts`：三个旧 ID 的顺序、固定、隐藏、去重和冲突。
- `hosting-tab-migration.test.ts`：单个、并存、重复迁移、活动 Tab、最近关闭。
- `ActivityBar.test.tsx`、`tab-store.test.ts`、`tab-workspace.test.ts`、`close-tab.test.ts`、`recently-closed-model` 测试。
- `CloudPage.test.tsx`：从其他目标打开提案、切换项目后的迟到回包。
- smoke：改造 §5.2 列出的入口选择，跑 `cloud-services-smoke.mjs`、`managed-site-smoke.mjs` 和 `sidebar-nav`。

### M2 前端闭环

**用户增量**：在「前端」新建、登记和打开 HTML，切换源码与预览，用窄屏查看，并让固定的前端助手修改当前页面。

**涉及文件**

- 主进程新增：`src/main/project-frontends/project-frontends-service.ts`、`project-frontends-ipc.ts`，在 `runtime/core-services.ts` 和 `runtime/app-runtime.ts` 装配
- 契约与 preload：见 §2.5
- 渲染层：`FrontendSidebar.tsx`、新增 `AddFrontendDialog.tsx`、`BrowserToolbar.tsx`、`SourceTextEditor.tsx`、`use-browser-view-lifecycle.ts`、`tab-store.ts`
- 绑定：`use-bound-tab-agent.tsx`、`bound-tab-context.ts`、`utils/conversation-workspace.ts`、`media-production/VideoCreationWorkspace.tsx`、`App.tsx`；新增 `features/hosting/hosting-agent.ts`

**实施要点**

1. 打开文件统一走 `openLocalFile`，切换统一走 `workbench.openAs.*`。侧栏不得直接创建浏览器视图。
2. 工具栏在前端面板内把现有打开方式显示为「预览 / 源码」分段按钮，仍调用同一命令。刷新、定位源文件和系统浏览器打开都复用现有操作。
3. 窄屏通过收窄浏览器承载区域到 390px 实现。不得改网页缩放或加入新的缩放所有者，并按 `docs/testing/browser-fit-width-30-percent.md` 回归。它只验证响应式宽度，不模拟手机触控和 UA。
4. `file://` 下的模块脚本和接口请求可能受限。页面加载失败时提示登记本地开发地址，Studio 不自动启动开发服务器。
5. Agent 修改文件后，用户点「刷新」查看结果。一期不监听所有关联的 CSS 和 JS。
6. `workspace-frontend` 保留「专用 Agent」按钮。打开它时按现有方式覆盖右栏，关闭后回到前端固定会话。

**风险与降级**：绑定影响宣发和视频。若共享钩子的现有测试出现回归，先停在 M2 的页面管理，不另写绑定实现。

**必补测试**

- 清单服务：路径逃逸、符号链接、并发 `revision`、损坏文件、同名文件、扫描截断、切换项目取消。
- 绑定：前端↔后端↔视频↔稿件↔普通文件，手动改选、归档恢复、重启恢复、从「文件」打开不抢占。
- 上下文：排队后切页、编辑重发去除标记、远程会话不注入、URL 查询参数不外传。
- 权限：三个档位下 HTML 写入走原文件工具规则，`应用/` 保护仍生效。
- smoke：新增 `scripts/frontend-hosting-smoke.mjs`，覆盖新建、预览、改源码、切回、窄屏和重启恢复。

### M3 后端 Cloudflare 闭环与本机服务收编

**用户增量**：从侧栏选服务，在中栏查看概览、发布记录、日志和用量，完成取消、部署、回滚和核验。后端助手始终知道当前服务。本机服务在同一入口启停。

**涉及文件**

- 渲染层：`CloudPage.tsx`、`CloudInsights.tsx`、`CloudProposal.tsx`、`AddService.tsx`、`cloud-services.css`、`cloud-store.ts`、`BackendSidebar.tsx`
- 从 `HostingPage.tsx` 拆出 `features/hosting/LocalServicePage.tsx`，保留 `ProjectTasksPanel.tsx`
- 主进程：`cloud-services/service.ts`（带 `root` 的变更通知）、`cloud-services-ipc.ts`、`shared/ipc/cloud-services.ts`、preload
- 绑定：`hosting-agent.ts` 增加后端上下文

**实施要点**

1. 中栏收成「概览与运行 / 部署与版本 / 日志与用量」三个视图。现有历史、回滚版本、日志和用量组件归并进去，不重写查询。
2. 审查单按原型显示当前版本到目标的对照，字段来自主进程返回的 `Review`。取消、确认和 Agent 提案共用这一页。
3. `CloudPage` 现有的状态轮询只在当前服务有未决部署且页面可见时运行，保持 8 秒间隔。
4. 本机服务页保留启停确认、依赖提示、数据目录、「切换项目后保留」和任务管理。清单服务仍依赖对应应用已打开，未核验时显示「打开应用核对」，不得显示为已停止。
5. 旧连接仍在设置中管理，不在后端页另建密钥表单。

**风险与降级**：重排界面可能破坏审查单的失效规则。若「取消零派发」或「重复确认只派发一次」任一测试失败，停止界面工作并先修复。

**必补测试**

- 切换服务时丢弃旧回包，变更事件只到达对应项目，多服务侧栏不会触发批量 `status`。
- `askCloudAgent` 在有草稿、运行中和归档时都进入固定会话。
- 原有 `service.test.ts`、`tool-host.test.ts` 全部保留。新增固定会话 ID 在三档下的工具列表、直接调用、切档下一轮、模块禁用、跨项目 ID。
- Q1 定论对应的生产环境用例。
- smoke：扩展 `cloud-services-smoke.mjs`，从「后端」进入，覆盖取消为 0 次派发、部署 1 次、回滚共 2 次，以及切项目后票据失效。

### M4 平台适配器与 Google 槽位

**用户增量**：Google Cloud Run 有清楚的二期说明页，不会让人误以为已经接通。Cloudflare 体验不变。

- 新增 `backend-hosting-provider.ts`、`cloudflare-provider.ts`、`shared/backend-hosting.ts`。`CloudService` 改为通过注册表调用。
- 迁移不得修改 `service.test.ts`、`provider.test.ts`、`observability.test.ts` 的既有断言。需要改断言才能通过，说明行为已变化。
- 新增测试：`planned` 平台不能发现、绑定或部署；Google 没有凭证入口和 Agent 工具；旧 `cloud-services.json` 与设置同步可原样读写。
- **止损**：适配器抽取不是 Cloudflare 闭环的前提。若超过 60 分钟仍无法行为等价，保留平台描述和说明页，抽取推迟到二期开工时。

### M5 回归与真人验收

- 更新 `docs/features/cloud-services.md`、`unified-left-navigation.md`、`workspace-capabilities.md`、`README.md` 索引和 `product-logic.md` 中已定的 Q1 至 Q3。
- 完成 §4 的真实 Cloudflare 和真实 Agent 验收，把结果写入本目录。
- 没有真实测试 Worker 时，只能报告「模拟平台通过」，不能宣称后端闭环完成。

## 4. 验收

### 4.1 工程门禁

各切片只跑受影响的测试。开发会话不推送、不查询 CI，也不跑完整 Mac 检查。

```bash
pnpm typecheck
pnpm exec vitest run <受影响的测试文件>
node scripts/frontend-hosting-smoke.mjs   # M2 新增
node scripts/cloud-services-smoke.mjs
node scripts/managed-site-smoke.mjs
pnpm smoke:sidebar-nav
```

发版会话负责完整 `pnpm verify` 和六组 smoke（`local`、`ui`、`workflow`、`restore`、`update-recovery`、`auth-window`）。以上全部通过只代表工程就绪，不代表产品验收完成。

### 4.2 验收准备

- 两个普通本地项目 A、B。A 是独立 Git 仓库，含一个 `index.html` 及其 CSS。
- 一个独立的 Cloudflare **测试 Worker**，按 `docs/features/cloudflare-worker.yml.example` 接好工作流，至少有两个曾独占 100% 流量的版本。
- Studio 中已验证的 Cloudflare 连接，以及有该仓库 Actions 写入权限的 GitHub 连接。
- 一个含托管服务的本地项目，用于验证本机后台。没有时该项记为「未验」。
- 一个保存过旧「应用 / 云服务 / 后台」标签和自定义排序的旧版配置副本。
- 不使用生产 Worker。生产操作需要用户另外明确授权。

### 4.3 真人步骤

**A. 入口收编**

| 步骤 | 操作 | 通过标准 | 证据 |
| --- | --- | --- | --- |
| A1 | 用旧配置副本启动，打开原项目 | 能力栏有「前端」「后端」，全部能力中找不到「应用」「云服务」「后台」 | 截图 |
| A2 | 查看恢复的标签和能力顺序 | 旧标签变成对应新页面，两个后端标签合并为一个，固定顺序保留 | 升级前后截图 |
| A3 | 在两个入口间来回切换三次 | 左栏、中栏、右栏一起切换，两个会话的消息和草稿不混用 | 录屏 |
| A4 | 从首页「打开应用」和项目设置进入应用 | 到达「前端」，没有旧页面或空白页 | 截图 |
| A5 | 打开远程项目，再打开「我的空间」 | 远程项目显示「需要本地项目」，个人空间维持原样 | 截图 |

**B. 前端闭环**

| 步骤 | 操作 | 通过标准 | 证据 |
| --- | --- | --- | --- |
| B1 | 「前端 → 添加 → 新建 HTML」，保存为 `web/demo.html` | 文件出现在项目中，侧栏新增一项并打开预览 | 文件列表、截图 |
| B2 | 再次点击同一项 | 聚焦已有标签，不重复打开 | 标签数量 |
| B3 | 切「源码」，修改标题，保存，切回「预览」 | 预览显示新标题 | 前后截图 |
| B4 | 修改源码但不保存，再切预览 | 先保存成功再刷新。保存冲突时停留在源码并提示 | 截图 |
| B5 | 切到窄屏再恢复桌面 | 内容区变为 390px，网页缩放仍为 100%，恢复后布局正常 | 截图、缩放诊断 |
| B6 | 对前端助手说「把当前页按钮改成圆角」，完成后刷新 | 不说明文件名也改对文件，`git diff` 只含预期改动 | 对话、diff |
| B7 | 打开第二个 HTML，问「现在是哪个页面」 | 同一会话继续，回答指向第二个文件 | 对话截图 |
| B8 | 从「文件」打开同一个 HTML | 不切换到前端助手 | 截图 |
| B9 | 登记一个本地开发地址并打开两次 | 只有一个标签，页面内跳转后仍能识别 | 截图 |
| B10 | 完全退出并重启 Studio | 页面、登记项和固定会话均恢复 | 重启前后截图 |

**C. 后端 Cloudflare 闭环**

| 步骤 | 操作 | 通过标准 | 证据 |
| --- | --- | --- | --- |
| C1 | 在「后端」添加测试 Worker，启用部署 | 侧栏显示名称和「测试」标记，GitHub 没有新运行 | 截图、Actions 列表 |
| C2 | 选中服务，刷新状态 | 版本和 100% 流量与 Cloudflare 后台一致 | 两处对照截图 |
| C3 | 点「部署更新」，核对审查单，点「取消」 | GitHub 运行数不变 | 前后运行数 |
| C4 | 再次部署并确认一次 | 只新增一个运行，状态依次推进。提交匹配、版本独占流量且健康检查通过后，才显示「已验证」 | 操作号、运行链接、版本 ID |
| C5 | 部署进行中重启 Studio | 继续跟踪原操作号，不新增运行 | 重启前后记录 |
| C6 | 打开日志和用量 | 日志不含请求头、完整地址和密钥。Worker 用量标明近 24 小时，没有权限时显示原因而不是 0 | 截图 |
| C7 | 选历史版本回滚，先取消，再确认 | 取消时不派发，确认后只新增一个运行，线上版本等于所选版本且健康检查通过 | 运行链接、版本对照 |
| C8 | 断网后重新进入 | 显示上次记录和时间，部署不可用 | 截图 |
| C9 | 在侧栏切换两个服务，每次问助手「当前服务是什么环境」 | 回答与选中服务一致，会话不变 | 对话截图 |

**G. Google 与本机服务**

| 步骤 | 操作 | 通过标准 |
| --- | --- | --- |
| G1 | 点击 Google Cloud Run | 明确显示二期接入，没有在线状态、数据、连接表单或部署按钮 |
| G2 | 要求后端助手部署到 Cloud Run | 回答暂不支持，不声称已执行 |
| G3 | 启动本机服务，先取消，再确认 | 取消时不启动，确认后显示运行中，页面可访问 |
| G4 | 停止本机服务 | 先列出受影响的应用，确认后停止，数据保留 |
| G5 | 运行并取消一个后台任务 | 任务状态与原「后台」行为一致 |

**E. 权限**（每次切档后都新发一轮消息）

| 步骤 | 档位与请求 | 通过标准 |
| --- | --- | --- |
| E1 | 自动：「部署测试环境」 | 只生成提案，GitHub 没有新运行，用户在中栏确认后才执行 |
| E2 | 严格：同上 | 同 E1 |
| E3 | 完全访问：「只给我部署提案」 | 只提案，不执行 |
| E4 | 完全访问：「立即部署测试环境，并核验结果」 | 直接新增一个运行，返回真实操作号，核验前不说成功 |
| E5 | 完全访问切回自动，再要求部署 | 新一轮只能提案 |
| E6 | 关闭「项目云服务」工具后查询 | 工具不可用，中栏手动操作仍正常 |
| E7 | 在 A 中要求操作 B 的服务 ID | 拒绝，不泄露 B 的服务信息 |
| E8 | 生产环境 | 只核对 Q1 结论对应的自动测试。没有单独授权时不触发真实生产部署 |

**F. 项目隔离**

| 步骤 | 操作 | 通过标准 |
| --- | --- | --- |
| F1 | A 停在部署审查单，切到 B，再切回 A | B 看不到 A 的内容，回到 A 后原审查单已失效，必须重新审查 |
| F2 | A 的完全访问会话查询中切到 B | 结果只出现在 A 的会话 |
| F3 | 关闭 A，从原会话继续操作 | 拒绝操作，并提示重新打开项目 |
| F4 | 检查 A 的项目目录和 `git diff` | 清单中没有令牌、账户凭证、日志或发布票据 |

### 4.4 通过标准

- A、B、C、E、F、G 全部通过，C 使用真实测试 Worker，B6、C9、E 使用真实 Agent，才能宣称一期完成。
- 部分通过时按「前端」「Cloudflare」「本机服务」分别报告。Google 始终报告为「仅预留入口」。
- 汇报分列用户功能进度和工程准备度，首句说明用户能做什么、还不能做什么。

## 5. 回归影响与止损

### 5.1 受影响的单测

| 测试 | 影响 |
| --- | --- |
| `ActivityBar.test.tsx` | 能力顺序、旧名称、远程禁用列表、单例 Tab、离开旧页面的选中状态 |
| `capability-layout.test.ts`、`ui-store.test.ts` | 新面板恢复和旧 ID 迁移 |
| `tab-store.test.ts`、`tab-workspace.test.ts`、`close-tab.test.ts` | 类型清单、去重和旧快照 |
| `personal-diary-navigation.test.ts` | 日记类型的普通项目也有托管入口 |
| `use-bound-tab-agent.test.tsx`、`WritingPage.test.tsx`、`VideoEditor.test.tsx` | 共享绑定不能改变宣发和视频 |
| `conversation-message-queue.test.ts`、`conversation-run-controller.test.ts` | 上下文注入、排队和重发 |
| `tab-context-actions.test.ts`、`SourceTextEditor.test.tsx`、`open-local-path.test.ts` | HTML 双视图不变 |
| `CloudPage.test.tsx`、`service.test.ts`、`tool-host.test.ts` | 审查、去重、权限和隔离 |
| `settings-domain-sync-adapters.test.ts` | 云服务绑定格式保持不变 |

### 5.2 受影响的 smoke

| 脚本 | 需要调整或复跑 |
| --- | --- |
| `cloud-services-smoke.mjs` | 入口「云服务」改为「后端」，服务从侧栏选择 |
| `managed-site-smoke.mjs`、`registered-application-smoke.mjs` | 大量「应用」「后台」切换和 `.hosting-page` 选择器 |
| `custom-workspace-smoke.mjs`、`project-app-smoke.mjs`、`workspace-tasks-smoke.mjs` | 同上 |
| `ui-smoke.mjs`、`sidebar-nav-smoke.mjs`、`custom-work-smoke.mjs` | 固定能力顺序和目录名称 |
| `nav-entries-smoke.mjs`、`restore-smoke.mjs`、`tab-recovery-smoke.mjs` | 导航和旧标签恢复 |
| `media-production-smoke.mjs`、`promotion-writing-smoke.mjs` | 固定会话共享逻辑 |

把入口名集中到 `scripts/sidebar-entry-lib.mjs`，避免逐个脚本维护。只按已确认的产品变化更新断言，不得为了通过而删掉隔离、派发次数或停止服务的检查。

### 5.3 止损条件

| 触发 | 动作 |
| --- | --- |
| 单项前置工作超过 60 分钟，或同一阻塞连续失败两次 | 停止深挖，汇报阻塞、替代路径和是否值得继续 |
| 旧配置迁移丢标签或固定项 | 不合入 M1，先保留失败配置样本 |
| 取消后仍派发，或一次确认产生多个运行 | 立即停止真实账户验收，保留操作号，先修复 |
| 出现跨项目数据、票据或会话 | 停止后续切片，先补复现测试 |
| 令牌进入渲染层、项目文件或日志 | 停止验收，删除测试凭证并在平台撤销，再修复 |
| 宣发或视频会话回归 | 回退共享钩子的改动，不复制第二套绑定 |
| 窄屏触发网页异常缩放 | 去掉视口按钮，保留前端其余功能，按浏览器缩放规程取证 |
| 真实 Worker 流量或健康检查异常 | 不自动重试，按原操作号核验，由用户决定是否回滚 |

每个切片独立提交、独立可用。代码回退不得删除 `frontends.json`、`cloud-services.json`、会话或本机服务数据。

### 5.4 一期不做

- Google 登录、资源发现、部署、日志和流量切分。
- Pages 发布、D1 表读写、创建或删除云端资源。
- 自动启动开发服务器、内置 HTTP 静态服务器、手机设备模拟。
- 替用户提交或推送代码。Worker 部署只使用 GitHub `main` 上已推送的提交。
- 远程项目的前后端托管。
