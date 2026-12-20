// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import {
  markdownDocumentExtensions,
  loadMarkdownDocument,
} from '../../src/renderer/src/features/markdown/markdown-document-view'
import { inspectMarkdownEditorBeforeSave } from '../../src/renderer/src/features/markdown/markdown-save-guard'
let editor: Editor
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  editor = new Editor({ element: null, extensions: markdownDocumentExtensions(2, {}) })
})
afterEach(() => {
  editor.destroy()
  vi.unstubAllGlobals()
})
const samples = {
  title: '# 标题\n\n## 子标题',
  marks: '正文 **粗体**、_斜体_、~~删除~~ 和 `中文`。',
  tasks: '- [x] check\n  - [ ] nested',
  list: '3. order\n4. next',
  quote: '> block\n>\n> - item',
  hr: '前\n\n---\n\n后',
  math: '$a^2+b^2$\n\n$$\nx^2\n$$',
  price: '价格 $4、$5，变量 \\$x。',
  code: '```ts\nconst amount = "$12"\n```',
  diagram: '```mermaid\ngraph TD\nA-->B\n```',
  link: '[中文](<a b.md> "title")',
  reference: '[名字][ref]\n\n[ref]: ./ref.md',
  footnote: '正文[^1]\n\n[^1]: 脚注',
  html: '<details>\n<summary>简介</summary>\n内容\n</details>',
  comment: '<!-- comment -->\n\n正文',
  raw: '::: info\n内容\n:::',
  table: '| A | B |\n| :-- | --: |\n|甲\\|乙|丙<br>丁|',
  image: '![a](a.png "标题") ![b](b.png)',
  sized: '<img src="a.png" alt="甲" width="120"> <img src="b.png" alt="乙" width="140">',
  break: 'line one  \nline two',
  unicode: '🧑‍🚀 你好 Cafe\u0301 ≠ Café',
  entity: '&copy; &amp; &#42; &lt;tag&gt;',
  escaped: '\\*literal\\* \\[x\\] \\#tag',
  indented: '    let a = 1\n    let b = 2',
  nested: '> - [x] **foo**\n>   - `bar`',
}
for (const [name, source] of Object.entries(samples))
  for (const [label, nl] of [
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ]) {
    it('F01 ' + name + ' ' + label + ' edit neighbor, save and reparse twice', () => {
      const initial = (source + '\n\nEND_MARK\n').replaceAll('\n', nl)
      loadMarkdownDocument(editor, initial)
      let end = -1
      editor.state.doc.descendants((n, p) => {
        if (n.isText && n.text?.includes('END_MARK')) end = p + n.text.indexOf('END_MARK') + 8
      })
      expect(end).toBeGreaterThan(0)
      editor.view.dispatch(editor.state.tr.insertText('改', end))
      const first = inspectMarkdownEditorBeforeSave(editor, initial)
      expect(first.safeToSave, JSON.stringify(first.diagnostics)).toBe(true)
      expect(first.markdown).toBe(initial.replace('END_MARK', 'END_MARK改'))
      loadMarkdownDocument(editor, first.markdown)
      const second = inspectMarkdownEditorBeforeSave(editor, first.markdown)
      expect(second.safeToSave).toBe(true)
      expect(second.markdown).toBe(first.markdown)
    })
  }
for (const [name, text] of Object.entries({
  amp: '&copy;',
  entity: '&#42;',
  dollars: '$1 $2',
  inline: '$a+b$',
  angles: '<b>bold</b>',
  link: '[a](b)',
  path: 'a\\b\\c',
  emoji: '👨‍👩‍👧',
  list: '1. example',
  task: '- [x] done',
  quote: '> hello',
  bold: '**a**',
  code: '`hello`',
  html: '<br>',
  currency: '价格 $10 或 $20',
  table: '甲|乙',
})) {
  it('F02 literal ' + name + ' typed as plain text retains its visible text', () => {
    loadMarkdownDocument(editor, 'end')
    editor.view.dispatch(editor.state.tr.insertText(text, 1, 4))
    const before = editor.state.doc.textContent
    expect(before).toBe(text)
    const saved = inspectMarkdownEditorBeforeSave(editor, 'end')
    if (!saved.safeToSave) throw Error('blocked: ' + saved.markdown)
    loadMarkdownDocument(editor, saved.markdown)
    expect(editor.state.doc.textContent, 'stored: ' + saved.markdown).toBe(before)
  })
}

it.each([
  '&amp;copy;',
  '`&copy;`',
  '&#42;',
  '&copy;',
  '[中文](<a b.md> "title")',
  '[中文](<a b.md>) <b>raw</b>',
])('F03 retain the original spelling next to %s', (source) => {
  const original = source + '\n\nend'
  loadMarkdownDocument(editor, original)
  const end = editor.state.doc.content.size - 1
  editor.view.dispatch(editor.state.tr.insertText('!', end))
  const result = inspectMarkdownEditorBeforeSave(editor, original)
  expect(result.safeToSave).toBe(true)
  expect(result.markdown).toBe(original + '!')
  if (source === '&copy;') expect(editor.state.doc.textContent).toBe('©end!')
  if (source === '&amp;copy;' || source === '`&copy;`')
    expect(editor.state.doc.textContent).toBe('&copy;end!')
})
