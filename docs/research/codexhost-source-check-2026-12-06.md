# CodexHost 源码核对：对话与远程项目兼容的第 0 阶段（只读源码部分，2026-12-06）

> 对象：GitHub `BytePioneer-AI/codex-host`，提交 `3448b7b7`，main 分支。
>
> 做法：
>
> - Claude 读源码，读取的文件只放在会话 scratchpad，没有入库；
> - agy 按源码片段逐条交叉核对。agy 判为“证据不足”的条目，Claude 回到完整源码补查过，补查结果写在每条后面。
>
> 范围：只读源码就能确认的部分。**没有实机运行**。需要实测的项目留在本文第 3 节。
>
> 上游文档：[兼容工作量评估](./codexhost-compat-assessment-2026-12-06.md)。

## 1. 结论一览

| #   | 问题                                             | 结论                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 对 Studio 的影响                                                                                                             |
| --- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1   | 客户端通道 `/api/ch/v1` 有哪些方法               | 有完整的会话方法：`thread/start`、`turn/start`、`turn/interrupt`、`turn/steer`、`thread/read`、`thread/turns/list`、`thread/list`、`thread/fork`、`thread/revert` 和队列系列。还有**项目**方法：`codexhost/workspace/read` 返回项目的 id、名称、`rootPaths` 和无项目会话清单，以及 `project/create`、`update`、`delete`、`move`。**没有**目录浏览、读文件、终端                                                                                                                                                 | 对话和项目列表只走 `ch` 通道；文件树要借 `peer` 通道，或者 v1 不做                                                           |
| 2   | 无项目会话                                       | `thread/start` 传 `projectlessWorkspace: {prompt?}`，不能同时传 `cwd`，也不能 `ephemeral: true`。外部 Harness 时还不能和 `projectId` 同时传。原生 Codex 路径（`client-channel-host.ts`）和外部 Harness 路径（`app-server-host.ts`）都会分配目录。对那台 Host 来说，这就是一次本机的 `thread/start`                                                                                                                                                                                                              | “借算力”会话可以做。远程客户端能不能用，链路上看没问题，仍要实测一次                                                         |
| 3   | 怎么指定用哪个 AI                                | `thread/start` 的 `model` 字段传 `codexhost/plugin-v1@<十六进制 JSON>`，JSON 里是 `harnessId`、`model?`、`thinkingOptionId?`、`permissionModeId?`、`prewarm?`。解码时要求能原样重新编码（`harness-route.ts`）。不带路由，或者传官方 Model Ref，就是原生 Codex。`model` 可以不填                                                                                                                                                                                                                                 | Studio 编码规则明确，可以固定 `permissionModeId: "default"`；模型先不填                                                      |
| 4   | 审批和提问                                       | Host 已经把它们统一成两种：`approval`（title、description、subject、actions[id, label, effect]）和 `question`（text 或 choice，可能有 `secret`、`optional`）。`respond` 的应答**只有四种格式**：原生命令或文件审批是 `{decision: action.id}`；要求带 `actionId` 的是 `{action: "accept", content: {actionId}}`；其他审批是 `{action: "accept", content: {}, _meta.persist?}` 或 **`{action: "decline"}`（不带 content，agy 纠正）**；提问是 `{answers: {[id]: {answers: [...]}}}`。遇到不认识的 effect 直接报错 | 审批适配是有限集合，大约一百多行（agy 纠正了“约 80 行”的估计）。不认识的类型就引导用户去原生端处理                           |
| 5   | 终态                                             | `turn.status` 为 `inProgress` 或 `running` 时还在执行。`completed` 加上 `codexhostTurnOutcome.status === "unknown"` 是结果未知。`failed` 是失败，`interrupted` 是取消。**CodexHost Web 把其余所有状态都当成功**。`outcome` 只有 `unknown` 一种取值，来源之一是 Claude 历史里缺少终止证据                                                                                                                                                                                                                        | Studio 要更严：只有 `completed` 且没有 `unknown` 才显示“已完成”，不认识的状态一律显示“结果未知”                              |
| 6   | `/api/peer/v1` 第三方能不能调用                  | 能。要先通过认证（401），然后过同源检查。**请求没有 `Origin` 头时同源检查直接通过**；`Origin: null` 会被拒（403）。`manifest`、`dirs`（列目录和新建）、`workspaces` 都在 `peer-manifest.ts` 的同一道认证后面分发                                                                                                                                                                                                                                                                                                | Studio 主进程不带 Origin 头去调用，技术上可行。但这是 Hub 之间的内部接口，没有给第三方的承诺，只能做成可以随时关掉的只读辅助 |
| 7   | 能不能按会话注入 MCP、关闭自带工具               | **不能。** Claude Code 适配器通过 `@anthropic-ai/claude-agent-sdk` 的 `query()` 启动，传的选项有 cwd、model、thinking、`permissionMode`、`canUseTool`、hooks、system prompt preset 和 env，完整读过，**没有** `mcpServers`、`allowedTools`、`disallowedTools`。不过它不传 `settingSources`，会加载 cwd 下的项目设置。理论上可以在 cwd 里放 `.mcp.json` 或 `.claude/settings.json` 来影响工具，但这是绕路的做法，没有实测                                                                                        | “远程只负责思考、工具回到本机执行”不能靠正规接口实现。绕路做法风险高，不建议进计划                                           |
| 8   | 为什么 12-05 双机实测时 Claude Code 显示“未安装” | CodexHost 默认到这些位置找 `claude`：`~/.npm-global/bin`、`~/.local/bin`、`~/.claude/local`、版本管理器目录、`/opt/homebrew/bin`、`/usr/local/bin`。也可以用环境变量 `CODEXHOST_CLAUDE_COMMAND` 指定路径                                                                                                                                                                                                                                                                                                        | 装命令行版 `claude` 就能解决。能不能把这个变量指向桌面 App 自带的 Claude Code，要实测                                        |
| 9   | 远程终端                                         | 不在 `ch` 通道里。它在 Web 前端的 terminal-controller 和 DSH 服务里，走另一套协议                                                                                                                                                                                                                                                                                                                                                                                                                               | v2 再评估，v1 不做                                                                                                           |

