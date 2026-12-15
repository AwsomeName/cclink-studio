# ADR 0059：CCLink Agent 在设置里下载，独立跟随 npm latest

- 状态：accepted（2026-12-15 用户确认）。Studio 侧已在分支 `feat/cclink-agent-host` 实现，未合并；真实配对、手机远程任务和正式安装包未验收。
- 日期：2026-12-15
- 负责人：CCLink Studio Maintainers
- 修订：[ADR 0008](0008-managed-runtime-resources.md) 的“只允许固定版本”和“下载的 JavaScript 一律不执行”，只对 `chatcc-agent` 一个包例外。
- 修订（2026-12-15）：用户明确不修改 Agent。删除“Agent 侧前置改动”，全部由 Studio 适配现有 npm 包。
- 不改变：[ADR 0019](0019-freeze-cclink-agent-runtime-unification.md)。Agent 不成为 Studio 本地对话的后端。

## 用户验收目标

> 在没有安装 Node 的 Mac 上，用户在 Studio 设置里打开“允许远程访问这台电脑”，粘贴手机 App 给的配对码。手机随后能看到这台电脑，并能发任务、改文件、开终端。之后 npm 发布新版 Agent，Studio 不发版，这台电脑也能更新并继续使用。关闭开关后不残留 Agent 进程。

## 问题

要让电脑被远程使用，现在得自己装 Node、执行 `npm install -g chatcc-agent`，再到命令行配对。

Agent 发版比 Studio 频繁：2026-08-09 至 08-29 共发布 11 个版本。随 Studio 打包会让每次 Agent 更新都等 Studio 发版。远程访问本来就需要联网，内置带来的离线可用没有价值。

已知事实（`chatcc-agent` 0.8.50，2026-12-15）：

- 开发环境的 Electron 43（Node 24.18）能以 Node 模式运行它的 `--version` 和 `status`，也能加载 Studio 的 `node-pty`。配对、远程会话和正式安装包未验证。
- npm 包不含依赖，但自带锁文件，列出每个依赖的下载地址和 SHA-512；安装脚本会在本机编译文件写入组件；`node-pty` 只从 npm 全局目录查找。
- 手机端的 `upgrade_agent` 会执行 `npm install -g`。
- 守护进程脱离父进程运行，状态固定在 `~/.chatcc`。
- 启动后会把脱敏的警告、错误和部分运行信息上传到 CCLink 云端。

## 决策

### 1. 默认关闭，按需下载

- Studio 安装包不含 Agent。用户打开开关后才查询 npm 并下载，未打开时不检查更新。
- 启用前说明：已配对的设备可以在这台电脑上执行任务、读写文件和使用终端；Agent 会上传脱敏日志；Agent 会自动更新。
- Agent 装在 `userData/agent-host/versions`，每个版本一个目录，不写入 npm 全局目录。

### 2. 跟随 `latest`

- 目标版本就是 npm 的 `latest`，不设单独的发布标签，也不需要 Studio 维护版本清单。
- 启用后，Studio 启动时和此后每 6 小时检查一次，用户也可以手动检查。
- 判断依据是“与 `latest` 不同”，不是“比当前版本高”。发布者把 `latest` 指回旧版时，Studio 随之降级。
- 新版自动下载；没有运行中的远程任务、终端和文件写入时才切换。无法确认是否空闲时按忙处理。

### 3. 校验与执行范围

- 包名固定为 `chatcc-agent`，来源固定为 `registry.npmjs.org`。界面和远端消息都不能指定包名、版本或地址。
- 下载后校验 npm 的 SHA-512 integrity 和包内名称、版本，限制大小、文件数、路径和链接。
- 不运行 npm CLI 和任何安装脚本。必需依赖由 Studio 按包内锁文件逐个下载并校验；没有锁文件、地址或 SHA-512 的版本不安装。
- Agent 只在独立子进程里运行，由 Studio 自带的 Electron 以 Node 模式启动，绝不加载进主进程、preload 或 renderer。`ELECTRON_RUN_AS_NODE` 不得传给 Agent 启动的其他程序。
- `node-pty`、文件写入组件和 Claude SDK 由 Studio 随安装包提供，每次启动前复制到 Agent 默认查找的位置。缺少某一项时只停用对应功能。文件写入组件的源码取自 npm 包（MIT），由 Studio 编译和签名。

### 4. 兼容检查与回退

- 切换前先运行新版的 `--version`，不能运行或版本不符就跳过，保留当前版本。
- 每次启动前先运行 Agent 自己的 `start` 检查，由它续期凭证并向云端核验。检查通过后，新版仍在 60 秒内连续两次退出且没有上线，就退回上一个版本，并跳过它，直到 `latest` 再次变化。
- 检查不通过（断网、云端故障、配对失效）只重试，不算新版损坏，不触发回退。
- 保留当前和上一个可用版本，其余清理。

