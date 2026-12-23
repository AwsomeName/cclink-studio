# CCLink Studio 发布手册

> 适用范围：`AwsomeName/cclink-studio` 唯一正式桌面 App 的 Apple Silicon Developer ID
> 直接分发版。不支持 Intel/x64；迁移期 `cclink-dev` 不拥有第二套桌面正式 Release。

## 正式入口

```bash
pnpm release -- --patch
pnpm release -- --version 0.2.0
```

该命令核对同一份 `main` 源码的本机 Mac 完整检查和 Linux 普通 CI。缺少 Mac 结果时自动补跑，Linux 检查仍在进行时有界等待，
成功后只创建修改 `package.json.version` 的版本提交和不可变 Tag，原子推送并触发
GitHub Actions，等待签名、公证和正式 Release。CI 失败、超时或远端 `main` 漂移时停止。
全部自动门禁通过后，工作流直接公开稳定 Release；真实用户安装与更新反馈属于发布后测试。

`pnpm package:local` 只生成本机未签名 arm64 测试包，不修改版本、不推送，也不得用于
正式发布。`release:oss` 仅作为旧命令的兼容别名保留，文档和人工操作统一使用
`pnpm release`。正式发布默认不再重复生成本地 DMG；确实需要时显式增加
`--local-artifacts`。

## 常规发版的最小必要流程

常规版本发布只执行以下闭环：

1. 确认当前 `main` 精确 SHA 已触发远端普通 CI；若仍在运行，发布命令会自动等待。
2. 运行 `pnpm release -- --patch` 或指定更高的稳定版本。
3. 等待 `release-oss.yml` 完成，并确认公开稳定 Release 包含规定的四项 arm64 资产。

同一源码 SHA 的 Linux CI 与本机 Mac 完整检查均通过后，常规发版不得默认再次在本地运行
`pnpm verify`、`pnpm test`、`pnpm build` 或 smoke，不得默认增加 `--local-artifacts`，也
不得下载远端 DMG 重复执行工作流已经完成的哈希、签名、公证、Gatekeeper 或 Manifest
检查。远端工作流运行期间只监控状态，不用等待时间扩张验证范围。

只有用户明确要求、缺少精确匹配的绿色 CI、CI/发布失败，或本次变更触及发布脚本、签名、
公证、打包边界、更新 Manifest、发布工作流时，才升级为额外本地验证或独立产物复核；执行
前先说明原因。`--no-wait` 仅用于用户明确接受后台完成的场景，不能据此提前宣称发布成功。

## 多会话交付

在共享 `main` 的仓库根目录，先复核每个文件的全部改动及归属。路径必须逐个列出，包含新文件和删除的旧路径。示例中的路径替换为本任务文件。

```bash
pnpm deliver -- --status
pnpm deliver -- --plan -- src/main/fs/file-clipboard.ts src/main/fs/file-clipboard.test.ts
pnpm deliver -- -m "修复剪贴板读取" -- src/main/fs/file-clipboard.ts src/main/fs/file-clipboard.test.ts
```

