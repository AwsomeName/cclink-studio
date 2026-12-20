import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { Table } from '@tiptap/extension-table'
import { TableRow } from '@tiptap/extension-table-row'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import Link from '@tiptap/extension-link'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { MarkdownLiteralBlock } from './markdown-literal-block'
import { MarkdownCellBreak } from './markdown-table-breaks'
import { analyzeEditableMarkdown } from './markdown-codec'
import { MarkdownListItem } from './markdown-list-item'
import { parseMarkdownEditorDocument } from './markdown-editor-document'
import { inspectMarkdownEditorBeforeSave } from './markdown-save-guard'

let editor: Editor

beforeEach(() => {
  vi.stubGlobal('window', { HTMLUnknownElement: class {} })
  editor = new Editor({
    element: null,
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    extensions: [
      StarterKit.configure({ listItem: false, link: false }),
      Markdown,
      MarkdownListItem,
      MarkdownLiteralBlock,
      MarkdownCellBreak,
      TaskList,
      TaskItem.configure({ nested: true }),
      Table,
      TableRow,
      TableCell,
      TableHeader,
      Link,
    ],
  })
})

afterEach(() => {
  editor.destroy()
  vi.unstubAllGlobals()
})

describe('inspectMarkdownEditorBeforeSave', () => {
  it.each([
    '这里有 <span title="属性">文字</span>。',
    '<!-- 备注\n\n\n包含 $5、反引号和缩进    \n-->',
    '<script>window.shouldNeverRun = true</script>',
    '<img src="external.png" style="width:50%">',
  ])('keeps an HTML-bearing block editable as text and saves its exact source (%s)', (raw) => {
    const source = ['# 日记', '', raw, '', '继续写。', ''].join('\n')
    const parsed = parseMarkdownEditorDocument(editor, source)
    editor.commands.setContent(parsed, { emitUpdate: false })
    expect(parsed.content?.map((node) => node.type)).toEqual([
      'heading',
      'markdownLiteralBlock',
      'paragraph',
    ])
    expect(analyzeEditableMarkdown(source).safeToEdit).toBe(true)
    editor.view.dispatch(editor.state.tr.insertText('新增。', editor.state.doc.content.size - 1))
    const inspection = inspectMarkdownEditorBeforeSave(editor, source)
    expect(inspection.safeToSave).toBe(true)
    expect(inspection.markdown).toBe(source.replace('继续写。', '继续写。新增。'))
    expect(inspection.reparsedMarkdown).toBe(inspection.markdown)
    expect(analyzeEditableMarkdown(source, source.replace(raw, '')).safeToSave).toBe(false)
  })

  it('edits a table whose cells break lines with <br> as a table and keeps each spelling', () => {
    const table = '| 事项 | 备注 |\n| --- | --- |\n| 早上 | 上行<br />下行<br>再下行 |'
    const source = ['# 日记', '', table, '', '继续写。', ''].join('\n')
    const parsed = parseMarkdownEditorDocument(editor, source)
    editor.commands.setContent(parsed, { emitUpdate: false })
    expect(parsed.content?.map((node) => node.type)).toEqual(['heading', 'table', 'paragraph'])
    expect(() => editor.state.doc.check()).not.toThrow()
    expect(analyzeEditableMarkdown(source).safeToEdit).toBe(true)
    editor.view.dispatch(editor.state.tr.insertText('新增。', editor.state.doc.content.size - 1))
    const inspection = inspectMarkdownEditorBeforeSave(editor, source)
    expect(inspection.safeToSave).toBe(true)
    expect(inspection.markdown).toBe(source.replace('继续写。', '继续写。新增。'))
    expect(analyzeEditableMarkdown(source, source.replace(table, '')).safeToSave).toBe(false)
  })

  it('detects whitespace loss or a swapped HTML fragment even if both fragments render alike', () => {
    const first = '<!-- a  -->'
    const second = '<!-- a -->'
    const source = [first, '间隔', second].join('\n\n')
    expect(analyzeEditableMarkdown(source, source.replace(first, second)).safeToSave).toBe(false)
    expect(analyzeEditableMarkdown(source, [second, '间隔', first].join('\n\n')).safeToSave).toBe(
      false,
    )
  })

  it('isolates footnotes and retains genuine code fences and inline code', () => {
    const raw = '<!--保持-->'
    const source = ['```cclink-preserved-html', '0', '```', '', raw, '', '`<br>`'].join('\n')
    editor.commands.setContent(parseMarkdownEditorDocument(editor, source))
    expect(inspectMarkdownEditorBeforeSave(editor, source).markdown).toBe(source)
    const note = source + '\n\n[^1]: 脚注'
    expect(analyzeEditableMarkdown(note).safeToEdit).toBe(true)
    expect(analyzeEditableMarkdown(note, source).safeToSave).toBe(false)
  })

  it('accepts empty ordered and task placeholders after hydration', () => {
    const source = ['1.', '2.', '3.', '', '- [ ]', '- [ ]', '- [ ]'].join('\n')
    editor.commands.setContent(parseMarkdownEditorDocument(editor, source), { emitUpdate: false })

    const inspection = inspectMarkdownEditorBeforeSave(editor, source)

    expect(inspection.safeToSave).toBe(true)
    expect(inspection.diagnostics).toEqual([])
    // Untouched placeholders keep the document's own spelling instead of the serializer's.
    expect(inspection.markdown).toBe(source)
  })

  it('accepts a representative document after a second parse and serialization', () => {
    const source = [
      '# 文档',
      '',
      '7. 第七项',
      '8. 第八项',
      '',
      '| 左 | 中 | 右 |',
      '| :--- | :---: | ---: |',
      '| a | b | c |',
      '',
      '[链接][target]  ',
      '换行后正文',
      '',
      '[target]: https://example.com "标题"',
    ].join('\n')
    editor.commands.setContent(editor.markdown!.parse(source), { emitUpdate: false })

    const inspection = inspectMarkdownEditorBeforeSave(editor, source)

    expect(inspection.safeToSave).toBe(true)
    expect(inspection.diagnostics).toEqual([])
    expect(inspection.reparsedMarkdown).toBeTruthy()
  })

  it('blocks saving when a second serialization loses ordinary text', () => {
    editor.commands.setContent(editor.markdown!.parse('# 文档\n\n不能丢失的正文'), {
      emitUpdate: false,
    })
    const serialize = editor.markdown!.serialize.bind(editor.markdown)
    let calls = 0
    vi.spyOn(editor.markdown!, 'serialize').mockImplementation((document) => {
      calls += 1
      return calls === 1 ? serialize(document) : '# 文档'
    })

    const inspection = inspectMarkdownEditorBeforeSave(editor)

    expect(inspection.safeToSave).toBe(false)
    expect(inspection.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'structural-roundtrip-mismatch',
        message: expect.stringContaining('正文内容'),
      }),
    )
  })
})

