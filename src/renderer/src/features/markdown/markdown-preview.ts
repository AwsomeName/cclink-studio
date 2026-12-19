import { renderMermaid } from './mermaid-frame-session'
import { copyMarkdownCode } from './copy-markdown-code'
import { InputRule, Mark, Node, type Editor, type NodeViewRendererProps } from '@tiptap/core'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import { closeHistory } from '@tiptap/pm/history'
import { NodeSelection, Plugin, Selection, type Transaction } from '@tiptap/pm/state'
import { isInlineMathBody, isTypedInlineMathBody } from './markdown-math-delimiter'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorView, NodeView } from '@tiptap/pm/view'

type PreviewKind = 'mermaid' | 'inlineMath' | 'displayMath'

async function renderPreview(
  editor: Editor,
  kind: PreviewKind,
  source: string,
  signal: AbortSignal,
): Promise<HTMLElement> {
  if (kind === 'mermaid') {
    const { svg, width, height } = await renderMermaid(editor, source, signal)
    // Never insert a diagram into the workbench as live SVG.
    const image = document.createElement('img')
    image.alt = 'Mermaid 图表'
    image.className = 'markdown-mermaid-image'
    if (
      width &&
      height &&
      width > 0 &&
      height > 0 &&
      Number.isSafeInteger(width) &&
      Number.isSafeInteger(height)
    ) {
      image.width = width
      image.height = height
    }
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    return image
  }
  const [{ default: katex }] = await Promise.all([
    import('katex'),
    import('katex/dist/katex.min.css'),
  ])
  const result = document.createElement('span')
  katex.render(source, result, {
    displayMode: kind === 'displayMath',
    throwOnError: true,
    trust: false,
  })
  return result
}

// The input owns the uncommitted edit. Use its projected document for the dirty
// buffer and autosave, keeping the entry snapshot in ProseMirror for one-step undo.
export const previewDraftChanged = 'markdownPreviewDraftChanged'
const previewDrafts = new WeakMap<
  Editor,
  {
    project: () => Transaction | undefined
    discard: () => void
    save: () => void
  }
>()

export function previewDraftDocument(editor: Editor) {
  return previewDrafts.get(editor)?.project()?.doc
}

export function discardPreviewDraft(editor: Editor): void {
  previewDrafts.get(editor)?.discard()
}

export function syncPreviewBeforeSave(editor: Editor): void {
  previewDrafts.get(editor)?.save()
}

function codeCopyButton(source: () => string) {
  const copy = document.createElement('button')
  copy.type = 'button'
  copy.className = 'page-bar-button'
  copy.textContent = '复制'
  copy.setAttribute('aria-label', '复制代码块')
  copy.onclick = () => void copyMarkdownCode(source())
  return copy
}

