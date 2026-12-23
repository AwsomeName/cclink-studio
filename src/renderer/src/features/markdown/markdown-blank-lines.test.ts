import { Editor } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMarkdownDocument, markdownDocumentExtensions } from './markdown-document-view'
import { markdownEditorBlocks } from './markdown-codec'
import { parseMarkdownEditorDocument } from './markdown-editor-document'
import { inspectMarkdownEditorBeforeSave } from './markdown-save-guard'

let editor: Editor
beforeEach(() => {
  vi.stubGlobal('window', { HTMLUnknownElement: class {} })
  editor = new Editor({
    element: null,
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    extensions: markdownDocumentExtensions(2, {}),
  })
})
afterEach(() => {
  editor.destroy()
  vi.unstubAllGlobals()
})

function save(reference: string) {
  const check = inspectMarkdownEditorBeforeSave(editor, reference)
  expect(check.safeToSave).toBe(true)
  expect(check.reparsedMarkdown).toEqual(check.markdown)
  return check.markdown
}

describe('Markdown blank lines', () => {
  it('maps each extra paragraph to its own source line for reading position', () => {
    const source = '# Title\n\n\n\nAlpha\n\nBeta'
    loadMarkdownDocument(editor, source)
    const blocks = markdownEditorBlocks(source)
    expect(blocks).toHaveLength(editor.state.doc.childCount)
    expect(blocks.map((block) => block.startLine)).toEqual([1, 3, 4, 5, 7])
  })

  it.each([
    '\n\n\n',
    '\n\n甲\n\n\n乙\n\n\n',
    '\n甲\n\n乙\n',
    '甲\n\n\nCCLINKEMPTYPARAGRAPH\n\n\n乙',
    '甲\n\n\nCCLINKEMPTYPARAGRAP&#72;\n\n\n乙',
    '\u00a0\n',
    '甲\n\n\n&nbsp;\n\n\n乙',
    '甲\n\n\n\u3000\n\n\n乙',
    '甲\n\n\n$$\nx\n\n\ny\n$$\n\n\n乙',
    '甲\n\n\n~~~\na\n\n\nb\n~~~\n\n',
    '甲\n\n\n# 标题\n\n\n乙',
    '甲\n\n\n- 一\n- 二\n\n\n乙',
  ])('preserves boundaries and protected content in %j', (source) => {
    expect(loadMarkdownDocument(editor, source)).toEqual([])
    expect(save(source)).toBe(source)
  })

  it.each([
    '[引用][a]\n\n[a]: https://example.org',
    '[引用][a]\n\n[a]: https://example.org\n',
    '[引用][a]\n\n\n[a]: https://example.org\n\n\n末尾',
    '1. 第一\n\n\n2. 第二',
    '- 第一\n\n\n\n\n- 第二',
    '- [ ] 第一\n\n\n- [x] 第二',
  ])('keeps the original gaps around %j across repeated saves', (body) => {
    const source = '# 标题\n\n\n' + body
    expect(loadMarkdownDocument(editor, source)).toEqual([])
    editor.view.dispatch(editor.state.tr.insertText('新', 1))
    const first = save(source)
    expect(first).toBe(source.replace('标题', '新标题'))
    expect(loadMarkdownDocument(editor, first)).toEqual([])
    expect(save(first)).toBe(first)
  })

  it('retains gaps when a document must be recovered block by block', () => {
    const source = '\n甲\n\n\n\n乙\n\n\n'
    vi.spyOn(editor.markdown!, 'parse').mockImplementationOnce(() => {
      throw new Error('full document parse failed')
    })
    expect(loadMarkdownDocument(editor, source)).toHaveLength(1)
    expect(save(source)).toBe(source)
  })

  it('keeps the last lines of an unclosed fence inside the code block', () => {
    const source = '甲\n\n\n~~~\na\n\n\n'
    const doc = parseMarkdownEditorDocument(editor, source)
    expect(doc.content?.map((node) => node.type)).toEqual(['paragraph', 'paragraph', 'codeBlock'])
    expect(doc.content?.at(-1)?.content?.[0]?.text).toBe('a\n\n')
    expect(loadMarkdownDocument(editor, source)).toEqual([])
    expect(save(source)).toBe(source)
  })

  it('keeps the number of lines in a whitespace-only document', () => {
    const source = '\n  \n\t\n'
    expect(loadMarkdownDocument(editor, source)).toEqual([])
    expect(save(source)).toBe('\n\n\n')
  })

  it('does not restore the old list after editing an item', () => {
    const source = '1. 第一\n\n\n2. 第二'
    expect(loadMarkdownDocument(editor, source)).toEqual([])
    editor.view.dispatch(editor.state.tr.insertText('新', 3))
    expect(save(source)).toContain('1. 新第一')
  })

  it.each([1, 2, 3, 4, 5, 6])(
    'keeps %i blank lines after unrelated and adjacent edits',
    (count) => {
      const source = '# 标题\n\n甲' + '\n'.repeat(count + 1) + '乙\n'
      expect(loadMarkdownDocument(editor, source)).toEqual([])
      editor.view.dispatch(editor.state.tr.insertText('新', 1))
      const first = save(source)
      expect(first).toBe(source.replace('标题', '新标题'))
      expect(loadMarkdownDocument(editor, first)).toEqual([])
      editor.view.dispatch(editor.state.tr.insertText('方', editor.state.doc.content.size - 1))
      expect(save(first)).toBe(first.replace('乙', '乙方'))
    },
  )

  it('keeps inserted empty paragraphs editable and respects deletion after reopening', () => {
    loadMarkdownDocument(editor, '甲乙')
    editor.commands.setTextSelection(2)
    for (let i = 0; i < 4; i++) editor.commands.splitBlock()
    const saved = save('甲乙')
    expect(saved).toBe('甲\n\n\n\n\n乙')
    loadMarkdownDocument(editor, saved)
    expect(editor.state.doc.childCount).toBe(5)
    editor.commands.deleteRange({ from: 3, to: 5 })
    expect(save(saved)).toBe('甲\n\n\n\n乙')
  })

  it('keeps CRLF, table spacing and fenced code intact', () => {
    const source = [
      '甲',
      '',
      '',
      '| x | y |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '',
      '',
      '~~~',
      'a',
      '',
      '',
      'b',
      '~~~',
      '',
      '乙',
      '',
    ].join('\r\n')
    expect(loadMarkdownDocument(editor, source)).toEqual([])
    editor.view.dispatch(editor.state.tr.insertText('新', 1))
    expect(save(source)).toBe('新' + source)
  })
})