- `--status` 只读本地，汇总最近稳定标签后的提交及登记、最近观察到的 Linux CI 和 Mac 检查、未提交文件、`outputs/` 顶层独立补丁、隔离分支、在途或失败的专项任务、锁和 Mac 队列。没有稳定标签时列最近 30 笔。同一说明和文件集的旧失败折叠成 previousFailures 计数，同时活跃的任务分别展示。用 `pnpm deliver -- --status --refresh` 额外查询最新 100 次 main 推送的 Linux CI，正式发布前自动查询。未覆盖的条目标明为本机记录。汇总不作为通过依据。补丁仅列文件名，可能与已交付代码重叠。正式提交会主动刷新远端。`--plan` 展示本任务快照和检查命令，不触发推送。
- 每个会话用独立索引生成选中文件的快照。所有任务检查差异格式。涉及应用源码时增加类型检查，文件树和粘贴还跑 Finder 与 workflow，Markdown 跑保存重开，快捷键跑 Mac 快捷键，远程对话跑离线消息队列，主机状态跑连接和额度测试，底栏、项目栏与右键菜单跑状态栏和菜单用例、上下文边界与 workflow，IPC、preload、浏览器和运行时改动跑 IPC 契约测试，发布代码跑发布和打包边界检查。相关 Electron 测试使用隔离工作树、锁定依赖和独立测试目录。按 [映射表](../../scripts/release/affected.mjs) 补充其他必要测试。
- 检查后与正式发布共用 Git 公共目录下的 `cclink-release.lock`。重新核对选中文件原始内容和待提交内容，其他会话可以先交付不重叠的文件。只提交明确列出的文件，保留其他工作区和暂存改动。同一文件归属混合时不要调用提交命令。命令不能从文件内容推断归属。
- 在公共 Git 目录的 `studio-delivery/<SHA>.json` 记录已通过专项验证的提交，按父提交、文件清单、检查项目、源码树核对整段线性积压。登记只用于协调本机可信任务，不能代替 GitHub 和 Mac 正式验证。遇到未登记提交、远端分叉或登记失配会停止，不会跳过父提交推送后续工作。
- 每个任务独立提交，提交后让出写锁。默认等 10 秒合并相邻提交，有正在验证或提交的任务时最多等 60 秒。首个取得写锁的会话重新核对整段积压，按完整 SHA 一次推送。其余会话复用远端确认。每个提交在 Git 公共目录的 `studio-delivery/batches/` 指向推送的批次 SHA。只有批次末端拥有本次 CI，不能把结果登记给中间提交。
- 每次实际推送启动一个短期后台进程，向 `studio-delivery/jobs/` 写入进程号、时间、Ubuntu 和 Mac 状态。前台确认交接后只短暂等候 CI 链接。开发会话报告提交和批次、已知状态后即可结束，用户要求跟踪时除外。用 `--status --refresh` 查看实际结果。进程消失时显示 interrupted，接口持续不可用时显示 unknown，均不得放行。不要单独补跑批次中的旧 SHA 或重复提交。同一 SHA 的并发请求共用一轮结果，失败后定位原因再单独重试。只复用 GitHub 仓库所有者对同一 SHA 的完整成功记录。
- Ubuntu 对 `main` 按提交 SHA 分组，后续推送不取消其他 SHA 的验证。PR 和开发分支仍按各自的 ref 取消过时任务。
- Mac 全检通过队首准入后，安装和 `pnpm verify` 期间保留唯一全检席位，允许独立工作树中的专项使用桌面。六组 smoke 和其他桌面专项继续互斥。在每个桌面步骤开始排队时确定本轮优先执行的专项任务，先处理发布阻塞修复，再处理普通专项，同级按到达顺序。此后新来的专项等到下个步骤边界，避免全检一直让出桌面。修改 smoke 脚本或命中基线失败的 smoke 组会自动优先。其他已复现的发布阻塞可用 `pnpm deliver -- --repair -m "修复说明" -- 文件…`。优先级只改变顺序，保持全部检查。
- 仅当最新登记已推送到 `origin/main` 且包含旧提交，才可接替尚未开始的开发全检。通过队首准备检查后固定 SHA 和隔离工作树，安装、verify 和六组 smoke 之间让出桌面也不取消。每个结果只登记到实际验证的 SHA，排队时被接替的任务标为 `superseded`，不算通过。显式单独验证固定 SHA。正式发布仍在步骤边界检查候选变化，发生漂移后停止，复核范围后再走正式入口。
- 正式发布与标签重试共用 `studio-publisher.lock`。发布前打印本地交付汇总。仅在接续登记提交和最终核对、创建版本、原子推送、触发工作流时持有 `cclink-release.lock`。等待 Mac、Linux 和云端工作流期间允许其他交付。重新持锁后复核分支、工作区版本文件、标签、本地及远端 SHA、两端检查，禁止将新提交直接带入旧候选。触发后跟踪固定版本提交。
- 进程中断或推送失败后先查看 `--status`，确认提交归属并用 `pnpm deliver -- --resume` 重新核对、推送积压、继续验证。确认正式发布后，脚本也会检查并接续已登记积压。失败状态不能放行。锁等待上限一小时，超时核对持有进程，不按时间自动清锁。
- 明确排除本轮发布或仅本地开发的任务，在编辑前运行 `pnpm deliver -- --isolate example`，进入打印的同级独立目录，基于本地 `origin/main` 创建 `codex/example` 分支。保留任务工作树直到工作另有安排。不会移动已有文件、自动合并或推送独立分支。

