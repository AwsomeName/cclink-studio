# Studio 设置固定空间与声明式配置分阶段开发计划

> 状态：架构方案已确认，准备进入阶段 1 开发（2026-12-26）
> 架构依据：[ADR 0094](../../decisions/0094-settings-fixed-workspace.md) · [架构宪法](../../architecture.md#架构宪法)
> 界面约束：纯架构调整，不新增或改动 UI 原型，完全沿用现有顶栏「Studio 设置」入口、`Cmd+,` 与 `#studio-settings-page` 左-中-右三栏布局。

---

## 一、用户可执行的端到端验收动作（完成判定红线）

每一阶段必须在真实运行的 Studio 应用中由真人完成对应端到端操作并核验通过，自动化测试或 smoke 通过只计入工程门禁，不替代以下产品验收。

### 阶段 1 真人验收（固定空间 + 专属设置 Agent + 核心通用设置 + 双向热同步）

1. **进出设置空间与返回现场**：
   - 在任意本地项目 A 打开一篇 Markdown 文档和一个终端 Tab，并在项目 A 右栏发起一段对话；点击顶栏右侧「Studio 设置」（或按 `Cmd+,`），进入三栏设置界面。
   - 核对 `~/CCLink Studio/设置` 已创建且包含 `.cclink-studio/project.json`、`AGENTS.md`、`general.json`、`keybindings.json`；顶栏 `ProjectStrip` 普通项目列表与「历史项目」下拉框中不出现「设置」。
   - 点击设置中栏左上角「返回工作台」（或再次点击顶栏「Studio 设置」），切回项目 A，此前的 Markdown 文档、终端输出与项目 A 的右栏对话现场完整保留。
2. **跨设置跳转保留来源表单草稿**：
   - 进入「我的空间 → 同步 → 新建私有仓库」，在「GitHub 仓库名」填入草稿（如 `my-draft-repo`）但暂不提交；点击「去 GitHub 设置」跳入设置空间连接页，再点击「返回工作台」回到「我的空间」同步页，核对输入框内 `my-draft-repo` 原样保留。
3. **专属设置 Agent 独立会话与远程项目可用性**：
   - 从一个 CodexHost 或 CCLink 远程项目打开「Studio 设置」，右侧 Agent 面板直接绑定在 `~/CCLink Studio/设置` 的本地专属设置会话（不再显示“当前对话所属：某某远程/业务项目”的借用横幅），切到「联网搜索」分区也能直接在右栏向设置 Agent 提问并获得配置建议；切回远程项目后，设置会话与远程项目会话互不串线。
4. **UI → 文件正向同步（零明文密钥）**：
   - 在设置界面修改主题（深色/浅色）、应用缩放、编辑器字号（如改为 `16`）与一条自定义快捷键；打开 `~/CCLink Studio/设置/general.json` 与 `keybindings.json`，核对字段值已立即更新，且文件内无 `apiKey`、`codexApiKey`、`meshyApiKey` 等任何密钥字段。
5. **设置 Agent / 外部编辑器 → 主进程与 UI 反向热同步**：
   - 在右栏让设置 Agent（或用外部编辑器）将 `~/CCLink Studio/设置/general.json` 中的 `editor.editorFontSize` 改为 `18`、`appearance.themeSource` 改为 `"light"` 并保存；无需重启 Studio 或刷新窗口，左侧设置表单控件与工作台主题在 1 秒内实时更新生效。
6. **非法内容、明文密钥与静默扩权防呆拦截**：
   - 在 `general.json` 中故意写入非法枚举（如 `"permissionMode": "invalid"`）、粘贴一串 `sk-ant-api03-xxxx` 伪造密钥，或直接把 `customDownloadDirectory` 改成未经系统选择器授权的新目录、把 `permissionMode` 从 `"strict"` 改成 `"full"`；核对主进程保留原运行态不崩溃、磁盘上的 `general.json` 未被强行覆盖丢失，且设置页与诊断区清晰提示被拦截的文件、字段路径与修复方法。

### 阶段 2 真人验收（领域声明迁入与模型/服务密钥解耦同步）

1. **全领域声明文件就位且凭证留守 `userData`**：
   - 在设置页配置服务商密钥与模型关联、联网搜索策略、外部 MCP 服务器、Bot 全局默认算力位顺序、SSH 主机 / CodexHost 备注、只读数据源连接、Cloudflare 绑定与自定义角色；核对 `~/CCLink Studio/设置/` 下对应生成 `models-and-providers.json`、`web-search.json`、`mcp-servers.json`、`bot-defaults.json`、`remote-and-hosts.json`、`data-and-cloud.json` 与 `roles/`，所有文件只含非敏感声明与 `credentialId` 引用，密钥明文仅存在于 `userData` 凭证库中。
2. **领域策略 Agent 双向协同**：
   - 让设置 Agent 修改 `web-search.json` 的搜索优先级顺序、`bot-defaults.json` 的算力位顺序或 `roles/<roleId>.soul.md` 的角色提示词；核对设置界面对应列表即时刷新，新建会话与联网搜索立即采用新策略。
3. **高敏跨领域扩权拦截**：
   - 尝试通过直接编辑 `remote-and-hosts.json` 将某台主机 `allowAi` 从 `false` 改为 `true` 或 `production` 从 `true` 改为 `false`，或编辑 `bot-defaults.json` 新增未经系统选择器登记的 `roots` 路径；核对主进程拦截扩权并提示必须在设置界面由本人确认。

### 阶段 3 真人验收（字段级诊断体验与 Git 防泄密守护）

1. **设置页内联诊断定位**：
   - 当任意声明文件存在语法错误、字段类型不匹配或安全拦截时，设置页顶部显示可展开的同步异常条，点击具体条目可直接跳转到对应设置分区或打开问题文件定位行/字段；修复保存后异常条自动消失。
2. **设置目录 Git 提交与推送防泄密门禁**：
   - 在 `~/CCLink Studio/设置` 初始化本地 Git 仓库，人为在某个 JSON 或 Markdown 文件中写入疑似 Token/API Key 并尝试通过 Studio 左下角 Git 提交或推送；核对 Studio Git 门禁立即阻断提交/推送并列出命中文件名，移除敏感内容后可正常提交声明式配置历史。

---

## 二、架构边界与八项前置约束核对

| 维度           | 架构约束与设计落点                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **能力边界**   | `~/CCLink Studio/设置` 是第 5 个固定本地工作空间（`FixedSpaceRole = 'settings'`），承载所有低频、声明式、可由人与设置 Agent 协同维护的全局配置；**不改动现有设置 UI 布局与交互原型**，**不开放 `userData` 访问**，**不替代项目级设置**（`.cclink-studio/workspace-settings.json` 仍归各项目自身拥有）。                                                                                                                                                                                                                                                                                                                                      |
| **失败降级**   | 1) `~/CCLink Studio/设置` 尚未首次绑定或目录被外部移走时，`SettingsService` 与各领域服务继续基于 `userData` 快照运行，本地工作台零阻断；2) 单个声明文件 JSON 损坏或字段越界时，仅拒绝该次外部增量、保持内存最后合法状态，不覆盖用户文件、不影响其他设置文件；3) `AgentBridge` 有活跃任务期间修改运行时配置，保持当前轮次不中断并标记 `RUNTIME_SWITCH_PENDING`。                                                                                                                                                                                                                                                                              |
| **状态所有者** | 主进程各领域服务是唯一状态所有者：`SettingsService`（通用/外观/快捷键/浏览器/网络/CAD/Agent 基础偏好）、`PersonalizationService`（名称与图标渲染应用）、`ModelConnections`（服务商账户与用途绑定）、`WebSearchService`（联网搜索策略）、`McpClientManager`（外部 MCP 声明）、`OwnerPreferences`（Bot 全局默认）、`HostService` + `CodexHostConnectionStore`（主机与远端连接）、`DataSourceConfigStore`（只读数据源）、`CloudService`（云服务绑定）、`AgentRoleRegistry`（本地角色）、`CredentialService`（唯一通用本地明文凭证 owner）。新增的 `SettingsWorkspaceSyncService` 仅作为主进程文件监听与原子落盘协调器，不持有独立业务状态副本。 |
| **生命周期**   | 在 `bootstrapStateServices` / `bootstrapMainProcessServices` 中随 `WorkspaceStateService` 对称注册，在 `shutdownStateServices` 中优先停止 `fs.watch`、清空防抖定时器并等待在途原子写队列刷盘。`resolveFixedSpace('settings')` 首次绑定目录后立即执行首次声明物化并挂载 watcher；已绑定安装下次启动核验 `projectId` 后自动挂载并对账离线改动。                                                                                                                                                                                                                                                                                                |
| **权限面**     | 1) `app.getPath('userData')` 保持在 `FileService` `machineBrowse.protectedRoots`；2) 设置 Agent 完全走主进程统一权限逻辑（完全访问 / 自动 / 严格，ADR 0062/0078），模块内不设第二套权限表；3) 热同步层强制 `O_RDONLY \| O_NOFOLLOW`、符号链接拒绝、256 KiB 体积上限、明文密钥特征拦截（`SECRET_DETECTED_IN_DECLARATIVE_FILE`）与路径/权限防静默扩权（`PRIVILEGE_ESCALATION_BLOCKED`）。                                                                                                                                                                                                                                                      |
| **人工确认点** | 1) 新增或变更本机受控目录（下载自定义目录、Bot 参考目录、局域网共享目录、外部 MCP `enabledRoots`）必须由本人在 UI 触发系统目录选择器或确认弹窗；2) 权限档位上调、全机访问开启、工具模块解禁、主机 `allowAi` 开启与 `production` 取消必须在 UI 由本人点击；3) 第三方 API Key / Token / 密码必须经设置 UI 的凭证接口写入 `CredentialService`；4) 设置表单有未保存草稿时离开设置继续触发 `leaveBlocked` 确认框。                                                                                                                                                                                                                                |
| **诊断方式**   | 主进程维护脱敏的 `SettingsSyncDiagnosticsSnapshot`（包含 `workspacePath`、`bound`、`watching`、每个声明文件的 `status: 'synced' \| 'degraded' \| 'invalid' \| 'blocked'`、最近一次 `revision`、`issues: Array<{ file, fieldPath, code, message, detectedAt }>`）；在「运行状态与诊断」及设置页顶部横幅可查，绝不打印秘密原文或完整文件内容。                                                                                                                                                                                                                                                                                                 |
| **验证方式**   | Vitest 单元测试（固定空间身份、迁移、防回声、畸形 JSON、密钥拦截、扩权拦截、统一授权回归）+ 真实 Electron smoke（`diary-github-create-smoke`、`settings-width-smoke`、`settings-resume-smoke`、`workspace-layout-smoke` 及新增设置热同步验证）+ 分阶段真人端到端验收。                                                                                                                                                                                                                                                                                                                                                                       |

