# CCLink Studio 数据源系统

> 2026-12-28 对照实现。当前驱动为 Elasticsearch，只读访问远端，连接和保存的查询由本机管理。真实 ES 账号、网络和端到端写作验收仍待完成。

## 只读查询执行面与凭证隔离实现

在左上角「全部」打开「数据源」，从[侧栏](../../src/renderer/src/components/data-sources/DataSourcesPanel.tsx)进入「管理数据源连接」。添加连接时填写名称、HTTP(S) 端点和可选的默认集合。表单可输入 API Key，留空按无认证处理。测试连接后，回到数据源选择连接，打开索引或已保存查询。在[查询标签页](../../src/renderer/src/components/data-sources/DataSourceQueryTab.tsx)编辑 JSON、运行、查看表格和单条详情，按需导出 JSON 或 CSV。保存查询只保存定义，不执行远端操作。

[主进程服务](../../src/main/data-source/data-source-service.ts)解析凭证、选择适配器并记录审计事件。界面通过 IPC，MCP 模块直接调用同一服务。当前[适配器](../../src/main/data-source/adapters/elasticsearch-adapter.ts)提供连接测试、集合列表、搜索和按 ID 取记录。搜索向集合的 `_search` 端点发 POST。拒绝路径、URL 片段和高风险集合名，未开放任意 HTTP、远端写入、删除、建索引或集群管理。生产环境应使用只读账号，查询体也不得含密钥。

- [连接](../../src/main/data-source/config-store.ts)、[查询定义](../../src/main/data-source/saved-query-store.ts)、[审计](../../src/main/data-source/audit-log.ts)默认分别在 `userData/data-source/` 的 `connections.json`、`saved-queries.json`、`audit-log.jsonl`。`scope` 可为 workspace 或 global，缺省 workspace。列表接口按本机存储读取，不能将该字段当作按项目隔离的保证，也不能靠复制项目目录迁移这些文件。
- 表单在创建时将用户输入的凭证传给主进程。[共享类型](../../src/shared/data-source.ts)支持 apiKey、basic、bearer、none。端点不能内嵌用户名或密码。连接可保存 `authRef`，密钥由[本机凭证服务](local-credentials.md)管理。连接列表不返回密钥。查询定义含查询正文，导出的结果、工具返回和挂载信息可能包含业务数据，交给 Agent 或分享前应检查范围。
- 测试、列集合、查询和取记录的审计事件含调用方、来源、动作、耗时和结果状态，可含集合、数量或错误码。不能用审计记录还原完整查询结果。

## 数据模型

以[共享类型](../../src/shared/data-source.ts)、[输入解析](../../src/shared/ipc/data-source-contract.ts)和[返回契约](../../src/shared/ipc/data-source.ts)为准。创建、查询、保存分别校验，额外字段会被拒绝。不要直接把连接返回对象传回创建接口。

```ts
const api = window.cclinkStudio.dataSource
const created = await api.createSource({
  type: 'elasticsearch',
  name: '示例素材',
  endpoint: 'https://es.example.com',
  defaultCollection: 'articles',
  secret: { authType: 'none' },
})
if (created.success) {
  const result = await api.runQuery({
    sourceId: created.data.id,
    collection: 'articles',
    query: { query: { match_all: {} } },
    maxRows: 20,
  })
  if (result.success) {
    const { total, returned, truncated, records } = result.data
    // 结合命中总数、实际返回数和截断标记判断覆盖范围。
  } else {
    const { code, message } = result.error
  }
}
```

上例端点为示例域名。实际连接须替换为获准使用的服务。查询可省略 `collection`，此时回退到连接的 `defaultCollection`，两者均无有效集合时失败。保存查询须显式给出 `sourceId`、`name`、`collection` 和 `query`。已有 ID 只可在同源更新，未命中已有记录的 ID 可用于新建。保存成功不保证 DSL 可执行。

- `DataQuerySnapshot` 必含 `id`、`sourceId`、`collection`、`query`、`executedAt`、`total`、`returned`、`truncated` 和 `records`。`nextCursor` 是可选字段，当前 ES 实现未生成翻页游标。`truncated` 按命中数是否大于返回数计算。
- `NormalizedRecord` 必有 `id`、`sourceId`、`collection`。每条记录可来自匹配的具体索引，标题、正文、来源、作者、时间、标签、分数及 `raw` 可选。IPC 查询显式传 `includeRaw: true` 才请求原始内容，当前查询页未传。工具剔除 `raw`。映射按[连接配置和默认候选](../../src/main/data-source/normalization.ts)解析，执行保存的查询不会自动应用保存定义里的独立映射。
- 输入层接受整数超时 100–120000 毫秒、行数 1–10000。查询 JSON 不超过 1 MiB、10 万节点、深度 64，执行 ES 搜索要求对象。服务默认 10 秒、100 行，分别限制到 1–60 秒、1–500 行。显式行数优先于连接默认值，适配器用该值覆盖 DSL 的 `size`。响应文本超过 2 MiB 会失败，与正常截断分开处理。

## IPC 设计

[Preload](../../src/preload/data-source-api.ts) 的 `window.cclinkStudio.dataSource` 通过[主进程注册](../../src/main/data-source/data-source-ipc.ts)返回 `DataSourceOperationResult<T>`。成功读 `data`，失败读 `error.code` 和 `error.message`。测试连接还需看内层 `ok`。

| 方法及参数 | 通道 | 成功数据 |
| --- | --- | --- |
| `listSources()` | `data-source:list` | `DataSourceConfig[]` |
| `createSource(input)` | `data-source:create` | `DataSourceConfig` |
| `testConnection(id)` | `data-source:test` | `ConnectionTestResult` |
| `listCollections(id)` | `data-source:list-collections` | `DataCollection[]` |
| `runQuery(input)` | `data-source:query` | `DataQuerySnapshot` |
| `listSavedQueries(sourceId?)` | `data-source:list-saved-queries` | `SavedDataQuery[]` |
| `saveQuery(input)` | `data-source:save-query` | `SavedDataQuery` |

