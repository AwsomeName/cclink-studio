# 只安装 Studio，个人微信能接到哪一步

[免关 SIP 的首次连接复核 · GitHub 检索结果与本机检查](./mac-first-run.md)

2026-12-17 · [首次连接交互原型](./first-connection.html) · [本机发布包验证](./mac.md) · [原生分享测试包和脚本](./github/README.md) · [本机 Vision 测试源码](./github/vision-sample.swift)

**决策建议**　把用户选中的聊天窗口和微信主动分享的记录带进 Studio，另设可关闭的微信通知提醒。全账号后台同步单独立项，在出现合适的授权数据源前不把它写成可交付功能。现有证据不支持直接打包 TraceMemo 来解决首次连接。

## 1. 用户如何验收

以下是拟议产品行为。原型用虚构数据模拟，未开发 Studio 功能。

| 真人动作 | 通过标准 | 失败时能做什么 |
|---|---|---|
| 干净 Mac 只安装 Studio，保留原版微信和系统保护。用系统窗口选择器指定一个聊天，等一条测试来信 | 聊天还在显示时，Studio 不切焦点、不代输入，显示可核对的新增文字和来源。能核对原图，主动生成拟回复 | 没有窗口则提示打开目标聊天。窗口有画面但读不出文字时允许手工选段。不能只看授权开关就报连接成功 |
| 选另一聊天、换号、关窗口、锁屏、撤权，再打开 | 无法确认同一会话时停止归档，新文字不混入旧会话。系统权限撤销后不再采集 | 原先确认保存的内容仍可搜索，用户重新选择后才恢复观察 |
| 允许微信横幅，在其他应用工作。让两个聊天同时来信，另试群免打扰、隐藏正文和连续相同消息 | 能识别来源时显示预览，隐藏内容时只显示提醒。来源不明丢弃。无横幅时不报告“零未读” | 对无法覆盖的群明确提示。不能用预览判断谁已经回复、谁需要追问 |
| 从原版微信向 Studio 分享私聊和群聊选段，再重复分享，测试重名、引用、两条内容完全相同的消息 | 能检查原文、附件和时间精度，重复的原包不重复入库，不同批次缺少稳定 ID 时提示可能重叠。用户可撤销导入 | 手工选择 TXT 或 Markdown。附件失败时单独提示，保留已有文字 |
| 对全量路径做额外挑战。微信窗口关闭，免打扰群内连续发 101 条，睡眠 10 分钟再醒来，另增一位好友 | 必须能按账号、会话、消息标识核对历史，包含遗漏回补和新联系人，再谈自动全量。必须另外验证未发言成员和从未聊天的好友 | 当前推荐的三种输入无法通过这一关。如果这是上线硬要求，先不投入正式微信收件箱开发 |

## 2. 为什么封装 TraceMemo 没解决首次连接

本机 Apple M1、macOS 26.5.1、微信 4.2.0.54（270390），SIP 开启。复核当日 GitHub 最新发布仍为 2.7.3。将独立进程放进应用包可减少安装步骤，但有四个独立条件。

