import { Schema, type Node } from '@tiptap/pm/model'
import { referenceAnchor, type InlineReference, type MessageParts } from '@shared/message-parts'

export const schema = new Schema({
  nodes: {
    doc: { content: 'line' },
    line: { content: '(text | reference)*', whitespace: 'pre', toDOM: () => ['div', 0] },
    text: { inline: true },
    reference: {
      inline: true,
      atom: true,
      selectable: true,
      draggable: false,
      attrs: { item: {} },
      toDOM: (node) => ['span', referenceAnchor(node.attrs.item)],
    },
  },
})

export function segments({ body, refs }: Pick<MessageParts, 'body' | 'refs'>) {
  const anchors = new Map(refs.map((r) => [referenceAnchor(r), r]))
  const result: (string | InlineReference)[] = []
  let pos = 0
  for (const m of body.matchAll(/\[引用\d+: [^[\]]+\]/gu)) {
    const item = anchors.get(m[0])
    if (!item) continue
    if (pos < m.index) result.push(body.slice(pos, m.index))
    result.push(item)
    pos = m.index + m[0].length
  }
  if (pos < body.length) result.push(body.slice(pos))
  return result
}

export function composerDocument(parts: MessageParts) {
  return schema.node(
    'doc',
    null,
    schema.node(
      'line',
      null,
      segments(parts).map((s) =>
        typeof s === 'string' ? schema.text(s) : schema.node('reference', { item: s }),
      ),
    ),
  )
}

export function readDocument(doc: Node) {
  let body = ''
  const refs = new Map<string, InlineReference>()
  doc.child(0).forEach((n) => {
    if (n.isText) body += n.text
    else {
      const item: InlineReference = n.attrs.item
      refs.set(item.id, item)
      body += referenceAnchor(item)
    }
  })
  return { body, refs: [...refs.values()].sort((a, b) => a.number - b.number) }
}

function mapPosition(doc: Node, pos: number, toBody: boolean) {
  let remaining = Math.max(0, pos - (toBody ? 1 : 0)),
    out = toBody ? 0 : 1
  doc.child(0).forEach((n) => {
    if (!remaining) return
    const length = n.isText ? n.nodeSize : referenceAnchor(n.attrs.item).length
    out += n.isText ? Math.min(length, remaining) : toBody ? length : 1
    remaining = Math.max(0, remaining - (toBody ? n.nodeSize : length))
  })
  return out
}
export const bodyPosition = (doc: Node, pos: number) => mapPosition(doc, pos, true)
export const editorPosition = (doc: Node, pos: number) => mapPosition(doc, pos, false)

export function moveCaret(old: string, next: string, pos: number) {
  let left = 0,
    right = 0
  while (left < old.length && old[left] === next[left]) left++
  while (
    right < Math.min(old.length, next.length) - left &&
    old.at(-right - 1) === next.at(-right - 1)
  )
    right++
  return pos < left
    ? pos
    : pos >= old.length - right
      ? pos + next.length - old.length
      : next.length - right
}