### 5. 唯一更新者和生命周期

- Studio 托管时，Agent 不得自行升级或重启。Studio 用 `--require` 预加载一个很小的启动脚本，只在进程边界拦截 `npm` 和自重启：升级请求转给 Studio，并告诉手机“由 Studio 管理，会在空闲时安装”；重启由 Studio 执行。npm 包内容不改。
- 配对码通过标准输入传给 Agent 自带的 `pair` 命令，不进入命令行参数和日志。
- 启动脚本让 Agent 在与 Studio 的连接断开后自行退出，最多 20 秒。
- 空闲的判断：Agent 没有辅助进程以外的子进程，且最近 2 分钟没有收到消息。
- 第一版 Agent 随 Studio 启停。界面写明“退出 Studio 后不能远程访问”。开机自启和退出后常驻不在本次范围。
- 发现 `~/.chatcc` 已有正在运行的 Agent 时，不启动第二份，也不擅自停止它；提示用户选择继续自行管理，或停止后交给 Studio。沿用原有配对状态。
- 关闭开关会停止 Agent，但保留配对。解除配对和删除本机状态是单独的用户操作。

## 状态所有者

| 事实                               | 唯一所有者                      |
| ---------------------------------- | ------------------------------- |
| 是否启用、当前／上一个／跳过的版本 | 主进程 `CclinkAgentHostService` |
| Agent 子进程、切换与回退           | 主进程 `CclinkAgentHostService` |
| 下载的各版本文件                   | 主进程 `AgentPackageStore`      |
| 配对、凭证、远程会话               | Agent（`~/.chatcc`）            |
| 账号与设备授权                     | CCLink 云服务                   |

Studio 不读取或复制 Agent 的凭证，也不把它的远程会话写进本地会话。

## 依赖的 Agent 现有行为

Studio 依赖 npm 包的以下行为。某个版本改变它们时，可能需要更新 Studio：

- `cli.js` 的 `--version`、`status --json`、`start`、`pair`，以及 `index.js --daemon`；
- 包内 `npm-shrinkwrap.json`，以及 `node-pty`、文件写入组件的默认查找位置；
- 上线时输出的 `✓ Online as`；
- 在 `utility-worker.js` 中调用 npm，通过 `cli.js restart` 重启自己。

已知限制：Agent 没有关闭日志上传的选项，因此只在开启前告知用户。

## 备选方案

- **随 Studio 内置**：Agent 每次更新都要等 Studio 发版。放弃。
- **内置一份，再支持下载更新**：同时维护两种来源，而远程功能离线时本来就不可用。放弃。
- **修改 Agent，增加托管接口**：接口更稳定，但 Agent 是独立项目，用户不同意为此修改。放弃。
- **单独的 `studio` 发布标签**：能先验证再推给 Studio 用户，但多一个发布步骤。用户选择直接跟随 `latest`。
- **在用户电脑上执行 `npm install -g`**：依赖用户的 Node 环境，会运行安装脚本，也难以可靠回退。放弃。

## 风险

- **`latest` 上的问题会直接到达用户。** 自动回退只能发现启动失败，发现不了功能错误。发布者需要把 `latest` 指回旧版，或尽快发布修复版。
- **npm 发布权限等同于在已启用的电脑上执行代码的权限。** integrity 只能证明下载内容与 npm 一致，不能证明发布者可信。发布账号必须启用双重验证，并优先使用 CI 可信发布。
- Studio 依赖上面列出的 Agent 行为，没有接口承诺。启动类变化会被回退挡住，其他变化可能让个别功能失效。
- 新版可能改写 `~/.chatcc` 的数据格式，使旧版无法读取。这时回退无效。
- 下载、启动或更新失败只影响远程访问，不影响 Studio 本地能力。

## 迁移计划

不迁移现有用户数据。已全局安装 `chatcc-agent` 的用户保持原样，只有主动选择后才交给 Studio 管理。ADR 0018 的实验后端不使用本 ADR 下载的 Agent。

## 回收或复审条件

- `latest` 的坏版本影响到用户，且 Studio 无法自动恢复：复审是否改用单独标签或分批更新。
- 需要退出 Studio 后仍可远程访问：另行评审常驻方式和权限。
- 需要下载并执行第二个 JavaScript 包：另写 ADR，不得沿用本例外。

## 验证

- 自动测试：integrity 错误、缺依赖、路径越界、版本无法运行、忙时不切换、启动失败回退、坏版本跳过、`latest` 指回旧版、断网不回退。
- 正式签名安装包、未安装 Node 的 Mac：完成上面的用户验收目标。
- 从一个真实 npm 版本更新到另一个，配对仍然有效，Studio 版本不变。
- 已有全局 Agent 运行时不会出现第二份进程；关闭开关和退出 Studio 后没有残留进程。
- 未登录、断网、Agent 下载失败时，Studio 本地能力正常。
