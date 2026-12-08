/**
 * Native shell and patch tools write files without asking the editor, so a document the user is
 * editing in Studio could be overwritten underneath an unsaved draft. The editor_* tools check the
 * open session first (EDITOR_SESSION_DIRTY). This is guidance, not enforcement: the external-change
 * conflict in the editor stays the safety net for writes that bypass it.
 */
export const EDITOR_WRITE_GUIDANCE =
  '修改工作空间里的 Markdown、日记、计划等文本文档时，使用 cclink_studio 的 editor_write、editor_append 或 editor_insert，' +
  '不要用 shell 命令、重定向或补丁直接改写：用户可能正在 Studio 编辑器里修改同一文件。' +
  '这些工具在用户有未保存修改时会返回 EDITOR_SESSION_DIRTY 且不写入；收到它时停止写入，请用户先保存或放弃修改后再继续。' +
  '源代码文件仍可使用原生补丁工具。' +
  '这条约束只针对改写文档内容：整理目录、新建文件夹、移动或重命名任何文件（包括文档、图片、压缩包）不受此限制，' +
  '可以在当前工作区内使用 shell 的 mkdir、mv 完成；移动前先确认目标路径不存在同名文件，不要覆盖，也不要顺带删除文件。'
