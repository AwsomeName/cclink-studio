import { Extension, Node, type NodeViewRendererProps } from '@tiptap/core'
import type { NodeView } from '@tiptap/pm/view'
import { decodeMarkdownEntity } from './markdown-codec'
import {
  inferPreservedLiteralLabel,
  inspectLiteralBlockRecovery,
  replaceLiteralBlockWithDoc,
  type LiteralBlockRecoveryState,
  type MarkdownLiteralBlockKind,
} from './markdown-recovery-repair'

// Decode only an inline token, after Markdown has distinguished text from code,
// URLs and escapes. Decoded punctuation must never be parsed a second time.
export const MarkdownEntity = Extension.create({
  name: 'markdownEntity',
  markdownTokenizer: {
    name: 'markdownEntity',
    level: 'inline',
    start: (source) => source.indexOf('&'),
    tokenize(source) {
      const raw = /^&(?:[a-z][a-z0-9]{1,31}|#\d{1,7}|#x[0-9a-f]{1,6});/i.exec(source)?.[0]
      if (!raw) return
      const text = decodeMarkdownEntity(raw)
      if (text !== raw) return { type: 'markdownEntity', raw, text }
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.createTextNode(token.text ?? '')
  },
})

function literalBlockNodeView({ node, editor, getPos }: NodeViewRendererProps): NodeView {
  let currentNode = node
  let diffExpanded = false
  let recoveryState: LiteralBlockRecoveryState | null = null

  const dom = document.createElement('div')
  dom.className = 'markdown-literal-block'

  const bar = document.createElement('div')
  bar.className = 'markdown-literal-block-bar'
  bar.contentEditable = 'false'

  const badge = document.createElement('span')
  badge.className = 'markdown-literal-block-badge'

  const reason = document.createElement('span')
  reason.className = 'markdown-literal-block-reason'

  const actions = document.createElement('div')
  actions.className = 'markdown-literal-block-actions'

  bar.append(badge, reason, actions)

  const pre = document.createElement('pre')
  pre.className = 'markdown-literal-block-code'
  const code = document.createElement('code')
  pre.append(code)

  const diffPanel = document.createElement('div')
  diffPanel.className = 'markdown-literal-block-diff'
  diffPanel.contentEditable = 'false'
  diffPanel.hidden = true

  dom.append(bar, pre, diffPanel)

  function currentKind(): MarkdownLiteralBlockKind {
    return currentNode.attrs?.kind === 'recovery' ? 'recovery' : 'preserved'
  }

  function applyDoc(doc: LiteralBlockRecoveryState['parsedDoc']): void {
    const pos = typeof getPos === 'function' ? getPos() : undefined
    if (pos === undefined || !doc) return
    replaceLiteralBlockWithDoc(editor, pos, currentNode.nodeSize, doc)
  }

  function renderDiff(): void {
    diffPanel.replaceChildren()
    if (!diffExpanded || !recoveryState || currentKind() !== 'recovery') {
      diffPanel.hidden = true
      return
    }
    diffPanel.hidden = false
    const columns = document.createElement('div')
    columns.className = 'markdown-literal-block-diff-grid'

    const beforeBox = document.createElement('div')
    const beforeTitle = document.createElement('strong')
    beforeTitle.textContent = '原文'
    const beforePre = document.createElement('pre')
    beforePre.textContent = recoveryState.beforePreview ?? currentNode.textContent
    beforeBox.append(beforeTitle, beforePre)

    const afterBox = document.createElement('div')
    const afterTitle = document.createElement('strong')
    afterTitle.textContent = '解析结果'
    const afterPre = document.createElement('pre')
    afterPre.textContent = recoveryState.afterPreview ?? '（解析未生成内容）'
    afterBox.append(afterTitle, afterPre)

    columns.append(beforeBox, afterBox)
    diffPanel.append(columns)

    if (editor.isEditable && recoveryState.parsedDoc?.content?.length) {
      const footer = document.createElement('div')
      footer.className = 'markdown-literal-block-diff-footer'
      const hint = document.createElement('span')
      hint.textContent = '确认右侧结果符合预期后再采纳（支持 ⌘Z 撤销）。'
      const adoptBtn = document.createElement('button')
      adoptBtn.type = 'button'
      adoptBtn.textContent = '按解析结果采纳'
      adoptBtn.onclick = (event) => {
        event.preventDefault()
        event.stopPropagation()
        applyDoc(recoveryState?.parsedDoc)
      }
      footer.append(hint, adoptBtn)
      diffPanel.append(footer)
    }
  }

  function sync(): void {
    const kind = currentKind()
    const raw = currentNode.textContent
    dom.dataset.literalKind = kind
    actions.replaceChildren()

    if (kind === 'preserved') {
      recoveryState = null
      diffExpanded = false
      badge.textContent = inferPreservedLiteralLabel(raw)
      reason.textContent = '保存时保留原有格式'
      renderDiff()
      return
    }

    recoveryState = inspectLiteralBlockRecovery(editor, raw)
    dom.dataset.recoveryStatus = recoveryState.status
    badge.textContent = recoveryState.status === 'ready' ? '原文块 · 可还原' : '校验异常 · 原文块'
    reason.textContent = recoveryState.reason

    if (editor.isEditable) {
      if (recoveryState.status === 'auto-fixable' && recoveryState.fixedDoc) {
        const fixBtn = document.createElement('button')
        fixBtn.type = 'button'
        fixBtn.className = 'markdown-literal-block-primary'
        fixBtn.textContent = '一键修复并还原'
        fixBtn.title = recoveryState.fixSummary ?? '清理异常空白并还原排版'
        fixBtn.onclick = (event) => {
          event.preventDefault()
          event.stopPropagation()
          applyDoc(recoveryState?.fixedDoc)
        }
        actions.append(fixBtn)
      } else if (recoveryState.status === 'ready' && recoveryState.parsedDoc) {
        const restoreBtn = document.createElement('button')
        restoreBtn.type = 'button'
        restoreBtn.className = 'markdown-literal-block-primary'
        restoreBtn.textContent = '还原为排版视图'
        restoreBtn.onclick = (event) => {
          event.preventDefault()
          event.stopPropagation()
          applyDoc(recoveryState?.parsedDoc)
        }
        actions.append(restoreBtn)
      }

      if (recoveryState.status !== 'ready') {
        const diffBtn = document.createElement('button')
        diffBtn.type = 'button'
        diffBtn.textContent = diffExpanded ? '收起差异' : '查看差异'
        diffBtn.onclick = (event) => {
          event.preventDefault()
          event.stopPropagation()
          diffExpanded = !diffExpanded
          sync()
        }
        actions.append(diffBtn)
      }
    }

    renderDiff()
  }

  sync()

  return {
    dom,
    contentDOM: code,
    update(updatedNode) {
      if (updatedNode.type !== currentNode.type) return false
      currentNode = updatedNode
      sync()
      return true
    },
    stopEvent(event) {
      const target = event.target
      return (
        typeof globalThis.Node !== 'undefined' &&
        target instanceof globalThis.Node &&
        (bar.contains(target) || diffPanel.contains(target))
      )
    },
    ignoreMutation(mutation) {
      if (mutation.type === 'selection') return false
      const target = mutation.target
      return !code.contains(target)
    },
  }
}

/** A locally editable source fragment. Its content is always a DOM text node. */
export const MarkdownLiteralBlock = Node.create({
  name: 'markdownLiteralBlock',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  isolating: true,
  addAttributes() {
    return {
      kind: {
        default: 'preserved' as MarkdownLiteralBlockKind,
      },
    }
  },
  renderHTML({ node }) {
    const kind: MarkdownLiteralBlockKind =
      node.attrs?.kind === 'recovery' ? 'recovery' : 'preserved'
    return [
      'pre',
      {
        class: 'markdown-literal-block',
        'data-literal-kind': kind,
        title:
          kind === 'recovery'
            ? '此段往返解析不一致，暂按原文编辑'
            : '此处按原文编辑，保存时保留原有格式',
      },
      ['code', 0],
    ]
  },
  addNodeView() {
    return literalBlockNodeView
  },
  renderMarkdown(node) {
    return (node.content ?? []).map((child) => child.text ?? '').join('')
  },
})

export const MarkdownFootnote = Node.create({
  name: 'markdownFootnote',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  isolating: true,
  addAttributes() {
    return { prefix: { default: '' }, label: { default: '' } }
  },
  renderHTML({ node }) {
    return [
      'div',
      { class: 'markdown-footnote' },
      ['sup', { contenteditable: 'false' }, String(node.attrs.label)],
      ['span', 0],
    ]
  },
  renderMarkdown(node) {
    return (
      String(node.attrs?.prefix ?? '') +
      (node.content ?? []).map((child) => child.text ?? '').join('')
    )
  },
})

export const MarkdownFootnoteReference = Node.create({
  name: 'markdownFootnoteReference',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return { label: { default: '' } }
  },
  markdownTokenizer: {
    name: 'markdownFootnoteReference',
    level: 'inline',
    start: (text: string) => text.indexOf('[^'),
    tokenize(text: string) {
      const match = /^\[\^([^\]\n]+)\](?!:|\(|\[)/.exec(text)
      if (match) return { type: 'markdownFootnoteReference', raw: match[0], label: match[1] }
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.createNode('markdownFootnoteReference', { label: token.label })
  },
  renderHTML({ node }) {
    return ['sup', { class: 'markdown-footnote-reference' }, String(node.attrs.label)]
  },
  renderMarkdown(node) {
    return '[^' + String(node.attrs?.label ?? '') + ']'
  },
})