本流程由开发会话调用，后台进程在本批次跟踪完成后退出，无 Git 钩子或常驻服务。普通 `git push` 只触发远端 CI。要求等其他会话完成时，发布会话应先确认各任务完成和交付范围，再调用正式入口。

## Mac 运行机调度

普通推送和 PR 只申请 Ubuntu。正式发布中仅 `package` 使用一台受 `studio-release` 保护的
`macos-15` 运行机，执行正式构建、签名、公证、安装包自检。校验和公开由 Ubuntu 完成。
重新调度失败的打包任务会再次申请运行机。

### 本机完整检查

1. 在可交互的 Apple Silicon Mac 上使用 Node 22 和仓库固定的 pnpm。仅验证自己确认过的可信提交，
   不把开发机注册为公开仓库的自托管 runner。外部 PR 在人工审阅后再用独立检出验证。
2. `pnpm deliver` 在推送后直接调度 Mac 检查。经单独核对的可信提交也可手动执行 `pnpm verify:mac --report`。普通开发者可运行
   `pnpm verify:mac` 做同一套检查，不写 GitHub 状态。两者均针对已提交的 HEAD。
3. 脚本用独立工作树安装锁定依赖，执行完整 `pnpm verify`，再依次运行 local、ui、workflow、
   restore、update-recovery 和 auth-window 六组 smoke。每组有单独的日志、运行目录和超时，
   登录窗口维持原 CI 的配置持久化范围。测试失败仍运行后续组，任一项失败都阻止通过。
   失败日志仅保存在 Git 公共目录下的 `studio-mac-logs/<SHA>/`，不随状态上传。
4. `--report` 通过 GitHub CLI 给该提交写入 `studio/mac-coverage-v1` 状态。仓库所有者
   是本机验证的可信报告人。状态记录平台、Node 主版本、检查范围和完整 SHA，不提供硬件证明。
   只接受所有者账号最新的同名成功记录。失败、未完成、错误账号、缺组和其他 SHA 均不放行。
   同一 SHA 已通过时复用，源码有任何提交变更都要重新验证。本仓库不同工作树和提交共用一把 Mac 验证锁，避免抢占同一个桌面。
   完整验证使用 Xcode 选中的 Git 可执行文件，Vitest 最多同时启动三个工作进程。
5. 正式脚本创建版本前、版本推送复用判断和远端 `validate` 共用
   `scripts/release/source-checks.mjs`。除了 Mac 结果，还要求目标 SHA 的最新 main push CI
   完成且 `linux-verify` 实际成功。只有纯版本递增、父提交和远端 Tag 一致、两端证据齐全，
   才能跳过版本提交的 Linux 重跑。查询异常时版本检查回退到 Linux 全检，正式发布停止。
   手动触发和 `--dispatch-only` 同样核验版本提交的父提交。

### Ubuntu 验证范围

