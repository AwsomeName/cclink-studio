# 主机管理工作台分期开发计划（一期详细实施 + 二/三期规划）

> 状态：一期已确认进入开发（2026-12-25）
> 整体方案：[README.md](./README.md) · 交互原型：[index.html](./index.html)

---

## 一期（P1）交付目标与真人验收标准

### 用户端到端可验收能力（完成判定红线）
只有当用户在真实运行的 Studio 应用中完成以下 7 项操作全部通过，才可宣称一期产品能力完成：
1. **固定入口一致**：顶栏第一层最左侧可见第 4 个固定入口「主机」（与我的空间、我的公司、项目管理并列），未选中只显示图标，选中展开「主机」文字与蓝色底线；切去其他空间/项目再切回，上次选中的主机与现场完整恢复。
2. **统一主机列表**：左侧主机侧边栏能看到本机、已有 CodexHost / CCLink 主机及新增的 SSH 主机；搜索与筛选（全部 / SSH / 远程协作 / 在线）生效。
3. **SSH 主机登记与编辑**：能手工添加 SSH 主机（名称、地址、端口、用户名、密钥或密码、备注）；输入私有 IP / `.local` 自动识别为「局域网」并默认开启「交给 AI」（提示可关闭）；支持测试连接、编辑与删除。
4. **`~/.ssh/config` 只读导入**：点击导入可解析本机 `~/.ssh/config` 中的 `Host` 条目、过滤已导入项、勾选后入库；原 `~/.ssh/config` 文件未被修改，Studio 不读取私钥内容。
5. **一键 SSH 终端 + 按主机过滤 + 跨主机保活**：
   - 在主机 A 点击「打开 SSH 终端」，在第二层新开终端 Tab 并成功连接（密码主机在 `sshpass` 可用时以 `SSHPASS` 环境变量 + `sshpass -e` 登录，无 `sshpass` 时退化为普通 `ssh` 并提示安装）。
   - 切到主机 B 时，第二层只显示主机 B 的「概览 + 主机 B 自己的终端 Tab」；主机 A 的列表条目仍显示活跃终端数徽标。
   - 再切回主机 A（或切去第一层任意项目后再切回「主机」），主机 A 的 SSH 终端仍然存活且保留历史输出。
6. **既有通道聚合与跳转**：对于已绑定 CodexHost / CCLink 的主机，概览页能只读看到通道状态和该主机上的远程项目，点项目可直接切到/打开第一层对应项目标签，不产生重复状态。
7. **AI 协作与生产保护**：
   - 未开启「交给 AI」的主机不注入 Agent 清单；手动开启时弹出 3 点风险确认框；明文密码绝不出现在清单预览、命令行或对话内容中。
   - 标注「生产」的主机，AI 发起 `ssh` / `scp` / `rsync`（含 `sshpass` 包装）远程命令时强制触发人工逐次确认（ADR 0037）。

---

## 一期（P1）工程实施拆解

> 架构约束：严禁引入第二状态所有者、严禁违反 `NO_SYSTEM_KEYCHAIN`、严禁在模块内维护私有 AI 权限白名单、严禁破坏现有本地/远程工作区启动与恢复。

### Step 1：Shared 契约与固定入口扩展
- `src/shared/fixed-spaces.ts`（或固定入口统一类型定义）：
  - 核对「我的空间 / 我的公司 / 项目管理」的激活与持久化调用链，明确「主机」作为第 4 个固定入口的接入方式（复用现有固定入口激活与切换机制，避免在 `ProjectStrip` 单独写一套孤立页面状态；同时「主机」无需强制绑定本地 Git/文档目录，作为虚拟固定工作台或受控固定入口接入，确保不污染普通项目列表与历史记录）。
- 新增 `src/shared/ipc/hosts.ts` 与 Zod schema `src/shared/ipc/hosts-schema.ts`：
  - 定义 `SshHostRecord`、`SshConfigCandidate`、`HostChannelSummary`（只读聚合 CodexHost / CCLink / 局域网共享投影）、`HostConnectivityResult`、`HostAiExposurePolicy`、`SshpassStatus` 等类型与校验器。
  - 明确密码字段仅在写入 IPC 请求中短暂传递，读取/列表返回结构永远不包含密码明文（仅返回 `hasPassword: boolean` 与环境变量名）。