1. **应用信任和交付许可**。前次检查两个 ZIP 中应用的 ad hoc 签名均被本机默认执行评估拒绝。自有源码可走 Studio 的签名与公证。核对 [TraceMemo 版本树](https://github.com/Wxw-Gu/TraceMemo/tree/v2.7.3)、[package.json](https://github.com/Wxw-Gu/TraceMemo/blob/v2.7.3/package.json) 和 main，未找到授权整体复制、修改和分发的通用许可。GitHub 许可证字段为空。[GitHub 的许可说明](https://docs.github.com/zh/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository)解释了公开可读与再发布权的差别。[原生库目录](https://github.com/Wxw-Gu/TraceMemo/tree/v2.7.3/resources/wcdb/macos/arm64)有预编译库，需另核其来源、对应源码和分发条件。不能把 Tencent WCDB 自己的许可延伸到所有封装库。未取得明确的 GPL-3.0-only 兼容授权之前，建议按行为独立设计，不复制上游实现。
2. **数据目录访问**。[上游 Mac 说明](https://github.com/Wxw-Gu/TraceMemo/blob/v2.7.3/docs/platform/macos.md)把文件权限、系统保护分开解释。即便用户能选择数据目录、应用能读到文件字节，也仍需受支持的内容访问方式。授予完全磁盘访问权限并不能提供明文消息。
3. **首次内容访问**。[2.7.3 的 Mac 分支](https://github.com/Wxw-Gu/TraceMemo/blob/v2.7.3/src/main/key-service-mac.ts#L376-L392)在 SIP 开启时直接停止自动首次获取流程。上次检查发布包也确认了这一判断。[适配说明](https://github.com/Wxw-Gu/TraceMemo/blob/v2.7.3/docs/user-guide/getting-started.md)重点是 4.1.13。将代码搬到 Studio、给 Studio 签名、更换 MCP 或监听文件变化都不改变该条件。没有找到同时保留系统保护、只使用腾讯原版、适配本机构建的全账号可读方案。已连接的老用户案例不能证明干净 Mac 可首次使用。
4. **持续同步**。[监听服务](https://github.com/Wxw-Gu/TraceMemo/blob/v2.7.3/src/main/services/message-listener-service.ts#L357-L484)收到原生变化事件后才回读对应会话、去重和投递。v2 事件带会话标识时会合并多个待查会话，旧事件无标识时只回读最近活跃会话。不能只看文件头的旧注释。[接口文档](https://github.com/Wxw-Gu/TraceMemo/blob/v2.7.3/docs/agent/api.md)中 SSE 位于末端，单独复制它没有上游数据。默认回补最多 300 秒、每会话 100 条、20 个指定会话，全会话订阅不执行数据库回补。另有 [Mac 新会话空记录报告](https://github.com/Wxw-Gu/TraceMemo/issues/91)。即便合法获得引擎，仍需做断线核对。

**值得借鉴的部分**　把变化提示、查询原文、消重、断线补齐和 UI 投影分开。只有可信来源的稳定消息 ID 才能跨次确认同一条；截图编号和相同正文都不足以代替。直接内置时主进程管理采集和授权，Agent 可以不开，内部不必另开 HTTP 或 SSE 端口。

## 3. 同类项目逐项排查

下表中的 GitHub 项目用于比较技术路径，未安装其软件。证据按版本源码、维护者说明和用户个案区分。未找到匹配案例不等于未来版本一定不行。

| 路线与项目 | 实现证据和取舍 |
|---|---|
| [WeFlow-Lite 1.6.0](https://github.com/hicccc77/WeFlow/blob/v1.6.0/apps/desktop/src/renderer/src/diagnostics.ts#L232-L234) | Mac 诊断明确有 SIP 限制，公开接口需数据引擎先就绪。[许可](https://github.com/hicccc77/WeFlow/blob/v1.6.0/LICENSE)含非商业限制。旧版 [#591](https://github.com/hicccc77/WeFlow/issues/591) 有警告反馈，不能推算当前 Mac 版概率 |
| [wechat-team](https://github.com/Claudate/wechat-team)、[wechat-archive](https://github.com/honghaifeng/wechat-archive) | 前者仍沿用 TraceMemo 文档，后者明确列出系统保护限制。同类项目数量不能当作独立成功样本 |
| [wxkit 兼容性矩阵](https://github.com/liusheng22/wxkit/blob/main/docs/compatibility-and-risk.md)、[wx-cli](https://github.com/r266-tech/wx-cli) | “不动原件”仍可能涉及更改副本或额外客户端。前者记录的 Mac 明确构建为 4.1.9，作者明确写有安全检查风险。后者自述涉及系统口令和钥匙串，不符合 Studio 产品约束。均不推荐 |
| [agent-wechat](https://thisnick.github.io/agent-wechat/zh-cn/start/requirements/)、[腾讯 iLink](https://github.com/Tencent/openclaw-weixin/blob/main/src/channel.ts) | 新客户端从新 Profile 开始，手机历史不会自动补齐。腾讯通道仍声明 direct，可用于跟助手对话，不能替用户订阅原来的所有群 |
| [NotchNotify](https://github.com/jakobkollerup/NotchNotify/blob/main/Sources/NotchNotifyCore/Engine/AXObserverController.swift)（MIT） | 在用户授予辅助功能后观察系统通知横幅。macOS 26 可复用同一个横幅宿主，不能只等新窗口。只考虑被动识别，不移动、不关闭横幅。[已知限制](https://github.com/jakobkollerup/NotchNotify#known-limitations)包括系统合并和版本变更。尚未在目标微信上验证来源标识 |
| [wechat-priority-notifier](https://github.com/Ngaizean/wechat-priority-notifier)、[muse-intel-mac-bridge](https://github.com/LilMuh/muse-intel-mac-bridge) | 处理系统通知记录。前者需完全磁盘访问，后者说明群里有些 @ 只给提示没有原文。权限覆盖太广，不把读取系统通知库作为默认做法。另一个常被搜到的 cctice 仓库本次 GitHub API 返回 404，未计入可用证据 |
| [dustin573/wechat-mcp](https://github.com/dustin573/wechat-mcp/issues/1)、[Birdywen/wechat-cli](https://github.com/Birdywen/wechat-cli)、[wx-gui](https://github.com/dingliang/wx-gui) | 使用辅助功能读取或操控微信界面。第一个项目有人在微信 4.1.15 已授权时只见浅层控件。只考虑读取可见文本，不采用自动点击、切群、滚动或发送 |
| [Jev Jarvis](https://github.com/jev-chat/jev-chat-jarvis-mac)、[mac-wechat-mcp](https://github.com/849860605/mac-wechat-mcp) | 前者有浅深色截图识别实践和[控件缺失报告](https://github.com/jev-chat/jev-chat-jarvis-mac/issues/25)。后者明确真实发送者与消息识别未验收。图像变化也可能来自用户滚动、时间变化或图片加载 |
| [WeChatBridge](https://github.com/freestylefly/WeChatBridge)、[Dukou](https://github.com/qzz0518/Dukou)（均 MIT） | 最适合借鉴的历史入口。微信原生多选、合并转发、转发到其他应用。Studio 自带 Share Extension，可处理 ZIP、TXT 和附件，用户不必安装这两款应用。前者标明微信 4.1.13 起、每批至多 100 条。只取手动分享部分，跳过批量界面操作 |
| [WechatExporter](https://github.com/BlueMatthew/WechatExporter) | 从已有 iPhone 设备备份整理历史，和 Mac 微信登录无关。老版格式及授权需核查，仓库标示 GPL-2.0。既有 [26.3 可用反馈](https://github.com/BlueMatthew/WechatExporter/issues/212)也有 [26.3.1 Rosetta 崩溃报告](https://github.com/BlueMatthew/WechatExporter/issues/214)。不要求用户关闭备份加密，不作为实时数据源 |

## 4. 这台 Mac 的验证结果

- **系统实查**　macOS 26.5.1，SIP enabled，微信构建 270390。未发现微信应用包声明可供读取聊天的 AppleScript 字典。本轮微信进程运行中，检查进程已有辅助功能授权，窗口数量查询成功，结果为 0，应用级直接子项为 2，应用未隐藏。未读取任何名称、正文、私有数据或消息库，也没有操作微信。这仅代表当时没有可验证的聊天窗口。检查进程的授权不传递给 Studio。
- **本机离线实验**　用 macOS Vision 识别 8 条内存绘制的固定虚构文字，包含金额、数量、否定、两条相同「收到」、隐藏通知。1× 和 2× 各测浅色、深色，四次均取到 8 行，每次 7 行逐字相等。差异均为数字两侧的空格。每行位置预先已知，合成数据没有头像、引用、气泡重叠及真实滚动。此实验不测真实准确率或发送者归属。[脚本](./github/vision-sample.swift)无截屏、无微信依赖。沙箱内首次 Vision 返回 nilError，系统环境复测成功。
- **原型检验**　无痕 Chrome，1250 及 390 像素宽，验证四种窗口状态、四种通知状态、重复点击同一示例、生成样例回复和重置，未发出网络请求。未接模型、真实微信、系统窗口选择器或通知。
- **已有分享包实验**　[此前公开测试包](./github/observations.json) 100 条和 86 条样例含大量重复，按显示名和分钟做去重会丢失不同正文。发言者名单不代表完整的群成员和好友。

## 5. 一个安装包的产品边界

- 主进程拥有来源状态、授权范围、导入批次与可清除的本机索引。原始资料不进项目 Git、项目同步、持久 Agent 记忆或日志。UI 分开显示「已导入原文」「窗口识别」「通知预览」。只把本人选中的片段交给模型，告知可能出机。正常浏览无需模型。
- 通过 [Apple 单窗口选择器](https://developer.apple.com/documentation/screencapturekit/sccontentsharingpickermode/singlewindow)选定窗口，用 Vision 在内存中识别。窗口身份不代表聊天身份，标题、账号、会话不明确则停。现有 [Studio 录屏](../../../src/main/recording/window-recorder.ts)针对自有 BrowserWindow，不能直接充当微信读取器。禁止自动导入整屏。通知能力独立关闭，系统辅助功能权限范围广，拒绝时保留分享和窗口查看。
- [Studio 打包配置](../../../electron-builder.yml)已有签名辅助程序的先例。需独立签名并验证原生辅助程序和分享扩展，依照 [Apple 扩展数据共享说明](https://developer.apple.com/library/archive/documentation/General/Conceptual/ExtensibilityPG/ExtensionScenarios.html)处理宿主与扩展间的文件交接。验收全新安装、升级、扩展被禁用、Studio 未运行时分享，以及撤权清除。窗口观察和通知监听随 Studio 退出停止，不额外安装常驻软件。
- [项目个人 IM 边界](../../features/platform-automation.md)和[微信安全中心公告](https://xinwen.bjd.com.cn/content/s6b114699e4b0e42f8f03ae0e.html)都要考虑。提案不操作客户端、不代发、不要求修改微信或降低系统保护。任何后台观察能力应先明确产品授权范围、审查架构边界并确认原型。若必须支持完整后台同步，继续投资前要求候选方提供当前构建下干净首连演示、原版签名与系统保护不变的证据、断线补齐测试及可随 GPL 产品分发的权利。