[基线分项实测](https://github.com/AwsomeName/cclink-studio/actions/runs/51134907840)
在 Ubuntu 检出 `d94cfc1a`，分别运行锁定安装、浏览器清单、六项边界与发布检查、格式、
ESLint、类型检查、Electron 构建、Vitest 和浏览器按需测试。初次全量 Vitest 发现 9 项失败，
集中在 DMG 临时目录、终端组件布局及授权用例依赖的宿主文件权限。
[单独复测](https://github.com/AwsomeName/cclink-studio/actions/runs/51137081147)使用系统临时目录，
在 Linux 验证缺失组件后再验证完整布局，并明确测试文件权限。
普通 CI 与本机共用原有 `pnpm verify`。Mac 保留 Linux 上跳过的 Finder、Dock、
原生更新助手和退出模块等测试或编译步骤。

## 一次性准备

仓库必须存在 `studio-release` Environment，并配置：

```text
MACOS_CERTIFICATE_P12_BASE64
MACOS_CERTIFICATE_PASSWORD
MACOS_DEVELOPER_IDENTITY
APPLE_API_KEY_BASE64
APPLE_API_KEY_ID
APPLE_API_ISSUER
```

凭证不得写入源码、`.env`、安装包、日志或诊断文件。具体材料见
`docs/code-signing.md`。

发布操作者需要：

- 推送 `main` 和新 Tag。
- 触发与读取 `release-oss.yml`。
- 读取 Actions 和 Release 状态。GitHub CLI 需要读取提交状态，登记时还需以仓库所有者身份写入状态。

细粒度 GitHub Token 只授权 `AwsomeName/cclink-studio`，最小权限为
`Contents: Read and write`、`Actions: Read and write`。Token 交给系统 Git
credential helper，不配置成仓库文件或环境变量。

## 发布前

1. 确认当前目录是 `cclink-studio` 仓库，不是 `cclink-dev` 迁移期运维工作区。
2. 确认 `main` 与 `origin/main` 一致，且该源码提交的普通 CI 已触发。
3. 确认 `package.json` 没有未提交改动；其他本地改动可以保留，但不会进入发布。
4. 确认目标版本高于当前稳定版本，且本地和远端不存在同名 Tag。

```bash
git switch main
git pull --ff-only origin main
git status --short
git ls-remote origin HEAD
```

发布脚本会校验仓库、分支、远端、版本和 Tag。工作区可以存在其他未提交文件；脚本
只提交 `package.json`，并在临时 worktree 中执行发布预检和可选本地打包。若
`package.json` 本身有未提交改动，发布立即停止。

## 标准流程

例如当前为 `0.1.12`，发布下一个 patch：

```bash
pnpm release -- --patch
```

脚本显示计划后要求输入：

```text
release vX.Y.Z
```

确认后依次执行：

1. 校验当前 `main` 与 `origin/main` 一致，复用或补跑 Mac 完整检查，并等待该 SHA 的 Linux CI 成功。
2. 仅更新 `package.json.version`。
3. 使用 `git commit --only package.json` 创建 `chore: prepare vX.Y.Z` 提交。
4. 创建 annotated `vX.Y.Z` Tag。
5. 在独立临时 worktree 中执行 Studio 发布预检。
6. 若提供 `--local-artifacts`，在临时 worktree 中额外生成本地 ad-hoc DMG，
   再复制到当前仓库 `dist/`。
7. 原子推送 `main` 和 Tag。
8. 触发并等待 `release-oss.yml`。
9. 自动公开稳定 Release，并输出公开地址和远程资产清单。

Release workflow 会再次证明版本提交只修改了
`package.json.version`，并核对其父提交存在准确匹配的成功 Linux CI 和 Mac 完整检查，然后才允许
进入正式签名和公证。只有这些门禁全部通过，GitHub Release 才会公开。

`--no-wait` 只跳过本地等待，不改变远端自动公开策略。用户已经明确要求发布时，Codex
使用 `--yes`，不再要求二次口令；人工终端仍可保留交互式防误触确认。

## Actions 门禁

GitHub Actions 必须全部通过：

- `validate`：验证不可变 Tag、纯版本提交及其父提交的 Linux CI 和 Mac 完整检查，不重复跑完整测试
- `package`，固定 `macos-15` 和 arm64
- `publish`

公开 Release 必须且只能包含一组 arm64：

```text
cclink-studio-X.Y.Z-arm64.dmg
checksums-arm64.txt
build-record-arm64.json
update-manifest.json
```

`update-manifest.json` 必须为 schema v3，只包含 `assets.arm64.dmg`。`publish` job 会根据
真实文件反向重建 Manifest；资产缺失、版本/source SHA 不一致、大小或哈希错误都会
在公开前停止。

仅在发布设施变更、门禁失败或用户明确要求时，才下载资产独立验证：

```bash
pnpm verify:update-manifest -- \
  --assets-dir /path/to/downloaded-release-assets \
  --manifest /path/to/downloaded-release-assets/update-manifest.json \
  --tag vX.Y.Z
```

## 存储与保留策略

- Actions 上传的发布中转安装包设置 `retention-days: 14`。
  该设置只影响新上传的 artifact，不缩短仓库级 CI 检查、工作流运行记录或日志的保留期。
- 清理既有发布中转副本时，只删除创建时间超过 14 天、对应发布工作流成功，且公开正式
  Release 的构建记录能确认来自同一工作流运行的 artifact；无法核实或失败的副本保留。
  清理 artifact 不删除工作流运行记录。
- 正式 Release 按发布时间保留最近 90 天内的版本及最近 10 个版本，两者取并集；最新正式
  Release 始终保留。仅当两项保留条件都不满足时，才清理 Release 及其对应的版本 Tag。
  草稿、预发布版本和没有对应正式 Release 的 Tag 不纳入这项清理。
- 删除过期正式版本会使其安装包下载链接失效。源码提交历史保持不变；保留版本的 Tag
  不移动，删除过的版本号不复用。
- `release-retention.yml` 在 GitHub 云端每天北京时间 04:17 执行上述 Release/Tag 清理，
  不依赖本机在线。GitHub 调度可能延迟；公开仓库连续 60 天无活动时，定时工作流可能被平台
  停用，维护者需在 Actions 中重新启用。手动运行默认只预览，勾选 `apply` 才执行删除。
- 清理会完整分页读取 Release，以 `published_at` 计算 90 天和最新 10 个版本；删除前重新
  核对保留集合、最新正式 Release 和 Tag SHA，并确认对应源码提交仍可从 `main` 到达。
  不修改分支或源码提交，也不扫描删除孤立 Tag。
- 每次先删除对应 Tag，再删除 Release；Release 删除失败时尝试恢复完全相同的 Tag 引用。
  权限、数据、Tag 指向异常或恢复失败会使工作流失败，维护者据报告处理，不绕过保护规则。
  已完成的删除不会回滚。Actions Summary 和保留 14 天的 JSON artifact 记录每项结果。

## 发布后测试

在干净 Apple Silicon Mac 上：

1. 下载并打开 DMG。
2. 确认 Gatekeeper 不要求 `xattr` 或关闭安全设置。
3. 安装并启动应用。
4. 确认名称、版本和架构正确。
5. 验收本地 workspace、Agent、浏览器、Markdown、Terminal 和 Android 降级。
6. 若该版本包含更新能力，按对应里程碑执行旧版到新版升级验收。

自动门禁通过后直接公开正式 Release。以上安装动作属于发布后测试与反馈，不再阻塞公开；
发现问题时不得覆盖或移动已有 Tag，应修复后发布更高版本。

首次启用测试通道存在一次性引导约束：不包含 `updateTrack` 能力的旧客户端无法发现
Pre-release。必须先发布一个包含该能力的正式基线版，或让测试用户人工安装一次包含
该能力的测试包；此后才能通过应用内更新持续接收测试版。

## M0 故障注入

手动工作流输入 `failure_injection` 的正常值是 `none`。维护者验证 Manifest 门禁时
可选择 `omit-arm64-build-record`；工作流会在 Manifest 生成前删除
`build-record-arm64.json`，预期 `publish` 在 `Publish stable release` 前失败。

故障注入不得用于正常发布，也不得移动或复用已有 Tag。

## 失败恢复

先检查远端 Tag：

```bash
git ls-remote --tags origin refs/tags/vX.Y.Z refs/tags/vX.Y.Z^{}
```

远端 Tag 不存在时，失败发生在推送前。检查现场，不使用 `git reset --hard`：

```bash
git status
git log -1 --oneline
git tag --points-at HEAD
```

远端 Tag 已存在但工作流未触发时，不重建或移动 Tag：

```bash
pnpm release -- --dispatch-only vX.Y.Z
```

工作流失败时：

- 凭证、Runner 或临时网络问题：修复外部状态后用 `--dispatch-only` 重试。
- 源码、打包配置或产物问题：修复代码后发布更高版本。
- 公开资产不合格：不要手工覆盖或移动 Tag，修复后发布更高版本。

## 禁止操作

- 禁止 force-push `main`。
- 禁止删除、移动或复用已推送 Tag。
- 禁止把 P12、P12 密码、P8 或 GitHub Token 写入仓库。
- 禁止把 `pnpm package:local` 产物当正式安装包上传。
- 禁止绕过 Linux CI、本机 `verify` 和六组 smoke，以及正式包的签名、公证、staple、Gatekeeper
  或 Manifest 检查。
- 禁止让 Studio 工作流调用 `cclink-dev` 遗留 overlay 或共享其 Release 状态。

## 完成标准

一次开源发布只有同时满足以下条件才算完成：

- `main` 包含唯一版本提交，`vX.Y.Z` 指向该提交。
- GitHub Actions 全绿。
- arm64 DMG、checksums、build record 和 Manifest 齐全，且不存在 ZIP 资产。
- 签名、公证、staple、Gatekeeper 和 Manifest 反向验证通过。
- 工作流已自动创建公开稳定 Release，公开 API 可见版本与四项资产。
- 发布后的 Apple Silicon 安装与应用内更新反馈已记录；它们不阻塞公开，但发现问题必须发
  更高版本修复。

## Apple 票据网络中断的有界恢复

2026-11-07 补齐：v0.1.130 曾在 App 和 DMG 的票据阶段遇到 Apple CloudKit
`NSURLErrorDomain Code=-1005`，即使公证已 Accepted，也会以 staple 错误 68 失败。
Release runner 现在通过 `release-tools/scripts/release/bin/xcrun` 调用窄范围适配器；
所有非 `stapler staple/validate` 命令直接委托绝对路径 `/usr/bin/xcrun`。

仅当这两个票据命令同时返回 68 且输出明确包含 -1005 网络中断证据时，才按
10、30、60 秒退避，最多执行四次；每次票据调用限时 45 秒。超时、未知票据、
拒绝、签名错误或其他退出码立即失败，不以错误 68 单独推断可重试。
四次仍失败则保留非零退出码并阻止公开，不重新签名或重复提交公证来掩盖失败。

该适配器只进入隔离的正式发布 runner，不打进 App，也不在用户设备使用。
App 的 electron-builder 内部 staple、DMG staple/validate 和最终校验均经过同一入口，
Developer ID、公证提交、Gatekeeper、身份、Manifest 与资产校验全部保留。
行为回归通过 `pnpm verify:release` 覆盖；最终有效性以真实正式工作流和公开资产为准，
测试通过不能提前声明已发布。

提交前的隔离工作树完整 `pnpm verify` 通过：69 项发布回归、427 个测试文件、
3,631 项测试通过、10 项跳过；类型、Lint、格式、构建和工作流 YAML 解析通过。
这些是工程验证结果；Apple 实际票据服务仍可能持续不可用，重试耗尽时继续阻止发布。

适配器以 Git `100755` 可执行模式入库，runner 的启用步骤不改变工具检出内容。
补齐该断言后的 70 项发布回归通过；此前等待中的 CI 已主动取消，未创建新版本 Tag。
