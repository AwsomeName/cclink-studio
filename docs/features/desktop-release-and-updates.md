# Desktop Release And Updates

## 版本与验收

当前版本线为 v0.3.x，默认由发布脚本递增 patch。发布前检查见[发版手册](../ops/oss-release-runbook.md)。现场写盘曾因对话快照超限而阻止退出，修复与真实升级证据须分开记录。

## 结论

CCLink Studio 开源版采用 Developer ID 直接分发。本仓库从不可变 Git Tag 构建
Apple Silicon 安装包，完成签名和 Apple 公证后，将安装包与更新元数据发布到本仓库
GitHub Releases。

产品闭环固定为：

```text
自动或手动检查
  -> 展示版本和发布说明
  -> 用户确认下载
  -> 后台下载、进度、取消、重试
  -> 缓存恢复、哈希与发布者校验
  -> 官方签名且辅助程序通过校验：用户确认安装 -> 检查并保存现场 -> 替换并重启
  -> 手工打开：用户确认打开 -> 完整安全检查 -> 访达打开 -> 处理工作并确认退出 -> 拖入应用程序后重开
```

不得静默下载、静默退出、强制安装或要求用户关闭 Gatekeeper。

## 当前能力

用户现在可以：

- 从「设置 → 更新」查看安装状态、选择通道并检查更新，也可从状态栏打开更新面板。
- 稳定通道只接收公开正式 Release；测试通道同时接收公开 Pre-release 和正式 Release。
- 看到“已是最新”“发现新版”或结构化失败状态。
- 已发现候选版本后不必重启应用，可以在更新面板重新检查并切换到更高版本；刷新失败时
  保留原候选及下载入口。
- 确认后台下载后立即继续使用工作台；状态栏持续显示进度，可重新打开面板取消并重试。
- 将 DMG 下载到 Studio 私有缓存，并校验空间、长度和 SHA-256。
- 下载完成后重新启动 Studio；主进程重新核验缓存，通过后恢复
  `readyToInstall`。
- 在打包的 macOS arm64 应用中打开通过完整校验的 DMG，按访达指引手工替换。
  具体条件见下文。开发模式不注入校验器或打开文件能力。

正式签名版本支持在校验和现场保护通过后请求安装并重启。旧版 v0.1.105 遇到的大会话保存失败见[事故与修复](desktop-update-workspace-flush-fix.md)，后续按 [ADR 0057](../decisions/0057-conversations-stored-one-file-each.md) 分会话保存。验证连续升级仍需核对起止版本和恢复结果。

## 产品范围

本阶段必须交付：

- Apple Silicon `arm64` 稳定版检查、下载、取消、重试和校验。
- 已校验资产在重启后的恢复与重新核验。
- SHA-256、Developer ID、Team ID、Bundle ID、版本和架构校验。
- 自动安装不可用时打开可信 DMG 的人工兜底。
- 安装前保护未保存 Markdown、运行中的 Agent、Terminal 和长任务。
- 用户确认后的安装、失败回滚、自动重启和工作现场恢复。
- 更新错误分类和可复制的脱敏诊断。
- 两轮连续的真实 arm64 升级验收。

明确不做：

- Intel/x64、Windows、Linux 和 Mac App Store。
- nightly、灰度和私有测试通道。
- 自动下载、静默安装、强制升级和退出时自动安装。
- 差分更新、断点续传、灰度发布和最低版本封锁。
- 独立更新中心、更新历史页面或营销弹窗。
- 第二套检查、下载或安装状态机。
- renderer 接触下载 URL、本地安装路径、Manifest 原文或发布凭证。

固定 Runtime 组件不属于 App 替换资产；已暂停的双版本更新和能力插件边界见
`runtime-components-and-capability-plugins.md`。它们可以复用有界下载、校验和缓存原语，但不能
复制或接管 `UpdateService` 的应用版本、安装和重启状态，也不能通过组件包修改 Electron、
main、preload、IPC 或主 renderer。暂停的扩展不改变本阶段“差分更新不做”和“完整
App 更新只有一个状态所有者”的范围。

