import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMarkdownDocument, markdownDocumentExtensions } from './markdown-document-view'
import { inspectMarkdownRoundTrip } from './markdown-codec'
import { editableMarkdownDocument, parseMarkdownEditorDocument } from './markdown-editor-document'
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

function save(reference?: string) {
  const check = inspectMarkdownEditorBeforeSave(editor, reference)
  expect(check.diagnostics).toEqual([])
  expect(check.safeToSave).toBe(true)
  expect(check.reparsedMarkdown).toBe(check.markdown)
  return check.markdown
}

describe('Markdown Unicode whitespace preservation', () => {
  const SPACES = ['\u00a0', '\u3000', '\u202f', '\u2009'] as const

  describe.each(SPACES)('preserves %j across load, unrelated edit, save and reopen', (space) => {
    it.each([
      ['ATX heading trailing', `## 今日打卡${space}`],
      ['ATX heading leading', `## ${space}今日打卡`],
      ['ATX heading both + closing hashes', `## ${space}今日打卡${space} ##`],
      ['ATX hash followed directly by unicode space', `##${space}今日打卡`],
      [
        'ATX hash followed by unicode space and trailing unicode space',
        `##${space}今日打卡${space}`,
      ],
      ['blockquote pseudo-heading with unicode space', `> ##${space}今日打卡`],
      ['list pseudo-heading with unicode space', `- ##${space}今日打卡`],
      ['Setext heading trailing', `今日打卡${space}\n===`],
      ['unordered list tail', `- 甲\n- 乙${space}`],
      ['ordered list tail', `1. 甲\n2. 乙${space}`],
      ['nested list tail', `- 甲\n  - 乙${space}`],
      ['heading inside list', `- ## 标题${space}`],
      ['blockquote heading', `> ## 标题${space}`],
      ['blockquote list tail', `> - 列表项${space}`],
      ['nested blockquote heading', `> > ## 标题${space}`],
      ['blockquote pure unicode space', `> ${space}`],
      ['heading ending with link + space', `## [链接](https://example.com)${space}`],
      ['task item leading and trailing', `- [ ] ${space}任务${space}`],
      ['checked task item leading', `- [x] ${space}完成`],
      ['pseudo-task marker followed directly by unicode space', `- [ ]${space}任务`],
      ['pseudo-task marker with trailing unicode space', `- [x]${space}完成${space}`],
      ['blockquote pseudo-task marker with unicode space', `> - [ ]${space}任务`],
      ['inline code trailing', `正文 \`甲${space}\` 结束`],
      ['inline code leading', `正文 \`${space}甲\` 结束`],
      ['link text trailing', `[甲${space}](https://example.com)`],
      ['link text leading', `[${space}甲](https://example.com)`],
      ['multiple unicode-space paragraphs', `${space}\n\n${space}`],
      ['backslash before trailing space', `## 标题\\${space}`],
      ['double backslash before trailing space', `## 标题\\\\${space}`],
      ['unicode space before hardbreak', `第一行${space}  \n第二行`],
    ])('%s', (_label, block) => {
      const source = `${block}\n\n末尾记录\n`
      expect(loadMarkdownDocument(editor, source)).toEqual([])
      editor.view.dispatch(editor.state.tr.insertText('已改', editor.state.doc.content.size - 1))
      const first = save(source)
      expect(first).toBe(`${block}\n\n末尾记录已改\n`)
      expect(loadMarkdownDocument(editor, first)).toEqual([])
      expect(save(first)).toBe(first)
    })

    it('preserves unicode space in mixed bullet and task lists without blocking save', () => {
      const source = `- 普通项\n- [ ] 任务${space}\n\n末尾记录\n`
      expect(loadMarkdownDocument(editor, source)).toEqual([])
      editor.view.dispatch(editor.state.tr.insertText('已改', editor.state.doc.content.size - 1))
      const first = save(source)
      expect(first).toContain(`- [ ] 任务${space}`)
      expect(first).toContain('末尾记录已改')
      expect(loadMarkdownDocument(editor, first)).toEqual([])
      expect(save(first)).toBe(first)
    })
  })

  it('saves standalone multiple NBSP paragraphs without collapsing to empty string', () => {
    const source = '\u00a0\n\n\u00a0'
    expect(loadMarkdownDocument(editor, source)).toEqual([])
    const saved = save(source)
    expect(saved).toBe(source)
    expect(loadMarkdownDocument(editor, saved)).toEqual([])
    expect(save(saved)).toBe(source)
  })

  it('allows manually inserting and deleting NBSP in headings, lists, task items and inline code', () => {
    const source = ['## 标题', '', '- 列表', '', '- [ ] 任务', '', '正文 `代码` 结束'].join('\n')
    expect(loadMarkdownDocument(editor, source)).toEqual([])

    const insertions: number[] = []
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && ['标题', '列表', '任务', '代码'].includes(node.text ?? '')) {
        insertions.push(pos + (node.text?.length ?? 0))
      }
    })
    expect(insertions).toHaveLength(4)
    let tr = editor.state.tr
    for (const pos of insertions.reverse()) {
      tr = tr.insertText('\u00a0', pos)
    }
    editor.view.dispatch(tr)

    const withNbsp = save(source)
    expect(withNbsp).toBe(
      [
        '## 标题\u00a0',
        '',
        '- 列表\u00a0',
        '',
        '- [ ] 任务\u00a0',
        '',
        '正文 `代码\u00a0` 结束',
      ].join('\n'),
    )

    expect(loadMarkdownDocument(editor, withNbsp)).toEqual([])
    const deletions: Array<{ from: number; to: number }> = []
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text?.endsWith('\u00a0')) {
        deletions.push({ from: pos + node.text.length - 1, to: pos + node.text.length })
      }
    })
    expect(deletions).toHaveLength(4)
    let deleteTr = editor.state.tr
    for (const range of deletions.reverse()) {
      deleteTr = deleteTr.delete(range.from, range.to)
    }
    editor.view.dispatch(deleteTr)
    expect(save(withNbsp)).toBe(source)
  })

  it('retains NBSP-only paragraphs and headings when recovering block by block', () => {
    const source = '甲\n\n\u00a0\n\n# 乙\u00a0\n\n丙'
    const originalParse = editor.markdown!.parse.bind(editor.markdown)
    let failedOnce = false
    vi.spyOn(editor.markdown!, 'parse').mockImplementation((input) => {
      if (!failedOnce) {
        failedOnce = true
        throw new Error('simulated full parse error')
      }
      return originalParse(input)
    })

    const { doc, diagnostics } = editableMarkdownDocument(editor, source)
    expect(diagnostics).toHaveLength(1)
    editor.commands.setContent(doc, { emitUpdate: false })
    const saved = save(source)
    expect(saved).toBe(source)
  })

  it('does not rewrite code blocks, math, entities, URLs, or CRLF line endings', () => {
    const source = [
      '```txt',
      'code\u00a0',
      '```',
      '',
      '    indented\u00a0',
      '',
      '$$',
      'x\u00a0',
      '$$',
      '',
      '正文 `$a\u00a0$` 与 $b\u00a0$ 和 &nbsp; 结束',
      '',
      '## 标题\u00a0',
      '',
      '末段',
      '',
    ].join('\r\n')

    expect(loadMarkdownDocument(editor, source)).toEqual([])
    editor.view.dispatch(editor.state.tr.insertText('新增', editor.state.doc.content.size - 1))
    const saved = save(source)
    expect(saved).toBe(source.replace('末段', '末段新增'))
    expect(saved).not.toContain('&#160;')
  })

  it('does not encode NBSP inside a multiline inline code span', () => {
    const source = ['正文 `第一行\u00a0', '第二行` 结束', '', '末段', ''].join('\n')
    expect(loadMarkdownDocument(editor, source)).toEqual([])
    editor.view.dispatch(editor.state.tr.insertText('新增', editor.state.doc.content.size - 1))
    const saved = save(source)
    expect(saved).toBe(source.replace('末段', '末段新增'))
    expect(saved).not.toContain('&#160;')
  })

  it('keeps emphasis marks valid CommonMark when NBSP is edited at emphasis boundary', () => {
    const source = '**加粗**\u00a0正文\n'
    expect(loadMarkdownDocument(editor, source)).toEqual([])
    editor.view.dispatch(editor.state.tr.insertText('新', editor.state.doc.content.size - 1))
    const saved = save(source)
    expect(saved).toBe('**加粗**\u00a0正文新\n')
  })

  it('does not inject literal numeric entities when MarkdownEntity extension is absent', () => {
    const minimal = new Editor({
      element: null,
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
      extensions: [StarterKit, Markdown],
    })
    try {
      const doc = parseMarkdownEditorDocument(minimal, '## 标题\u00a0\n\n正文\u00a0')
      minimal.commands.setContent(doc, { emitUpdate: false })
      const markdown = minimal.getMarkdown()
      expect(markdown).not.toContain('&#160;')
      expect(markdown).not.toContain('&amp;#160;')
    } finally {
      minimal.destroy()
    }
  })

  it('still catches genuine NBSP deletion or mark boundary shifts in round-trip checks', () => {
    expect(inspectMarkdownRoundTrip('## 标题\u00a0', '## 标题').equivalent).toBe(false)
    expect(inspectMarkdownRoundTrip('- [ ] \u00a0任务', '- [ ] 任务').equivalent).toBe(false)
    expect(inspectMarkdownRoundTrip('`甲\u00a0`', '`甲`\u00a0').equivalent).toBe(false)
    expect(inspectMarkdownRoundTrip('[甲\u00a0](a)', '[甲](a)\u00a0').equivalent).toBe(false)
  })
})