---

## 三、`~/CCLink Studio/设置/` 目录契约与 `userData` 物理边界

### 3.1 `~/CCLink Studio/设置/` 目录结构与文件归属

```text
~/CCLink Studio/设置/
├── .cclink-studio/
│   ├── project.json               # 固定空间唯一 projectId（WorkspaceStateService 拥有）
│   ├── workspace-settings.json    # 空间显示名「设置」与 general 类型元数据
│   └── state/                     # 设置空间自己的三栏布局与专属设置 Agent 会话分片（ADR 0057）
├── AGENTS.md                      # 给设置 Agent 的配置目录契约、合法枚举、禁令与排障指南
├── general.json                   # [阶段 1] 通用、外观主题、编辑器、浏览器、网络、CAD、Agent 基础偏好
├── keybindings.json               # [阶段 1] macOS 快捷键布局与自定义快捷键覆盖表
├── models-and-providers.json      # [阶段 2] 服务商连接元数据、模型列表与 Claude/OpenCode/Search 绑定引用
├── web-search.json                # [阶段 2] 联网搜索总开关、额度上限、策略顺序与后端访问开关
├── mcp-servers.json               # [阶段 2] 外部 MCP 服务器非敏感连接声明与 credentialRef
├── bot-defaults.json              # [阶段 2] Bot 全局默认算力位排序、信息源开关与已授权参考目录投影
├── remote-and-hosts.json          # [阶段 2] SSH 主机声明、CodexHost 非敏感主机清单与 AI/生产策略
├── data-and-cloud.json            # [阶段 2] 只读数据源连接声明与 Cloudflare 账号/项目绑定声明
└── roles/                         # [阶段 2] 用户本地创建或导入的 Agent 角色定义
    ├── <roleId>.json              # 角色元数据、版本号与技能引用
    └── <roleId>.soul.md           # 角色人格与工作原则 Markdown
```

