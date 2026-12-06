# 第三方工具盘点与安装入口评估

> 状态：第一刀（检测与引导）与第二刀（Blender 一键安装）均已实现，并在真实 Electron 中验证。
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

| 级别           | 适用                       | 操作                                          | 工具                                              | 阶段   |
| -------------- | -------------------------- | --------------------------------------------- | ------------------------------------------------- | ------ |
| 1 受管         | Studio 分发、固定哈希      | 现有通道：安装、检查、修复、卸载              | A 类全部                                          | 已有   |
| 2 用户目录应用 | 官方签名、已公证的桌面应用 | 一键下载官方 DMG，校验后装到 `~/Applications` | Blender（试点）→ FreeCAD、KiCad                   | 第二刀 |
| 3 检测与引导   | 其余全部                   | 重新检测、选择路径、打开官网、复制安装命令    | FFmpeg、adb、git、Codex、agy；第二刀前的 2 级工具 | 第一刀 |

### 第 3 级的边界

- **adb 不做下载托管**：AGENTS.md 把“Android SDK 下载”列为不迁移范围。adb 只检测和引导；
  如需让 Studio 下载 platform-tools，先提 ADR。
- **FFmpeg 暂不受管**：要同时带 libx264 和 libass，静态构建来源和许可证需要单独评估。
- **git**：只检测，不触发 Xcode CLT 安装框；缺失时引导用户自己装。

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
  检测 Git 前先查 `xcode-select -p`，不会弹出命令行工具安装框。单个工具检测上限 45 秒，超时记为不可用。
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
- FFmpeg 一旦检测到就由视频模块缓存到重启，卸载后卡片仍显示就绪；与导出功能的现有行为一致。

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

## 后续

- **第二刀之后**：按同一目录格式推广到 FreeCAD（未公证时转为引导）和 KiCad（整目录拷贝）。
- **KiCad**：先实现 `.kicad_pcb` / `.kicad_sch` 查看与生产文件导出，再接入一键安装和
  “用到时”卡片。
- Windows / Linux：只做检测与引导。