[ADR 0089](../decisions/0089-incremental-desktop-updates.md) 已否决增量更新方案。
首次安装、相邻升级和跨版升级均按 ADR 0021 使用完整 DMG，不发布版本差分包或分块更新资产。

## 架构原则

1. 主进程 `UpdateService` 是检查、下载和安装状态的唯一产品所有者。
2. `GitHubReleaseProvider` 只发现 Release；`UpdateCache` 只管理可信缓存；
   MacDmgVerifier 和 MacUpdateInstaller 只接受主进程内部句柄。
3. renderer store 是可丢弃投影，窗口重建后必须从主进程重新对账。
4. 稳定轨道忽略 prerelease；测试轨道允许 prerelease。两者都忽略 Draft、同版本和降级版本。
5. 下载和安装分别要求一次明确用户确认。
6. 安装前必须完成工作现场检查、保存和持久化。
7. 安装失败必须保持旧版本可启动。
8. 候选安装机制若产生第二状态所有者或无法可靠回滚，不进入生产路径。
9. 新增 Helper、系统目录写入或权限扩张前必须提交 ADR。
10. `pnpm verify`、受影响 smoke 和真人验收未通过时，不得宣称里程碑完成。

## 边界与所有权

| 能力                                                    | 所有者                 |
| ------------------------------------------------------- | ---------------------- |
| Manifest、Provider、UpdateService、UpdateCache、更新 UI | `cclink-studio`        |
| Studio 签名、公证和 Release 上传                        | 本仓库 GitHub Actions  |
| Studio 公开更新元数据和资产                             | 本仓库 GitHub Releases |
| 发布授权、下载确认、安装确认                            | 人类                   |

Studio 安装包不保存 GitHub Token。公开 Release 的检查与下载不需要用户凭证。签名和
公证凭证只存在于本仓库受保护的 `studio-release` GitHub Environment：

```text
MACOS_CERTIFICATE_P12_BASE64
MACOS_CERTIFICATE_PASSWORD
MACOS_DEVELOPER_IDENTITY
APPLE_API_KEY_BASE64
APPLE_API_KEY_ID
APPLE_API_ISSUER
```

Studio 发布工作流不得 checkout `cclink-dev`、读取遗留 overlay 更新源或共享其发布状态。

## Manifest v3

打包只收录构建输出和运行时依赖。已编入渲染页面的库在构建期提供，离线 PPTX 页面必须随包交付。
构建排除源映射、类型声明和 TypeScript 增量编译缓存。签名前检查实际 ASAR 索引（含解包项），
发现此类文件、重复的渲染依赖或缺少离线页面时打包失败。

Studio 使用 GitHub Releases API 查找订阅轨道内最新的公开 Release，不依赖
`latest-mac.yml`。发布工作流只构建一个 arm64 DMG，并在公开 Release 前生成和
反向校验唯一的 `update-manifest.json`：

```json
{
  "schemaVersion": 3,
  "channel": "stable",
  "tag": "v0.1.13",
  "version": "0.1.13",
  "sourceSha": "40-character-tag-commit-sha",
  "minimumSystemVersion": "13.0",
  "assets": {
    "arm64": {
      "dmg": {
        "name": "cclink-studio-0.1.13-arm64.dmg",
        "size": 123,
        "sha256": "64-character-lowercase-sha256"
      }
    }
  }
}
```

Manifest 保存资产 basename，不保存下载 URL。Provider 从同一 Release 的资产列表
解析 HTTPS 地址，主进程限制 GitHub 下载跳转域。renderer 不接收 Manifest 原文、
下载 URL、本地路径或发布凭证。

检查通过必须同时满足：

1. Release 已公开且不是 Draft；稳定轨道还要求不是 prerelease。
2. Release Tag、Manifest Tag、Manifest version 一致。
3. 目标版本严格高于当前版本。
4. Manifest 只包含合法 arm64 DMG；构建目录和 Release 不得包含 ZIP。
5. 资产名称、大小和 SHA-256 与 Release 一致。
6. 当前 macOS 满足 `minimumSystemVersion`。

## 检查策略

- 更新轨道是本地持久化设置，默认 `stable`，可选 `beta`。
- `stable` 只考虑正式 Release；`beta` 同时考虑 Pre-release 和正式 Release，并选择
  版本号最高的合法候选。
