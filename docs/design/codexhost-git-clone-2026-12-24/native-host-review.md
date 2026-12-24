# 原版 CodexHost 能否直接完成首次克隆

2026-12-24 · Codex 实测，Claude Opus 5.6 和 agy 分别评审

**原版 Host 能启动 Git 并让 Git 直接下载。Studio 还不能把本机 GitHub 授权安全地交给另一台电脑完成一键克隆。** 两个结论的证据不同。

在同一台 Mac 上，独立测试程序通过原版 CodexHost 0.55.0 的 Web 接口新建草稿，打开该草稿的终端，让 Git 从需要认证的 HTTPS 测试仓库克隆。测试程序在 Git 要求认证时写入随机测试值。随后通过真实 Studio 的「检查并打开」进入子项目。没有改动 Host、安装接收器、上传凭据文件或让模型执行克隆。

这项结果推翻了此前“要完成克隆就得给 Host 加接收器”的判断。它没有解决跨机传递真实凭据的问题。开发版主机列表显示未添加电脑，本机也未找到可用的第二台已配对测试机。测试程序与 Host 使用回环 HTTP 和 WebSocket，Git 与测试源之间使用 HTTPS。**本次没有测试 Studio 到异机的加密链路。**

## 各入口实际能做什么

| 入口 | 观察结果 | 决定 |
| --- | --- | --- |
| Studio 现有 [Git 客户端](../../../src/main/codexhost/codexhost-client.ts) | 只接入 status、diff、log。原版包的 Web Git 方法表中也未找到 clone。 | 复用现有 Git 状态核验，不能把添加已有仓库当作首次克隆。 |
| `thread/start` 空线程 | 直接上传返回 `session/not-found`，创建终端返回 `gateway/lookup-not-found`。完成一轮后两者都曾成功，另一次终端仍报找不到会话。 | 不发送无意义的首轮消息来初始化项目。 |
| `/api/peer/v1/uploads` 加 `scope` | 65,536 字节随机文件与 Host 附件目录里的副本逐字节一致，项目目录为空。 | 附件上传能传文件，目标位置由 Host 管理。 |
| `/api/peer/v1/prompt` 加上传回执 | 会话投影包含附件路径，真实 Codex 回复了文件名。重复提交同一回执得到 `session/attachment-invalid`，原文件在本次检查时仍完整存在。 | 回执不能再用不代表文件已删除。不将凭据作为会话附件。未测长期保留时间。 |
| Web 的 `session/create` 草稿 | 无需发消息，按草稿 ID 上传成功。能在选定父目录创建终端，经 `/api/remote.mux` 收发终端数据，读到退出码并关闭终端。 | 优先研究这个独立于普通对话的入口。当前 [Studio Relay 适配器](../../../src/main/codexhost/relay-v2-transport.ts) 没有接入这组 Web 终端请求与双向流。 |

## 原生终端实测记录

最终联测采用本地提交 `fb39453e` 的 Studio 源码和本目录脚本。首次使用工作区构建时，全局搜索模块有两个未匹配的导出，导致工作台启动超时。改在临时副本复测，未改全局搜索代码。测试脚本将普通附件验证与克隆分开，附件没有参与 Git 认证。

| 检查 | 结果 |
| --- | --- |
| 正确测试值 | Git 退出 0。源站先返回一次 401，随后接受 6 个请求，返回 16,782,667 字节。16 MiB 随机文件逐字节一致，origin、分支、HEAD、工作树和 fsck 通过。 |
| 打开结果 | Studio 仅打开子项目，底栏分支为 `pilot`。远程状态回读 HEAD 为 `8e69b6b6a9d3d85d8c0e46a1b4960bcfaa299fb9`，与源仓库一致。 |
| 错误测试值 | 两次 401，Git 退出 128。预先创建的空目录还在。正式流程须识别本次创建的目录，重试不能覆盖用户文件。 |
| 同名目录 | 测试命令在创建目录时退出 73，没有访问源站，也没有发送测试值。 |
| 回显和文件 | 终端输出与抽查的 32 个项目文件及隔离 Host 日志中未检出随机测试值或 Basic 编码。终端列表最终为空。未检查所有日志、终端回放、抓包和崩溃转储。清理整套测试目录后才移除测试附件。 |

## 三方判断与产品建议

- **Claude Opus 5.6** 在原版服务代码中找到了 Web 终端入口，建议验证 Git 自身的密码提示。复核实测后明确反对只匹配提示文字就自动填入真实 Token。
- **agy** 核读原版附件存储、消费、会话与 Git 方法的代码片段，指出回执和文件生命周期不同。建议把触发动作放在用户已点击的「克隆并打开」上，避免额外聊天步骤。agy 首次调用的命令权限被无交互模式拒绝，随后直接阅读了代码片段。
- **Codex** 执行了上述实验。建议保留[原型](index.html)的选主机、父目录、地址、子目录和单次弹窗。由用户点击启动，远端 Git 负责下载。若保留 AI 协作，只向它展示任务号和进度。这个建议改变了原先由 AI 主动调用工具的分工，原版 Host 中的 `clone_once(taskId)` 未得到验证。评审方没有独立重跑实验。

**当前不应发送真实 Token。** 测试程序能同时观察测试源的 401 和终端的提示，真实 Studio 看不到 GitHub 服务器内部计数。提示文字无法证明接收者身份或回显状态。终端输入流本身会携带测试值。真实版本需要可验证的加密连接、受控的 Git 进程和独占且不回显的输入途径。如果原版 Host 无法提供这些保证，就需要专用的受限克隆接口。已连接 GitHub 也不能假定本机凭据自动缩小了权限。

[ADR 0085](../../decisions/0085-codexhost-workspace-git.md) 仍只允许 Studio 读取远程 Git。以上均为隔离兼容性实验。正式写入须另行评审，不能开放通用终端给模型或绕过现有授权。没有改动应用、权限、协议或交互原型。

## 验收与复现

产品验收仍需在两台配对电脑上分别走直连和 Relay，选择测试私有库，核对已连免填、未连只询问一次，验证下载在目标电脑完成，子项目来源和提交匹配。再核对伪造提示、第二客户端抢占、取消、断线后不重放、失败重试和残留清理。GitHub 智能 HTTP、LFS 与 GB 级仓库尚未实测。

本机复现需要 macOS、Node 22.22.2、Git、OpenSSL、项目依赖、已安装的 CodexHost 和可用的 Codex。以下命令只使用隔离目录与随机测试值。`--live-codex` 会为附件验证调用真实模型两轮，移除该选项可单独复现无 AI 的克隆与打开。`--offline` 仅限制 Studio 测试环境。

```sh
CCLINK_STUDIO_SMOKE_RENDERER_PORT=38757 node --experimental-transform-types docs/design/codexhost-git-clone-2026-12-24/native-host-proof.mjs --local-host-test --offline --live-view --live-codex
```

可查看[原生终端测试](native-host-proof.mjs)、[会话附件验证](native-attachment-check.mjs)、[Studio 打开与回读](studio-clone-check.mjs)和[早期自建接收器实验的更正](token-clone-feasibility.md)。