### 3.2 各声明文件精确字段与迁移契约

| 文件名                                     | 交付阶段                    | 主进程唯一 Owner                                              | 精确归属字段（全部非敏感）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 关联凭证引用（值留 `userData`）                                                                                                                | 旧路径无损迁移策略                                                                                                                                                              |
| ------------------------------------------ | --------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `general.json`                             | 阶段 1                      | `SettingsService`（联动 `PersonalizationService` 与原生主题） | `schemaVersion: 1`；<br>• `appearance`: `themeSource`（`'dark' \| 'light' \| 'system'`，与 `localStorage` 首屏缓存同步）、`appZoomLevel`、`clockTimeZone`、`workbenchName`（受控只读/防静默篡改）、`workbenchIconFile`（受控引用）；<br>• `editor`: `editorFontFamily`、`editorFontSize`、`editorTabSize`、`editorWordWrap`、`markdownAutoSave`、`editorLineNumbers`、`showHiddenFiles`；<br>• `notifications`: `notifySchedule`、`notifyCondition`、`notifyApproval`、`notifySuccess`、`notifyFailure`、`notifyMessage`、`notifyPreview`；<br>• `voiceInput`: `voiceInputDeviceId`、`voiceInputSilenceTimeoutSec`；<br>• `workspace`: `startupWorkspaceTarget`、`updateTrack`；<br>• `browser`: `browserAutomationMode`（**同时同步镜像回 `userData/settings.json`**）、`defaultZoomMode`、`browserAddressBarAutoHide`、`browserSearchEngine`、`defaultDeviceMode`、`downloadLocationMode`、`customDownloadDirectory`（受控路径，禁止文件编辑静默新增/改路径）；<br>• `network`: `networkProxyMode`、`networkProxyUrl`、`networkProxyBypass`；<br>• `cad`: `cadBackend`、`freecadPath`、`cadCacheEnabled`、`cadCacheLimitMb`；<br>• `gitBackup`: `gitBackupUsername`；<br>• `agent`: `permissionMode`、`autoProjectAccess`、`personalSpaceFullAccess`、`promptSuggestions`、`disabledAgentToolModules`、`defaultAgentRoleRef`、`claudeRuntimeSource`、`claudeCodePath`、`claudeManagedVersion`（其中上调权限档位、开启全机访问、移除禁用工具模块受防扩权守卫保护）。 | `git:github`（GitHub Token）、`extension:meshy:default`、`extension:jimeng:default`、内置代理订阅凭证均只存 `userData`，不在本文件出现密钥值。 | 首次绑定时从内存已加载的 `userData/settings.json`（及渲染层一次性上报的旧 `cclink-studio-theme`）无损生成；`userData/settings.json` 保留为极早期启动镜像与回滚保底。            |
| `keybindings.json`                         | 阶段 1                      | `SettingsService`                                             | `schemaVersion: 1`、`macShortcutLayout`、`macNewTabTarget`、`macShortcutBackup`、`keybindingOverrides`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 无凭证。                                                                                                                                       | 首次绑定时从 `userData/settings.json` 拆分生成；支持直接增删快捷键覆盖并即时校验 `normalizeKeybindingOverrides`。                                                               |
| `models-and-providers.json`                | 阶段 2                      | `ModelConnections` + `SettingsService` + `OpenCode` 偏好      | `schemaVersion: 1`、`connections`（`id`、`rev`、`provider`、`label`、`models`、`bindings` 含 `claude` / `opencode` / `search` 的 `model`、`effort`、`preferred`、`generation`）、`legacyClaude`（`provider`、`apiBaseUrl`、`modelName`、`apiFormat`）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 每条记录以 `id`（`model-connection:<uuid>`、`agent:default`、`opencode:api-key`）关联 `CredentialService` 中的 `apiKey`。                      | 从 `CredentialService` 现有 `connection` 元数据字段与 `settings.json` 旧连接字段投影物化；改标签、切已验证模型与 `effort` 可双向热同步，新增/替换 API Key 仍走服务商与密钥 UI。 |
| `web-search.json`                          | 阶段 2                      | `WebSearchService`                                            | `schemaVersion: 1`、`enabled`、`keySource`、`monthlyLimit`、`resultCount`、`backends`（`codex`、`claudeCode`、`owner`）、`policy`（`strategy`、`single`、`order`、`concurrency`）、`deepseekEnabled`、`providers`（各 `SearchProviderId` 的 `enabled`、`keyless`、`credentialId`）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `web-search:own` 及 `web-search:<providerId>` 留 `CredentialService`。                                                                         | 从 `userData/web-search/state.json` 拆分声明部分；月度 `usage` 统计账本与 `verifiedAt` 校验凭据留在 `userData/web-search/state.json`，避免每次搜索污染设置目录。                |
| `mcp-servers.json`                         | 阶段 2                      | `McpClientManager`                                            | `schemaVersion: 2`、`servers`（`serverId`、`name`、`transport`、`command`、`args`、`url`、`enabled`、`enabledRoots`〔防静默扩权〕、`credentialRef: { credentialId, revision }`）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 外部 MCP 的敏感 `env` 与 `headers` 继续保存在 `CredentialService`。                                                                            | 从 `userData/mcp-servers.json` 原格式平滑迁入并保留 `userData` 备份副本；无敏感凭据的纯本地/公开 MCP 可由设置 Agent 协助编辑参数与开关。                                        |
| `bot-defaults.json`                        | 阶段 2                      | `OwnerPreferences`                                            | `schemaVersion: 1`、`deskSlot`、`sources`（`github`、`docs`、`thirdParty`）、`reminders`（`topbarCount`）、`runtimes`（`coordinate`、`research` 算力位顺序）、`runtimeFixed`、`webLimit`、`roots`（已登记参考目录的 `id`、`label`、`path`；文件编辑只允许保留既有 `id+path` 或移除条目，新增路径必须走系统选择器）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 无凭证（`dev`/`ino` 物理锚点留 `userData/owner-directories/preferences.json` 对账）。                                                          | 从 `userData/owner-directories/preferences.json` 无损读取生成，保持 ADR 0043 向后兼容落盘格式。                                                                                 |
| `remote-and-hosts.json`                    | 阶段 2                      | `HostService` + `CodexHostConnectionStore`（非敏感投影）      | `schemaVersion: 1`、`sshHosts`（`id`、`name`、`source`、`alias`、`address`、`port`、`user`、`auth`、`lan`、`production`、`allowAi`、`note`、`links`）、`codexHostMachines`（`id`、`name`、`origin`、`originKind`、`remoteNodeId`、`policy: { allowAi, production, note }`）。其中 `allowAi: false → true` 与 `production: true → false` 受防静默扩权守卫保护。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | SSH 密码 `ssh-host:<id>` 留 `CredentialService`；CodexHost 访问 `token` 与 Relay 凭据留 `userData/codexhost/connections*.json`（`0600`）。     | 从 `userData/hosts/hosts.json` 与 `CodexHostConnectionStore.list()` 聚合生成；支持热改主机备注、别名、端口、局域网/常规元数据以及收紧 AI 权限。                                 |
| `data-and-cloud.json`                      | 阶段 2                      | `DataSourceConfigStore` + `CloudService`                      | `schemaVersion: 1`、`dataSources`（`id`、`type: 'elasticsearch'`、`name`、`endpoint`、`readOnly: true`）、`cloudBindings`（`root`、`directory`、`binding`）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `data-source:<id>` 与 `extension:cloudflare:<account>` 留 `CredentialService`。                                                                | 从 `userData/data-source/connections.json` 与 `userData/cloud-services.json` 提取非敏感绑定；云服务 `last` 观测缓存、`history` 部署流水和内存审批 `tickets` 留 `userData`。     |
| `roles/<roleId>.json` + `<roleId>.soul.md` | 阶段 2                      | `AgentRoleRegistry`                                           | 自定义/导入角色的 `roleId`、`version`、`label`、`description`、技能 ID 列表与 `SOUL.md` 正文。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 无凭证。                                                                                                                                       | 从 `userData` 角色存储导出为用户与设置 Agent 可直接编辑的 JSON + Markdown 文件对；内置只读角色不落盘，短期导入预览 token 留内存/`userData`。                                    |
| `AGENTS.md`                                | 阶段 1 初版 / 阶段 3 完整版 | `SettingsWorkspaceSyncService`                                | 说明设置空间各文件职责、合法枚举值、禁止写入明文密钥与受控扩权字段的规则，并保留 `<!-- USER-NOTES-START -->` 自定义备注区不覆盖。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 无凭证。                                                                                                                                       | 首次绑定时生成，结构升级时仅更新受管说明块，保留用户自定义段落。                                                                                                                |