- 切换轨道会取消正在进行的检查或下载，清空候选、忽略版本和已验证缓存，再要求重新
  检查。启动恢复也会拒绝与当前轨道不兼容的 Pre-release 缓存。
- Draft 永远不参与应用内更新；测试包必须由维护者公开为 GitHub Pre-release。
- Manifest 的 `channel: stable` 继续表示当前不可变资产格式，不等同于用户订阅轨道，
  因而同一组已签名资产可先作为 Pre-release 验收，再原样提升为正式 Release。

- 正式安装包在主窗口可交互后延迟 60 秒首次检查。
- 应用运行期间每 6 小时检查一次。
- 自动检查只检查，不自动下载；失败不弹阻断对话框。
- 手动检查绕过周期冷却，但复用同一个 in-flight Promise。
- `available` 状态必须提供显式“重新检查”入口。检查期间继续展示原候选；成功时以订阅
  轨道内最新合法候选替换原候选，失败时保留原候选、下载入口和上次成功检查时间，并展示
  本次结构化错误。不得要求用户先忽略、延后或重启才能发现更高版本。
- 同一时间只允许一个检查或一个下载操作。
- `readyToInstall` 支持手动与定时检查。检查时继续显示已下载版本，失败时保留它并提示刷新失败。
  手动确认无更高版本时更新时间并提示已下载最新版本。更高版本单独放在 `newerRelease`，
  用户可下载新版、仍打开旧包（官方版可直接安装旧包）或稍后安装。

### 已有候选时的刷新验收

1. 从低版本 Studio 检查更新，面板显示公开候选 vA 和上次成功检查时间。
2. 保持同一 App 进程和同一更新轨道，在公开源提供合法的更高版本 vB。
3. 用户点击“重新检查”；检查期间仍能看到 vA，不能出现候选短暂消失或误报“已是最新”。
4. 检查成功后面板切换为 vB，发布说明、资产大小和检查时间同步更新，后续下载绑定 vB。
5. 再次检查时模拟断网或更新源失败；面板提示结构化刷新错误，同时继续显示并允许下载 vB。
6. 恢复网络后再次检查成功，刷新错误消失；整个过程不重启 Studio、不切换轨道，也不产生
   第二份候选状态。

## 下载与缓存

下载只在用户点击“下载更新”后发生：

- 私有目录为 `<userData>/updates`，不会写入 `~/Downloads`。
- 目录键为 `版本-arm64-ManifestDigest`，避免同版本资产替换后误复用。
- 文件先写 `.part`，校验大小和 SHA-256 后原子改名。
- `verified.json` 最后原子写入，包含 Manifest、摘要、发布说明和资产元数据，
  不包含下载 URL。
- 启动时删除遗留 `.part`，重新计算 DMG SHA-256。
- 版本已追平、架构不符、系统版本不符、Manifest 摘要变化、文件大小变化、符号链接
  或哈希错误都会让缓存失效并被删除。
- 新版下载使用独立目录，已下载的旧包及记录仍可恢复。新版完整性校验通过、记录原子提交后才
  切换版本并清理旧目录。取消或下载失败返回旧包，重启时重新验证各目录，保留轨道允许的最高有效版本。
  每次打开和安装均使用同一缓存句柄中的文件和版本。
- MVP 不做断点续传；中断后从头下载。

本地绝对路径只存在于主进程内部，不进入 IPC 快照、renderer、日志或诊断包。

## 可信 DMG

按 [ADR 0101 提案](../decisions/0101-manual-update-publisher.md)，主进程独立确认当前签名与辅助程序，
`UpdateService` 向设置、弹窗、状态栏下发同一快照。下载前、下载中、下载后均说明是否需手工替换。

| 当前安装       | 判断条件                                                                                                 | 可用入口                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 官方签名版本   | 有效 Developer ID Application，Team ID 为 `H4NAWHF52C`，产品标识为 `com.cclink.studio`，辅助程序校验通过 | 安装并重启、打开安装包                                                                   |
| 非官方签名版本 | 明确无签名、临时签名、其他发布者或产品标识不符                                                           | 仅手工打开。无签名或临时签名按内置官方身份验包，其他有效 Developer ID 必须匹配当前发布者 |
| 暂时无法确认   | 签名读取或系统检查失败、超时，或官方应用的辅助程序校验失败                                               | 仅按内置官方身份验包并手工打开                                                           |

