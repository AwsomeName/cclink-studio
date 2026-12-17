// Guest only. Reuse Studio's Markdown round-trip rules without desktop stores or file APIs.
import React, { useEffect, useState } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { TableKit } from '@tiptap/extension-table'
import { IconCheck } from '../../src/renderer/src/components/common/Icons'
import { MarkdownCode } from '../../src/renderer/src/features/markdown/markdown-code-mark'
import { MarkdownParagraph } from '../../src/renderer/src/features/markdown/markdown-paragraph'
import { MarkdownListItem } from '../../src/renderer/src/features/markdown/markdown-list-item'
import { MarkdownLiteralBlock } from '../../src/renderer/src/features/markdown/markdown-literal-block'
import { MarkdownCellBreak } from '../../src/renderer/src/features/markdown/markdown-table-breaks'
import { analyzeEditableMarkdown } from '../../src/renderer/src/features/markdown/markdown-codec'
import {
  parseMarkdownEditorDocument,
  serializeMarkdownEditorDocument,
} from '../../src/renderer/src/features/markdown/markdown-editor-document'

const extensions = [
  StarterKit.configure({
    paragraph: false,
    code: false,
    listItem: false,
    underline: false,
    link: { openOnClick: false },
  }),
  Markdown,
  MarkdownCode,
  MarkdownParagraph,
  MarkdownListItem,
  MarkdownLiteralBlock,
  MarkdownCellBreak,
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit,
]

export function SpaceEditor({ entry, onEdit, onSave, onOpen, toolbarLead, toolbarExtra, saving }) {
  const [outline, showOutline] = useState(false)
  const [raw, setRaw] = useState(false)
  const [error, setError] = useState('')
  const editor = useEditor({
    extensions,
    injectCSS: false,
    editorProps: { attributes: { class: 'tiptap' } },
    onUpdate: ({ editor }) => {
      onEdit(serializeMarkdownEditorDocument(editor, entry.currentContent))
    },
  })
  useEffect(() => {
    if (!editor) return
    try {
      const source = entry.currentContent
      const doc = parseMarkdownEditorDocument(editor, source)
      const result = serializeMarkdownEditorDocument(editor, source, doc)
      if (!analyzeEditableMarkdown(source, result).safeToEdit) throw Error()
      editor.commands.setContent(doc, { emitUpdate: false, errorOnInvalidContent: true })
      setRaw(false)
    } catch {
      setRaw(true)
    }
  }, [editor, entry.versionHash])
  function save() {
    if (!editor || saving || !entry.dirty) return
    if (!raw) {
      try {
        const text = entry.currentContent
        const doc = parseMarkdownEditorDocument(editor, text)
        if (
          !analyzeEditableMarkdown(text, serializeMarkdownEditorDocument(editor, text, doc))
            .safeToSave
        )
          throw Error()
      } catch {
        setError('请在源码模式中核对内容后再保存。')
        setRaw(true)
        return
      }
    }
    setError('')
    void onSave()
  }
  const action = (fn) => () => fn(editor.chain().focus()).run()
  return (
    <div
      className="markdown-editor-wrapper space-editor"
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === 's') {
          event.preventDefault()
          save()
        }
      }}
    >
      <div className="editor-toolbar compact">
        {toolbarLead}
        {raw ? (
          <span>源码模式</span>
        ) : (
          editor && (
            <div className="toolbar-group">
              <select
                className="toolbar-select heading"
                aria-label="段落格式"
                value={
                  [1, 2, 3, 4, 5, 6].find((level) => editor.isActive('heading', { level })) || ''
                }
                onChange={(e) => {
                  const level = Number(e.target.value)
                  action((chain) => (level ? chain.setHeading({ level }) : chain.setParagraph()))()
                }}
              >
                <option value="">正文</option>
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={n}>
                    H{n}
                  </option>
                ))}
              </select>
              <button aria-label="粗体" onClick={action((c) => c.toggleBold())}>
                B
              </button>
              <button aria-label="斜体" onClick={action((c) => c.toggleItalic())}>
                I
              </button>
              <button onClick={action((c) => c.toggleBulletList())}>• 列表</button>
              <button onClick={action((c) => c.toggleTaskList())}>☐ 待办</button>
              <button title="在完整编辑器中编辑链接" onClick={onOpen} disabled={entry.dirty}>
                链接
              </button>
              <button title="在完整编辑器中插入图片" onClick={onOpen} disabled={entry.dirty}>
                图片
              </button>
              <button onClick={action((c) => c.insertTable({ rows: 3, cols: 3 }))}>表格</button>
            </div>
          )
        )}
        <div className="toolbar-trailing">
          <div className="toolbar-save-control" role="status">
            {entry.dirty ? (
              <button className="toolbar-save-action" disabled={saving} onClick={save}>
                {saving ? '保存中…' : '保存'}
              </button>
            ) : (
              <span className="toolbar-save-state">
                <IconCheck size={13} />
                已保存
              </span>
            )}
          </div>
          {toolbarExtra}
          <button onClick={() => showOutline(!outline)} aria-expanded={outline}>
            大纲
          </button>
        </div>
      </div>
      {outline && (
        <section className="space-outline" aria-label="文档大纲">
          <button disabled={entry.dirty} onClick={onOpen}>
            完整编辑器
          </button>
          {editor &&
            !raw &&
            Array.from(editor.view.dom.querySelectorAll('h1,h2,h3,h4,h5,h6'), (h, i) => (
              <button
                key={i}
                onClick={() => {
                  h.scrollIntoView({ block: 'center' })
                  showOutline(false)
                }}
              >
                {h.innerText}
              </button>
            ))}
        </section>
      )}
      {error && <div role="alert">{error}</div>}
      <div className="markdown-editor-body">
        {raw ? (
          <textarea
            aria-label="Markdown 正文"
            value={entry.currentContent}
            onChange={(event) => onEdit(event.target.value)}
          />
        ) : (
          <div className="tiptap-editor">
            <EditorContent editor={editor} />
          </div>
        )}
      </div>
    </div>
  )
}