## MCP 工具设计

[工具模块](../../src/main/mcp/modules/data-source/index.ts)直接返回下列业务值，错误沿工具执行链报告。前六项只读，遵守[本轮授权](agent-system.md#确认机制)、禁用项、目标范围及有效期。挂载资源不会额外授予查询权限。

| 工具 | 输入与返回 |
| --- | --- |
| `data_source_list_sources` | 无参，连接摘要包含 `endpointHost`，不含密钥或完整端点 |
| `data_source_list_collections` | `sourceId`，返回集合列表 |
| `data_source_list_saved_queries` | 可选 `sourceId`，返回摘要，不返回查询正文 |
| `data_source_search` | 必传 `sourceId`、`collection`，可传 `text`、`limit`。空关键词匹配全部，返回去掉原始值的快照 |
| `data_source_get_record` | `sourceId`、`collection`、`id`，返回去掉原始值的单条记录 |
| `data_source_run_saved_query` | `savedQueryId` 和可选 `limit`。用保存的集合和查询，返回去掉原始值的快照 |
| `data_source_save_query` | 写入本机，按保存契约校验，返回 `id`、`name`、`sourceId`、`collection`、`updatedAt` |

两种搜索先取 `limit`，运行已保存查询时可回退到其 `maxRows`，缺省 20，有限数值向下取整并限制在 1–100。单条记录接口不接受分页参数。保存工具要求[有效的本机交互轮次和完全访问授权](../../src/main/agent-core/tools/run-access.ts)，允许符合条件的本地项目或全局工作空间，排除远程及受限轮次。核对后端、运行 ID、会话 ID、完全访问与确认授权，运行中止或会话结束后拒绝旧授权。自动和严格档不能用该工具写本机定义。

## 失败路径与处理

1. 用测试连接区分认证、网络、证书和超时错误。核对凭证、端点和网络后重试。超时由适配器中止请求，七个 IPC 中没有独立取消方法。
2. 缺少集合、集合路径被拒绝或 JSON 无效时，按错误修正输入。截断时缩小范围，响应超限时减少条数或字段后重查。不能将首批记录当作全部命中。
3. 点击「挂载结果」后检查来源、集合、查询 ID、执行时间、数量和截断标记。点击「挂载记录」后检查记录 ID 和可用出处。挂载的是引用，不能据此断言 Agent 已收到全文。需要正文时按本轮授权读取，并核对实际返回。

## D12 真实 ES 验收

**待验。本轮未连接真实 ES，未执行真人验收。** 使用获准的只读测试账号、可识别的专用测试密钥和可核对原文、出处及时间的测试记录。只留脱敏证据。

1. **查询与保存。** 创建连接，测试成功后列出索引，选定集合并运行只读查询。对照表格、单条 JSON 和原记录，核对字段映射、命中数及截断状态。缺失的标题或时间不能编造。保存查询，重新打开并运行，确认生成新快照。
2. **挂载与追读。** 按上文挂载结果和一条记录。让 Agent 在授权范围内运行已保存查询并总结，再用 `data_source_get_record` 按记录的 `sourceId`、具体 `collection` 和 `id` 追读。核对工具实际返回的正文、出处与可用时间，要求摘要或草稿能追溯到快照和记录 ID。搜索、执行已保存查询和单条响应均不得含 `raw`。大结果应缩小范围，不能整批注入上下文。
3. **审计与授权。** 对照工具调用与审计日志中的来源、集合、动作、状态和返回数，成功追读应有 `get-record` 和 `mcp:data_source_get_record`。列集合及失败审计的 `caller` 固定为 `user`，仅凭它不能认定调用方。逐项核对七个工具的列举、调用、禁用和撤权。切到严格档，在新一轮拒绝需要确认的读取后，核对没有向 ES 发出该请求或改变保存定义。自动、严格档都不能调用保存工具。完全访问下新建、同源更新后重新列出核对 ID 和归属，跨源更新和复用已结束轮次的授权应被拒绝，拒绝后原定义不变。
4. **重启与隔离。** 重启 Studio，重新选择原连接，测试连接并从侧栏重开已保存查询，核对名称、集合和查询正文，再运行取新结果。另测凭证缺失，工作空间仍能打开，访问应报缺少凭证。复制工作空间不能带走凭证。
5. **检查密钥去向。** 创建时表单接收用户输入并交主进程，创建成功后应清空密钥栏。密钥明文只允许落在本机统一凭证文件 `userData/credentials/credentials.json`。核对连接配置只存凭证引用，保存的查询、普通设置、工作空间文件、日志、诊断、快照、导出、IPC 返回、MCP 响应及错误中均无测试密钥。检查开发者工具中提交后的界面状态，无密钥残留。不得把密钥随配置导出或同步。
6. **异常与界面。** 在宽窄窗口和深浅主题核对查询、详情、挂载和错误提示，检查大结果下仍能操作。分别测试认证失败、断网、证书错误、超时、索引不存在、非法 JSON 或 DSL、行数截断与响应超限。核对服务错误码，修正后原标签仍可重试。验证 Renderer 仅走白名单 IPC，不直连 ES，不能指定任意请求或借 `_bulk`、`_delete_by_query` 等集合名写入。

## 里程碑计划

2026-07-28 的历史规划曾提出按工作空间迁移、分页、独立结果标签、可视字段映射与更多驱动。当前交付范围见上文。真实 ES 连接与全链路验收仍是原 D12 的退出条件。
