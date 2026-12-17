# 原版微信在 Mac 上首次连接 Studio

2026-12-17 · [GitHub 检索快照](./github/mac-search-snapshot.json) · [此前两款发布包验证](./mac.md) · [单安装包设计与原型](./single-app.md)

**本轮结论**　允许正常的系统授权或扫码，保留 SIP 和原版微信，用户只装 Studio，无终端、重启、额外客户端或现成数据凭据。查到多种能保留 SIP 的方案，未找到同时满足这些条件、在本机构建上有证据覆盖通讯录、群与成员、本机多年历史、全会话新消息的实现。技术上不能把「SIP 开启」一概等同于所有程序均无法读取。此前对 TraceMemo 的判断仍然成立，它的自动首连分支在 SIP 开启时明确中止。

## 先用真实用户动作区分能力

1. 全新安装 Studio。保持 Mac 已登录原版微信。首次授权后，能找到一个从未私聊过的好友、两个同名群、一个从未发言的群成员。核对真实备注和身份。仅有最近会话和发言者不算通过。
2. 找到 Mac 原微信能搜到的一条两年前的消息及一条最近消息，核对发言人、群、时间、引用。只有手机才有的老消息另标来源，不混入 Mac 覆盖承诺。
3. 原微信不在前台，普通私聊、免打扰群和未打开的群同时收消息，包括一秒内连发三条、连续两次相同的「收到」。核对条数、顺序、原文、会话身份、是否破坏未读状态。
4. 睡眠 10 分钟、同一群收到 101 条，再恢复，逐条对账。随后测试新建会话、切换账号、微信升级、Studio 重启与撤权。任一步出现缺口都须标记范围，不能显示成完整同步。

这是建议的验收门槛。本轮未在个人账号上执行上述收发或聊天读取。

## 第一关在哪里

