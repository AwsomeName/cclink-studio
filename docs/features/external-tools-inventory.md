# 第三方工具盘点与安装入口评估

> 状态：第一刀（检测与引导）、第二刀（Blender 一键安装）、第三刀（Git、FFmpeg、adb、KiCad、FreeCAD）均已实现；真实验收情况见各节。
> 最后更新：2026-12-06。
> 关联：[组件管理配置页](component-management-settings.md)、[Runtime 组件与能力插件](runtime-components-and-capability-plugins.md)、
> ADR 0019（cclink-agent 冻结）、ADR 0022（本地默认 Codex）。

## 结论

Studio 已有“组件管理”页、首次进入时自动打开一次，以及一套固定版本、校验哈希、装到
`userData` 的受管安装通道。但它只覆盖 Studio 自己分发的组件；FreeCAD、Blender、FFmpeg、
adb、git、Codex、agy 等系统级外部程序各自在业务代码里探测，报错文案各写各的，
组件页看不到，也装不了。

做法是把组件管理扩成“所有第三方依赖的唯一清单”，不新建第二套安装系统：

1. **统一检测**：每个工具一个 detector，产出同一形状的状态（就绪／缺失／版本过低／损坏），
   由一个主进程服务持有；组件页、首次引导、业务页内提示都读这一份。业务里现有的分散探测
   收敛到这里，不再各自找路径。
2. **分级处理**：受管小组件沿用现有通道；大型桌面应用的一键安装放到第二刀；
   其余只检测和引导。
3. **三个入口共用同一张工具卡片**，只是出现的时机不同。

## 盘点

### A. Studio 受管组件（已有安装通道）

| 组件                       | 用途             | 现状                   |
| -------------------------- | ---------------- | ---------------------- |
| Claude Runtime 2.1.211     | 本地 Agent 备选  | 组件页可装、修复、卸载 |
| OCCT 0.0.23（WASM）        | CAD 转换         | 同上，随 App 有回退    |
| scrcpy server 2.3.1        | Android 投屏     | 同上，随 App 有回退    |
| agent-device Helper 0.17.2 | Android 语义操作 | 只下载，待宿主支持     |
| Kokoro TTS 模型（364 MB）  | 本地朗读         | 受管资源               |
| mihomo 1.19.34（56 MB）    | 代理内核         | 受管资源               |

### B. 系统外部程序（只在业务里探测，组件页没有）

| 工具                          | 用途                       | 现有探测                                                                                | 问题                                  |
| ----------------------------- | -------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------- |
| FreeCAD（FreeCADCmd）         | CAD 修改、产品造型核验     | `cad/freecad-detector.ts`：`/Applications`、Homebrew、`~/.local/bin`，设置里可填路径    | 不看 `~/Applications`                 |
| Blender                       | 产品造型                   | `cad/product-shape/service.ts`：`/Applications`、`~/Applications`、Homebrew 等 5 条路径 | 无设置路径、无版本                    |
| FFmpeg（需 libx264 + libass） | 视频渲染                   | `media-render-service.ts`：多路径 + `CCLINK_FFMPEG_PATH`                                | 只在渲染时报错                        |
| adb                           | Android 真机               | `android/adb-bridge.ts`：SDK 目录、Homebrew、PATH                                       | —                                     |
| git                           | 项目同步、备份、文章来源   | `git-backup/git-executor.ts` 有 `detect()`；其他处直接调用 `git`                        | macOS 首次调用可能弹 Xcode CLT 安装框 |
| ssh                           | Git SSH 同步               | `git/git-transfer.ts`、`git-fast-forward.ts` 经 git 调用                                | 系统自带，只需在诊断里可见            |
| Codex                         | 本地默认 Agent（ADR 0022） | `codex-app-server.ts`；`compute-slots/local-slot-adapter.ts` 又探测一次                 | 重复探测，需收敛                      |
| agy（Antigravity CLI）        | ACP Agent                  | `local-acp-backend.ts`；`local-slot-adapter.ts` 又探测一次                              | 同上                                  |
| KiCad（kicad-cli）            | 电路查看、检查、生产文件   | 未接入                                                                                  | `.kicad_pcb` 查看链路尚未实现         |

**明确排除**：chatcc（ADR 0019 已冻结、默认关闭）；`osascript`、`ps`、`sandbox-exec` 等
系统内建命令；随 App 打包的原生模块（node-pty、sherpa-onnx 等）。