### Step 2：Main 进程 `HostService`（SSH 事实源 + 聚合投影）
- 新增 `src/main/hosts/` 目录：
  - `ssh-config-parser.ts`：只读解析 `~/.ssh/config`（支持 `Host`、`HostName`、`User`、`Port`、`IdentityFile`、`ProxyJump` 等常见指令，跳过通配符 `Host *`，容错处理文件不存在或语法异常，不修改原文件）。
  - `host-service.ts`：
    - 原子读写 `userData/hosts/hosts.json`（仅存非敏感字段、来源、归并关联 ID、环境标注 `lan`/`prod`、`allowAi`、用途备注）。
    - 私有网段 / `.local` 字面值识别工具（不做 DNS 解析，遵循 ADR 0036）。
    - 密码委托给既有 `CredentialService`（作用域如 `ssh-host:<hostId>`，确认 `CredentialService` 的 scope/schema 支持并补充单测），删除主机时同步清理对应密码记录。
    - `sshpass` 可用性检测（检查 `PATH` 中的 `sshpass`，仅返回状态与安装提示，不自动下载）。
    - 连通性测试（TCP 端口探测或 `ssh -o BatchMode=yes -o ConnectTimeout=5` 探测，带超时与清晰错误信息，不阻塞主进程）。
    - 构建 SSH 启动参数与环境变量（密码主机走 `SSHPASS` env + `sshpass -e`，`lan` 附 `-o StrictHostKeyChecking=accept-new`）。
    - 只读聚合方法：读取既有 CodexHost / CCLink / 局域网共享服务的状态投影（通过注入只读 getter，避免循环依赖和状态复制）。
  - `hosts-ipc.ts`：注册受 `trustedRendererGuard` 保护的 IPC 通道（列表、添加、更新、删除、测试连接、扫描 `~/.ssh/config`、导入、设置 `allowAi`/`prod`、获取 `sshpass` 状态、获取当前主机关联的环境变量/启动命令描述符）。
- 在 `src/main/runtime/app-runtime.ts` 与 `src/main/runtime/core-services.ts` 中接入 `HostService` 生命周期（初始化与优雅关闭），并在异常时优雅降级不阻断本地工作台启动。

### Step 3：终端复用、AI 清单注入与生产确认（ADR 0036 / 0037）
- **复用现有 Terminal / PTY**：
  - 通过现有本地 Terminal 创建路径启动主机 SSH 会话，支持注入该主机所需的隔离环境变量（如 `SSHPASS` / `CCLINK_HOST_<NAME>_PASSWORD`，不写入命令历史或日志）。
  - 为主机终端 Tab 绑定 `hostId` 元数据，使其生命周期独立于当前选中的主机视图和项目切换（后台保活，用户手动关闭或应用退出时回收）。
- **AI 会话上下文与权限统一**：
  - 在 Agent 启动环境组装处接入已开启 `allowAi` 的主机只读清单（名称、用途、命令用法、环境变量名；不含密码值）以及对应环境变量注入。
  - 按 ADR 0037 在远程命令提权/确认检查链中识别 `sshpass` 透明包装及 `ssh` / `scp` / `rsync`，匹配标为「生产」的主机地址或别名时强制逐次人工确认。
  - 补充统一授权回归测试：覆盖完全访问、自动/严格档、未开启「交给 AI」拒绝/不可见、生产主机确认触发、禁用与越界场景。

### Step 4：Preload 白名单 API
- 新增 `src/preload/hosts-api.ts` 并在 `src/preload/index.ts`、`src/preload/index.d.ts` 暴露类型化只读/受控写 API，确保不泄露明文凭证与内部敏感字段。

