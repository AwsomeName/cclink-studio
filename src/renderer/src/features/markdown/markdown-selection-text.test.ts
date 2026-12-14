// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import { Markdown } from '@tiptap/markdown'
import { NodeSelection } from '@tiptap/pm/state'
import StarterKit from '@tiptap/starter-kit'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MarkdownCode } from './markdown-code-mark'
import { parseMarkdownEditorDocument } from './markdown-editor-document'
import { MarkdownImage, MarkdownInlineImage } from './MarkdownImage'
import Link from '@tiptap/extension-link'
import { MarkdownListItem } from './markdown-list-item'
import { MarkdownParagraph } from './markdown-paragraph'
import { MarkdownDisplayMath, MarkdownInlineMath } from './markdown-preview'
import { rewriteMarkdownRelativePaths } from './markdown-relative-paths'
import { markdownSelectionText, selectionRecordMarkdown } from './markdown-selection-text'

const HeadlessMarkdownImage = MarkdownImage.extend({
  addNodeView() {
    return null
  },
})

const HeadlessMarkdownInlineImage = MarkdownInlineImage.extend({
  addNodeView() {
    return null
  },
})

describe('selectionRecordMarkdown', () => {
  let editor: Editor

  beforeEach(() => {
    editor = new Editor({
      element: null,
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
      extensions: [
        StarterKit.configure({
          paragraph: false,
          listItem: false,
          link: false,
          code: false,
          underline: false,
        }),
        MarkdownCode,
        MarkdownInlineMath,
        MarkdownDisplayMath,
        Markdown,
        MarkdownParagraph,
        MarkdownListItem,
        Link.configure({ openOnClick: false, autolink: true }),
        HeadlessMarkdownImage.configure({ inline: false, allowBase64: true }),
        HeadlessMarkdownInlineImage.configure({ inline: true, allowBase64: true }),
      ],
    })
  })

  afterEach(() => {
    editor.destroy()
  })

  function loadAndSelectAll(markdown: string): void {
    editor.commands.setContent(parseMarkdownEditorDocument(editor, markdown), {
      emitUpdate: false,
    })
    editor.commands.selectAll()
  }

  it('keeps plain single-paragraph text identical to markdownSelectionText without spurious escapes', () => {
    loadAndSelectAll('今天商定 v1_2_3，计算 3 * 4，编号 [A]，第 1. 条说明')
    const plain = markdownSelectionText(editor.state.selection.content())
    expect(plain).toBe('今天商定 v1_2_3，计算 3 * 4，编号 [A]，第 1. 条说明')
    expect(selectionRecordMarkdown(editor)).toBe(plain)

    // Recorded on its own, a leading "1. " would turn into a nested list, so it keeps its escape.
    const text = editor.state.doc.textContent
    const offset = text.indexOf('1. 条说明')
    editor.commands.setTextSelection({ from: 1 + offset, to: 1 + text.length })
    expect(selectionRecordMarkdown(editor)).toBe('1\\. 条说明')
  })

  it('keeps literal Markdown literal when a plain paragraph is recorded', () => {
    for (const source of ['\\*星号\\*', '\\[样例\\](ghost.md)', '前 \\*\\*粗\\*\\* 后']) {
      loadAndSelectAll(source)
      const shown = editor.state.doc.textContent
      loadAndSelectAll(selectionRecordMarkdown(editor))
      expect(editor.state.doc.textContent).toBe(shown)
      expect(editor.state.doc.firstChild?.firstChild?.marks).toEqual([])
      expect(editor.state.doc.firstChild?.childCount).toBe(1)
    }
    for (const plain of ['花了 $5 和 $6', '完成 100% 进度', 'A & B ~ C']) {
      loadAndSelectAll(plain)
      expect(selectionRecordMarkdown(editor)).toBe(plain)
    }
  })

  it('preserves links, inline images, bold, code, and strike in a single paragraph without escaping ordinary punctuation', () => {
    const source =
      '版本 v1_2 编号 [A]（3 * 4，第 1. 条）：详见 [设计稿](sub/设计稿.md#结论)、**核心指标**、`get_price` 与草图 ![收款页](草图/收款页.png)'
    loadAndSelectAll(source)

    expect(selectionRecordMarkdown(editor)).toBe(source)
  })

  it('preserves angle-bracket links and images containing spaces and anchors', () => {
    const source =
      '参考 [访谈纪要](<子目录/内测 访谈.md#定价>) 与配图 ![架构草图](<子目录/架构 草图.png>)'
    loadAndSelectAll(source)

    expect(selectionRecordMarkdown(editor)).toBe(source)
  })

  it('keeps necessary escapes when unescaping would change Markdown meaning', () => {
    loadAndSelectAll('字面 \\*非斜体\\* 与 \\[非链接\\](sub/a.md)，真链接 [文档](sub/b.md)')
    const recorded = selectionRecordMarkdown(editor)
    expect(recorded).toContain('\\*非斜体\\*')
    expect(recorded).toContain('[文档](sub/b.md)')
    expect(recorded).toMatch(/\\\[非链接\\?\]\(sub\/a\.md\)/)

    loadAndSelectAll('1\\. 首行不是列表但含 [链接](sub/b.md)')
    expect(selectionRecordMarkdown(editor)).toBe('1\\. 首行不是列表但含 [链接](sub/b.md)')
  })

  it('does not prepend a list bullet when selecting rich inline content inside a single list item', () => {
    editor.commands.setContent(
      parseMarkdownEditorDocument(editor, '- 今日跟进：核对 [报价单](docs/quote.md) 与 **毛利率**'),
      { emitUpdate: false },
    )
    const fullText = editor.state.doc.textContent
    const sub = '核对 '
    const startIdx = fullText.indexOf(sub)
    // Inside bulletList(+1) > listItem(+1) > paragraph(+1) => text starts at pos 3
    editor.commands.setTextSelection({
      from: 3 + startIdx,
      to: 3 + fullText.length,
    })

    expect(selectionRecordMarkdown(editor)).toBe('核对 [报价单](docs/quote.md) 与 **毛利率**')
  })

  it('serializes standalone image blocks and paragraph + image multi-block selections as Markdown', () => {
    const source = ['阶段草图如下：', '', '![路线图](assets/roadmap.png)'].join('\n')
    loadAndSelectAll(source)
    expect(selectionRecordMarkdown(editor)).toBe(source)

    // NodeSelection on the standalone image block alone
    let imagePos = -1
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'image') {
        imagePos = pos
        return false
      }
      return true
    })
    expect(imagePos).toBeGreaterThanOrEqual(0)
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, imagePos)),
    )
    expect(selectionRecordMarkdown(editor)).toBe('![路线图](assets/roadmap.png)')
  })
})

