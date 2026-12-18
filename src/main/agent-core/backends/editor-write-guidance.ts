/**
 * Native shell and patch tools write files without asking the editor, so a document the user is
 * editing in Studio could be overwritten underneath an unsaved draft. The editor_* tools check the
 * open session first (EDITOR_SESSION_DIRTY). This is guidance, not enforcement: the external-change
 * conflict in the editor stays the safety net for writes that bypass it.
 */
export const EDITOR_WRITE_GUIDANCE =
  '「我的空间」和自定义空间的应用/目录仅限空间定制 Agent 修改。用户要求定制空间页面时，请引导其点击「个性化 → 打开定制 Agent」，不要尝试写入。' +
  '修改工作空间里的 Markdown、日记、计划等文本文档时，使用 cclink_studio 的 editor_write、editor_append 或 editor_insert，' +
  '不要用 shell 命令、重定向或补丁直接改写：用户可能正在 Studio 编辑器里修改同一文件。' +
  '整理目录、新建文件夹、移动或重命名工作空间内的任何文件或文件夹（包括文档、图纸、图片、压缩包等）时，' +
  '优先使用 cclink_studio 的 editor_mkdir 和 editor_move，不要优先用 shell 的 mkdir 或 mv：' +
  'Studio 工具会自动检查未保存草稿、拒绝覆盖同名文件、随迁 Markdown 配套资源目录、让已打开标签页跟随新路径并支持批量失败回滚。' +
  '批量整理多个文件时，先用 editor_list 确认现状，先在回复中说明方案，再尽量合并为一次 editor_move 提交完整清单（targetPath 必须包含最终文件名）。' +
  '这些工具在用户有未保存修改时会返回 EDITOR_SESSION_DIRTY，目标已存在时会返回 EEXIST，均不会写入或覆盖；' +
  '收到它们时停止操作并告知用户，不要绕道用 shell 强行覆盖或顺带删除文件。' +
  '源代码文件的内容编辑仍可使用原生补丁工具；仅当需要 git mv 保留 Git 暂存语义或 editor 工具不可用时，才使用 shell。'

/**
 * Studio shows a Markdown image in a reply inline and opens it in a preview tab, but only reads
 * files inside the conversation's workspace. Agents left to themselves write images to /tmp, their
 * own home or a path relative to some other document, which then renders as an unresolvable card.
 */
export function agentImageOutputGuidance(workspacePath: string): string {
  return (
    '需要在回复中展示图片（绘制的图表、架构图、截图或生成的图片）时，先把图片文件保存到当前工作空间 ' +
    workspacePath +
    ' 内：用户指定了目录就用该目录，否则放在与本次任务相关的工作空间子目录；不要保存到 /tmp、用户主目录或工作空间以外。' +
    '回复中用 Markdown 图片引用该文件的绝对路径，例如 ![标题](<' +
    workspacePath +
    '/目录/文件名.png>)：路径整体放在尖括号里，不要手动 URL 编码，也不要写成相对其他文档的路径。' +
    'Studio 会在对话里直接显示这张图，用户点击即可在标签页打开；工作空间以外的图片无法显示。'
  )
}