### 3.3 永久留守 `userData`（`protectedRoots`）的数据清单

以下文件绝不迁入、软链或复制到 `~/CCLink Studio/设置/`：

1. **全部机密凭证与会话身份**：
   - `{userData}/credentials.json`（`CredentialService` 管理的全部 API Key、GitHub Token、SSH 密码、数据源密码、外部 MCP 敏感环境变量与请求头、Cloudflare/即梦/Meshy 密钥）；
   - `{userData}/codexhost/connections.json`、`connections-relay-v2.json`、`routes.json`（含 CodexHost Bearer Token）；
   - `{userData}/cclink-remote/` 登录 Session 文件（含 CCLink refresh token）；
   - `{userData}/studio-pairing/devices.json` 与 `identity.json`（含局域网 SRP 校验值与自签 TLS 私钥）；
   - `{userData}/Partitions/` 与 `{userData}/web-resources/`（Electron Browser Profile Cookie、IndexedDB、登录态与未保存草稿清理账本）。
2. **极早期启动快照与内部迁移账本**：
   - `{userData}/settings.json`：保留 `browserAutomationMode`（供 `app.ready` 前 `initializeBrowserAutomationMode` 同步读取）、一次性升级标记（`componentSetupPageSeenVersion`、`tabTwoRowsMigrated`、`tabTwoRowsNoticePending`）、最近项目与下载历史路径（`lastWorkspacePath`、`defaultWorkspacePath`、`recentWorkspacePaths`、`lastDownloadDirectory`）以及上次合法通用设置的回滚保底快照。