### Step 5：Renderer 前端工作台（严格对齐确认版原型）
- **顶栏固定入口**：在 `src/renderer/src/components/project-strip/ProjectStrip.tsx` 固定入口组中增加第 4 个入口「主机」，复用现有激活高亮、键盘访问、tooltip 与状态恢复逻辑。
- **主机工作台模块** `src/renderer/src/features/hosts/`：
  - `hosts-store.ts`：管理选中主机、搜索/筛选条件、以及按 `hostId` 索引的活跃终端 Tab 集合（切主机时切换可见 Tab 列表，后台保留所有已开终端会话实例）。
  - `HostsSidebar.tsx`：搜索框、筛选芯片（全部 / SSH / 远程协作 / 在线）、`+ 添加 SSH`、`导入 ssh config`、分组列表（远程与 SSH 主机 / 本机）、活跃终端数徽标、底部 `主机设置` 与 `sshpass` 状态。
  - `HostsWorkbench.tsx`：
    - 第二层 `TabBar`：固定「当前主机 · 概览」+ **仅当前选中主机的 SSH 终端 Tab** + `+ 新建 SSH 终端` + 右侧“其他主机 N 个终端后台保活”轻提示。
    - `HostOverview.tsx`：主机头区与主操作、SSH 连接通道卡片、聚合展示既有 CodexHost / CCLink / 局域网共享卡片（直达既有弹窗）、这台主机上的项目列表（点击切换/打开第一层项目）、AI 协作与生产保护卡片（含 3 点风险确认弹窗与清单预览）。
    - 复用现有 Terminal 渲染组件承载 SSH 终端 Tab，确保隐藏非当前主机的终端 Tab 时保持 DOM/xterm 实例或连接存活不丢失输出。
  - `AddEditSshHostDialog.tsx`：手工添加/编辑 SSH 主机表单、私有网段/`.local` 自动识别、保存前测试连接。
  - `ImportSshConfigDialog.tsx`：只读列表勾选导入 `~/.ssh/config`，已导入置灰。
- **右侧 AI 面板联动**：在「主机」视图时，右侧现有 AgentPanel 正常可用并可引用当前焦点主机上下文（未授权时清晰提示）。
- **状态栏联动**：`StatusBar` 在「主机」视图显示当前选中主机状态与活跃 SSH 终端总数。

### Step 6：验证与本地提交
- 单元测试覆盖：
  - `ssh-config-parser`（正常、多别名、通配符跳过、畸形/缺失文件）
  - `HostService`（增删改查、原子存储、局域网字面值识别、`CredentialService` 密码写入与删除清理、`sshpass` 缺失降级）
  - `hosts-ipc`（schema 校验、trusted renderer 拦截、返回不泄露密码）
  - 终端过滤与保活 store 测试（切主机过滤第二层、跨主机保活、关闭终端清理）
  - AI 授权与 ADR 0037 生产主机确认回归测试（含 `sshpass -e` 包装剥离）
- 工程验证命令：`pnpm typecheck`、`pnpm lint`、相关 `pnpm test`、必要时 `pnpm build`。
- 严格遵守本地交付流程：只提交一期改动文件，使用 `pnpm deliver -- -m "..." -- <files>` 提交到本地 `main`，不执行 `fetch/pull/push`，不触碰工作区中其他无关改动。

---

## 二期（P2）规划：集成现有远程桌面能力

- **目标**：将 Studio 已有远程桌面能力（`src/main/remote-desktop/`、`src/renderer/src/features/remote-desktop/`）自然纳入「主机」工作台，形成主机级统一体验。
- **核心改动**：
  1. 在「主机」聚合模型中接入 `remote-desktop` 设备记录（只读投影，设备存储继续归 `src/main/remote-desktop/device-store.ts` 拥有）。
  2. 支持将远程桌面设备与已有 SSH / CodexHost 主机归并到同一主机条目，或作为独立远程桌面主机显示。
  3. 在主机概览页增加「远程桌面通道」卡片（显示分辨率/显示器/连接状态与快捷入口），一键在当前主机第二层打开 `RemoteDesktopTab`（同样遵循“按当前主机过滤显示 + 跨主机后台保活”规则，复用现有 `desktop-keep-alive` 与 `desktop-session-store`）。
  4. 保留既有设置页入口兼容，确保老路径不回归。

---

## 三期（P3）规划：SFTP 远程文件浏览与传输

- **目标**：为 SSH 主机补齐可视化文件管理能力，无需跳出 Studio 即可查看与收发服务器文件。
- **核心方向（实施前单独立原型确认）**：
  1. 基于 SSH 通道提供按需 SFTP 会话（连接复用、断线重连、清晰超时与权限报错）。
  2. 在主机第二层新增「文件（SFTP）」Tab 或目录视图：支持路径跳转、目录树/列表浏览、常见文本与日志只读预览、本地与远端拖拽上传/下载及进度取消。
  3. 明确安全边界：大文件流式传输、符号链接与权限提示、标注「生产」主机的删除/覆盖二次确认。
  4. 明确与 CodexHost / CCLink `RemoteProvider` 的定位区分：SFTP 定位为运维文件浏览与传输，不冒充完整远程开发工作空间。
