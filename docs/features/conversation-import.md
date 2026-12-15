# 导入会话（Codex 和 Claude）

> 状态：已实现。2026-12-15 用真实 Claude 会话副本和合成 Codex 会话在应用内验收；Codex 真实记录只验证了扫描和解析。

## 用户怎么用

1. 打开本地项目，在会话列表点“导入会话”（原“从 Codex 找回”，位置不变，只有这一个入口）。
2. 对话框按来源分三组，空组不显示：
   - **Studio 缺失的内容**：原有的找回功能，规则不变，见 [从 Codex 记录找回会话](codex-conversation-recovery.md)。
   - **Codex**：Codex 桌面版和交互式命令行的会话。
   - **Claude**：Claude 桌面版和交互式命令行的会话。
3. 每行显示标题、轮数、最后时间和状态（新导入／有 N 轮新内容／将另建副本）。外部会话默认不勾选。
4. 勾选后点“导入”，逐条显示结果。关闭后会话出现在列表里，可以打开、继续聊。

## 范围

- 只列当前项目：会话的**起始** cwd 的真实路径等于项目路径。Claude 会话中途会进入子目录，不能看后面的 cwd。
- 默认隐藏自动任务和子 Agent：Codex 的 `exec` 来源、子 Agent 来源、`codexhost_identity_reader`；Claude 的
  `sdk-*` entrypoint 和 `isSidechain`。对话框底部用一行说明隐藏了几条，不提供开关。
- 已经是 Studio 会话的记录不作为外部会话重复列出。
- Studio 发起的 Codex 记录只走“Studio 缺失的内容”。

## 数据来源（全部只读）

- Codex：`$CODEX_HOME`（默认 `~/.codex`）的 `sessions/`、`archived_sessions/`，包括 `.jsonl` 和压缩后的
  `.jsonl.zst`。**找回功能同样要读压缩记录**，现在漏读是 bug。同一会话两种文件都在时只算一次。
- Claude：`$CLAUDE_CONFIG_DIR`（默认 `~/.claude`）的 `projects/<目录>/*.jsonl` 顶层文件。不读其他任何文件，
  尤其是凭证和 `~/.claude.json`。目录名编码只用来缩小范围，以记录里的 cwd 为准。
- 流式读取和流式解压，先看开头的元数据再决定是否读全文。坏行跳过，单个文件失败只计数，不影响其他会话。

Codex 会话的标题优先用 `session_index.jsonl` 里的名称；没有则用首条消息，并去掉桌面版附加的文件清单。

## Claude 记录怎么转换

- 标题优先用最后一条 `custom-title`，没有则用首条用户消息。
- 同一 `message.id` 的多行合并为一条回复；工具结果并入对应回复，不显示成用户消息。
- 丢弃：思考过程、图片、`isMeta`、`isCompactSummary`、`isVisibleInTranscriptOnly`，以及整条只有
  `<task-notification>`、`<system-reminder>`、`<local-command-*>`、`<command-*>` 的“用户消息”。
  混有用户正文时只去掉这些块。保留 `<pasted_content>` 的正文，去掉标签。
- `task-notification` 之后的回复仍要保留，接在上一轮回复后面。
- 记录以压缩摘要开头、第一条回复前没有用户消息时，用一行说明占位，保留这条回复。
- 会话 id 取文件名：分叉会话开头的行沿用父会话的 id。
- 有分支（`parentUuid`）时只取最后一条消息所在的链；压缩边界断链时继续接上边界前的内容（`logicalParentUuid`）。

## 导入后的会话

- 是独立副本：原记录不改、不删。`sessionId` 为 null，继续聊必定新开 Agent 会话，由现有 continuity 带上最近内容；
  不得 resume 外部会话。
- 持久化来源 `importedFrom: { source: 'codex' | 'claude', sessionId, lastTurnId }`，保存、重载、重启后都不丢。
- 使用新会话的默认 Agent。不因为来源是 Claude 就绑定某个 Claude 通道（ADR 0050）。
- `createdAt`／`updatedAt` 用原会话的时间。

## 再次导入

| 情况                                  | 处理                                           |
| ------------------------------------- | ---------------------------------------------- |
| 没有新内容                            | 不列出                                         |
| 原会话有新内容，Studio 副本没继续聊过 | 把新增轮次补进副本，最后一轮的回复更完整时补全 |
| 原会话有新内容，Studio 副本已继续聊过 | 另建副本，原副本不动，并在行内说明             |
| 副本已被用户删除                      | 重新作为新导入列出                             |
| 副本正在运行                          | 不能选，说明原因                               |

## 边界

- 写入只经过 `WorkspaceStateService` 的合并写入。不新增第二个会话状态所有者。
- IPC 只返回标题、轮数、时间和状态，不返回正文和文件路径；执行时由主进程重新扫描核对，不信任渲染进程给的路径。
- 某一来源目录不存在时该组不显示；两者都没有时说明没有可导入的会话。一个来源失败不影响另一个。
- 正文不写进诊断日志。不访问网络，不启动 Codex 或 Claude 进程。

## 验收

1. air-app：列出 4 个 Claude 会话，没有 Codex 组。
2. cclink-studio：列出 Codex 桌面版会话，含已压缩的旧会话；自动任务不出现。
3. 各导入一个：内容顺序、工具调用与原记录一致，没有系统通知混进用户消息；原文件哈希不变。
4. 重启应用，内容和来源仍在；再次打开导入，已导入的不再列出。
5. 在导入的会话里继续聊：新开 Agent 会话，并知道之前的内容。
6. 原会话新增一轮后再次导入，按上表处理，不重复。