function previewView({ node, editor, getPos }: NodeViewRendererProps, kind: PreviewKind): NodeView {
  const dom = document.createElement(node.isInline ? 'span' : 'div')
  dom.className = 'markdown-preview-node'
  dom.contentEditable = 'false'
  const preview = document.createElement('button')
  preview.type = 'button'
  if (editor.isEditable) preview.title = '编辑源码'
  else preview.disabled = true
  const field = document.createElement(kind === 'inlineMath' ? 'input' : 'textarea')
  field.setAttribute('aria-label', kind === 'mermaid' ? 'Mermaid 源码' : '公式源码')
  field.spellcheck = false
  field.hidden = true
  dom.append(preview)
  if (editor.isEditable) dom.append(field)
  let render: AbortController | undefined
  let destroyed = false
  let rendered: string | undefined
  const source = (): string => (kind === 'mermaid' ? node.textContent : node.attrs.source)
  if (kind === 'mermaid' && !editor.isEditable) dom.append(codeCopyButton(source))
  function showPreview(): void {
    if (destroyed) return
    field.hidden = true
    preview.hidden = false
    const text = source()
    if (rendered === text) return
    rendered = text
    render?.abort()
    render = new AbortController()
    const { signal } = render
    preview.textContent = text
    void renderPreview(editor, kind, text, signal)
      .then((result) => {
        if (!signal.aborted) preview.replaceChildren(result)
      })
      .catch((error: unknown) => {
        if (!signal.aborted)
          preview.textContent =
            (error instanceof Error ? error.message : String(error)) + '\n' + text
      })
  }
  let entrySource = ''
  function edit(offset = 0): void {
    if (!editor.isEditable || destroyed) return
    entrySource = source()
    field.value = entrySource
    preview.hidden = true
    field.hidden = false
    field.focus()
    previewDrafts.set(editor, draft)
    field.setSelectionRange(offset, offset)
  }
  function project(): Transaction | undefined {
    if (destroyed || field.hidden || !editor.isEditable) return
    const pos = getPos()
    if (pos === undefined || editor.state.doc.nodeAt(pos) !== node) return
    const value = field.value
    const tr = editor.state.tr
    if (!value.trim()) {
      tr.delete(pos, pos + node.nodeSize)
      return tr.setSelection(Selection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size))))
    }
    if (value === entrySource) return
    return kind === 'mermaid'
      ? tr.insertText(value, pos + 1, pos + node.nodeSize - 1)
      : tr.setNodeMarkup(pos, undefined, { ...node.attrs, source: value })
  }
  function finish(focus: boolean): void {
    const tr = project()
    previewDrafts.delete(editor)
    if (tr) editor.view.dispatch(closeHistory(tr))
    if (!destroyed) showPreview()
    if (focus) editor.view.focus()
  }
  function publishDraft(): void {
    editor.view.dispatch(editor.state.tr.setMeta(previewDraftChanged, true))
  }
  const draft = {
    project,
    discard() {
      previewDrafts.delete(editor)
      showPreview()
    },
    save() {
      // At every save boundary a blank field confirms deletion. A nonempty
      // field is serialized from project(), without interrupting typing or IME.
      if (!field.value.trim()) finish(field.ownerDocument.activeElement === field)
      else publishDraft()
    },
  }
  preview.onclick = () => {
    const pos = getPos()
    if (pos === undefined || !editor.isEditable) return
    editor.commands.setNodeSelection(pos)
    edit()
  }
  field.addEventListener('input', (event) => {
    if (!(event as InputEvent).isComposing) publishDraft()
  })
  field.addEventListener('compositionend', publishDraft)
  field.onblur = () => {
    if (destroyed || field.hidden || previewDrafts.get(editor) !== draft) return
    finish(false)
  }
  field.addEventListener('keydown', (event) => {
    const e = event as KeyboardEvent
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Backspace' && !field.value) {
      e.preventDefault()
      finish(true)
      return
    }
    const start = field.selectionStart
    const end = field.selectionEnd
    const left = e.key === 'ArrowLeft' && start === 0 && end === 0
    const right = e.key === 'ArrowRight' && start === field.value.length && end === start
    if (!(left || right || e.key === 'Escape' || (kind === 'inlineMath' && e.key === 'Enter')))
      return
    const pos = getPos()
    if (pos === undefined) return
    e.preventDefault()
    if (!field.value.trim()) {
      finish(true)
      return
    }
    finish(false)
    const direction = left ? -1 : 1
    const point = left ? pos : pos + node.nodeSize
    const next =
      Selection.findFrom(editor.state.doc.resolve(point), direction) ??
      NodeSelection.create(editor.state.doc, pos)
    editor.view.dispatch(editor.state.tr.setSelection(next))
    editor.view.focus()
    showPreview()
  })
  function syncSelection(): void {
    if (kind !== 'mermaid' || !field.hidden || !editor.view.hasFocus()) return
    const pos = getPos()
    const { head } = editor.state.selection
    if (pos !== undefined && head > pos && head < pos + node.nodeSize) edit(head - pos - 1)
  }
  if (editor.isEditable) {
    editor.on('selectionUpdate', syncSelection)
    editor.on('focus', syncSelection)
  }
  showPreview()
  return {
    dom,
    selectNode: () => dom.classList.add('ProseMirror-selectednode'),
    deselectNode: () => dom.classList.remove('ProseMirror-selectednode'),
    ignoreMutation: () => true,
    stopEvent: (event) =>
      field.contains(event.target as globalThis.Node) ||
      preview.contains(event.target as globalThis.Node),
    update(next) {
      if (
        next.type !== node.type ||
        next.attrs.language !== node.attrs.language ||
        next.attrs.display !== node.attrs.display
      )
        return false
      const previous = source()
      node = next
      if (field.hidden) showPreview()
      else if (previous !== source()) {
        entrySource = source()
        field.value = entrySource
      }
      return true
    },
    destroy() {
      if (previewDrafts.get(editor) === draft) previewDrafts.delete(editor)
      destroyed = true
      render?.abort()
      editor.off('selectionUpdate', syncSelection)
      editor.off('focus', syncSelection)
    },
  }
}