启动时只核验当前 App 的签名身份和辅助程序，不遍历整包资源。自动安装暂存前必须重新执行
当前 App 的 `codesign --verify --deep --strict` 和官方发布者要求校验，失败即停止，不能沿用启动结果。

点击“打开安装包”或“再次打开安装包”后，主进程按固定顺序执行：

1. 从内部 verified handle 重新读取记录并核对 size、SHA-256 和 Manifest digest。
2. 核验 DMG 的 Developer ID 签名、Gatekeeper 评估和公证。
3. 以只读、无 Finder 自动弹窗方式挂载 DMG，并要求其中只有一个 `.app`。
4. 核验应用签名、公证、上述预期 Team ID、`com.cclink.studio`、目标版本和
   单一 arm64 可执行文件。
5. 卸载检查用映像后，才调用 `shell.openPath` 交给 macOS 打开。

哈希或长度损坏清理后可重新下载。发布者不符、明确的签名或公证拒绝、应用结构、版本或架构
错误均拒绝打开并清理，提示重新检查更新。独立签名分支提示发布者不同，避免误报官方包来源。
DMG、挂载应用及自动安装暂存副本都须分别通过 `spctl` 评估及
`codesign --verify --strict --check-notarization -R '=notarized'`，不依赖评估输出文案。
候选包的 `spctl` 退出码 3、`codesign --verify` 退出码 1 或 3 表示明确拒绝。
超时、信号中断、挂载失败及工具执行异常均保留缓存，可重试检查。仅访达打开失败可重试打开。
任何失败都不自动替换。

### 手工安装与退出

保留打开前的现场保存及保存失败确认。手工过渡安装包在访达打开后立即检查工作现场。
有未保存文档、运行中任务、活动终端等时只列工作项，用户查看处理后点“重新检查”。
现场干净时显示 Studio 内退出、访达中拖入、重新打开核对版本三步。“退出 Studio”先复查，
展示退出后的两步摘要。点“退出并去替换”再次复查，沿用安装流程的输入保护、暂停任务、保存、
最终检查和正常退出。工作发生变化或保存失败则留在当前版本。手工路径不暂存、不启动自动替换。

位于 `/Applications` 或 `~/Applications` 时提示选择“替换”。在下载、桌面、挂载卷等位置
运行时仅向界面提供友好分类，提示旧版仍在原处，从“应用程序”打开并核对版本后再清理旧版。

### 仍在使用旧版更新器