it('keeps neighboring Markdown editable when one paragraph throws and refuses a lossy save', async () => {
  const { editableMarkdownDocument } = await import('./markdown-editor-document')
  const source = '# 标题\n\n失败片段\n\n- [ ] 继续'
  const parse = editor.markdown!.parse.bind(editor.markdown)
  vi.spyOn(editor.markdown!, 'parse').mockImplementation((text) => {
    if (text.includes('失败片段')) throw Error('fixture')
    return parse(text)
  })
  const { doc, diagnostics } = editableMarkdownDocument(editor, source)
  expect(doc.content?.map((n) => n.type)).toEqual(['heading', 'markdownLiteralBlock', 'taskList'])
  expect(diagnostics).toMatchObject([{ startLine: 3, endLine: 3 }])
  editor.commands.setContent(doc, { emitUpdate: false })
  editor.view.dispatch(editor.state.tr.insertText('新增', 1))
  const check = inspectMarkdownEditorBeforeSave(editor, source)
  expect(check.markdown).toBe(source.replace('标题', '新增标题'))
  expect(check.safeToSave).toBe(false)
})

it('preserves directive markers, frontmatter, code fences and line endings on unrelated edits', () => {
  const text = [
    '---',
    'title: "A"  ',
    '---',
    '',
    ':::note',
    '',
    '# 进度',
    '',
    ':::',
    '',
    '~~~md',
    '[^x]: fenced',
    '~~~',
    '',
    '[^x]: note  ',
  ].join('\r\n')
  editor.commands.setContent(parseMarkdownEditorDocument(editor, text), { emitUpdate: false })
  expect(editor.getJSON().content?.map((n) => n.type)).toEqual([
    'markdownLiteralBlock',
    'markdownLiteralBlock',
    'heading',
    'markdownLiteralBlock',
    'codeBlock',
    'markdownLiteralBlock',
  ])
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'heading')
      editor.view.dispatch(editor.state.tr.insertText('更新', pos + 1))
  })
  const inspection = inspectMarkdownEditorBeforeSave(editor, text)
  expect(inspection.safeToSave).toBe(true)
  expect(inspection.markdown).toBe(text.replace('进度', '更新进度'))
  expect(analyzeEditableMarkdown(text, text.replace('note  ', 'note')).safeToSave).toBe(false)
})

it('renders a plan between two horizontal rules as editable Markdown, not metadata', async () => {
  const { editableMarkdownDocument } = await import('./markdown-editor-document')
  const source = ['---', '', '# 本周计划', '', '- [ ] 测试首板', '', '---', '', '记录'].join('\n')
  const { doc } = editableMarkdownDocument(editor, source)
  expect(doc.content?.map((n) => n.type)).toEqual([
    'horizontalRule',
    'heading',
    'taskList',
    'horizontalRule',
    'paragraph',
  ])
  editor.commands.setContent(doc, { emitUpdate: false })
  expect(inspectMarkdownEditorBeforeSave(editor, source).markdown).toBe(source)
})
