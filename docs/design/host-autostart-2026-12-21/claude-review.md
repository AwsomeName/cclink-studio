# Claude 审稿 · 主机重启后远程仍可用

审的是 agy 写的 [README](README.md) 和 [原型](index.html)。原型里修了一处矛盾：模拟重启后，已保存但未运行的中转入口被当成“尚未开启任何远程入口”。

## 核实过的事实

- CodexHost 0.35.1 自启写 `~/Library/LaunchAgents/ai.bytepioneer.codexhost.autostart.plist`，只有 `RunAtLoad`，二进制里没有 `KeepAlive`。也就是说只在登录时拉起一次，不负责崩溃后重启。登录后崩溃由谁再拉起，CodexHost 文档没写，不能承诺“一直在线”。
- 自启要求 npm 安装时注入当前 Node 路径（`npm autostart requires the current Node path`）。所以只能通过已核验的 `node <cli> autostart ...` 调用，`_npx` 临时缓存不能写进登录项。agy 这条判断正确，[codexhost-desktop-install.ts](../../../src/main/codexhost/codexhost-desktop-install.ts) 确实接受 `_npx` 正在运行的实例。
- CCLink 托管：[cclink-agent-host-service.ts](../../../src/main/agent-host/cclink-agent-host-service.ts) 的 `initialize()` 在 Studio 启动时按已保存的 `enabled` 后台拉起，所以“只要 Studio 起来就会恢复”成立。
- Studio 电脑配对：[pairing.ts](../../../src/main/studio-pairing/pairing.ts) 只持久化勾了“记住”的设备，启动后恢复共享监听。AI 授权本来就是单次的，重启后一定要被控端有人点允许。
- Studio 代码里没有 `setLoginItemSettings`，目前完全没有登录自启。
- 现有两份已确认设计写明“不随 Studio 自启、不改系统开机项”（[codexhost-launch](../codexhost-launch-2026-12-19/README.md)、[配对](../codexhost-studio-pairing-2026-12-19/README.md)）。本方案改的是已确认边界，需要用户明确拍板，确认后要同步改这两份文档。

## 真正解决了什么

- 被控机重启后，有人登录了桌面，但没去打开 CodexHost 或 Studio：这种情况能自动恢复。这是唯一被解决的场景。
- 打开自启的入口从终端命令变成设置页里一个开关，状态由 CodexHost 自己持有，Studio 只投影。没有新增状态所有者。

## 没解决、只是换了个说法的

- **休眠比重启更常见。** macOS 默认会睡眠，睡着时什么都连不上。自启对此无效。这个问题用户可能更常遇到，稿子只用一句话带过。
- **开了 FileVault 的 Mac，重启后必须有人输密码。** 这时“自动恢复”仍要人到场。本机 FileVault 是关的，但这不是普遍情况。
- **配对通道的 AI 永远需要被控端有人点允许。** 重启后只能自动恢复只读目录，远程对话恢复不了。

## 真正的挑战（按严重度）

1. **Studio 登录自启的副作用没评估。** Studio 一启动就会恢复工作区、标签页和内嵌浏览器，可能还有 Terminal 和 Agent 会话。被控机无人值守时开机弹出完整工作台，代价是什么、会不会自动跑东西，稿子没查。要回答：登录自启时是否跳过工作区恢复，只起远程相关服务？如果跳过，又是一种启动模式，生命周期会分叉。
2. **开发态和本地包会注册错误的登录项。** `pnpm dev` 下调 `setLoginItemSettings` 会把 Electron 二进制注册成登录项。macOS 13+ 走 SMAppService，未签名的本地包可能返回 `requires-approval`。必须限定只在正式签名包里可用，其余显示“不可用”。
3. **状态表过重。** 列了 14 种状态，其中 Linux 和 systemd 相关的几种，在 Studio 只在 darwin 启用这些功能的前提下本轮用不到。`conflict` 是新造的状态，现有安装核验已经覆盖。建议页面只显示四种：已开启、已关闭、不可用（附原因）、未知。原因用一行文字说明。
4. **最低版本没核实。** 只知道 0.35.1 支持。应该先跑只读 `autostart status` 探测，不认识这个子命令就当“不支持”，不要写死版本门限。
5. **原型细节。** 被控端停在登录界面时，原型仍在显示被控端的 Studio 设置页，逻辑上不可能，应该只显示控制端视角。确认卡里直接写了 `codexhost autostart on` 命令名，对普通用户是噪音，可以收进“详情”。

## 建议的取舍

- 本轮只做 **CodexHost 登录后自启开关**：显示状态、同卡确认、开启后复核、能关闭，再加一条“休眠时连不上”的事实提示。对应 CodexHost 登录链接通道，也是用户最初问的那件事。
- **Studio 登录时自动打开** 单独决定。要做，就先回答挑战 1 和 2，否则配对和 CCLink 通道只放文字说明。
- 防休眠不做开关，只提示。
