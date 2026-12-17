# 在这台 Mac 上用个人微信与 Studio

**单安装包方案**　[Mac 首次连接与同类项目对比](./single-app.md) · [连接流程模拟](./first-connection.html)

2026-12-17 · [打开本机选段原型](./local-reader.html) · [公开样本测试](./github/observations.json) · [GitHub 横向比较](./github/README.md)

**今天先用微信原文和 Studio 拟回复。未来优先验证 WeFlow 的限权 MCP，需要群成员和持续增量时再选 TraceMemo。** 两款工具各自有可取的接口，但这台机器当前都没通过默认启动评估。以下对首次连接的分析来自签名、发布包和版本源码，没有在个人微信上试取数据或收发消息。

## 三套方案，按本机落地次序

### 1　原生微信 + Studio 选段

立即试用可以直接将几段微信原文贴到 Studio 普通对话。需筛选历史时，用浏览器打开[选段页](./local-reader.html)，载入解压后的聊天记录 TXT、Markdown 或粘贴原文。搜「周四」并勾选，再搜「周五」追加。右侧检查已选原话，复制给 Studio，让 Agent 列证据并单独拟一条可发送的回复。回原私聊或群核对对象，由本人发送。需要群成员、其他好友、以前的聊天时，在原版微信查找和补充。

