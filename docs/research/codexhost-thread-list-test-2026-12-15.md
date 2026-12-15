# CodexHost 会话协议实测（2026-12-15）

环境：CodexHost 0.41.0，隔离数据目录，`127.0.0.1:4410`；「Desktop」用官方 Codex 的独立 `app-server` 进程代替。只读部分另在用户正在运行的 0.41.0 Host 上核对。未记录令牌和会话正文。

| #   | 场景                                             | 结果                                                                                                                         |
| --- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| 1   | `thread/list{cwd}`                               | 返回该目录下所有客户端创建的会话。真实项目 26 条，来源为 Codex Desktop、CodexHost 和 Studio                                  |
| 2   | `manifest.projects[].threadIds`                  | 同一项目只有 8 条，是列表的子集，不能当作列表                                                                                |
| 3   | 路径                                             | 尾部斜杠、大小写不同、符号链接别名都能匹配；返回的 `cwd` 是会话自己的路径。父目录不包含子目录会话                            |
| 4   | 分页                                             | `nextCursor` 绑定查询条件（含 `useStateDbOnly`），换条件报 400；`limit` 可以变。26 条分多页读取，无重复、无遗漏              |
| 5   | `useStateDbOnly: true`                           | 6–36 ms；不带时 100–600 ms                                                                                                   |
| 6   | 外部 AI 会话（agy 等）                           | 同在列表里，`modelProvider` 为 `codexhost`；运行时要用 `codexhost/thread/ownership/list{threadIds}` 查                       |
| 7   | 文件树临时钥匙（`thread/start{cwd}`，没有 turn） | 不出现在列表里                                                                                                               |
| 8   | 独立 Desktop 新建会话、追加消息                  | **没有事件**；首条消息落盘后（约 2–5 秒）出现在列表                                                                          |
| 9   | Desktop 正在执行                                 | 列表状态为 `notLoaded`，`thread/turns/list` 把这一轮报告成 `interrupted` 且 `completedAt: null`；结束后变为 `completed`      |
| 10  | Desktop 打开着会话，Host 发送                    | 400 `thread … already has an active writer`                                                                                  |
| 11  | `snapshot`                                       | 会先 `thread/resume`：会话空闲时占住写入权；被别人占用时仍返回内容，并带 `thread.nativeSendError`                            |
| 12  | `thread/read`、`thread/turns/list`、文件服务     | 不占写入权，别人占用时也能读                                                                                                 |
| 13  | Desktop 释放后 Host 发送                         | 成功，Thread ID 不变；Desktop 重新读取能看到 Host 追加的一轮                                                                 |
| 14  | Host 占用时 Desktop `thread/resume`              | 报 `already has an active writer`；`thread/read` 正常                                                                        |
| 15  | 释放时间                                         | Desktop 取消订阅约 61 秒后释放；Host 默认闲置 10 分钟后取消订阅。客户端通道没有主动释放的方法（`thread/unsubscribe` 不可用） |
| 16  | 一轮执行中再发 `turn/start`                      | Host 不报错，把第二条并入当前一轮，第一条的回答被打断                                                                        |
| 17  | 不存在的会话                                     | `thread/read` 返回 `thread not loaded: <id>`                                                                                 |
| 18  | 恢复后的权限                                     | 以 `workspace-write` 创建的会话，经 Host 恢复后为 `:read-only`（Host 的默认值），快照 `configuration` 里可以读到             |
| 19  | 权限名缺省                                       | 以旧式 `sandbox` 参数创建的会话，快照里没有 `effectivePermissionModeId`；Host 只在有命名权限配置时返回它，缺省不代表受限     |

## 真实 Studio 验收（2026-12-15，单台 Mac）

环境：工作树构建的真实 Electron Studio（临时资料）、隔离的 CodexHost Web 0.41.0、独立的官方 `codex app-server` 进程代替 B 端的 Codex Desktop（Desktop 内部运行的就是它，与 Host 只共用 `~/.codex`）。脚本 `scripts/codexhost-remote-threads-smoke.mjs`，截图在 [acceptance-threads](../design/codexhost-conversation-2026-12-06/acceptance-threads/)。

通过：打开项目即列出 B 的会话；查看历史；自动跟随 B 追加的消息；B 占用时提示并保留草稿；B 释放后在同一 Thread 发送，B 重新读到 3 轮；B 新建并执行中的会话出现且显示运行中，结束后变为已完成；CodexHost Web 的会话按事件出现，空的辅助 Thread 不出现；Studio 索引没有复制这些会话；CodexHost 退出后仍显示上次的会话列表。

另用临时资料只读连接维护者日常使用的 CodexHost：列出 21 条，其中 16 条由真实 Codex Desktop 创建，能打开历史；被过滤的 5 条均为 Bot 和调研的内部会话。

未验证：两台电脑之间；在真实 Codex Desktop 界面里手工建会话并回看；完全访问权限的会话；超过 50 条时在真实应用里点「加载更早的会话」（协议分页与单元测试已过）。