| 项目或项目族 | 新用户实际上经历什么 | 判断 |
|---|---|---|
| [TraceMemo 2.7.3](https://github.com/Wxw-Gu/TraceMemo/blob/v2.7.3/src/main/key-service-mac.ts#L376-L392)、[WeFlow Lite 1.6.0](https://github.com/hicccc77/WeFlow/blob/v1.6.0/apps/desktop/src/renderer/src/diagnostics.ts#L232-L234) | 先满足数据库读取条件，才有查询和订阅。前者有明确的 SIP 退出分支，后者有相应错误诊断 | 换成 Studio 安装包、签名或 MCP 都不会建立上游数据访问 |
| wx-cli-again 与同名分支 | 声称 SIP 可开、默认不改原件。首次仍依赖本地交互终端、管理员或开发者权限及敏感进程访问。后续复用本机状态，所以日常操作看似无感 | 不符合首连要求。[问题 #15](https://github.com/jackwener/wx-cli-again/issues/15) 是较早读取器在微信 4.2.1 上列表更新、正文滞后，作者表示新版已修复。该案例用来设计升级测试，不外推为当前版本必现 |
| wechat-memories、WeChatGroupExporter、wechat-text-exporter、wechat-exporter 等 | 有的把步骤包进图形向导，有的复用同一底层项目。可能涉及独立微信副本、重新登录、完全磁盘访问或开发工具。原安装包未改不代表首次运行环境未变 | [上游风险说明](https://github.com/GuobaPei/wechat-memories#风险)及[特定构建登录崩溃个案](https://github.com/labazhou2024/chatlog-keeper/issues/20)。不能用「免 SIP」代替账号和版本验证 |
| [群岛 Qundao](https://github.com/kiliter/qundao) 与 [Alpha](https://github.com/Alpha-zua/alpha-releases) | 群岛有群白名单、未读汇总和待办，但依赖独立 Alpha 服务。Alpha 文档涵盖通讯录、会话和新消息推送。Mac 用户报告过[首次等待登录](https://github.com/Alpha-zua/alpha-releases/issues/6)、[通讯录过大](https://github.com/Alpha-zua/alpha-releases/issues/32)与[服务退出](https://github.com/Alpha-zua/alpha-releases/issues/49) | GitHub 发布资产中 [0.3.5](https://github.com/Alpha-zua/alpha-releases/releases/tag/v0.3.5) 有 arm64 DMG，[0.4.1](https://github.com/Alpha-zua/alpha-releases/releases/tag/v0.4.1) 和 [0.5.0](https://github.com/Alpha-zua/alpha-releases/releases/tag/v0.5.0) 未见 Mac 安装包。不能把后续版本的通讯录修复当成已在 Mac 上验证。无现成可随 Studio 分发的引擎证据 |
| [wechat-local-mcp](https://github.com/cocohahaha/wechat-local-mcp)、[wechat-mcp](https://github.com/Popcornnnnnnnn/wechat-mcp) | 前者可用窗口识别，精确历史另需可读快照或已有授权数据；后者明确提到免 SIP 的 ZIP 导入 | 接通 MCP、导入离线资料和持续读取是三项不同验收 |
| [DSH 微信 BOT](https://github.com/panqing0313/dsh-plugin-weixin)、[腾讯通道](https://github.com/Tencent/openclaw-weixin/blob/main/src/channel.ts#L224) | 扫码建立本人与助手的会话，公开通道声明 direct | 能从微信控制 Studio，不会给 Studio 既有好友和群聊的读取权 |

**精确版本核对**　两条 GitHub README 检索分别使用 270390 和 4.2.0.54，返回 5 和 7 个仓库，合并去重 7 个。逐个核对仓库描述，均为增强插件、防撤回或对应移植分支。版本命中说明这些项目提过此构建，不能证明它们能以腾讯原版运行环境提供四类数据。项目范围及名字见检索快照。没有把这 7 个结果外推成整个 GitHub 的全部适配项目。

## 三个值得保留的方向

**1. 后台提醒。** [微迹](https://github.com/zen-xu/weiji)先检查系统通知访问，提示完全磁盘访问，授权后复查，可补扫系统仍保留的通知。作者明确记录会漏掉免打扰、前台会话、自发消息和被合并的通知。它的首次引导值得参考，磁盘权限过宽，不建议 Studio 默认采用。可优先验证 [NotchNotify](https://github.com/jakobkollerup/NotchNotify) 类横幅读取，需单独授权辅助功能。只显示能确认来自微信的提醒，不能推导联系人总数、未读总数或群完整原文。权限撤销即停。

**2. 会话侧栏及当前窗口。** [wechat-tail 的固定版本说明](https://github.com/DesolateYH/wechat-tail/blob/4ae0f5c3a6653b8caa099d51ed48c0e34e5d6604/README.md)称实测微信 4.1.13。[读取层](https://github.com/DesolateYH/wechat-tail/blob/4ae0f5c3a6653b8caa099d51ed48c0e34e5d6604/wechat_tail/wechat.py)依赖辅助功能列表。[变化识别](https://github.com/DesolateYH/wechat-tail/blob/4ae0f5c3a6653b8caa099d51ed48c0e34e5d6604/wechat_tail/diff.py)用群名保存前次预览，首次出现只建立基准，正文变化或未读增长才提示。作者报告只见前 13 个会话、长消息截断、每秒内的连发会合并、当前气泡不提供发言者和时间。自动重开窗口等行为不引入 Studio。

例子：群内先说“周四交货”，再说“取消，等确认”，最后说“收到”。另一个群内先说“周五交货”，再说“已确认”，最后也说“收到”。如果仅保留末条和未读数 3，前两条关键事实就已丢失。即便未读数准确，也不能让 AI 从预览还原交期。窗口缺文字时可以验证用户指定窗口的 Vision 识别，但它无法回填未展示的记录。

**3. 本机历史。** [Moect 1.4.1](https://github.com/mofan6/Moect/releases/tag/v1.4.1) 于 12 月 14 日首次发布 Mac 预览版，明确只支持既有未加密 iPhone 访达备份或已解密的微信 4.x 电脑备份，不直接连接正在运行的微信，也不支持微信「迁移与备份」专用包。作者仅在 CI 用演示数据验证。可研究离线输入格式，不要求用户关闭备份加密。更适合普通用户的是 Studio 自带原生分享扩展，参考 [微信流](https://github.com/freestylefly/WeChatBridge) 和 [渡口](https://github.com/qzz0518/Dukou)，仅对本人明确选中的片段提供可核对的历史。未包含的会话和未发言成员仍然未知。

## 本轮在这台 Mac 上实际检查了什么

- macOS 26.5.1，微信构建 270390，SIP enabled。微信进程在运行，检查进程已有系统辅助功能授权。没有索取新权限，没有读取聊天、联系人名称、账号、截图或数据库，未安装、启动第三方项目或操作微信。
- 与[上次检查](./single-app.md)的 0 个窗口不同，本次系统报告 1 个窗口。窗口入口和焦点入口只返回 AXApplication，未取得有效主窗口。应用根对象报告 3 个子项，但独立的原生检查在枚举直接子项时出现 1 次错误，未拿到列表。**这是未通过兼容性验证，不能推断这个版本永远没有控件**。检查进程权限也不会自动给 Studio。
- 七条初筛检索共 104 条结果，按全名去重 96 个，包含误命中和衍生仓库。首批另选 29 份 README 做关键词筛查（含网页搜索补充），再人工核对部分源码、发行资产和问题讨论。未对 96 个仓库逐一实机测试。检索为当日快照。
- [微信安全中心公告转载](https://xinwen.bjd.com.cn/content/s6b114699e4b0e42f8f03ae0e.html)说明脚本控制客户端、异常自动回复等风险。未发现能据此量化任一只读工具的封号概率。凡首次接入涉及修改客户端、敏感进程操作或另行登录非官方客户端，本次均不列入主号推荐。

**产品决策**　若四项都是硬要求，先暂停完整微信收件箱的实现，要求候选引擎在当前构建上通过开头四项并提供分发许可。若先做轻量助手，首次只展示已验证的来源、权限和覆盖截止点。未收到预览不能提示“无人待回复”。仅允许本人核对后在微信中发送。