多个批次可以通过 [WeChatBridge 的「沉淀到文件夹」](https://github.com/freestylefly/WeChatBridge/blob/main/USAGE.zh-CN.md)保留原始包和 Markdown。需具备相应分享扩展。选段页本身不依赖该扩展，只打开文本。微信原生分享菜单未在该账号实测。没有通讯录同步、后台监听、原群自动回发，不能仅靠选段推断谁没说话。原文可能包含引用、转述，需对照原群。

**已验证**　在 Chrome 用虚构对话加载 4 条、搜索命中 2 条、排除未选内容、重新加载两条带多行及 HTML 字符的 TXT，确认没有执行聊天内容、旧勾选已清除。1250 和 390 像素宽均无横向溢出。清空后原文和提示内容为空，测试过程无外部请求。页面只生成提示词，不内置模型。未测试系统剪贴板写入和真实模型回复。粘贴给联网模型后，所选原文可能发给模型服务商。

### 2　WeFlow-Lite 1.6.0 + Studio 本机 MCP

**适用前提**　已有通过信任核验的独立 WeFlow 环境，能直接看到目标账号的消息，或者今后发布了适配本机的可靠首连方案。现有记录如果只有导出的 Markdown，可以直接用方案 1。没有这些条件时，不推荐在当前主号上从零初始化。

核对了发布 ZIP 中的数据集成中心、MCP 服务标志和错误文本。[Mac 受支持架构](https://github.com/hicccc77/WeFlow/blob/v1.6.0/apps/desktop/src/main/lite-runtime-service.ts#L44-L52)含 darwin arm64。[引擎检查](https://github.com/hicccc77/WeFlow/blob/v1.6.0/apps/desktop/src/main/integration-main.ts#L20-L28)仍要求运行组件支持对应能力。实际启用后还得看授权工具列表，不能按网站旧版介绍推断 Lite 支持实时推送。

**已有可用数据时的连接步骤**

1. 在独立 WeFlow 中选中目标账号，核对一个老私聊和一个群的最近消息及一条跨月旧消息。选「[数据集成中心 → 添加应用](https://github.com/hicccc77/WeFlow/blob/v1.6.0/apps/desktop/src/renderer/src/features/integration/IntegrationPage.tsx#L77-L113)」。建议先给 Studio 1 天，只选这两个会话，勾选会话列表、消息分页、会话内消息搜索。不给导出。需要查从未聊过的好友时才单独加「账号联系人」，该项覆盖账号通讯录，不受这两个会话的限制。
2. 开启本机服务，按面板实际地址配置。默认端口 17870，[Streamable HTTP](https://github.com/hicccc77/WeFlow/blob/v1.6.0/apps/desktop/src/main/integration-http.ts#L139-L190) 路径为 `/mcp`，默认 URL 为 `http://127.0.0.1:17870/mcp`。通过 Bearer 请求头鉴权。凭据由对应 CLI 的用户级配置管理，避免粘进提示词或项目配置。客户端只连本机服务。若显示 INTEGRATION_RUNTIME_REQUIRED，当前运行组件还不支持。
3. 使用包含 [ADR 0064](../../decisions/0064-native-cli-mcp.md) 的 Studio 本机 Codex 或本机 Claude 普通对话。在严格模式下请求列出获准会话，再调用 `messages_search` 查「交期」，用 `messages_list` 补前后文，给出原话、时间、会话名与建议回复。工具名由[源代码](https://github.com/hicccc77/WeFlow/blob/v1.6.0/apps/desktop/src/main/integration-http.ts#L170-L180)把操作名中的点转为下划线。若未发现工具，先检查授权、当前账号、引擎状态和 CLI 配置。
4. 用第三个未授权会话验证拒绝，撤销授权后再查一次。校验切换账号时停止。这里 Agent 能按需读并展示结果，独立会话列表、持续监听、群成员全表和自动发送没有在 Studio 实现。[公开操作表](https://github.com/hicccc77/WeFlow/blob/v1.6.0/apps/desktop/src/shared/integration.ts)没有发消息的操作。仅查已授权群时，不应为方便搜索额外开放整本通讯录。

### 3　TraceMemo 2.7.3 + 本机只读查询服务

**适用前提**　已有可信、能读取目标记录的 TraceMemo，尤其适合要查群成员、历史及增量的人。若只有已有导出文件，直接用离线方式即可。没有完成连接时，这条路线比 WeFlow 多一层接入工作。

- [默认本地 HTTP 接口](https://github.com/Wxw-Gu/TraceMemo/blob/v2.7.3/docs/agent/api.md) 在 `127.0.0.1:6131/api/v1`。拟做独立只读 MCP 服务，只开放健康状态、联系人、群、最近会话、指定会话历史、群成员快照和成员统计。群成员统计应保留数据时效与完整度标记，当前成员和历史发言者分开显示。接入前可先用现有离线导出。
- 查询服务按用户选定的账号、会话和时段给结果。[原 Token](https://github.com/Wxw-Gu/TraceMemo/blob/v2.7.3/docs/agent/api-security.md) 还可写入和发信。不要把它直接给模型。独立服务需要隔离凭据，完全访问权限下的同用户进程不能靠提示词隔离。暂时做不到时只处理离线副本。独立软件自行使用的系统凭证设施不要引入 Studio。
- 新消息使用 `events/messages` 触发刷新，睡眠或重连后用 `chatlog` 按会话回补。测试断线超过 5 分钟、单群超过 100 条、新好友首次来信。[Mac 2.7.3 问题 #91](https://github.com/Wxw-Gu/TraceMemo/issues/91) 报告新会话在列表可见但历史临时为空。此时显示待同步，暂停给出「无人需要回复」之类的结论。
- [Mac 发送组件说明](https://github.com/Wxw-Gu/TraceMemo/blob/v2.7.3/docs/development/mac-wechat-send-capability-integration.md)要求独立组件及设备授权。本次公开 arm64 ZIP 未找到文档列出的 Mac 发送主程序及动态库。不能仅凭有发送端点就承诺可以代发。方案里保留本人发送。

## 本机实查记录

| 项目 | TraceMemo | WeFlow-Lite |
|---|---|---|
| [Mac 版本对应表](https://github.com/gclm/wechat-mac-versions/releases) | 两者面对同一台 Apple M1，macOS 26.5.1，SIP enabled | 微信 4.2.0，构建 270390，对应 4.2.0.54。腾讯签名有效，系统评估通过 |
| GitHub 发布包 | [2.7.3 arm64 ZIP](https://github.com/Wxw-Gu/TraceMemo/releases/tag/v2.7.3)，197,964,578 字节 | [1.6.0 macos arm64 ZIP](https://github.com/hicccc77/WeFlow/releases/tag/v1.6.0)，225,940,388 字节 |
| SHA-256 与 GitHub 发布元数据一致 | `99d26df9e384379ed5219ef588434ae866beab4e76d0d915cbdde0976e5d0795` | `38d0141ecf5bca30c6be58a0aecdd6e7410df11d1b3895023563dc270ea76217` |
| 实际主程序 / 最低系统 | arm64 / macOS 12 | arm64 / macOS 13 |
| 签名与启动策略 | ad hoc，无 Team ID。codesign 严格验证通过，spctl 执行评估 rejected | 同左 |
| 首次自动连接 | [版本源码](https://github.com/Wxw-Gu/TraceMemo/blob/v2.7.3/src/main/key-service-mac.ts#L376-L392)和包内逻辑均在 SIP 开启时返回 SIP_ENABLED。[推荐微信版本](https://github.com/Wxw-Gu/TraceMemo/blob/v2.7.3/docs/user-guide/getting-started.md)为 4.1.13 系列 | [诊断表](https://github.com/hicccc77/WeFlow/blob/v1.6.0/apps/desktop/src/renderer/src/diagnostics.ts#L232-L234)和发布包均有 KEY_SIP_ENABLED，说明自动连接依赖附加微信进程。未运行原生引擎。包里两次出现 270390 都是其他长数字的一部分，不算兼容证明 |

[Apple 对启动检查的说明](https://support.apple.com/zh-cn/102445)与 [SIP 的作用](https://support.apple.com/zh-cn/102149)解释了两道不同的系统保护。签名评估被拒不等于应用有恶意，也不等于微信会封号。两个项目均未找到该微信构建上可重复的成功首连证据。只核对 ZIP，不外推 DMG、自行编译版或以后的版本。

**账号风险的证据。** [WeFlow #591](https://github.com/hicccc77/WeFlow/issues/591) 发生在 2026 年 3 月，有多人反馈警告或限制，作者将警告归因于首次获取数据库密钥。至少一条明确为 Windows 警告。不能把这些反馈当作 Mac Lite 1.6.0 的封号率，也不能套到 TraceMemo 上。[微信安全中心公告转载](https://xinwen.bjd.com.cn/content/s6b114699e4b0e42f8f03ae0e.html)点名通过脚本等操控微信实现异常自动回复、批量管理记录等。由本人主动选段、AI 拟稿、本人发送与第三方程序控制客户端要分开评估。

**Studio 版本差异。** 检查时 /Applications 中的 CCLink Studio 开源版为 0.3.2。本仓库包含普通本地对话继承 CLI MCP 的提交 ce38c3cc，首个包含它的本地标签是 v0.3.6。专用任务、Bot、内置 Claude、远程会话仍不继承。未修改已安装应用、系统安全设置、CLI 配置或微信账号，未测试两个真实服务的 MCP 握手。
