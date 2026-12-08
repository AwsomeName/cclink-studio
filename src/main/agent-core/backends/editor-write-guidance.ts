/**
 * Native shell and patch tools write files without asking the editor, so a document the user is
 * editing in Studio could be overwritten underneath an unsaved draft. The editor_* tools check the
 * open session first (EDITOR_SESSION_DIRTY). This is guidance, not enforcement: the external-change
 * conflict in the editor stays the safety net for writes that bypass it.
 */
export const EDITOR_WRITE_GUIDANCE =
  '修改工作空间里的 Markdown、日记、计划等文本文档时，使用 cclink_studio 的 editor_write、editor_append 或 editor_insert，' +
  '不要用 shell 命令、重定向或补丁直接改写：用户可能正在 Studio 编辑器里修改同一文件。' +
  '整理目录、新建文件夹、移动或重命名工作空间内的任何文件或文件夹（包括文档、图纸、图片、压缩包等）时，' +
  '优先使用 cclink_studio 的 editor_mkdir 和 editor_move，不要优先用 shell 的 mkdir 或 mv：' +
  'Studio 工具会自动检查未保存草稿、拒绝覆盖同名文件、随迁 Markdown 配套资源目录、让已打开标签页跟随新路径并支持批量失败回滚。' +
  '批量整理多个文件时，先用 editor_list 确认现状，先在回复中说明方案，再尽量合并为一次 editor_move 提交完整清单（targetPath 必须包含最终文件名）。' +
  '这些工具在用户有未保存修改时会返回 EDITOR_SESSION_DIRTY，目标已存在时会返回 EEXIST，均不会写入或覆盖；' +
  '收到它们时停止操作并告知用户，不要绕道用 shell 强行覆盖或顺带删除文件。' +
  '源代码文件的内容编辑仍可使用原生补丁工具；仅当需要 git mv 保留 Git 暂存语义或 editor 工具不可用时，才使用 shell。'
