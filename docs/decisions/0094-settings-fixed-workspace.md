# ADR 0094：将 Studio 设置升级为固定能力空间并与 userData 机密存储物理分离

- 状态：accepted（2026-12-26，用户确认纯架构调整，无 UI 原型变更；分阶段实施中）
- 日期：2026-12-26
- 负责人：CCLink Studio Maintainers
- 关联与补充范围：
  - 扩展 [ADR 0024](0024-personal-company-space-bindings.md) 与 [ADR 0052](0052-project-registry-trust-and-instant-switch.md) 的固定能力空间模型：在 `personal`、`company`、`hub`、`hosts` 之后新增第 5 个固定能力空间 `settings`（`~/CCLink Studio/设置`）；
  - 严守 [ADR 0003](0003-plaintext-local-credentials.md)（`NO_SYSTEM_KEYCHAIN`）与 [ADR 0082](0082-local-disk-browsing.md)（`userData` 列入 `protectedRoots`）：将非敏感声明式配置与 `userData` 机密保险箱物理分离；
  - 沿用 [ADR 0062](0062-agent-full-access.md)、[ADR 0078](0078-automatic-local-machine-access.md) 与 [ADR 0080](0080-permission-next-turn.md) 的统一 Agent 授权规则，以及 [ADR 0036](0036-global-resource-catalog-and-ai-exposure.md)、[ADR 0037](0037-script-remote-elevation-confirmation.md)、[ADR 0041](0041-owner-permissions-orca-aligned.md) 的高敏扩权人工确认底线。

## 用户验收目标

> 从任意本地项目、CodexHost/CCLink 远程项目或未归档状态点击顶栏「Studio 设置」（或按 `Cmd+,`），进入原有的左-中-右三栏设置页；此时工作空间已切换到固定的 `~/CCLink Studio/设置`，右侧是专属的「设置 Agent」独立会话，不再借用或打断刚才业务项目的对话，从远程项目进入设置也能直接使用本地设置 Agent（包括联网搜索配置建议）。在设置表单修改字号、主题或快捷键，`~/CCLink Studio/设置/` 下对应 JSON 文件立即更新且不含任何 API Key 明文；反过来让右侧设置 Agent（或外部编辑器）修改 `general.json` 中的字号、缩放或编辑器偏好，左侧设置界面与应用外观无需重启即实时热更新。若 Agent 误写非法字段值、写入疑似 API Key 明文或试图静默篡改下载目录/权限档位，主进程拒绝生效、保留原运行态、不覆盖磁盘文件，并在设置页与诊断面板精确指出出错文件、字段路径与原因。在「我的空间」同步页填好新仓库名草稿后点「去 GitHub 设置」，再点「返回工作台」，回到原空间且刚才填写的仓库名草稿原样保留。

## 问题

1. **伪全局遮罩导致跨项目串会话与远程项目失能**：
   - 现行 Studio 设置（`useAppPageStore` `page === 'settings'`）只是覆盖在当前激活工作空间之上的 UI 层，未切换底层 `activeWorkspaceRef`。右侧统一 Agent 面板被迫借用进入设置前的业务项目会话，不得不通过 `SettingsAgentBanner` 提示“当前对话所属：某某项目”，造成设置问答污染业务项目会话历史。
   - 当用户正在查看 CodexHost 或 CCLink 远程项目时打开 Studio 设置，因 `activeWorkspaceRef.kind === 'remote'`，设置页内的本地 Agent 联动（如 `web-search-settings.tsx` 的「问 Agent」及 `searchAgentOpen` 抽屉）被直接禁用。
   - 「我的空间」「我的公司」「项目管理」「主机」四个固定能力空间已共用一套工作空间激活、会话绑定、布局记忆与返回机制，设置作为独立页面分叉维护违反“同类产品逻辑必须共用一套实现”。
2. **配置与机密混存于 `userData` 阻断声明式协作**：
   - 现行 `settings.json`、`mcp-servers.json`、`web-search/state.json`、`owner-directories/preferences.json`、`hosts/hosts.json` 等全部位于 `app.getPath('userData')`。
   - 依据架构宪法第 2 条与 ADR 0082，`userData` 内含 `CredentialService` 明文凭证文件、CodexHost 访问令牌、CCLink Session、局域网配对私钥及 Browser Profile Cookie，必须留在 `FileService` 的 `machineBrowse.protectedRoots` 中严禁工作台浏览或绑定 Agent。只要非敏感声明仍锁在 `userData` 内，设置 Agent 就无法以标准项目文件读写方式审查、修改或协助排障配置。