本机实测（2026-12-06）：有 git、ffmpeg、agy；无 adb、codex、claude（系统版）；
KiCad 10.0.8 已由用户用 brew 装好（需要管理员密码，用户自己输入）。

## 分级处理

| 级别           | 适用                       | 操作                                          | 工具                              | 阶段   |
| -------------- | -------------------------- | --------------------------------------------- | --------------------------------- | ------ |
| 1 受管         | Studio 分发、固定哈希      | 现有通道：安装、检查、修复、卸载              | A 类全部                          | 已有   |
| 2 用户目录应用 | 官方签名、已公证的桌面应用 | 一键下载官方 DMG，校验后装到 `~/Applications` | Blender、FreeCAD、KiCad（整目录） | 二、三 |
| 2' 命令行工具  | 有 Developer ID 签名的 zip | 一键下载，校验后装到 Studio 的 `userData`     | FFmpeg、adb（ADR 0044）           | 第三刀 |
| 2'' 系统安装器 | 操作系统自带的安装程序     | 调起系统安装窗口，用户在窗口里确认            | git（Apple 命令行工具）           | 第三刀 |
| 3 检测与引导   | 其余全部                   | 重新检测、选择路径、打开官网、复制安装命令    | Codex、agy、Wrangler              | 第一刀 |

### 第 3 级的边界

- **adb**：[ADR 0044](../decisions/0044-adb-platform-tools-one-click.md) 只对 platform-tools 例外，
  仍不做 SDK Manager、AVD、模拟器。
- **FFmpeg**：用 Martin Riedl 的静态构建（同时带 libx264 与 libass，GPL，Developer ID 签名）；
  Studio 本身是 GPL-3.0，且由用户点击后自行下载，不随包分发。
