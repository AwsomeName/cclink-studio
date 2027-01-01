// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { Markdown } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import { createLowlight, common } from 'lowlight'
import { MarkdownLiteralBlock } from './markdown-literal-block'
import { MarkdownCodeBlock, MarkdownDisplayMath, MarkdownInlineMath } from './markdown-preview'
import {
  parseMarkdownEditorDocument,
  serializeMarkdownEditorDocument,
} from './markdown-editor-document'
import { inspectMarkdownEditorBeforeSave } from './markdown-save-guard'

// jsdom cannot run the sandboxed iframe. Keep the production engine and SVG output.
vi.mock('./mermaid-frame-session', async () => {
  const { renderDiagram } = await import('./mermaid-render')
  return { renderMermaid: (_editor: Editor, source: string) => renderDiagram(source) }
})

let editor: Editor
function open(source: string) {
  editor.commands.setContent(parseMarkdownEditorDocument(editor, source))
}
function type(text: string) {
  for (const c of text) {
    const { view } = editor,
      { from, to } = view.state.selection
    const insert = () => view.state.tr.insertText(c, from, to)
    if (!view.someProp('handleTextInput', (handler) => handler(view, from, to, c, insert)))
      view.dispatch(insert())
  }
}
beforeEach(() => {
  // jsdom has no SVG layout engine. All parsing, layout and SVG generation use Mermaid itself.
  Object.defineProperty(SVGElement.prototype, 'getBBox', {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 40, height: 20 }),
  })
  editor = new Editor({
    extensions: [
      StarterKit.configure({ codeBlock: false }),
      Markdown,
      MarkdownCodeBlock.configure({ lowlight: createLowlight(common) }),
      MarkdownInlineMath,
      MarkdownLiteralBlock,
      MarkdownDisplayMath,
    ],
  })
  document.body.append(editor.view.dom)
})
afterEach(() => {
  editor.destroy()
  document.body.replaceChildren()
})
describe('rendered source', () => {
  it.each([true, false])(
    'sizes the Mermaid image and preserves Chinese XHTML labels (editable=%s)',
    async (editable) => {
      editor.setEditable(editable)
      open(['```mermaid', 'graph TD', '  开始-->结束', '```'].join('\n'))
      const image = await vi.waitFor(
        () => {
          const rendered =
            editor.view.dom.querySelector<HTMLImageElement>('.markdown-mermaid-image')
          expect(rendered).not.toBeNull()
          return rendered!
        },
        { timeout: 5000 },
      )
      const button = image.closest('button')!
      expect(button.disabled).toBe(!editable)
      if (!editable) {
        button.click()
        expect(editor.view.dom.querySelector('textarea')).toBeNull()
        expect(editor.view.dom.querySelector('[aria-label="复制代码块"]')).not.toBeNull()
      }
      const svg = decodeURIComponent(image.src.slice(image.src.indexOf(',') + 1))
      const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
      const [, , width, height] = root
        .getAttribute('viewBox')!
        .split(/[\s,]+/)
        .map(Number)
      expect(width).toBeGreaterThan(0)
      expect(height).toBeGreaterThan(0)
      expect(image.width).toBe(Math.ceil(width))
      expect(image.height).toBe(Math.ceil(height))
      const labels = Array.from(root.querySelectorAll('foreignObject'), (el) => el.textContent)
      expect(labels).toEqual(expect.arrayContaining(['开始', '结束']))
    },
  )
  it('keeps TeX and Mermaid byte-for-byte on open, preview, blur and unrelated edits', async () => {
    const source = [
      '正文 $x_{2} + \\{t\\}$ 与 $a*b$。',
      '',
      '$$',
      '\\begin{aligned}',
      'x &= 2 \\\\',
      'y &= 3',
      '\\end{aligned}',
      '$$',
      '',
      '```mermaid',
      'graph TD',
      '  A --> B',
      '```',
      '',
      '结尾',
    ].join('\n')
    open(source)
    expect(editor.getJSON().content?.map((n) => n.type)).toEqual([
      'paragraph',
      'displayMath',
      'codeBlock',
      'paragraph',
    ])
    expect(editor.state.doc.firstChild?.child(1).type.name).toBe('inlineMath')
    const buttons = editor.view.dom.querySelectorAll<HTMLButtonElement>(
      '.markdown-preview-node button',
    )
    await vi.waitFor(() => expect(editor.view.dom.querySelectorAll('.katex')).toHaveLength(3), {
      timeout: 5000,
    })
    await vi.waitFor(
      () => expect(editor.view.dom.querySelector('img')?.src).toMatch(/^data:image\/svg/),
      { timeout: 5000 },
    )
    buttons[0].click()
    expect(buttons[0].hidden).toBe(true)
    editor.view.dom.querySelector('input')!.blur()
    expect(buttons[0].hidden).toBe(false)
    expect(serializeMarkdownEditorDocument(editor, source)).toBe(source)
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, '！')
    const check = inspectMarkdownEditorBeforeSave(editor, source)
    expect(check.safeToSave).toBe(true)
    expect(check.markdown).toBe(source + '！')
  })
  it('retains a deliberate TeX punctuation edit when the prior formula was similar', () => {
    const original = '公式 $a_b + \\{x\\}$'
    open(original)
    editor.view.dom.querySelector('button')!.click()
    const input = editor.view.dom.querySelector('input')!
    input.value = input.value.replace('_', '*')
    input.dispatchEvent(new Event('input'))
    input.blur()
    expect(inspectMarkdownEditorBeforeSave(editor, original).markdown).toBe(
      original.replace('_', '*'),
    )
  })
  it.each([
    '价格$5和$10',
    '区间 $5-$10',
    '$FOO',
    '$BAR',
    '$FOO、$BAR',
    '路径 $HOME/$USER',
    '价格$5和$二十',
    '价格 $5，会员$10',
    '区间 $5~$10',
    '$x$10',
    '$ x$',
    '$x $',
  ])('keeps %s literal while typing and on disk', (source) => {
    type(source)
    expect(editor.view.dom.querySelector('.markdown-preview-node')).toBeNull()
    expect(editor.state.doc.textContent).toBe(source)
    open(source)
    expect(editor.view.dom.querySelector('.markdown-preview-node')).toBeNull()
    editor.commands.insertContentAt(1, '新')
    expect(inspectMarkdownEditorBeforeSave(editor, source)).toMatchObject({
      safeToSave: true,
      markdown: '新' + source,
    })
  })
  it.each([
    '$0$',
    '$1$',
    '$3.14$',
    '$2x$',
    '$2n$',
    '$100\\%$',
    '$39.3\\%$',
    '$10^{24}$',
    '$2\\overline{\\mathcal A}\\Sigma_\\tau\\tau \\ge (1-2\\varepsilon)^2 e^{2h\\tau}$',
    '$\\tau_{\\text{phys}} \\le \\tau \\le -\\ln(1-2\\varepsilon)/h$',
    '$5!$',
    '$1:2$',
    '$2(a)$',
    '$1 + \\text{总数}$',
    '$x$abc',
  ])('retains disk math %s on an edit in the same paragraph', (formula) => {
    const source = '当 ' + formula + '，价格$5和$10，转义\\$20。'
    open(source)
    expect(editor.view.dom.querySelectorAll('.markdown-preview-node')).toHaveLength(1)
    editor.view.dispatch(editor.state.tr.insertText('若', 1, 2))
    const saved = inspectMarkdownEditorBeforeSave(editor, source)
    expect(saved.safeToSave).toBe(true)
    expect(saved.markdown).toBe(source.replace('当', '若'))
    open(saved.markdown)
    expect(editor.view.dom.querySelectorAll('.markdown-preview-node')).toHaveLength(1)
  })
  it.each(['$2+3$', '$2^n$', '$x + y$'])('accepts math %s in both parser paths', (source) => {
    type(source)
    expect(editor.view.dom.querySelector('button')).not.toBeNull()
    open(source)
    expect(editor.state.doc.firstChild?.firstChild?.isLeaf).toBe(true)
    expect(editor.state.doc.firstChild?.firstChild?.attrs.source).toBe(source.slice(1, -1))
  })
  it.each(['正文 $\\alpha$ 结尾', '$$\nx+1\n$$', '```mermaid\ngraph TD\n```'])(
    'deletes a preview cleared character by character and restores its bytes on undo: %s',
    (source) => {
      open(source)
      editor.view.dom.querySelector('button')!.click()
      const field = editor.view.dom.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        'input,textarea',
      )!
      expect(document.activeElement).toBe(field)
      while (field.value.length) {
        field.value = field.value.slice(0, -1)
        field.dispatchEvent(new Event('input'))
      }
      expect(document.activeElement).toBe(field)
      expect(serializeMarkdownEditorDocument(editor, source)).toBe(source)
      field.blur()
      expect(editor.view.dom.querySelector('.markdown-preview-node')).toBeNull()
      const saved = inspectMarkdownEditorBeforeSave(editor, source)
      expect(saved.safeToSave).toBe(true)
      expect(saved.markdown).not.toMatch(/\$\$|```mermaid/)
      editor.commands.undo()
      expect(inspectMarkdownEditorBeforeSave(editor, source).markdown).toBe(source)
    },
  )
  it.each([
    ['正文 $x$ 结尾', 'y', '正文 $y$ 结尾'],
    ['$$\nx\n$$', '\ny\n', '$$\ny\n$$'],
    ['```mermaid\ngraph TD\n```', 'graph LR', '```mermaid\ngraph LR\n```'],
  ])('can clear and retype %s without losing the source field', (source, replacement, expected) => {
    open(source)
    editor.view.dom.querySelector('button')!.click()
    const field = editor.view.dom.querySelector<HTMLInputElement>('input,textarea')!
    field.value = ''
    field.dispatchEvent(new Event('input'))
    field.dispatchEvent(new CompositionEvent('compositionend'))
    expect(document.activeElement).toBe(field)
    field.value = replacement
    field.dispatchEvent(new Event('input'))
    field.blur()
    expect(inspectMarkdownEditorBeforeSave(editor, source).markdown).toBe(expected)
  })
  it.each(['$$\nq+r\n$$', '```mermaid\ngraph TD\n  A-->B\n```'])(
    'saves a focused blank block as a deletion and undoes to its entry source: %s',
    (source) => {
      open(source)
      editor.view.dom.querySelector('button')!.click()
      const field = editor.view.dom.querySelector('textarea')!
      field.value = ''
      field.dispatchEvent(new Event('input'))
      expect(document.activeElement).toBe(field)
      expect(inspectMarkdownEditorBeforeSave(editor, source)).toMatchObject({
        safeToSave: true,
        markdown: '',
      })
      expect(editor.view.dom.querySelector('textarea')).toBeNull()
      expect(editor.commands.undo()).toBe(true)
      expect(serializeMarkdownEditorDocument(editor, source)).toBe(source)
    },
  )
  it.each([1, 2, 3, 4])(
    'keeps a closing dollar parseable with %i trailing backslashes',
    (count) => {
      open('前 $x$ 后')
      editor.view.dom.querySelector('button')!.click()
      const field = editor.view.dom.querySelector('input')!
      field.value = 'a' + '\\'.repeat(count)
      field.dispatchEvent(new Event('input'))
      const saved = inspectMarkdownEditorBeforeSave(editor)
      const body = 'a' + '\\'.repeat(count + (count % 2))
      expect(saved).toMatchObject({ safeToSave: true, markdown: '前 $' + body + '$ 后' })
      open(saved.markdown)
      expect(editor.state.doc.firstChild!.child(1).attrs.source).toBe(body)
    },
  )
  it.each(['Backspace', 'Escape', 'Enter'])('removes an already empty formula on %s', (key) => {
    open('a $x$ b')
    editor.view.dom.querySelector('button')!.click()
    const field = editor.view.dom.querySelector('input')!
    field.value = ''
    field.dispatchEvent(new Event('input'))
    field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    expect(editor.view.dom.querySelector('.markdown-preview-node')).toBeNull()
    expect(inspectMarkdownEditorBeforeSave(editor).markdown).toBe('a  b')
  })
  it('deletes a neighboring inline atom with Backspace and keeps the caret outside hidden DOM', () => {
    open('a $x$ b')
    const atomPos = 3
    editor.commands.setTextSelection(atomPos + 1)
    const event = new KeyboardEvent('keydown', {
      key: 'Backspace',
      bubbles: true,
      cancelable: true,
    })
    editor.view.dom.dispatchEvent(event)
    expect(editor.state.doc.textContent).toBe('a  b')
    expect(editor.state.selection.from).toBe(atomPos)
  })
  it.each(['a $x$ b', '$$\nx+1\n$$\n\nafter', '```mermaid\ngraph TD\n```\n\nafter'])(
    'navigates from prose into the visible source field and back: %s',
    (source) => {
      open(source)
      const inline = source.startsWith('a')
      const position = inline ? 4 : editor.state.doc.firstChild!.nodeSize + 1
      editor.commands.setTextSelection(position)
      editor.view.focus()
      const arrow = (target: HTMLElement, key: string) =>
        target.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true }))
      arrow(editor.view.dom, inline ? 'ArrowLeft' : 'ArrowUp')
      const field = editor.view.dom.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        'input,textarea',
      )!
      expect(field.hidden).toBe(false)
      expect(document.activeElement).toBe(field)
      expect(field.selectionEnd).toBe(field.value.length)
      arrow(field, 'ArrowRight')
      expect(document.activeElement).toBe(editor.view.dom)
      expect(field.hidden).toBe(true)
      expect(editor.state.selection.from).toBe(position)
      expect(inspectMarkdownEditorBeforeSave(editor, source).markdown).toBe(source)
    },
  )
  it('keeps the closing dollar of a previous atom out of the next input rule', () => {
    type('正文 $x$中文$')
    const nodes = editor.state.doc.firstChild!
    expect(nodes.child(1).attrs.source).toBe('x')
    expect(nodes.lastChild?.text).toBe('中文$')
  })
  it.each([
    ['$$\nx+1\n$$', '\ny+2\n', '$$\ny+2\n$$'],
    [
      '```mermaid\ngraph TD\n  A --> B\n```',
      'graph LR\n  C --> D',
      '```mermaid\ngraph LR\n  C --> D\n```',
    ],
  ])('saves edits made in the focused block source field: %s', (source, edit, expected) => {
    open(source)
    editor.view.dom.querySelector('button')!.click()
    const field = editor.view.dom.querySelector('textarea')!
    field.value = edit
    field.dispatchEvent(new Event('input'))
    expect(editor.view.dom.querySelector('textarea')).toBe(field)
    expect(document.activeElement).toBe(field)
    const saved = inspectMarkdownEditorBeforeSave(editor, source)
    expect(saved.safeToSave).toBe(true)
    expect(saved.markdown).toBe(expected)
    field.blur()
    expect(editor.view.dom.querySelector('button')!.hidden).toBe(false)
    open(saved.markdown)
    expect(inspectMarkdownEditorBeforeSave(editor, saved.markdown).markdown).toBe(expected)
  })
  it('isolates HTML script contents before scanning math and keeps both sources byte-exact', () => {
    const script =
      '<script>\nconst raw = "$2n$ CCLINKMATHEXPR0END";\nconst price = "$5~$10";\n</script>'
    const source = script + '\n\n当 $100\\%$，价格$5~$10，原有转义\\~。'
    open(source)
    expect(editor.state.doc.firstChild?.type.name).toBe('markdownLiteralBlock')
    expect(editor.view.dom.querySelectorAll('.markdown-preview-node')).toHaveLength(1)
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, '新')
    const saved = inspectMarkdownEditorBeforeSave(editor, source)
    expect(saved.safeToSave).toBe(true)
    expect(saved.markdown).toBe(source + '新')
    open(saved.markdown)
    expect(editor.state.doc.firstChild?.textContent).toBe(script)
  })
  it('serializes a document with literal dollars only once', () => {
    const source = 'CCLINKLITERALDOLLAR 价格$5，公式 $2+3$'
    open(source)
    const serialize = vi.spyOn(editor.markdown!, 'serialize')
    expect(serializeMarkdownEditorDocument(editor, source)).toBe(source)
    expect(serialize).toHaveBeenCalledTimes(1)
  })
  it('retains CRLF and explicit plaintext fences', () => {
    const source = ['正文 $x$', '', '```plaintext', 'code', '```', ''].join('\r\n')
    open(source)
    expect(inspectMarkdownEditorBeforeSave(editor, source).markdown).toBe(source)
  })
  it('shows errors alongside editable originals', async () => {
    open('$\\invalidcmd$\n\n```mermaid\nbad\n```')
    await vi.waitFor(() =>
      expect(editor.view.dom.textContent).toMatch(/No diagram type detected|UnknownDiagramError/),
    )
    await vi.waitFor(() =>
      expect(editor.view.dom.textContent).toContain('Undefined control sequence'),
    )
    expect(editor.view.dom.textContent).toContain('\\invalidcmd')
    expect(editor.view.dom.textContent).toContain('bad')
  })
  it('keeps escaped dollar pairs as text across editing and reopening', () => {
    const source = '公式 $x$ 与 \\$literal\\$'
    open(source)
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, '。')
    const result = inspectMarkdownEditorBeforeSave(editor, source)
    expect(result.markdown).toBe(source + '。')
    expect(result.safeToSave).toBe(true)
    open(result.markdown)
    expect(editor.view.dom.querySelectorAll('.markdown-preview-node')).toHaveLength(1)
  })
  it.each(['$x_1$', '$$x+1$$'])('converts typed %s and preserves delimiters', (text) => {
    type(text)
    expect(editor.view.dom.querySelectorAll('.markdown-preview-node')).toHaveLength(1)
    expect(serializeMarkdownEditorDocument(editor)).toBe(text)
  })
  it.each(['```mermaid\ngraph TD\n  A --> B\n```', '$$\nx &= y\n$$'])(
    'keeps a final preview block byte-exact',
    (source) => {
      open(source)
      expect(inspectMarkdownEditorBeforeSave(editor, source).markdown).toBe(source)
    },
  )
  it('leaves currency, code spans, normal code blocks and escaped dollars alone', () => {
    open('从 $5 到 $10，\\$literal\\$，`$x$`。\n\n```js\n$x$\n```')
    expect(editor.view.dom.querySelectorAll('.markdown-preview-node')).toHaveLength(0)
  })
})