## 决策

### 1. 将「Studio 设置」升级为第 5 个固定能力空间

- `src/shared/fixed-spaces.ts` 的 `fixedSpaceRoles` 扩展为 `['personal', 'company', 'hub', 'hosts', 'settings'] as const`，`FixedSpaces` 新增 `settings?: FixedSpaceRef`。
- 物理目录固定为 `~/CCLink Studio/设置`（由 `WorkspaceStateService.resolveFixedSpace('settings')` 按 `realpath(app.getPath('home'))` 解析并校验独立 `projectId`，与 `hub`、`hosts` 共用 `requireNew: true` 首次创建、防符号链接穿越与身份一致性守卫）。
- **无 UI 原型变更**：保留顶栏右侧现有「Studio 设置」按钮（`.app-topbar-settings`）、`Cmd+,`、全局搜索/命令面板定向跳转入口以及 `#studio-settings-page` 左-中-右三栏布局；`isFixedSpacePath` 自动将 `~/CCLink Studio/设置` 排除出 `ProjectStrip` 普通项目标签列表与历史项目下拉框。
- **对称切换与安全返回**：打开设置时记录来源工作空间 `settingsReturnTarget`（已在设置空间内二次定向跳转分区时不覆盖原 `settingsReturnTarget`），激活 `~/CCLink Studio/设置`；点击「返回工作台」或再次点击顶栏「Studio 设置」时（通过 `leaveBlocked` 未保存表单草稿守卫后），与 `returnFromResearchBoard()` 共用同一返回规则：仅当 `settingsReturnTarget` 仍在 `openProjectPaths` 或 `openRemoteWorkspaceRefs` 中打开时切回该工作空间，否则安全回退至未归档工作台，绝不静默重开用户已关闭的项目。

### 2. 「设置 Agent」即绑定在 `~/CCLink Studio/设置` 的标准项目 Agent

- 进入设置空间后，`activeWorkspaceRef` 为 `{ kind: 'local', path: '~/CCLink Studio/设置' }`，右栏 `AgentWorkspace` 直接绑定该空间的独立会话列表、草稿与三栏布局记忆（`WorkspaceState` 按工作空间分区持久化）。
- 下线跨项目借用语义：移除 `SettingsAgentBanner` 中“借用上一个业务项目对话”的串会话状态，并下线 `web-search-settings.tsx` 因远程工作空间无法使用本地会话而单设的 `!local` 禁用限制与冗余 `searchAgentOpen` 覆盖抽屉，统一收口到右栏设置 Agent。
- 严格遵守 Agent 权限统一规则：设置 Agent 与普通本地项目完全共用主进程同一套权限签发逻辑（完全访问 / 自动 / 严格），禁止按设置空间身份或 Agent 后端名称私设第二套工具白名单或降级为只读。

### 3. 声明式配置目录与 `userData` 机密保险箱物理分离

- **`userData` 保护边界只增不减**：`app.getPath('userData')` 继续留在 `FileService` 的 `machineBrowse.protectedRoots` 中，绝不把任何 Agent 工作目录或附加目录指向 `userData`。
- **`~/CCLink Studio/设置` 只存非敏感声明 + 凭证引用**：
  - 存放人类可读、可版本化的声明式 JSON/Markdown 配置文件（如 `general.json`、`keybindings.json`、`models-and-providers.json`、`web-search.json`、`mcp-servers.json`、`bot-defaults.json`、`remote-and-hosts.json`、`data-and-cloud.json`、`roles/`）及空间说明 `AGENTS.md`。
  - 涉及外部服务鉴权时，声明文件只允许记录不透明的 `credentialId`（及可选 `revision` 指纹），绝不落盘任何 API Key、Access/Refresh Token、SSH 密码、HTTP Header 密钥、代理订阅完整 URL 或配对 PIN。
- **机密、运行态账本与二进制组件全部留在 `userData`**：
  - 机密保险箱：`CredentialService` 明文凭证库（`0600`）、`CodexHostConnectionStore` 连接令牌文件、`CclinkAuthService` Session、`StudioPairing` TLS 私钥与配对凭证、内置代理内核订阅凭证、`BrowserManager` Profile Session/Cookie。
  - 高频运行账本与瞬态历史：`agent-runtime/state.json`、`usage-events.jsonl`、`web-search/state.json` 中的月度调用计数、最近工作空间历史与引导页版本号、云服务部署流水与短期审批票据。
  - 二进制与渲染缓存：`runtime-components/`、`android-sdk/`、`personalization/` 渲染后的图标位图。