3. **高频运行态账本与统计数据**：
   - `{userData}/workspace-state.json`、`workspace-conversations/`、`diary-change-reports.json`、`file-relocation-journal.json`、`linked-directory-grants.json`；
   - `{userData}/agent-runtime/state.json`（活动与近期 Agent Run 账本）、`{userData}/usage-events.jsonl`（模型调用统计）、`{userData}/web-search/state.json`（月度搜索/抓取用量账本与密钥在线验证凭据）；
   - `{userData}/owner/`（Bot 档案索引、运行队列与记忆审计）、`{userData}/web-affairs/`、`{userData}/cloud-services.json`（部署历史）。
4. **按需二进制组件与衍生缓存**：
   - `{userData}/runtime-components/`（`claude-runtime`、`claude-sdk`、`occt-runtime`、`scrcpy`、`mihomo` 等）、`{userData}/android-sdk/`、`{userData}/personalization/`（渲染后的 Dock/替身 PNG 图标资产）。

---

## 四、三阶段工程任务清单、涉及文件与验证适配

### 阶段 1：最小纵向闭环（固定空间 + 专属设置 Agent + 核心通用设置 + 双向热同步）

#### 工程任务与精确涉及文件

1. **固定能力空间契约扩展（`FixedSpaceRole` 新增 `'settings'`）**：
   - 修改 `src/shared/fixed-spaces.ts`：`fixedSpaceRoles` 扩为 `['personal', 'company', 'hub', 'hosts', 'settings'] as const`；
   - 修改 `src/shared/ipc/workspace-state.ts`：`FixedSpaces` 新增 `settings?: FixedSpaceRef`；`src/shared/ipc/workbench-contract.ts` 自动复用 `z.enum(fixedSpaceRoles)`；
   - 修改 `src/main/workspace/workspace-state-service.ts`：
     - `migrateWorkspaceStateFile` 校验 `fixed.settings` 合法性与跨空间独立性；
     - `resolveFixedSpace` 将 `'settings'` 纳入与 `'hub' | 'hosts'` 同类的按需首次创建与校验分支（目录 `~/CCLink Studio/设置`，`requireNew: true`，防符号链接与目录占用）；
     - `connectCompanySpace` 复用 `fixedSpaceRefs(fixed)` 确保公司空间不与 `settings` 空间冲突。