若旧版（例如本地 v0.3.45）提示“无法作为可信更新来源”或“当前 Studio 没有官方签名”，
反复重试不会改变旧版的校验逻辑。请从[官方发布页](https://github.com/AwsomeName/cclink-studio/releases/latest)
下载最新 arm64 DMG，保存工作后按 ⌘Q 退出，双击安装包，把「CCLink Studio 开源版」拖入“应用程序”，
出现提示时选择“替换”。从“应用程序”重新打开，确认底部版本号和设置中的官方签名状态，再清理其他
文件夹里的旧版。手工替换保留项目、设置和会话记录，新版启动时清理已追平的缓存。

## 安装并重启（新基线代码）

已校验 DMG 支持自动安装时，用户在状态栏或更新面板点击一次“安装并重启”。主进程检查工作现场，
没有影响项时直接使用短期一次性令牌继续安装。面板内可显式停止可处理项并继续，手工排除阻塞后则须重试。详见[停止任务与复检](#底栏后台准备安装与重启确认)。
有需要知悉的非阻塞影响时，面板列出影响并等待确认。状态栏旁的“查看更新详情”可打开手工安装入口。

点击后立即收起面板，状态栏根据主进程的实际阶段显示「校验安装包」「复制新版」「验证新版」
和完成后重启提示。缓存复验、工作现场预保存、挂载、候选复制、复制前后检查和签名 Helper
就绪检查期间，用户可以继续编辑和启动任务。用户主动退出会取消尚未提交的安装。

Helper 就绪后再次检查工作现场。仅在最终保存和重启时冻结输入并暂停新 Agent 和定时任务。
工作现场检查、renderer 与主进程持久化全部通过后才提交安装并正常退出。Helper 等待旧进程退出
再交换目录。阻塞或失败时解除限制并弹出原因，自行处理后由用户重新点击安装。保留手工安装入口，
损坏的安装包需要重新下载。签名、公证、身份、版本、架构和同卷私有暂存要求不变，不提权。

新版完成 runtime bootstrap 和真实 renderer flush 后写启动回执。Helper 验证 nonce、
版本与自己启动的 PID；worker 异常或回执超时恢复并重开旧版。应用回滚不自动撤销用户数据迁移。
详见 ADR 0021 和执行计划。

新版收到 Helper 成功回执后在后台轮换备份，普通启动时补做。只有当前安装路径和版本
有唯一成功升级记录、对应旧版通过签名和版本复验时，才保留该旧版并清理更早的成功升级副本。
已取消的候选须确认 worker 退出且从未提交或交换，版本也不能高于当前版本。清理逐笔核对
私有事务记录、暂存路径、版本和发布者，仅删除对应的 `candidate.app` 和空暂存目录。
失败、回滚、待恢复、证据不完整的副本及所有安装记录保留。清理失败不影响启动或更新结果。
退出时取消后台验签，已开始的单份删除执行完毕后退出，剩余副本下次启动再检查。
安装暂存、撤销和备份轮换共用 Electron 原生文件系统，按普通文件处理包内的
`app.asar`，避免递归删除进入归档。已残缺、不能复验签名的历史目录仍不自动删除。

历史版本 v0.1.104 不包含该 Helper，当时须先手工安装支持自动更新的基线。两轮正式版
应用内升级和完整工作现场恢复验收仍未完成。

## 状态机

```text
disabled
  -> idle
       -> checking -> idle
              |----> available
              |----> failed -> idle

available
  -> checking (保留原候选) -> available (替换为最新候选)
              | failure       -> available (保留原候选和刷新错误)
  -> downloading -> verifying -> readyToInstall
          |              |              |
          | cancel       | failed       | defer
          v              v              v
      available        failed      readyToInstall

readyToInstall -> 只读检查 -> 保留旧包，可选下载新版（取消或失败退回旧包）
               -> 手工验证 -> 访达打开 -> 工作现场检查 -> 退出确认 -> 保存并正常退出
               -> checkingInstaller -> copyingUpdate -> verifyingUpdate
               -> savingWorkspace -> installing
```

结构化错误至少区分：

```text
provider_unavailable
network_offline
network_timeout
release_invalid
manifest_invalid
unsupported_arch
unsupported_system
disk_space_insufficient
download_cancelled
download_corrupt
publisher_mismatch
current_publisher_mismatch
verification_failed
install_blocked
install_failed
```

## 发布流程

Studio 正式发布入口：

独立发版会话二选一。默认递增补丁号。仅在已获准指定版本时设置 `VERSION`，使用高于候选提交中 `package.json` 版本的稳定三段版本号。用户明确要求 Codex 正式发版时，在所选命令末尾加 `--yes`。

```bash
pnpm release -- --patch
# 或指定已获准的新版本
pnpm release -- --version "${VERSION:?请先设置获准的稳定版本}"
```

固定流程：

1. 复用当前 `main` 精确 SHA 的 Linux CI 和本机 Mac 完整检查，缺少 Mac 结果时自动补跑。CI 正在运行时有界等待，失败、超时或源码漂移时停止。
2. 写入目标版本；只有显式要求本地产物时才生成同版本 ad-hoc arm64 DMG。
3. 创建版本提交和 annotated Tag。
4. 原子推送 `main` 与 Tag。
5. 触发 `release-oss.yml`，在托管 Apple Silicon 运行机构建 arm64 正式候选包。默认使用 `macos-15`，运行机排队失败后可按[发布手册](../ops/oss-release-runbook.md)改用 `macos-26` 重试原 Tag。
6. 签名、公证、staple，并执行 `codesign`、`spctl` 和 Manifest 校验。
7. 全部门禁通过后直接创建公开稳定 Release。
8. 在真实用户安装与应用内更新中继续发布后测试；问题通过更高版本修复，不覆盖已有资产。

本地 `pnpm package:local` 只生成当前 Apple Silicon Mac 的本地测试包，不修改
版本、不推送，也不是正式发布入口。`pnpm release` 默认不重复生成本地验收包；远程从
不可变 Tag 独立构建签名公证包并在门禁通过后公开。详细操作见
`docs/ops/oss-release-runbook.md`。

普通 CI 运行 Ubuntu 检查。独立发版会话在 Apple Silicon Mac 核对完整验证和六组隔离 smoke。
正式 Release 仍串行执行签名、App 公证、DMG 公证和 Gatekeeper/Manifest 门禁。

## U0-U5 更新门禁与失败恢复矩阵

按用户可观察的检查点回归，逐项保存版本、失败原因及恢复结果。

| 检查点 | 通过条件 | 异常处理 |
| --- | --- | --- |
| U0 检查 | 当前版本、渠道和候选匹配 | 无更新或无法检查时保留现版本 |
| U1 下载 | 进度来自实际传输 | 中断后允许重试 |
| U2 校验 | 制品身份与完整性符合要求 | 拒绝安装不可信制品 |
| U3 安装前 | 用户确认且工作现场写入成功 | 保存失败不退出，区分写盘与安装权限错误 |
| U4 替换 | 安装事务核对目标和新版本 | 失败保留可启动版本与诊断 |
| U5 重启 | 核对版本、项目、未保存文档和会话 | 记录恢复缺口，不用下载成功替代升级验收 |
连续两次正式安装升级仍须单独留证。大对话回归见[现场保存修复](desktop-update-workspace-flush-fix.md)。

## 底栏后台准备安装与重启确认

[定时调度保护](../../src/main/scheduled-task/scheduled-task-service.ts#L1070-L1079)只在没有当前运行和队列时取得，暂停新调度，不替用户取消任务。安装[准备和提交](../../src/main/update/update-service.ts#L528-L578)之间多次复检。保存或复检失败时尝试取消未提交的安装事务并释放已取得的保护，恢复调度，不执行升级退出。安装进程在退出前报告失败时，回到可重试状态。

[更新服务](../../src/main/update/update-service.ts)在下载完成后等待用户点击「安装并重启」。这一次点击即授权本次准备成功后自动重启。后台校验、复制和验证期间仍可工作。无阻塞时短暂锁定输入，保存工作台，复检后提交安装并退出。

自动安装提交前和手动安装引导的最终退出都复用 ⌘Q 的云算力检查。若有风险，Studio 在一个对话框中列出 [Modal](modal-gpu.md)、[Kaggle](kaggle-gpu.md) 和 Colab 的影响。停止选项只停止本机记录的 Modal 任务并释放当前 Colab 账号的全部实例（含外部实例），Kaggle 仍需在网页停止。按本地记录提示的任务可能已经结束，未确认释放时仍可能计费。取消、打开 Kaggle、停止未核实或安装准备失败都会恢复提交。已确认的决定在同一次退出中复用，不再重复询问。

- [更新面板](../../src/renderer/src/components/update/UpdatePanel.tsx#L359-L379)提供「停止 N 项并重启」时，点击后先复核原选择和工作现场，再停止对应任务。「结束这些命令并安装」会结束列出的终端。两者都[自动复检](../../src/renderer/src/stores/update-store.ts#L93-L155)，无剩余影响且取得有效令牌就直接继续安装，无需再点一次。
- 任务无法确认停止、现场或版本变化、仍有影响项、复检或保存失败时暂停，按提示重新确认或重试。自行关闭任务、保存文档或等待后台阻塞消失都不会自动触发安装，处理后须主动重试。

## Mac App Store

Mac App Store 需要独立沙箱、权限、签名和审核策略，不在本阶段范围。启动该工作前
必须单独提交 ADR，不能通过条件分支污染 Developer ID 直接分发路径。