### 4. 主进程唯一状态所有者与双向热同步闭环

`SettingsService` 及各领域主进程服务继续是各自配置与运行状态的**唯一状态所有者**；磁盘声明文件只是受控的持久化与双向同步载体，renderer 与文件监听器均不得成为第二状态所有者：

1. **UI 写入链路（Renderer → IPC → Main Owner → Disk）**：
   - Renderer 调用既有受校验 IPC；主进程服务在串行 mutation 队列内完成参数校验、权限核对与运行时副作用（`PermissionManager.setMode`、`applyNetworkRouting`、`applyWindowZoomLevel`、`UpdateService`、`McpToolHost`、`AgentBridge.reconfigure`）；
   - 主进程以同目录临时文件 + `rename` 原子写入 `~/CCLink Studio/设置/<file>.json`，并记录本次自写入内容的 SHA-256 摘要（`lastSelfWriteDigest`）以抑制 `fs.watch` 自触发回声，随后向 renderer 广播最新快照。
2. **外部/Agent 文件修改链路（Disk → `fs.watch` → Main Owner → Runtime & UI）**：
   - 主进程 `SettingsWorkspaceSyncService` 监听 `~/CCLink Studio/设置` 目录变更（按文件防抖约 150ms，兼容编辑器与 Agent 的 `write` 或 `tmp + rename` 原子保存）；
   - 读取时强制使用 `O_RDONLY | O_NOFOLLOW` 打开文件，核验 `lstat`（拒绝符号链接与非普通文件）、`realpath` 目录围栏及文件体积上限（单文件 `<= 256 KiB`）；若内容摘要命中 `lastSelfWriteDigest` 则直接忽略；
   - 通过共享 Zod Schema 与安全守卫校验后：
     - **校验通过**：计算与当前内存状态的 diff，在主进程服务串行队列内热更新内存状态、触发对应运行时副作用（若涉及 Agent 运行时字段且 `AgentBridge` 当前有活跃轮次无法立即获取配置锁，则保持当前轮次不中断并登记 `RUNTIME_SWITCH_PENDING` 待空闲收敛），并主动推送 IPC 事件使打开的设置页 UI 实时刷新；
     - **校验失败或触发安全拦截**：**保持主进程最后一次合法运行态不变**，**绝不反向覆盖**磁盘上用户或 Agent 刚编辑的文件（保留现场供修正），同时生成精确到文件名、JSON 字段路径、错误码与修复提示的结构化诊断事件。

### 5. 五项关键安全与兼容守卫

1. **明文密钥特征防呆拦截（`SECRET_DETECTED_IN_DECLARATIVE_FILE`）**：
   - 热同步加载任意声明文件前，递归扫描所有键名与字符串值（复用并扩展 `cclink-studio-path-policy.ts` 的密钥特征集：禁止 `apiKey` / `codexApiKey` / `meshyApiKey` / `secretAccessKey` / `password` / `token` 等敏感赋值及 `sk-*`、`gh[pousr]_*`、`github_pat_*`、`glpat-*`、`AKIA*`、`AIza*`、`xox[baprs]-*`、`Bearer `、PEM 私钥块、带认证信息的 URL 等高置信特征）。命中即拒绝加载该文件并输出脱敏字段诊断，引导通过设置界面安全录入凭证。
2. **本机目录授权与自身权限防静默扩权（`PRIVILEGE_ESCALATION_BLOCKED`）**：
   - 必须经操作系统原生文件选择器或用户在可信 UI 明确确认的字段，禁止通过直接改写 JSON 静默新增或放宽：
     - 本机路径与外观类：`customDownloadDirectory`、`lastDownloadDirectory`、`OwnerPreferences.roots`（需核对 `dev`/`ino`）、`StudioPairing` 共享目录、`McpClientManager` 的 `enabledRoots`、`workbenchName` / `workbenchIconFile`；
     - 权限与生产保护类：`permissionMode` 向高权限档位升级（如 `strict → auto/full`、`auto → full`）、`autoProjectAccess` 升为 `'machine'`、`personalSpaceFullAccess` 由 `false` 改为 `true`、移除 `disabledAgentToolModules` 中的禁用项、主机或 CodexHost 的 `allowAi` 由 `false` 改为 `true` 或 `production` 由 `true` 改为 `false`。
   - 文件编辑保持上述受控字段原值（或向更严格方向收窄，如切回 `downloadLocationMode: "system"`、删除已登记参考目录、收紧为 `strict`）正常放行；试图通过改文件扩权时拒绝该字段变更并提示需在设置界面由本人确认。
