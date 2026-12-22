# 开发者免费资源库

[返回文档索引](../../README.md) · 2026-12-22 核对（北京时间） · 面向个人开发者、开源项目和小团队

| 分册                                     | 查什么                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| [云服务器、网站与开发基础设施](cloud.md) | SSH 主机、容器、函数、域名、DNS、证书、存储、数据库、GitHub、发信、监控、学生和创业计划 |
| [AI 免费额度与使用政策](ai.md)           | 国内外模型 API、个人聊天、编程工具、搜索、语音、图像、视频、GPU、数据使用和已失效权益   |
| [联网搜索 API 对比](search.md)           | 免注册入口、免绑卡月额度、国内实名要求、每月能搜几次和一次性试用                        |

## 优先清单 · 尽量少注册

已有 GitHub 账号做开源项目，文档、安装包和构建可继续用 [Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)、[Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) 和 [Actions](https://docs.github.com/en/billing/concepts/product-billing/github-actions)，无需另开云账号。

从零开始，优先选官方明确支持免信用卡起步、常规开通流程无需预付或人工审批的服务。只需要轻量接口和模型推理时，注册一个 Cloudflare 账号即可。搜索和转写按需再开。

| 需求               | 优先服务                                                                 | 开通和免费额度                                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 轻量接口、定时任务 | [Cloudflare Workers](https://www.cloudflare.com/products/workers/)       | [邮箱注册并验证](https://developers.cloudflare.com/fundamentals/account/create-account/)，选 Free。[每天 10 万请求](https://developers.cloudflare.com/workers/platform/limits/)，每次 HTTP 请求 10 ms CPU。 |
| 模型推理           | [Cloudflare Workers AI](https://www.cloudflare.com/products/workers-ai/) | 复用同一账号。[每天 10,000 Neurons](https://developers.cloudflare.com/workers-ai/platform/pricing/)，按模型扣减。Free 用尽后等次日恢复。                                                                    |
| 联网搜索           | [Tavily](https://docs.tavily.com/sdk/javascript/quick-start)             | 注册后在控制台获取 API Key。每月 1,000 积分，按调用类型扣减。                                                                                                                                               |
| 语音转写           | [Deepgram](https://deepgram.com/pricing)                                 | [注册后创建 API Key](https://developers.deepgram.com/guides/fundamentals/make-your-first-api-request)。一次性 200 美元赠金，官网标明不失效。                                                                |

以上按公开流程筛选，未实测中国大陆注册和网络可达性。遇到额外绑卡、身份核验或地区限制时先跳过。额度、数据政策和用途限制见分册。

## 已有账号再考虑

- 国内模型先查现有账号。[智谱](https://docs.bigmodel.cn/cn/guide/start/quick-start) 已能创建 API Key 时可试免费 Flash 模型，公开快速入门未明确免卡条件。[腾讯云 TokenHub](https://cloud.tencent.com/document/product/1823/130058) 需要实名认证，已实名用户可查[本期新人包](https://cloud.tencent.com/document/product/1823/130053)，领取截至 2026-12-31。
- [Kaggle GPU](https://www.kaggle.com/product-feedback/268333) 需要手机验证。仅为偶尔体验模型，可先查 [ZeroGPU](https://huggingface.co/docs/hub/main/spaces-zerogpu) 现有演示的访客额度。
- [Oracle Cloud](https://www.oracle.com/cloud/free/faq/) 需要银行卡验证，[Cloudflare R2](https://developers.cloudflare.com/r2/get-started/) 还要单独结算开通订阅。两项都移出优先清单。常驻虚拟机和对象存储的完整选项保留在[云资源分册](cloud.md)。

## 三个用量算例

以下按公开上限估算，假设没有其他应用共享额度。实际先跑少量样本，检查平台统计后再扩大流量。

1. **每天 2 万次接口请求。** 每次调用一次 [Workers](https://developers.cloudflare.com/workers/platform/limits/)，在 [D1](https://developers.cloudflare.com/d1/platform/pricing/) 读 100 行、写 2 行，每天共 200 万读行、4 万写行，分别占日额度的 40%，Worker 请求占 20%。如果漏建索引导致每次扫描 500 行，读量升到 1,000 万行，当天最多约 1 万次就会耗尽。另查存储、CPU 和索引写入。
2. **一天能做多少次 AI 任务。** 按 [Groq 的 gpt-oss-20b 档](https://console.groq.com/docs/rate-limits)，假设每项任务 4 次调用，每次合计 1,500 token。日请求量可做 100 ÷ 4 = 25 项，日 token 量可做约 33 项，两者取小得到 25 项。还要遵守分钟限额，重试和历史上下文会压低结果。
3. **发版文件占多少空间。** 假设每包 180 MiB、保留 60 版，合计约 10.55 GiB，超过 [R2 Standard](https://developers.cloudflare.com/r2/pricing/) 持续存满一个月的免费容量。对公开软件，可让 [GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) 直接承载每版附件，官网只放链接。

## 开通与退出清单

- **先查资格。** 分清国际站与中国站、个人与企业、首购与首次开通、是否需要验证支付方式。记录实际获批金额、开始时间、到期时间、时区和共享范围。
- **防止扣费。** 优先选用尽即停的方案。关掉不需要的后付费、自动续费和自动充值。检查[预算告警是否真的会停服务](https://docs.cloud.google.com/docs/get-started/learn-about-billing)，没有硬上限时自行限制总调用量、并发和重试次数。禁止静默切到付费模型。
- **验证一次。** 用公开样本发少量请求或部署最小实例，等用量和费用明细更新，核实抵扣项。应用服务、出站、快照、公网 IP、日志和第三方插件分别检查。
- **管理资料。** 不把密钥、客户数据、未发布资料发给未经批准的服务。免费模型、免费托管与商用许可分别判断。遵守实名、地域、用途和频率限制。
- **到期前退出。** 建议在到期前 7 天和 1 天提醒，导出并试恢复数据，切换流量，再释放实例、磁盘、快照、IP 等独立资源。撤销不用的密钥并复查账单。

## 维护方式

建议每月核对 AI、每季度核对基础设施。用于正式业务前重新查看链接，尤其是领取截止日和数据政策。以当前产品规则、资格页和本账号结算页交叉核对。遇到不同口径，先按较低可用量规划，确认后更新对应分册和日期。

下表供复制到私有记录中使用。公开仓库只维护公共规则，个人用量和账号资料留在本地。

| 服务及套餐 | 地区与资格 | 额度与重置 | 到期日 | 超额动作   | 数据和商用条件 | 核对日期与来源 |
| ---------- | ---------- | ---------- | ------ | ---------- | -------------- | -------------- |
| 待记录     | 待核       | 待核       | 待核   | 停止或计费 | 待核           | 官方链接       |