2. **核心设置声明 Schema、双向热同步与五项守卫**：
   - 修改 `src/shared/settings-constants.ts`、`src/shared/ipc/settings.ts`、`src/shared/ipc/settings-schema.ts`、`src/shared/ipc/settings-contract.ts`：
     - `AppSettings` 补充 `themeSource: 'dark' | 'light' | 'system'`（默认 `'dark'`，兼容首次从渲染层 `localStorage` `cclink-studio-theme` 无损吸收）；
     - 定义 `settingsIpcEvents.changed`（`settings:changed`）与同步诊断查询契约（`getSyncDiagnostics` / `syncDiagnosticsChanged`，登记到 IPC 事件库存以通过架构门禁）。
   - 新增 `src/shared/settings-declarative-schema.ts`：
     - 定义 `general.json` 与 `keybindings.json` 的严格 Zod Schema、字段路径映射表及默认生成函数。
   - 新增 `src/main/settings/settings-security-guards.ts`：
     - 实现明文密钥特征扫描器（覆盖敏感键名与高置信 Token/Key 模式，返回脱敏字段路径）；
     - 实现防静默扩权校验器（拦截 `customDownloadDirectory`、`workbenchName`、`workbenchIconFile`、`permissionMode` 上调、`autoProjectAccess` 升 `machine`、`personalSpaceFullAccess` 开启、`disabledAgentToolModules` 删减）。
   - 新增 `src/main/settings/settings-workspace-sync.ts`：
     - 管理 `~/CCLink Studio/设置` 的首次物化（`AGENTS.md`、`general.json`、`keybindings.json`）、`O_RDONLY | O_NOFOLLOW` 安全读取、按文件 150ms 防抖 `fs.watch`、`lastSelfWriteDigest` 自写回声过滤、增量应用与字段级错误账本。
   - 修改 `src/main/settings/settings-service.ts`、`src/main/settings/settings-ipc.ts`、`src/main/runtime/core-services.ts`：
     - 提取统一的主进程设置变更副作用执行器（供 IPC `settings:set` 与文件热同步共用：更新 `PermissionManager`、窗口缩放、原生主题、网络代理、更新轨道、`McpToolHost` 与 `AgentBridge.reconfigure`）；
     - 保持 `browserAutomationMode` 每次变更同步写入 `userData/settings.json`，确保 `src/main/playwright/browser-automation-mode.ts` 在 `app.ready` 前零改动兼容；
     - 在 `resolveFixedSpace('settings')` 首次成功及已绑定安装启动后挂载 `SettingsWorkspaceSyncService`，在 `shutdownStateServices` 对称释放；
     - 更新 `src/preload/` 设置白名单订阅接口（校验 `settings:changed` 事件 payload 并返回 disposer，满足 S3.2 IPC AST 门禁）。
