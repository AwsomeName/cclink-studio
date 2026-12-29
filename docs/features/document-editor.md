# CCLink Studio 文档编辑器

## 支持格式与双模式架构

Markdown 正文用 Tiptap / ProseMirror 编辑，源码视图使用 CodeMirror 6。切换前核对当前文件与未保存内容，不能用旧视图覆盖更新的文本。不能安全往返的结构优先保留源码。外部修改、保存失败与恢复遵循[自动保存](document-autosave.md)。其他格式按[文件支持表](file-type-support.md)路由，只读预览不提供写回。回归用[稳定性矩阵](../testing/markdown-stability-matrix.md)。

## 正文、源码与保存

本地和远程 Markdown 共用正文解析、排版、图片和 Mermaid 预览。HTML 按来源使用本地浏览器或远程隔离视图。Office、PDF、媒体和压缩包的预览范围以[文件支持表](file-type-support.md)为准。

- **CCLink**。[远程编辑器](../../src/renderer/src/features/cclink-remote/RemoteFileViewer.tsx)在设备在线、有读写能力、内容完整、已有 SHA-256 且无冲突时，允许直接编辑 Markdown 正文，也可切到源码。加载时暂停编辑，保存时按原哈希写回远端。离线、能力不足、内容截断、缺哈希或冲突时正文降为只读。复验时在远端另改同一文件，核实保存会报告冲突并保留本地修改。
- **CodexHost**。[文件通道](../../src/main/codexhost/codexhost-remote-provider.ts#L64-L75)固定只读，切到源码也不能直接写回。远端 Agent 的操作另按该会话授权。

普通编辑经工作台草稿和保存链路写回，保留未保存提示。保存前核对磁盘或远端版本。手动保存、自动保存、切项目和重启时都要检查外部修改与冲突，不能靠清空草稿恢复。

## 当前用户能力

- 在工作台 Tab 中打开 Markdown 和文本文件。
- 使用基础富文本工具栏和 Markdown 快捷输入。
- 按[自动保存约定](document-autosave.md)或手动保存文件并恢复未保存草稿。
- 让当前 Agent 会话读取、覆盖、追加或保存 Markdown。
- 将 Markdown 转换为微信公众号兼容 HTML；预览、复制和保存共用同一文档级转换结果。
- 微信转换会隐藏 CCLink 文档元数据和有效 YAML frontmatter，不修改原 Markdown。
- 相对本地图片会按 Markdown 文件位置读取并内嵌为 data URL：最多 30 张、单张 5MB、总计
  25MB，支持 PNG、JPEG、GIF 和 WebP；缺失或超限图片显示明确提示。
- 保存的 HTML 可离线携带已内嵌图片。复制到公众号会携带同一 HTML 和图片数据，但微信后台
  是否接受、压缩或重新上传图片由微信编辑器决定，粘贴后仍需人工检查。

Markdown S 级保持单一所见即所得文档体验，只支持明确列出的常用 Markdown。完整图片和表格交互、保存冲突以及选区带行号发送到会话已完成。本地与远程 Markdown 共用 Mermaid 图表预览，点击编辑仅对可写正文开放。公式等结构按[正文规格](markdown-wysiwyg.md)核对，复杂结构保留源码。AI 行内改写、翻译、续写等能力属于后续专项。

## MCP 工具集成 ✅ 已实现

Agent 通过 `EditorToolModule`（`src/main/mcp/modules/editor/index.ts`）操作编辑器，共 **8 个工具**。
写入、追加和插入由主进程直接写入并回读校验目标文件；读取当前活跃编辑器和请求保存仍通过有界
IPC 请求/响应完成：

| 工具            | 说明                                                      |
| --------------- | --------------------------------------------------------- |
| `editor_mkdir` | 在本地工作空间递归创建目录，遇到同名文件拒绝 |
| `editor_move` | 移动或改名，同名和未保存草稿拒绝，Markdown 附件随迁 |
| `editor_write`  | 必传 `filePath` 和完整 `content`，按磁盘版本写入并校验。脏稿、未解决的冲突或写入期间版本变化均拒绝。成功返回 `persisted`、`verified`、路径和字节数，不创建 Tab |
| `editor_append` | 在文档末尾追加 Markdown                                   |
| `editor_insert` | 在指定位置（start/end）插入 Markdown                      |
| `editor_read`   | 读取当前编辑器的 Markdown 内容                            |
| `editor_list`   | 列出本地目录中的文件和子目录                              |
| `editor_save`   | 保存当前编辑器内容到磁盘（需已关联文件路径）              |

**数据流**：`editor_write`、`editor_append`、`editor_insert` → 主进程文件服务写入并回读校验；无明确文件路径的
`editor_read` → `editor:readRequest` / `editor:readResponse`，`editor_save` → `editor:saveRequest` / `editor:saveResult`。
read/save 订阅允许 Markdown 与源码编辑器等 consumer 并存；每个 disposer 只移除自身 handler，后
订阅不会替换已有订阅。
旧的内容广播机制已退役，写入结果以文件服务回读为准。