3. **`browserAutomationMode` 在 `app.ready` 前的极早期启动兼容快照**：
   - `initializeBrowserAutomationMode(userData)` 必须在 `app.ready` 之前同步读取 Chromium 启动开关，早于 `WorkspaceStateService` 与异步设置同步层初始化。
   - 主进程每次通过 UI IPC 或文件热同步更新 `browserAutomationMode` 时，必须同步将 `{ browserAutomationMode }`（及保留在 `userData/settings.json` 的内部启动/迁移元数据）镜像落盘到 `userData/settings.json`。这既保证下次冷启动极早期读取零延迟，也 100% 兼容现有自动化 smoke 在临时 `userData/settings.json` 中预写 `{"browserAutomationMode":"legacy-cdp"}` 的测试契约。
4. **跨设置跳转保留来源工作空间表单草稿**：
   - 打开设置升级为真实工作空间切换后，从业务空间内的未提交引导表单（典型如「我的空间」同步页 `DiaryRepositoryForm` 填写仓库名后点击「去 GitHub 设置」）跳往设置再点击「返回工作台」切回原空间时，来源空间的瞬态表单草稿按 `workspaceKey` 在渲染层内存草稿槽中保留（不落盘敏感临时输入、项目关闭时清理），确保往返设置不丢失用户正在填写的表单内容。
5. **按需首次绑定与无阻断降级**：
   - 与 `hub`、`hosts` 一致，`~/CCLink Studio/设置` 在首次进入设置空间（`resolveFixedSpace('settings')`）时完成目录创建、空间身份绑定与声明文件首次物化，不在全新安装的「设置我的空间」首次向导前抢先创建 `~/CCLink Studio/` 目录，也不静默吞并用户预先放置的非空同名文件夹。
   - 若 `~/CCLink Studio/设置` 在绑定前尚未创建，或因磁盘权限/外部误移暂时不可用，`SettingsService` 与各领域服务继续以 `userData` 快照正常工作，绝不阻断 Studio 启动与本地工作台。

## 不变量

1. `app.getPath('userData')` 永久保留在 `FileService` 的 `protectedRoots` 内；任何 Agent 会话均不得绑定到 `userData`。
2. `~/CCLink Studio/设置` 内永远不写入任何明文密钥、Token、密码、Cookie 或私钥，且继续遵守 `NO_SYSTEM_KEYCHAIN`。
3. 主进程领域服务是各自状态的唯一所有者；磁盘文件校验失败时绝不覆盖用户/Agent 文件，也绝不污染内存中的合法运行态。
4. 文件热同步不能绕过系统目录选择器授权、Agent 权限档位本人控制或 ADR 0036/0037 的 AI 暴露与生产主机保护。
5. 设置目录缺失、损坏或单文件语法错误时，Studio 必须免登录正常启动并保持本地核心能力可用。

## 备选方案

1. **直接把设置 Agent 的工作目录绑定到 `userData`**：
   - 拒绝：`userData` 内含 `credentials.json`（明文第三方密钥）、CodexHost 令牌、CCLink Session 与浏览器 Profile Cookie，直接暴露给 Agent 严重违反架构宪法第 2 条与 ADR 0082。
2. **保留 `userData` 单一存储，仅为设置 Agent 编写一套专用设置读写 MCP 工具**：
   - 拒绝：无法提供人类与 Agent 共用的透明声明式文件目录，用户不能在编辑器或 Git 中直接审阅/备份设置变更，且容易演变为维护在模块内的第二套白名单权限逻辑。
3. **维持现有 `AppPage = 'settings'` 遮罩层，仅在后台偷偷挂载一个隐藏的全局会话**：
   - 拒绝：违背“同类产品逻辑必须共用一套实现”，会制造独立于 `WorkspaceStateService` 之外的第二套会话持久化、恢复与布局状态机。

## 风险与影响