3. **前端设置空间激活、专属设置 Agent、返回与跨空间表单草稿保留**：
   - 修改 `src/renderer/src/features/workspace-open/fixed-spaces-store.ts`：新增 `isSettingsWorkspace` 并处理 `role === 'settings'` 错误文案；
   - 新增 `src/renderer/src/components/settings/settings-workspace-navigation.ts`（对齐 `src/renderer/src/features/project-hub/navigation.ts`）并修改 `src/renderer/src/stores/app-page-store.ts`、`src/renderer/src/bootstrap/commands/settings-commands.ts`：
     - 打开设置时记录非设置空间的 `settingsReturnTarget`，调用 `openFixedSpace('settings')` 切换至 `~/CCLink Studio/设置` 并定位目标设置分区；
     - 关闭设置 / 「返回工作台」时先走 `leaveBlocked` 未保存草稿确认，通过后若 `settingsReturnTarget` 仍在打开列表中则 `openWorkspaceRef(settingsReturnTarget)`，否则 `closeWorkspace()` 回未归档；
     - 在 `ProjectStrip.tsx` 点击任一固定空间或已打开项目时，经 `leaveBlocked` 放行后直接切往目标空间并退出设置视图。
   - 修改 `src/renderer/src/App.tsx`、`src/renderer/src/components/settings/SettingsAgentBanner.tsx`、`src/renderer/src/components/settings/web-search-settings.tsx`：
     - 右栏 `AgentWorkspace` 直接使用当前 `~/CCLink Studio/设置` 空间会话；将 `SettingsAgentBanner` 精简为纯当前查看分区提示（或显示“设置空间专属对话 · 正在查看 …”且不再借用其他项目会话），解除 `web-search-settings.tsx` 对远程来源项目的禁用并收敛到统一右栏设置 Agent。
   - 修改 `src/renderer/src/stores/settings-store.ts` 与 `src/renderer/src/stores/theme-store.ts`：
     - 订阅主进程 `settings:changed` 事件实时刷新设置表单与主题（保留 `localStorage` 仅作首屏防闪烁同步缓存）。
   - 修改 `src/renderer/src/features/workspace-open/DiaryRepositoryForm.tsx`（及同类跨设置跳转表单草稿存储）：
     - 将尚未提交的仓库名、模式与地址草稿保存在按 `workspacePath` 索引的轻量内存草稿 store 中（项目连接成功、主动点取消或关闭项目时清除），确保点「去 GitHub 设置」切换到设置空间再点「返回工作台」切回后草稿 100% 原样恢复。

#### 阶段 1 测试与 Smoke 适配清单

- **单元测试**：
  - `src/main/workspace/fixed-spaces.test.ts`：新增 `settings` 固定空间绑定、防占用、防符号链接与独立 `projectId` 用例；
  - `src/main/settings/settings-service.test.ts` 与新增 `src/main/settings/settings-workspace-sync.test.ts`：覆盖 `userData/settings.json` 迁移、正向写入与 `lastSelfWriteDigest` 防回声、外部改文件热同步、畸形 JSON 不覆盖、密钥特征拦截、路径/权限防扩权拦截、`browserAutomationMode` 极早期快照同步；
  - `src/renderer/src/components/settings/SettingsPage.test.tsx`：更新设置空间对话头部断言与设置离开守卫测试；
  - IPC 架构门禁测试：确保新增 `settings:changed` 等通道在 shared definition、preload disposer 与事件库存中 100% 对齐（通过 `pnpm typecheck`、`pnpm lint` 与 IPC 边界单测）。
- **Smoke 回归与适配核对**：
  - `scripts/diary-github-create-smoke.mjs`：重点核验第 86–92 行填 `'public-diary'` → 点「去 GitHub 设置」→ 点「返回工作台」→ `assert.equal(await name.inputValue(), 'public-diary')` 在真实空间切换下原样通过；
  - `scripts/settings-width-smoke.mjs`：核验 2000px–530px 全窗口宽度下 `#studio-settings-page` 各分区排版、左边缘对齐与 `0 次调用` 不触发真实模型请求；
  - `scripts/settings-resume-smoke.mjs`：核验首次进入、分区记忆、重启恢复、命令面板定向打开、外观未保存草稿拦截与全局搜索联动；
  - `scripts/workspace-layout-smoke.mjs`：核验项目 A/B 布局隔离、进出「Studio 设置」及在设置内折叠/展开左栏后切回原项目不污染项目 A/B 的保存宽度与 Browser 原生视图 bounds。

---

### 阶段 2：领域声明迁入与模型/服务密钥解耦同步

#### 工程任务与精确涉及文件

1. **服务商模型连接与联网搜索声明同步**：
   - 修改 `src/main/credentials/model-connections.ts`、`src/main/web-search/web-search-service.ts`：
     - 将非敏感连接绑定投影读写 `~/CCLink Studio/设置/models-and-providers.json`；支持热改连接显示名、已验证模型切换与推理强度 `effort`，校验 `credentialId` 仍在 `CredentialService` 中存在；
     - 将搜索策略与开关拆分至 `~/CCLink Studio/设置/web-search.json`，月度 `usage` 与验证时间戳继续独立写 `userData/web-search/state.json`。