- **git**：检测仍不触发 Xcode CLT 安装框；只有用户点“安装 Apple 命令行工具”时才调起。
- **Codex、agy**：有各自的安装器和账号登录，仍只检测和引导。
- **Cloudflare Wrangler**：按[官方安装说明](https://developers.cloudflare.com/workers/wrangler/install-and-update/)使用项目开发依赖。组件管理复用外部工具卡片和 `ExternalToolService`，仅在当前普通本地项目根目录核对 `node_modules/wrangler` 的包名、版本、命令入口及 `.bin` 启动文件。项目副本损坏时提示重新安装。没有项目副本时，单独标明可识别的 PATH 中的 npm 安装。不会运行项目代码、自动下载、传递 Cloudflare 令牌或改变[云服务](cloud-services.md)的审批流程。

  卡片根据项目根目录的 `packageManager` 和锁文件选择 npm、pnpm、Yarn 或 Bun。首次添加使用开发依赖命令，已有声明时恢复项目依赖。未指定包管理器且没有锁文件时默认 npm。配置冲突时暂停提供命令，仍按明确声明的包管理器判断版本。没有明确声明且不同包管理器会选中不同版本时，卡片显示不可用。复制前重新检测，命令变化时需重新核对。Studio 不执行安装、升级或卸载。

  npm 项目优先读取 `npm-shrinkwrap.json`，其次读取 `package-lock.json`。对 v2 和 v3 锁文件核对根依赖声明及 Wrangler 锁定版本或本地目录链接，对 v1 核对 Wrangler 版本。匹配时提供 `npm ci` 并提示会重建整个 `node_modules`。不匹配时提供 `npm install` 并提示可能更新锁文件。

  pnpm 项目核对 `pnpm-lock.yaml`（格式 6.0、9.0）中的根项目依赖声明和 Wrangler 锁定版本或本地路径，不检查其他子项目及传递依赖。匹配时提供 `pnpm install --frozen-lockfile`，不匹配时提供 `pnpm install --no-frozen-lockfile` 并提示可能更新锁文件。npm 和 pnpm 的锁文件读取失败或需要核对的部分无法解析时暂停提供恢复命令。Yarn 和 Bun 仍按锁文件是否存在选择恢复命令。

  检测按根目录 `package.json` 的直接依赖核对实装版本，缺少直接依赖时才使用 `peerDependencies`。同一包有多处声明时，npm 按开发、可选、常规依赖的顺序取第一项，pnpm 按可选、常规、开发依赖的顺序取第一项。`link:` 必须指向同一份包清单。`file:` 除目录链接外也支持安装副本，会核对源包和副本的包名、版本与入口脚本内容。锁文件用于选择恢复命令。无法静态核对的声明（如 `latest`）或非标准启动脚本显示不可用。

  项目安装和 PATH 安装共用包清单、入口和 Node 检查。入口须包含 Node 启动行和非空脚本正文。入口或清单指向 `wrangler-dist/cli.js` 时，检查该文件是否可读并有内容。按启动器实际分支核对同目录、绝对路径或 PATH 中的 Node，静态检查执行权限、文件头及 Node 内置模块或动态链接特征。无法核实的程序和自定义包装脚本显示不可用。检测不运行项目代码，不验证 Node 版本、登录和服务连通性。

  验收时打开一个已声明 Wrangler 的项目，在「设置 → 组件管理 → 外部工具」核对命令，安装后点「重新检测」，对照包管理器报告的版本及路径。依次改成不兼容的版本声明、删除启动器的目录初始化、让启动器提前退出或改指其他版本，每次重新检测都应显示不可用，恢复后应重新就绪。项目已声明但尚未安装时应显示未安装。仅无项目依赖时查询本机 PATH，跳过其他项目的 `.bin`（包括目录或命令软链接）和无法核实的启动器，显示首个可核实的 npm 安装。

  在临时 pnpm 项目中保留旧锁文件，给 `package.json` 增加 Wrangler 的 `file:` 目录依赖。确认卡片提示可更新锁文件，执行推荐命令后重新检测，应显示就绪并恢复冻结安装命令。为同一工具添加与开发依赖不同的 peer 范围，状态应仍按开发依赖判断。分别清空测试入口、把 `.bin/node` 换成目录或普通可执行程序，重新检测应显示不可用。还原后重新检测应恢复就绪。

  用临时项目复查官方安装时，依次移走 `wrangler-dist/cli.js`、让启动器找不到 Node 或选中损坏的 Node，重新检测应显示不可用，还原后应恢复就绪。在明确使用 npm 的项目中加入另一种锁文件，版本不匹配的状态应保持不变，复制命令按钮应隐藏。仅保留尚未记录 Wrangler 的 npm 锁文件时，应提示 `npm install`，同步后才提示 `npm ci`。

### 第 2 级的约束

- **状态归属**：安装进度和失败原因归 `ExternalToolService`（外部工具事实的唯一所有者），安装收据由
  `UserAppInstaller` 写在 `userData/external-tools/receipts`。原设想归 `RuntimeComponentManager`，
  实现时改为此处：后者管理装进 `userData` 的受管组件，生命周期（随 App 回退、使用租约）不同；
  两者不共享状态，没有第二个所有者。
- **校验**：`update/mac-dmg-verifier.ts` 只认 Studio 自己的包名和发布者，不能直接复用；改为
  固定官方 SHA-256 → 挂载后对 `.app` 做 `codesign --verify --deep --strict`、核对固定 Team ID、
  `spctl --assess --type execute`；拷贝后的副本再验一遍。
- **挂载**：`hdiutil attach -nobrowse -readonly -noautoopen`，失败也必须 detach；遇到需要
  同意许可的 DMG 不自动处理，转为引导。
- **拷贝**：用 `ditto` 保留符号链接和签名；目标应用正在运行时拒绝覆盖。
- **卸载**：只卸载有 Studio 安装收据的副本，需二次确认；用户自己装的版本不动。
- **装坏的副本**（2026-12-07，经 agy 两轮评审）：KiCad、Blender、FreeCAD 的检测按顺序实跑每份副本
  （同一文件只跑一次，单份最多 40 秒，可随检测超时中断），用第一份能运行的；`/Applications` 里装坏的副本
  不会挡住 `~/Applications` 里能用的。FreeCAD 已知位置都坏时再查登录 shell 自己的 PATH，按顺序试遍所有匹配（前面一份坏的
  不会挡住后面 Conda/Nix 里能用的；不把 `/Applications/FreeCAD.app` 拼在前面，同一个 App 只试一次）。设置卡片每次实测，业务入口最多复用
  30 秒内的结论，一键安装或卸载后立即作废。
  安装目标位置已有副本时，只有“很快就跑失败、且既不是其他发布者也不是本地签名”的才视为损坏；
  检查超过 40 秒、指向别处的链接、不是文件夹的、能运行的副本一律不动；KiCad 这类整文件夹安装，
  文件夹里没有 `KiCad.app` 时视为用户自己的同名文件夹，也不动（有 `KiCad.app` 但装了一半的照常替换）。新副本校验通过后、移走前再复查一次
  （期间被修好、正在运行或安装被取消都会停止），再把旧的移到废纸篓，并写诊断日志 `[ExternalToolInstall]`。
  `/Applications` 下的副本 Studio 从不改动。实测：刚复制、从未启动过的 KiCad 首次运行要 14.6 秒
  （macOS 扫描 5 GB 程序包），所以单份上限定为 40 秒。
- **下载**：现有通道已支持 Kokoro 这类数百 MB 资源（解压上限对 Kokoro 特判为 450 MB），
  但缺断点续传、磁盘空间预检和下载主机白名单；GB 级应用要先补这三项。
- **逐个应用差异**：
  - Blender：单个 `.app`，签名规范，最适合试点。
  - FreeCAD：部分官方版本可能未公证，`spctl --assess` 不过时不安装，转为引导。
  - KiCad：DMG 是整个 `KiCad/` 目录（多个子应用、示例和库），必须整目录拷贝；
    `kicad-cli` 在 `KiCad.app/Contents/MacOS/` 下。
- **已实机验证**（2026-12-06）：装好的 `~/Applications/Blender.app` 不带隔离属性，
  `spctl` 结果为 `accepted / Notarized Developer ID`，Team ID 为 `68UA947AUU`（与目录一致），
  `Blender --version` 直接返回 5.3.0，未被 Gatekeeper 拦截。

为什么不调 Homebrew：没装 brew 的用户用不了；KiCad cask 会往 `/Library` 写文件，
必然要管理员密码，Studio 不能代输。用户已经用 brew 或手动装好的，检测直接识别，不重复安装。

## 三个入口

同一张工具卡片：名称、用途、状态、版本、来源路径（显示为 `~/...`）、操作（重新检测／
选择路径／打开官网／复制安装命令；第 2 级再加安装、卸载）。卡片是一个共享组件，
只接收工具 id 和就绪回调，状态全部来自统一检测服务的 IPC，业务页不各写一套。

1. **首次使用**：保留现有“首次进入打开一次组件管理页”的做法，是可关闭的普通 Tab，
   不做拦路页。不替用户预先勾选任何组件；本地默认 Agent 是 Codex（ADR 0022），
   缺 Codex 时提示安装，Claude 作为备选列出。
2. **用到时**：业务操作发现缺工具时，在原地显示这张卡片，而不只是一句报错；
   工具就绪后不用重开页面即可继续原操作。
3. **设置**：组件管理页同时列出 A、B 两类，A 类保持现有操作，B 类先提供检测与引导。

## 规则约束

- 检测、下载、校验、拷贝都在主进程；renderer 只发带工具 id 的类型化请求，不能传任意 URL、路径或命令。
  用户“选择路径”走系统文件选择框，由主进程校验后保存。
- 版本、下载地址、哈希写在随 App 发布的固定目录里，不做远程版本发现（与现有组件页一致）。
- 不调用 `sudo`、不代输密码、不碰钥匙串（NO_SYSTEM_KEYCHAIN）。
- 缺任何工具时只有对应能力不可用，工作台和其他能力照常启动。
- 诊断里每个工具显示命中路径（脱敏为 `~/...`）、版本、来源（受管／用户安装／系统）和失败原因。

## 第一刀：统一检测 + 设置页 + 一个“用到时”入口

范围：FreeCAD、Blender、FFmpeg、adb、git、Codex、agy 七项，只检测与引导，不下载安装。

1. 新增统一检测服务，收敛现有分散探测；FreeCAD 补上 `~/Applications`；Codex、agy 的
   两处探测合为一处。
2. 设置 > 组件管理增加“外部工具”分组，每行显示真实检测结果，可重新检测、选择路径、打开官网。
3. 选一个已有业务接入“用到时”卡片：优先视频导出缺 FFmpeg，或 CAD 修改缺 FreeCAD。

### 用户验收

1. 打开“设置 > 组件管理”，看到上述七项各一行，状态、版本和路径与本机实际一致
   （例如本机应显示 git、FFmpeg、agy 就绪，adb 缺失；Codex 若随 ChatGPT.app 安装也会显示就绪）。
2. 对缺失的工具点“打开官网”能跳到官方下载页；手动装好后点“重新检测”，行状态变为就绪。
3. 临时让 FFmpeg 不可用后发起视频导出，页内出现同一张卡片；恢复后点“重新检测”，
   不重开页面即可继续导出。
4. 七项全部缺失时 Studio 照常启动，工作台、编辑器、浏览器等其他能力不受影响。

### 第一刀实现与验证结果（2026-12-06）

- 统一检测：`src/main/external-tools/`，由 `ExternalToolService` 持有最近一次结果；每个工具复用业务自己的
  检测函数（`detectFreeCad`、`findBlenderExecutable`、`MediaRenderService.getRuntimeStatus`、
  `AdbBridge.discoverAdb`、`resolveCodexExecutable`、`probeAcpRuntime`），所以卡片与业务结论一致。
  检测 Git 前先查 `xcode-select -p`，不会弹出命令行工具安装框。单个工具检测上限 100 秒（每份副本最多 40 秒，前一份卡住时仍有余量检查后一份），超时记为不可用。
- IPC：挂在现有 `runtimeComponents` 契约下，只接受目录内的工具 ID；官网地址和安装命令写在
  `src/shared/external-tools.ts`，renderer 不能传 URL 或命令。路径显示为 `~/...`。
- 设置 > 组件管理底部新增“外部工具”，七张卡片；FreeCAD 支持“选择路径”（写入现有 `freecadPath` 设置，
  选 `FreeCAD.app` 会自动用包内的 FreeCADCmd）。FreeCAD 检测补上 `~/Applications`。
- “用到时”卡片接入两处：旧版视频工作台“预览与导出”、工作任务里的 AI 视频画面。
- 真实 Electron 验证（隔离 userData）：设置页七项与本机一致（Codex、agy、Git、FFmpeg 就绪，
  FreeCAD、Blender、adb 未安装）；单项重新检测、复制安装命令、伪造工具 ID 被主进程拒绝均通过。
  用 `sandbox-exec` 只对测试进程隐藏 ffmpeg-full 后，视频导出页出现 FFmpeg 卡片，显示“不可用”、
  实际位置和原因，导出按钮保持禁用。

- 恢复流程：测试中途在 `CCLINK_FFMPEG_PATH` 放入一个只回报版本和能力的替身 FFmpeg，点卡片“重新检测”后，
  旧版工作台的卡片消失、“导出成片”变为可用；工作任务 AI 视频画面（草稿任务）的卡片同样消失，
  恢复为“还没有成片”。截图证据未入库。

未验证与残余：

- 真实安装 FFmpeg 后的整段渲染没有在本轮重跑（替身只证明检测与界面恢复）。
- “打开官网”和 FreeCAD“选择路径”会弹出系统浏览器、系统文件框，没有自动化验证。
- Codex、agy 在算力槽（`compute-slots/local-slot-adapter.ts`）里仍有一份独立探测，尚未收敛。
- Electron 从 Finder 启动时 PATH 较短，只在 PATH 里的工具可能检测不到；与业务现有行为一致。
- FFmpeg 一旦检测到就由视频模块缓存到重启（第三刀已修：路径不存在时重新检测）。

## 第二刀：Blender 一键安装

用户能做的：在 设置 > 组件管理 › 外部工具 的 Blender 卡片（或任何显示该卡片的地方）点“一键安装（约 343 MB）”，
看到下载进度，可暂停、继续（接着下载），完成后自动重新检测为就绪，并显示“由 Studio 安装在
~/Applications/Blender.app”；之后可点“卸载”移到废纸篓。全程不需要管理员密码。

实现：

- 固定目录 `src/main/external-tools/user-app-catalog.ts`：Blender 5.3.0 macOS arm64，官方 URL、
  官方公布的 SHA-256、大小、Team ID。界面目录 `oneClickInstall` 的版本必须与之一致，否则不提供安装。
- 安装器 `user-app-installer.ts`：只允许 `download.blender.org`，禁止跳转；磁盘可用空间不足
  安装包 3 倍时下载前拒绝；`.part` 文件断点续传（Range），服务器不认 Range 时从头下载；
  60 秒无进展视为中断并保留已下载部分；校验见上；先拷到 `.Blender.app.cclink-partial` 再改名；
  目标位置已有 `Blender.app` 时不覆盖；卸载只处理有收据的副本，应用运行时拒绝，用 `shell.trashItem`
  移到废纸篓。
- 安装完成后先重新检测、再清除安装状态：卡片只在安装进行中轮询，最后一次轮询必须已带上新状态。
- 只支持 Apple 芯片 macOS；其他平台也会显示按钮，点击后在卡片上提示“目前只支持 Apple 芯片的 macOS，请打开官网手动安装”。

真实 Electron 验收（2026-12-06）：点“一键安装”→ 下载到 15% 时暂停 → 卡片显示“已暂停”→
点“继续安装”从 15% 接着下载 → 校验、复制 → `~/Applications/Blender.app` 出现；重启 Studio 后卡片为
“就绪 · Blender 5.3.0 · 由 Studio 安装在 ~/Applications/Blender.app”，有“卸载”按钮。该次验收发现安装完成后
卡片停在“未安装”（先清状态后检测的时序问题），已修复并补单测；修复后未再重复 343 MB 的真实下载。
卸载按钮未在真实应用中点击（用户要求保留 Blender）。

## 第三刀：Git、FFmpeg、adb、KiCad、FreeCAD

用户能做的（设置 > 组件管理 › 外部工具，或业务页里出现的同一张卡片）：

| 工具    | 按钮                  | 版本 / 来源                                                               | 装到                                      | 发布者 Team ID |
| ------- | --------------------- | ------------------------------------------------------------------------- | ----------------------------------------- | -------------- |
| Git     | 安装 Apple 命令行工具 | 调起 `xcode-select --install` 的系统窗口，用户在窗口里确认                | 系统（Apple 管理）                        | —              |
| FFmpeg  | 一键安装（约 27 MB）  | 9.1，ffmpeg.martin-riedl.de，官方页公布 SHA-256                           | `userData/external-tools/ffmpeg`          | `KU3N25YGLU`   |
| adb     | 一键安装（约 16 MB）  | platform-tools 37.0.3，dl.google.com（SHA-1 与官方仓库元数据一致）        | `userData/android-sdk/platform-tools`     | `EQHXZ8M8AV`   |
| KiCad   | 一键安装（约 1.3 GB） | 10.0.8 unified，downloads.kicad.org → s3.cern.ch（与 brew cask 哈希一致） | `~/Applications/KiCad`（整目录 7 个应用） | `9FQDHNY6U2`   |
| FreeCAD | 一键安装（约 578 MB） | 26.3 macOS 15 arm64，GitHub 官方 release（资产 digest）                   | `~/Applications/FreeCAD.app`              | `289DJRF23X`   |

实现要点：

- 安装器支持三种布局：单个 `.app`、整目录应用（KiCad）、zip 命令行工具。每个发布条目写明允许的下载
  主机，跳转逐跳手动跟随，任一跳出列表即拒绝（GitHub 会跳到 `release-assets.githubusercontent.com`）。
- 只校验复制出来的副本（改名前）：固定 SHA-256 已证明安装包是官方原件；在压缩 DMG 里对 FreeCAD 做
  深度签名校验要 5 分半，放到磁盘副本上快得多。应用做 `codesign --deep --strict`、Team ID、`spctl`；
  命令行工具做 `codesign --strict` 与 Team ID（Gatekeeper 不评估非浏览器下载的裸二进制）。
- 磁盘预检改为“安装包 + 安装后大小 × 2”；FreeCAD 标注最低 macOS 15，旧系统直接提示去官网。
- Git：服务先检测，已就绪就不调起系统窗口；调起后每 5 秒重新检测，最多等 60 分钟，可点“停止等待”。
- 业务侧使用：`AdbBridge` 原本就先找 `userData/android-sdk/platform-tools/adb`；`MediaRenderService`
  新增 Studio 安装的 FFmpeg 作为候选（排在显式配置之后）。
- 卸载后检测要能变回“未安装”：`AdbBridge` 和 `MediaRenderService` 原先找到路径后永久缓存，
  现在用缓存前先确认文件还在（真实验收中发现，已补单测）。

真实验收（2026-12-06，隔离 userData 的真实 Electron；三个下载经用户同意，验收后卸载）：

- **adb**：卡片“未安装”→ 一键安装（下载、校验、安装）→“就绪 · Android Debug Bridge 1.0.41 · 由 Studio 安装在
  …/android-sdk/platform-tools”→ 卸载 → 回到“未安装”。首轮发现卸载后仍显示就绪（`AdbBridge` 缓存），修复后重跑通过。
- **FFmpeg**：用 `sandbox-exec` 只对测试进程隐藏 ffmpeg-full，卡片“不可用”→ 一键安装 →“就绪 · ffmpeg 9.1”
  → 卸载 → 回到“不可用”（系统里只剩不带字幕滤镜的 FFmpeg）。
- **FreeCAD**：预置已下载的前 538 MB，Studio 真实续传最后 40 MB → 校验 → `~/Applications/FreeCAD.app`；
  公证通过、无隔离属性，`freecadcmd --version` 返回 26.3.0；重启后卡片“就绪 · 由 Studio 安装在…”，点“卸载”回到“未安装”。
  安装过程中因改源码触发了开发模式重启，脚本未能连续走完，安装本身完整（收据、签名均正确）。
- **KiCad**：本机已用 brew 装在 `/Applications/KiCad`，卡片直接就绪，不提供安装。安装链路用 brew 缓存的同一官方 DMG
  在临时目录里真实运行安装器（挂载、校验、复制、校验）：2 分 16 秒，`kicad-cli version` 返回 10.0.8，卸载成功。
  首轮发现 6 个编辑器是指向 `KiCad.app` 内部的符号链接，`--strict` 与 `spctl` 会拒绝，已改为只校验真实应用并要求链接留在目录内。
  未经过 Studio 自己下载 1.3 GB 的环节。
- **Git**：本机已装，卡片就绪；调起系统安装窗口的分支只有单测覆盖（已确认 `xcode-select --install` 在已安装时的提示能被识别）。
- 设置页 8 张卡片与本机一致；伪造的工具 ID 仍被主进程拒绝。

## 后续

- **KiCad**：~~实现 `.kicad_pcb` / `.kicad_sch` 查看与 Gerber/BOM 导出，并在那里接入“用到时”卡片~~ 已完成，见 [KiCad 查看与生产文件导出](kicad-view-export.md)。
- **adb“用到时”卡片**：Android 面板缺 adb 时显示同一张卡片（目前只在设置页）。
- FFmpeg 卡片就绪时不显示位置（视频模块的状态里没有路径），第一刀遗留。
- Windows / Linux：只做检测与引导。

## CodexHost

在 Apple 芯片 Mac 上，组件管理的「外部工具」中只有一张 CodexHost 管理卡，位于 Codex 下方。用户可直接进入或从「允许访问本机」定位到卡片。两个页面通过同一组 runtimeComponents 接口读取 ExternalToolService 的任务和结果。安装、暂停、继续、修复、更新和卸载都从该卡发起。已安装的兼容版本优先复用。运行中的服务与安装不匹配时禁止替换。

- [组件清单和校验](../../src/main/external-tools/codexhost-bundle.ts)固定 macOS arm64 的 @codexhost/cli 与配套平台包 0.55.0，以及 Node 24.24.0 的可执行文件、许可和 npm 文件。安装位置为当前 Studio 的 userData/external-tools/codexhost，不修改全局 npm、PATH 或登录项。
- 复用 UserAppInstaller 的下载续传、校验、暂存与收据。逐个核对固定 SHA-256，两个 npm 包再按 [npm 注册表签名规范](https://docs.npmjs.com/cli/v11/commands/npm-audit/#audit-signatures)用固定公钥校验包名、版本和实际 SHA-512。注册表签名证明包与注册表发布记录一致。CodexHost 原生程序为本地签名，另用 codesign 验证完整性。Node 使用[官方摘要](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt)、Apple 信任链和 Team ID。原有其他组件的签名要求保持不变。
- 沿用受限 tar 解包，不执行 npm 安装脚本。拒绝路径越界、链接和超限数据。完整树摘要按相对路径排序，每行依次写入路径、NUL、文件 SHA-256 小写十六进制及换行，再做 SHA-256。升级目录时同步核对包名、版本、大小、原始签名、摘要、文件数及启动器兼容性。桌面、Web 和登录项复用同一安装解析，每次使用受管版本前重新核验。
- 修复和升级只替换收据所指的同一目录，运行中或登录项尚在时保留现场。卸载移至废纸篓，保留用户的 CodexHost 数据。更新以 Studio 固定目录为准，不跟随 npm latest。
- 在已构建的开发版运行 `node scripts/codexhost-desktop-smoke.mjs` 检查入口和自装版本。加 `CCLINK_HOST_DOWNLOAD_SMOKE=1` 可在隔离目录验证真实下载和安装，不退出用户的 Codex。[原型与验收记录](../design/codexhost-component-2026-12-22/README.md)。