## 2. 新发现的风险和机会

**风险**

- **方法表里危险方法很多。** 除了更新和安装，还有：
  - `codexhost/thread/command/execute`；
  - `codexhost/update/macos-signing/*`；
  - `harness/launch-settings/set`；
  - `harness/credential-imports`；
  - `harness/web-ui/open`；
  - `thread/delete`、`project/delete`。

  Studio 只能用最小的正向白名单，会话 v1 只放行：
  - `thread/start`、`turn/start`、`turn/interrupt`；
  - `thread/read`、`thread/turns/list`；
  - `codexhost/workspace/read`；
  - 已有的只读额度方法；
  - `snapshot`、`respond`、`events` 三条路由。

- **错误码要分别处理：**
  - 原生 Codex 不可用时是 `-32078`；
  - 无项目目录分配失败是 `-32081`；
  - 参数互斥是 `-32602`；
  - `-32090`、`-32093` 表示“结果没确认，可能已经执行”，这种情况**不要自动重试**。
- **提问有 `secret`、`optional` 两个字段。** 显示 `secret` 时要遮掩，存诊断和离线缓存时也不能写进去。
- **Claude 适配器会打开 Todo 工具、转发子代理的文本**，快照里会出现这两类条目，Studio 的投影要能显示，至少能折叠。

**机会**

- `harness/inspect`、`thread/inspect`、`thread/usage/inspect` 可以动态查询模型、思考档位和用量，不用写死。
- 快照里的 `codexhostFileOperations` 带逐次的文件操作，可以显示“改了哪些文件”。
- 快照请求可以带 `knownTurns` 的指纹做增量，再加 `truncateToolOutput`，能缓解大快照的问题。

## 3. 读源码确认不了，仍需实测（需要用户准备机器）

1. **Claude Code 经 CodexHost 的完整链路**：建会话、发消息、审批、停止、恢复。需要一台装了命令行版 `claude` 并登录订阅的 Mac。
2. **原生 Codex** 经 `ch` 通道建会话、跑 Turn。
3. **远程客户端实际调用 `projectlessWorkspace`**，目录能正确分配。
4. **Studio 主进程跨机调用 `/api/peer/v1/manifest`、`dirs`**，不带 Origin 头。
5. **大快照和长时间断线后重连**的表现。

## 4. 对计划的修正

- **v1a 的范围可以定下来。** 对话、无项目会话、按 harnessId 选 AI、审批和停止，这些需要的接口都在 `ch` 通道里，参数格式也明确了。
- **v1b 远程项目：**
  - 项目列表走 `ch` 通道的 `codexhost/workspace/read`，这是正式通道，可以依赖；
  - 只读文件树只能走 `peer` 通道，做成可选功能，关掉以后，远程项目仍然可以选、可以开对话。
- **“远程只负责思考、工具回到本机执行”移出计划。** 等 CodexHost 提供按会话控制工具的正式参数再说。
- **审批适配按上面四种格式实现。** 遇到不认识的 effect 或类型，不应答，提示用户去 CodexHost 原生端处理。
