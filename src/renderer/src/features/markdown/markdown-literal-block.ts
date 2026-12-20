import { Node } from '@tiptap/core'

/** A locally editable source fragment. Its content is always a DOM text node. */
export const MarkdownLiteralBlock = Node.create({
  name: 'markdownLiteralBlock',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  isolating: true,
  renderHTML() {
    return [
      'pre',
      { class: 'markdown-literal-block', title: '此处按原文编辑，保存时保留原有格式' },
      ['code', 0],
    ]
  },
  renderMarkdown(node) {
    return (node.content ?? []).map((child) => child.text ?? '').join('')
  },
})

export const MarkdownFootnote = MarkdownLiteralBlock.extend({
  name: 'markdownFootnote',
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