export const MarkdownCodeBlock = CodeBlockLowlight.extend({
  addInputRules: () => [],
  addNodeView() {
    return (props) => {
      if (props.node.attrs.language?.toLowerCase() === 'mermaid')
        return previewView(props, 'mermaid')
      const dom = document.createElement('pre')
      const contentDOM = document.createElement('code')
      if (props.node.attrs.language) contentDOM.className = 'language-' + props.node.attrs.language
      if (!props.editor.isEditable) dom.append(codeCopyButton(() => contentDOM.textContent ?? ''))
      dom.append(contentDOM)
      return { dom, contentDOM }
    }
  },
})

function enterAdjacentPreview(view: EditorView, event: KeyboardEvent): boolean {
  const { $head, empty } = view.state.selection
  if (
    !empty ||
    event.isComposing ||
    event.shiftKey ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey
  )
    return false
  const back = event.key === 'ArrowLeft' || event.key === 'ArrowUp'
  if (!back && event.key !== 'ArrowRight' && event.key !== 'ArrowDown') return false
  let point = $head
  const atBlockEdge = back
    ? point.parentOffset === 0
    : point.parentOffset === point.parent.content.size
  if (point.depth && atBlockEdge) {
    point = view.state.doc.resolve(back ? point.before() : point.after())
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') return false
  const next = back ? point.nodeBefore : point.nodeAfter
  if (
    !next ||
    !(
      next.type.name === 'inlineMath' ||
      next.type.name === 'displayMath' ||
      (next.type.name === 'codeBlock' && next.attrs.language?.toLowerCase() === 'mermaid')
    )
  )
    return false
  const pos = back ? point.pos - next.nodeSize : point.pos
  const dom = view.nodeDOM(pos)
  if (!(dom instanceof HTMLElement) || !view.editable) return false
  dom.querySelector('button')?.click()
  const field = dom.querySelector<HTMLInputElement | HTMLTextAreaElement>('input,textarea')
  if (!field || field.hidden) return false
  const offset = back ? field.value.length : 0
  field.setSelectionRange(offset, offset)
  return true
}

function mathMarkdown(source: string, display: boolean): string {
  if (!source?.trim()) return ''
  const delimiter = display ? '$$' : '$'
  // A dangling TeX escape would consume the closing Markdown dollar.
  const backslashes = source.match(/\\+$/)?.[0].length ?? 0
  return delimiter + source + (backslashes % 2 ? '\\' : '') + delimiter
}

// Retain the source spelling of a bare dollar rejected by the math tokenizer. Escaped
// dollars and newly inserted literal text continue to use the writer's escape path.
const MarkdownRawDollar = Mark.create({
  name: 'markdownRawDollar',
  inclusive: false,
  keepOnSplit: false,
  parseHTML: () => [{ tag: 'span[data-markdown-raw-dollar]' }],
  renderHTML: () => ['span', { 'data-markdown-raw-dollar': '' }, 0],
  renderMarkdown: (node, helpers) => helpers.renderChildren(node.content ?? []),
})

function mathNode(display: boolean) {
  const name = display ? 'displayMath' : 'inlineMath'

  return Node.create({
    name,
    addExtensions: () => (display ? [] : [MarkdownRawDollar]),
    extendNodeSchema(extension) {
      return extension.name === name
        ? {
            leafText: (node: ProseMirrorNode) =>
              mathMarkdown(node.attrs.source, node.attrs.display),
          }
        : {}
    },
    group: display ? 'block' : 'inline',
    inline: !display,
    atom: true,
    marks: '',
    code: true,
    defining: true,
    addAttributes: () => ({ display: { default: display }, source: { default: '' } }),
    parseHTML: () => [
      {
        tag: '[data-math="' + name + '"]',
        preserveWhitespace: 'full',
        getAttrs: (el) => ({
          display: display || el.getAttribute('data-display') === 'true',
          source: el.textContent ?? '',
        }),
      },
    ],
    renderHTML: ({ node }) => [
      display ? 'div' : 'span',
      { 'data-math': name, 'data-display': String(node.attrs.display) },
      node.attrs.source,
    ],
    renderText: ({ node }) => mathMarkdown(node.attrs.source, node.attrs.display),
    markdownTokenizer: {
      name,
      level: display ? 'block' : 'inline',
      start: (src) => (display ? src.search(/^\$\$/m) : src.indexOf('$')),
      tokenize(src) {
        const double = src.startsWith('$$')
        const match = double
          ? /^\$\$((?:\\[\s\S]|(?!\$\$)[^\\])*?)\$\$/.exec(src)
          : !display && /^\$(?!\$|\s)((?:\\[^\n]|[^$`\n\\])+?)\$(?!\$)/.exec(src)
        const bareDollar =
          !display && src.startsWith('$')
            ? { type: name, raw: '$', text: '$', literal: true }
            : undefined
        if (!match || !match[1].trim()) return bareDollar
        if (display && !/^[ \t]*(?:\n|$)/.test(src.slice(match[0].length))) return undefined
        if (!double && !isInlineMathBody(match[1], src.charAt(match[0].length))) return bareDollar
        return { type: name, raw: match[0], text: match[1], display: double }
      },
    },
    parseMarkdown: (token, h) =>
      token.literal
        ? h.applyMark(MarkdownRawDollar.name, [h.createTextNode('$')])
        : h.createNode(name, { display: token.display, source: token.text }),
    renderMarkdown: (node) => mathMarkdown(node.attrs?.source, node.attrs?.display),
    addInputRules() {
      if (display) return []
      return [
        new InputRule({
          find: /(?<![\\$])(\$\$?)(?![\s$])((?:\\[^\n]|[^$`\n\\])+?)(?<!\s)\1$/,
          handler: ({ state, range, match }) => {
            const double = match[1].length === 2
            const end = state.doc.resolve(range.to)
            // Tiptap also includes the text representation of preceding atoms in its
            // regexp input. Only consume delimiters that exist in this paragraph's text.
            if (
              range.from < end.start() ||
              state.doc.textBetween(range.from, range.to, '', '\uFFFC').includes('\uFFFC')
            )
              return null
            const next = end.nodeAfter?.text?.charAt(0) ?? ''
            if (!double && !isTypedInlineMathBody(match[2], next)) return null
            const node = this.type.create({ display: double, source: match[2] })
            state.tr.replaceWith(range.from, range.to, node)
          },
        }),
      ]
    },
    addProseMirrorPlugins() {
      if (display) return []
      return [
        new Plugin({
          props: {
            handleKeyDown: enterAdjacentPreview,
            handleTextInput: (view, from, to, text) => {
              const previous = view.state.doc.resolve(from).nodeBefore
              if (
                from !== to ||
                previous?.type !== this.type ||
                previous.attrs.display ||
                isInlineMathBody(previous.attrs.source, text)
              )
                return false
              view.dispatch(
                view.state.tr.insertText(
                  '$' + previous.attrs.source + '$' + text,
                  from - previous.nodeSize,
                  to,
                ),
              )
              return true
            },
          },
        }),
      ]
    },
    addKeyboardShortcuts(): Record<string, () => boolean> {
      if (display) return {}
      return {
        Backspace: () => {
          const { state, view } = this.editor
          const { empty, $from } = state.selection
          if (!empty || $from.nodeBefore?.type !== this.type) return false
          view.dispatch(state.tr.delete($from.pos - 1, $from.pos))
          return true
        },
        Enter: () => {
          const { selection } = this.editor.state
          if (!(selection instanceof NodeSelection)) return false
          const dom = this.editor.view.nodeDOM(selection.from)
          if (!(dom instanceof HTMLElement) || !dom.matches('.markdown-preview-node')) return false
          dom.querySelector('button')?.click()
          return true
        },
      }
    },
    addNodeView: () => (props) =>
      previewView(props, props.node.attrs.display ? 'displayMath' : 'inlineMath'),
  })
}

export const MarkdownInlineMath = mathNode(false)
export const MarkdownDisplayMath = mathNode(true)
