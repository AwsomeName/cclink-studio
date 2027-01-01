# ADR 0111：原生云存储域与 Google Drive Desktop OAuth

- 状态：accepted（2027-01-01 用户确认原型、开发计划修订与本 ADR 例外）
- 日期：2027-01-01
- 负责人：Studio 主进程 / 云存储域

## 问题

用户需要在不安装 Google Drive 客户端或 rclone 的前提下，把 Studio 项目中的大素材上传到个人 Google One 20 TB 空间，并在另一台 Mac 按需取回、交给 Colab 读写。这触及三条长期边界：

1. 宪法第 2 条要求「会校验浏览器完整性的第三方登录」使用应用内独立认证子进程。Google 对原生应用只推荐系统浏览器 + loopback 回调，且禁止嵌入式 WebView 登录。
2. 现有 `cloud-services`（Cloudflare 部署）与 `colab-compute`（CLI 算力）都不是存储域，不能承担持久传输任务。
3. 断点续传的 session URI 本身具备写入能力，属于需要保管的秘密；传输任务需要跨窗口、跨项目切换和应用重启继续。

## 决策

1. **窄例外：Desktop OAuth 用系统外部浏览器。** 仅 Google Drive 连接使用 `shell.openExternal` 打开系统默认浏览器完成授权，Studio 只在 `127.0.0.1` 随机端口接收一次性回调，使用 PKCE S256 与一次性高熵 state。Studio 不接管、不读取浏览器网页会话。禁止以 WebView、认证子窗口或 CDP 代替。客户端为用户自带（BYO）Desktop OAuth Client。
2. **独立 `cloud-storage` 域。** 新增 `src/main/cloud-storage/`，由 `CloudStorageService` 唯一拥有连接描述、工作空间绑定、传输队列与核验回执；以 `CloudStorageProvider` 接口隔离供应商，本期只实现 Google Drive，NAS / S3 / WebDAV 只保留接口扩展点。不复用、不放宽 `cloud-services` 的请求域名与 `cloud_manage` 授权。
3. **凭证唯一所有者不变。** Client ID/Secret、refreshToken 与每个活动上传的 session URI 全部存入既有 `CredentialService`（`{userData}/credentials/credentials.json`，ADR 0003），使用 `extension:google-drive:` 前缀并由 `credentials-ipc` 整体保护。accessToken、授权码、PKCE verifier、state 只在主进程内存。严格遵守 `NO_SYSTEM_KEYCHAIN`，零钥匙串依赖，不新增凭证文件。凭证库达到容量上限时 Drive 暂停，不挤掉其他服务凭证。
4. **持久传输任务的恢复边界。** 任务、断点、校验回执存 `{userData}/cloud-storage/storage.sqlite`（`node:sqlite`，不存密钥），由运行时注册表托管，切换项目、关闭面板或对话结束不撤销已入队任务。重启只恢复已接收的具体业务工作，不持久化、不重放 Broker 授权；新调用（含手动续传）走当轮授权，不能借任务 ID 扩大对象或开启腾空间。断点只认服务端确认的上传偏移或本机已刷盘的下载前缀；`trash_pending` 崩溃后只读回核对，不按路径重放移动。存储损坏或版本超前时停写并保留原库，禁止清库重传。
5. **统一授权。** Agent 工具以 `drive_*` 注册为普通 `ToolModule`，权限结论唯一来自 `AgentToolAuthorizationBroker`。`drive_upload` 的 `moveToTrash` 是普通参数，带它时风险报 `destructive`。完全访问下本机 Codex、Studio 内置 Claude、本机 Claude、OpenCode、本机 agy、项目 Bot 六入口直接执行，零模块审批、无模块目录围栏、不进 `directTools`；自动与严格档走宿主既有策略（ADR 0062、0080）。模块业务前提只有「完整 MD5 一致 + 源文件未改 + 未取消」，不做意图校验。

## 不变量

- 云存储离线、未配置、凭证缺失或初始化失败时，本地工作台、Terminal、本地 Agent 完全不受影响，模块只报 `ready/degraded/unavailable/failed`。
- 本机原件只经 `FileService.trashPath`（`shell.trashItem`）移入系统废纸篓，绝不 unlink、递归删除或清空废纸篓；云端只做 `trashed=true`，禁用永久删除 API。
- 任何 IPC 与事件登记进契约清单，不使用 legacy 豁免；诊断与日志不含令牌、session URI、Authorization 或完整路径。
- 不建挂载盘、占位文件、全盘本地索引或双向同步。

## 备选方案

- 应用内认证子进程登录 Google：违反 Google 原生应用政策，且易被判为嵌入式浏览器而拒绝。
- 安装 Google Drive 客户端或 rclone：增加外部依赖与第二状态所有者，小硬盘机器的流式镜像不可控。
- 另建 Drive 专用凭证文件或使用系统钥匙串：违反 ADR 0003 与 `NO_SYSTEM_KEYCHAIN`。

## 风险与影响

- External + Testing 状态的 OAuth 客户端 refreshToken 通常 7 天失效，界面须如实提示重连，不承诺永久有效。
- `drive` 全盘范围为受限范围，由用户自建客户端自担审核；Studio 不代发布。
- loopback 端口仅在授权进行中存在，完成、失败、超时、取消、断开与退出均关闭。

## 迁移计划

新增能力，无旧数据迁移。旧侧栏 `cloud-services → backend-hosting` 迁移保持不变，新能力使用 `cloud-storage` ID。

## 回收或复审条件

- Google 改变原生应用 OAuth 推荐方式，或 Studio 引入统一的系统浏览器 OAuth 设施时复审第 1 条。
- 新增第二个存储 Provider 时复审 Provider 接口与凭证前缀约定。

## 验证

`pnpm typecheck`、`pnpm verify:credential-boundary`、`pnpm verify:context-actions`、`src/main/ipc/ipc-contract.test.ts`、云存储域单测、六入口统一授权矩阵与定向 Electron smoke。真实账号、双 Mac 与 Colab 签收按[开发计划](../design/google-drive-2027-01-01/development-plan.md)第 6.2 节逐项记录。