- **真实工作空间切换带来的组件卸载影响**：原本 `App.tsx` 通过 `display: 'none'` 隐藏工作台而不改 `activeWorkspaceRef`；改为切换到 `settings` 固定空间后，依赖组件局部 `useState` 保存草稿的跨页跳转入口（如 `DiaryRepositoryForm`、项目同步或云服务引导）若不提取按 `workspaceKey` 索引的草稿缓存，返回时会丢失未提交输入。必须在阶段 1 同步补齐草稿保留并通过 `diary-github-create-smoke` 验证。
- **`fs.watch` 平台事件抖动与回声循环**：macOS FSEvents 可能对一次原子 `rename` 触发多次事件，或延迟送达主进程自身写入的通知。必须通过“按文件防抖 + `lastSelfWriteDigest` 内容哈希比对 + 主进程串行 mutation 队列”消除死循环与并发竞态。
- **用户将 `~/CCLink Studio/设置` 推入公开 Git 仓库的误操作风险**：尽管主进程已禁止写出凭证并在加载时拦截疑似密钥，用户仍可能在编辑器中手工粘贴敏感文本并执行 Git 提交。阶段 3 必须将 `cclink-studio-path-policy.ts` 的共享密钥扫描扩展到设置空间的所有声明文件。

## 迁移计划

按 [Studio 设置固定空间开发计划](../design/settings-workspace-2026-12-26/plan.md) 分三阶段受控推进：

1. **阶段 1（最小纵向闭环）**：接入 `'settings'` 固定能力空间（`~/CCLink Studio/设置`）、专属设置 Agent 与 `settingsReturnTarget` 返回链路、跨设置跳转表单草稿保留、核心设置（`general.json`、`keybindings.json`、含主题 `themeSource` 与 `browserAutomationMode` 启动镜像）无损迁移及双向热同步 + 五项安全守卫。
2. **阶段 2（领域声明迁入与密钥解耦）**：依次将模型与服务商连接声明（`models-and-providers.json`）、联网搜索策略（`web-search.json`）、外部 MCP 服务器声明（`mcp-servers.json`）、Bot 全局默认（`bot-defaults.json`）、SSH 主机与 CodexHost 非敏感声明（`remote-and-hosts.json`）、数据源与云服务绑定（`data-and-cloud.json`）及本地角色（`roles/`）纳入 `~/CCLink Studio/设置` 双向同步，所有密钥与运行账本留守 `userData`。
3. **阶段 3（字段级诊断体验与 Git 守护）**：完善设置页内联字段级热同步诊断横幅与一键定位、丰富 `~/CCLink Studio/设置/AGENTS.md` 字段契约自描述，并在 `GitWorkspaceService` / `GitBackupService` 提交与推送门禁中对设置目录启用全文件密钥特征扫描阻断。

## 回收或复审条件

- 若某个领域配置存在高频后台自动写入（每分钟多次状态刷新）导致 `fs.watch` 噪音或 Git 工作树持续脏污，必须将该高频运行态字段剥离回 `userData` 运行账本，确保 `~/CCLink Studio/设置` 内仅保留低频、用户/Agent 意图驱动的声明字段。
- 若未来引入多机设置同步，只允许同步 `~/CCLink Studio/设置` 下的非敏感声明文件，且目标机器上的受控本机路径与高权限开关必须默认处于待本人确认状态（对齐定时任务跨机共享原则）。

## 验证

- **自动化门禁**：
  - `fixed-spaces.test.ts`：验证 `'settings'` 空间独立身份、按需首次绑定、防目录冲突/符号链接、不污染普通项目列表与历史记录；
  - `SettingsService` 与 `SettingsWorkspaceSyncService` 单测：覆盖 `userData/settings.json` 无损迁移、UI 写入落盘与 `lastSelfWriteDigest` 防回声、外部原子改文件热加载、畸形 JSON / 非法枚举不覆盖原文件且保旧运行态、疑似明文密钥拦截、下载目录与权限档位静默扩权拦截、`browserAutomationMode` 同步镜像至 `userData/settings.json`；
  - 统一授权回归：验证设置 Agent 在完全访问、自动、严格三档及切档下一轮下的文件读写与工具调用行为一致；
  - Smoke 回归：`diary-github-create-smoke.mjs`（验证「去 GitHub 设置 → 返回工作台」保留仓库名草稿）、`settings-width-smoke.mjs`、`settings-resume-smoke.mjs`、`workspace-layout-smoke.mjs`。
- **真人端到端验收**：在真实运行的 Studio 中完成从本地/远程项目进出设置空间、专属设置 Agent 双向热改配置、非法值与疑似密钥防呆诊断提示、以及跨页表单草稿保留全流程核验。