2. **外部 MCP、Bot 全局默认与本地角色文件化**：
   - 修改 `src/main/mcp/client-manager.ts`：对接 `~/CCLink Studio/设置/mcp-servers.json`，支持非敏感 MCP 参数热同步，对 `enabledRoots` 施加防静默扩权守卫；
   - 修改 `src/main/owner/owner-preferences.ts`：对接 `~/CCLink Studio/设置/bot-defaults.json`，支持算力位顺序、固定开关、信息源与网页上限双向同步，对 `roots` 施加 `id+path+dev+ino` 防扩权校验；
   - 修改 `src/main/agent/agent-role-registry.ts`：将用户自定义/导入角色双向同步为 `~/CCLink Studio/设置/roles/<roleId>.json` 与 `<roleId>.soul.md`，编辑保存即递增或刷新本地角色投影（活跃会话继续按会话锁定的角色版本运行，不中途静默篡改在途会话 prompt）。
3. **SSH 主机、CodexHost 非敏感元数据、数据源与云服务绑定同步**：
   - 修改 `src/main/hosts/host-service.ts`、`src/main/codexhost/codexhost-connection-store.ts`：对接 `~/CCLink Studio/设置/remote-and-hosts.json`（仅暴露与同步备注、别名、地址端口等非敏感字段；`allowAi` 开启与 `production` 取消强制走 UI 确认，令牌与密码严留 `userData`）；
   - 修改 `src/main/data-source/config-store.ts`、`src/main/cloud-services/service.ts`：对接 `~/CCLink Studio/设置/data-and-cloud.json`（强制 `readOnly: true` 不变量与凭证引用分离）。

#### 阶段 2 测试与 Smoke 适配清单

- 各领域服务双向热同步单测（覆盖迁移幂等、凭证缺失 fail-closed、`allowAi`/`production`/`roots`/`enabledRoots` 防静默扩权、并发写入串行化）；
- 统一授权回归测试：覆盖设置 Agent 在完全访问、自动、严格档及切档下一轮下读写上述领域声明文件的权限一致性；
- 关联 smoke 回归：`scripts/web-search-multi-smoke.mjs`、`scripts/bot-slot-order-smoke.mjs`、`scripts/cloud-services-smoke.mjs`、`scripts/provider-key-copy-smoke.mjs`。

---

### 阶段 3：字段级诊断体验、设置目录自描述增强与 Git 守护

#### 工程任务与精确涉及文件

1. **内联字段级热同步诊断体验**：
   - 修改 `src/renderer/src/components/settings/SettingsPage.tsx` 与 `src/renderer/src/components/settings/DiagnosticsSettings.tsx`：
     - 当 `SettingsWorkspaceSyncService` 报告任意声明文件处于 `invalid` 或 `blocked` 时，在设置页中栏顶部展示非模态诊断提示条（列明文件名、字段路径、拦截原因，提供「打开该文件」让编辑器或设置 Agent 立即修正，以及「恢复该文件为当前生效值」显式修复按钮——仅在用户本人点击时才允许用内存运行态覆盖磁盘错误文件）。
2. **`~/CCLink Studio/设置/AGENTS.md` 自描述增强**：
   - 完善受管说明模板，自动列出当前版本各声明文件的顶层字段说明、受控人工确认字段清单与常见排障示例，使 Codex / Claude / agy / OpenCode 在设置空间开箱即具备零幻觉改配置能力。
3. **设置空间 Git 提交与推送防泄密门禁**：
   - 修改 `src/main/git/cclink-studio-path-policy.ts`、`src/main/git/git-workspace-service.ts`、`src/main/git-backup/git-backup-service.ts`：
     - 当目标仓库为 `fixedSpaces.settings`（或包含设置声明文件）时，在 `git commit`、手动备份与 `git push` 预检中对暂存区及待推送历史中的所有 `.json` / `.md` 文件执行 `containsBriefSecretText` + 敏感赋值扫描；一旦发现疑似密钥立即阻断提交/推送并给出明确文件名提示；
     - 默认通过 `.git/info/exclude` 受管规则忽略 `.cclink-studio/state/`（设置空间自己的会话聊天记录不随配置仓库意外上传）。

#### 阶段 3 测试与 Smoke 适配清单

- `src/main/git/cclink-studio-path-policy.test.ts` 与 `src/main/git/git-workspace-service.test.ts`：新增设置空间暂存区及历史提交含疑似密钥时的阻断单测、纯声明式配置正常提交单测，以及 `.cclink-studio/state/` 默认排除单测；
- 设置诊断横幅交互单测（错误展示、外部修正后自动清除、用户显式点击「恢复该文件为当前生效值」后写回合法配置）。