describe('rewriteMarkdownRelativePaths', () => {
  const diaryPath = '/Users/test/我的空间/个人计划/2026/12/1213_周日.md'
  const planPath = '/Users/test/我的空间/计划/长期/商业计划.md'

  it('rewrites relative links and images with subdirectories, Chinese, spaces, <...>, encoded paths, and #anchors', () => {
    const input = [
      '详见 [访谈](子目录/内测访谈.md#定价结论)、',
      '[带空格](<子目录/我的 方案.md#第一 节>)、',
      '[编码路径](%E5%AD%90%E7%9B%AE%E5%BD%95/%E6%8A%A5%E4%BB%B7%20%E5%8D%95.md?v=2#汇总)、',
      '[括号路径](子目录/方案(终版).md#二)、',
      '![配图](1213_周日.assets/草图.png "草图说明") 与 ',
      '<img src="1213_周日.assets/缩略 图.png" alt="缩略图" width="280">',
    ].join('')

    const output = rewriteMarkdownRelativePaths(input, diaryPath, planPath)

    expect(output).toBe(
      [
        '详见 [访谈](../../个人计划/2026/12/子目录/内测访谈.md#定价结论)、',
        '[带空格](<../../个人计划/2026/12/子目录/我的 方案.md#第一 节>)、',
        '[编码路径](<../../个人计划/2026/12/子目录/报价 单.md?v=2#汇总>)、',
        '[括号路径](../../个人计划/2026/12/子目录/方案(终版).md#二)、',
        '![配图](../../个人计划/2026/12/1213_周日.assets/草图.png "草图说明") 与 ',
        '<img src="../../个人计划/2026/12/1213_周日.assets/缩略 图.png" alt="缩略图" width="280">',
      ].join(''),
    )
  })

  it('keeps pointing at the same file when its name contains a literal percent or hash', () => {
    for (const [href, fileName] of [
      ['a%2523b.md', 'a%23b.md'],
      ['a%23b.md', 'a#b.md'],
      ['100%.md', '100%.md'],
    ]) {
      const output = rewriteMarkdownRelativePaths(`[文件](${href})`, diaryPath, planPath)
      const rewritten = /\((.+)\)/.exec(output)?.[1] ?? ''
      expect(decodeURIComponent(rewritten)).toBe(`../../个人计划/2026/12/${fileName}`)
    }
  })

  it('leaves external URLs, mailto, data URIs, absolute paths, and pure anchors untouched', () => {
    const input = [
      '[官网](https://example.com/docs/a.md#top)',
      '[HTTP](http://example.com/img.png)',
      '[邮件](mailto:team@example.com)',
      '![内联](data:image/png;base64,iVBORw0KGgo=)',
      '[绝对路径](/Users/test/我的空间/README.md)',
      '[纯锚点](#记录)',
    ].join(' ')

    expect(rewriteMarkdownRelativePaths(input, diaryPath, planPath)).toBe(input)
  })

  it('does not touch fenced code blocks, 4-space/Tab indented code blocks, or inline code spans', () => {
    const input = [
      '正文链接 [真链接](docs/real.md) 与行内代码 `[假链接](docs/inline.md)` 及 `` `x` ![假图](docs/inline2.png) ``',
      '',
      '```markdown',
      '[围栏代码链接](docs/fenced.md)',
      '![围栏代码图片](docs/fenced.png)',
      '```',
      '',
      '    [缩进代码链接](docs/indented.md)',
      '\t![Tab缩进图片](docs/tab.png)',
    ].join('\n')

    const output = rewriteMarkdownRelativePaths(input, diaryPath, planPath)
    expect(output).toBe(
      [
        '正文链接 [真链接](../../个人计划/2026/12/docs/real.md) 与行内代码 `[假链接](docs/inline.md)` 及 `` `x` ![假图](docs/inline2.png) ``',
        '',
        '```markdown',
        '[围栏代码链接](docs/fenced.md)',
        '![围栏代码图片](docs/fenced.png)',
        '```',
        '',
        '    [缩进代码链接](docs/indented.md)',
        '\t![Tab缩进图片](docs/tab.png)',
      ].join('\n'),
    )
  })
})
