# 联网搜索 API 注册成本与可用次数

[资源库首页](README.md) · [AI 免费额度与使用政策](ai.md) · 2026-12-22 核对（北京时间）

**只想让 Agent 搜网页**，先看 You.com 免注册 MCP。**要在代码里直接调用 HTTP API**，先试 Exa Lite 或 Tavily Basic。**需要国内网页结果**，可先试豆包搜索，有已实名的百度智能云账号再比较百度搜索。

按一次查询取一页普通网页结果估算，能选条数时按最多 10 条，不翻页，不额外抓正文或生成答案。下表是按公开规则计算的调用量，没有注册实测。不同搜索引擎对同一问题的覆盖率不同，返回 10 条也未必有 10 个可用来源。

## 免注册试用

| 入口                                                              | 免费调用量                                                        | 适合什么                                                              |
| ----------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------- |
| [You.com Web Search MCP](https://you.com/pricing/web-search-apis) | 无需账号、密钥或绑卡，每天最多 100 次，30 天每天用满才有 3,000 次 | 支持 MCP 的 Agent。这个日额度仅适用于 MCP，普通 REST 接口的赠金另算。 |
| [Tavily Keyless](https://docs.tavily.com/documentation/keyless)   | 免账号、免密钥，文档未给固定日量                                  | 可直接测试 HTTP Search 和 Extract，触发限制后再考虑注册。             |
| [Exa MCP](https://exa.ai/mcp)                                     | 可免登录、免密钥，按日限流，未列固定次数                          | 先试结果相关性，再决定是否申请开发者密钥。                            |

## 可持续使用的搜索 API

日均按 30 天折算。除注明按天发放的服务外，日均只用于排预算。注册成本低表示官方明确免绑卡，仍可能遇到邮箱或其他账号验证。免卡不保证在所有地区都能开通。不同模式共享同一账户额度，表中各模式的次数不能相加。

| 服务                                                                                          | 注册成本与开通条件                                                                          | 免费额度及扣费单位                                                                                          | 只做搜索可用次数                                                                                                                                             |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Exa Starter](https://exa.ai/pricing/)                                                        | 低，个人账号，无需支付方式                                                                  | 每月 10 美元。每千次 Lite 4 美元、Auto 7 美元、Deep 12 美元。超过 10 条及部分附加功能另算                   | Lite **2,500 次/月**，日均 83 次。Auto 1,428 次，Deep 833 次。额外新客奖励不计入月量。                                                                       |
| [Tavily](https://docs.tavily.com/documentation/api-credits)                                   | 低，免绑卡                                                                                  | 每月 1,000 积分。Basic 1 分，Advanced 2 分                                                                  | Basic **1,000 次/月**，日均 33 次。Advanced 500 次。[自动选参](https://docs.tavily.com/documentation/best-practices/best-practices-search)可能升为高级搜索。 |
| [Firecrawl](https://www.firecrawl.dev/pricing)                                                | 低，免绑卡                                                                                  | 每月 1,000 积分。[普通搜索](https://docs.firecrawl.dev/features/search)每 10 条结果 2 分，按默认一页 2 分算 | **500 次/月**，日均约 17 次。抓正文、付费数据源会减少可搜次数。                                                                                              |
| [SerpApi](https://serpapi.com/pricing)                                                        | 低，[免费档免绑卡](https://serpapi.com/blog/introducing-serpapis-claude-code-plugin/)       | 每月 250 次，每小时最多 50 次                                                                               | **250 次/月**，日均约 8 次。适合取搜索引擎结果页。                                                                                                           |
| [豆包搜索 Custom](https://docs.volcengine.com/docs/networked-search/networked-search?lang=zh) | 需火山引擎账号和 API Key。文档列出个人、未认证和企业账号均有额度，开通时核对计费模式        | 每个主账号每月 500 次，Custom 和 Global 共用                                                                | **500 次/月**，日均约 17 次。单独创建密钥不增加额度。                                                                                                        |
| [百度千帆 · 百度搜索](https://cloud.baidu.com/doc/qianfan/s/nmweljpt3)                        | 需百度智能云实名、确认资源开通和千帆 API Key。检查后付费状态                                | 标称每月 1,500 次，**按天发放约 50 次**，默认返回 10 条                                                     | 每天约 **50 次**，不能一天集中用完月额度。开启后付费后超额可能收费。                                                                                         |
| [Linkup](https://docs.linkup.so/pages/documentation/platform/pricing)                         | 有条件，工作邮箱注册获 20 美元，只有符合条件的账号每月补回 20 美元                          | Standard 返回搜索结果每次 0.005 美元，Deep 每次 0.05 美元                                                   | 符合续送条件才按 **4,000 次/月**或 Deep 400 次/月算。普通个人邮箱先不计。                                                                                    |
| [Brave Search](https://api-dashboard.search.brave.com/documentation/pricing)                  | 较高，[激活套餐要求信用卡](https://api-dashboard.search.brave.com/documentation/quickstart) | 每月 5 美元，Search 每千次 5 美元                                                                           | **1,000 次/月**，日均 33 次。不希望绑卡时跳过。                                                                                                              |

## 注册赠金与试用

| 服务                                                    | 注册及领取                                                                | 只做搜索可用次数                                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [You.com REST](https://you.com/pricing/web-search-apis) | 免卡，注册赠 10 美元，完成额外账号验证再赠 90 美元。赠金有效期 60 天      | Web Search Standard 每千次 5 美元。基本赠金折合 2,000 次，验证后合计最多 20,000 次，受实际速率限制。 |
| [Serper](https://serper.dev/)                           | 免卡，注册赠 2,500 次 Google 查询                                         | 2,500 次。未见每月续送承诺。注意与上表 SerpApi 区分。                                                |
| [Jina Search](https://jina.ai/reader/)                  | 申请[免费密钥](https://jina.ai/api-key/)，获 1,000 万 token，多项服务共享 | 单次从 1 万 token 起，返回前 5 条。全部用于搜索最多约 1,000 次，未计月续送。                         |
| [SearchApi.io](https://www.searchapi.io/pricing)        | 免卡注册试用                                                              | 100 次，未计月续送。                                                                                 |

## 如何估算实际工作量

- **每天 30 次普通搜索**，30 天需要 900 次。只用 Tavily Basic 余 100 分，若其中 150 次升为 Advanced，总耗 1,050 分，超出 50 分。
- **一次专题调研发 20 次查询**，Exa Lite 每月最多支持 125 个专题，Tavily Basic 支持 50 个。You.com 免注册 MCP 每天最多支持 5 个。都未计重试、补查与正文提取。
- **接入前做小样本**，取相同的 10 个中文或英文问题，对比前 5 条中的可用原文数、时效、重复链接、耗时与实际扣费。只用公开问题，不把私有资料拼进查询。

旧教程中的 [Google Custom Search JSON API](https://developers.google.com/custom-search/v1/overview) 已停止向新客户开放，[Bing Search APIs](https://learn.microsoft.com/en-us/lifecycle/announcements/bing-search-api-retirement) 已退役。两项均不计入新用户可申请的额度。
