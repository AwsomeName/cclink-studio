# Studio 联网搜索

在 **Studio 设置 → AI 与服务 → 联网搜索** 选择服务。第一次试用可以选择 You.com 的「免密钥」，点「验证启用」。验证会向所选服务搜索一次公开文档并读取一页正文，两步成功后才启用。需要付费的服务可能产生费用。请只在设置里填写凭证。

| 服务                                                                                   | 连接方式                   | 搜索和读取                                                                                                                                 |
| -------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| DeepSeek                                                                               | 关联原有密钥或添加新密钥   | 沿用原有 Search 和 Fetch                                                                                                                   |
| [You.com](https://you.com/docs/agents/mcp-server)                                      | 免密钥或 API Key，显式切换 | MCP 的 you-search 和 you-extract                                                                                                           |
| [Tavily](https://docs.tavily.com/documentation/api-reference/endpoint/search)          | API Key                    | Search 和 Extract 都用 Basic，关闭自动升档                                                                                                 |
| [Exa](https://exa.ai/docs/reference/search)                                            | API Key                    | Lite 每次最多 10 条，读取使用 [Contents](https://exa.ai/docs/reference/get-contents)                                                       |
| [豆包搜索](https://docs.volcengine.com/docs/networked-search/networked-search?lang=zh) | 豆包搜索按量后付费 API Key | Custom 网页搜索和 [Fetch](https://docs.volcengine.com/docs/networked-search/doubao-search-web-analysis-fetch?lang=zh)，订阅 Key 不支持读取 |

## 人工验收

1. 分别验证两家服务，停用其中一家再启用，检查另一行保持原状。已有 DeepSeek 连接、调用权限、上限和历史用量应当保留。新服务默认关闭。
2. 选择「仅用一家」并保存。默认只用该服务，停用后默认搜索应停止。需要禁止任何任务使用一家服务时，停用该行。清除会删除本机对应的搜索凭证。DeepSeek 可单独解除搜索关联，保留其他用途。
3. 选择「按序优先」，拖动或用箭头排序，点「保存全局设置」。搜索遇到失败、限流或空结果时顺延，首次命中即停止。重启后复核策略和顺序。
4. 选择「并发搜索」，上限设为 2，保存。有五家可用时，最多同时调用两家，空出名额再调用下一家。每个服务都可能收到搜索词。相同网址合并，显示命中来源。展开执行过程检查调用记录和跳过原因。
5. 选择「Agent 自选」，在本地项目中点「问 Agent」，或新开已获授权的 Codex 会话。分别尝试“只用 Exa 搜索公开的 Fetch API 文档”“优先用 Tavily 搜索”“尽量都搜，列出不同来源”。检查对应服务、引用网址和下一轮默认策略。未启用的指定服务不得调用。要求修改全局默认值时，在设置右栏展开工具结果，核对变更，取消或确认。
6. 在模型用量里对照服务商账单。核对搜索、读取和本月上限。验证也计入用量，多服务分开计次。DeepSeek 按成功调用计数，其他服务按发出的请求计数，包含失败和无结果。Tavily 积分仅累计接口实际返回的值。本机统计不代表账号余额。

## 调用边界

- 主进程 WebSearchService 管理策略、并发队列、额度和使用记录。凭证由 CredentialService 在本机受限文件保存。密钥不传入会话或项目。提交给服务的是查询词或网址，避免包含隐私信息。
- Studio 的 web_search 和 web_fetch 仍由宿主控制调用权限。任务策略由 Agent 通过工具参数选择，沿用至本轮结束。读取正文只选一家，优先用已命中来源。取消会停止排队，已发出的请求仍可能计费。绑定可视浏览器的任务不开放这两个工具。
- 没有交互式 Agent 选择的 Bot 直接调研在自选模式下按序尝试。科技日报保留自己的 DeepSeek 或 SearXNG 选择，不会把日报查询自动发送给新增服务。
- 搜索结果仅用于参考，不能证明站点操作成功。问 Agent 使用当前本地项目会话及其原有权限，远程项目不开放此设置侧栏。

## 回归

运行 `src/main/web-search` 目录下的 Vitest 测试。构建后运行 `node scripts/web-search-multi-smoke.mjs` 检查 Electron 设置页。设置 `CCLINK_TEST_YOU_FREE=1` 才会向 You.com 发出公开示例请求，使用其免密钥额度。其余服务的自动化使用接口样本，带密钥的真实账户与实际模型选路还需按上述步骤验收。
