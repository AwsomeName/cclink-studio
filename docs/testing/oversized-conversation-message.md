# 验收单条超大回复的保存与恢复

1. 在隔离工作空间新建会话并发送一条短消息。让同一条助手回复包含超过 128 MiB 的工具结果、中文、emoji 和可辨认的结尾。保留测试输入供比对。
2. 在隔离实例中让第二次 `workspaceState:saveConversationChunk` 返回失败。确认出现会话名和「重试保存」，原文件内容未改变。不要在用户会话中注入故障。
3. 恢复通道，点击「重试保存」。等提示消失后追加一条消息，重启 Studio 并打开原会话。核对消息顺序、回复结尾和完整工具结果，超大回复应只出现一次。
4. 再追加消息并重启，确认历史和两次追加均保留。将隔离目录中的主文件移开，验证能恢复到备份所含的上一版历史。

## 保存与恢复边界

- 沿用 [ADR 0057](../decisions/0057-conversations-stored-one-file-each.md) 的单会话文件格式、历史保护和备份。普通批次仍走 `setSection`。单条消息独占的批次超过 32 MiB 时，按 UTF-8 字节分块，每块最多 4 MiB。消息正文没有固定的总字节上限。
- 渲染进程分段编码长文本。主进程按顺序写入私有临时文件，检查完整性和结构，按文件中的区间写出正文。只有工作空间服务完成保存才确认成功。重试从头发送，旧文件在收齐分块前保持原样。
- 传输按窗口、工作空间和身份隔离，上传和读取分别最多并行 8 个任务。窗口销毁、跨文档导航、渲染进程退出、服务释放或传输空闲 30 秒后释放资源。读取时逐段验证文件版本和内容摘要，预加载层还原消息。
- 原有 JSON 深度、节点数、字段名、结构和元数据检查仍生效。磁盘须能容纳临时文件、新正文和备份。打开会话时界面仍需要足够的内存，每个字段还受 JavaScript 单个字符串长度限制。

## 2026-12-20 隔离验证

- 真实 Electron 工作台使用合成事件生成含中文和 emoji 的 160 MiB 单条回复。第二块失败时旧文件未变，点击重试后追加消息，连续两次重启核对正文、顺序和去重均通过。未调用外部模型，未使用用户数据。
- 存储与传输测试使用 132 MiB 单条消息，压力模式使用 544 MiB 单条消息，内含多个工具结果。验证未收齐时不提交、追加保存、主文件损坏后从备份读取，并逐字段比对解码结果。该压力测试不经过 Electron 界面。

```sh
pnpm exec vitest run src/renderer/src/utils/workspace-state.test.ts src/main/workspace/workspace-state-ipc.test.ts src/main/workspace/workspace-state-service.test.ts src/main/workspace/conversation-stream.test.ts
CCLINK_LARGE_CONVERSATION_STRESS=1 pnpm exec vitest run src/main/workspace/conversation-stream.test.ts
```
