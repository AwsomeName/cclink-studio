import { createHash } from 'node:crypto'
import MarkdownIt from 'markdown-it'
import { hasActualDocumentSecret } from '../workspace/hub-journal-evidence'

const md = new MarkdownIt({ html: true })
export const isAdviceHeading = (title: string) =>
  /^(开发计划|总体判断|本周重点)/.test(title.replace(/\*\*/g, '').trim())
// Only a bounded list or paragraph may be proposed for replacement. Headings,
// tables, images, and the rest of the document never enter the editable span.
export function adviceSections(document: string) {
  const lines = document.split('\n')
  const offsets = [0]
  for (const line of lines) offsets.push(offsets.at(-1)! + line.length + 1)
  const tokens = md.parse(document, {})
  const result: {
    key: string
    title: string
    group: string
    body: string
    digest: string
    start: number
    list: boolean
  }[] = []
  let group = '',
    section = ''
  const counts = new Map<string, number>()
  for (const [i, t] of tokens.entries()) {
    if (t.level || !t.map) continue
    if (t.type === 'heading_open') {
      const title = tokens[i + 1].content.replace(/\*\*/g, '').trim()
      section = isAdviceHeading(title) ? title : ''
      if (t.tag === 'h1' || t.tag === 'h2') group = title
      continue
    }
    const list = t.type === 'bullet_list_open' || t.type === 'ordered_list_open'
    if (!list && t.type !== 'paragraph_open') continue
    const start = offsets[t.map[0]]
    const body = document.slice(start, offsets[t.map[1]]).trimEnd()
    const title = section || (/^\s*(?:\*\*)?总体判断(?:\*\*)?\s*[：:]/.test(body) ? '总体判断' : '')
    if (
      !title ||
      !body ||
      body.length > 2400 ||
      /!\[|<img\b|（report\//i.test(body) ||
      hasActualDocumentSecret(body + group + title)
    )
      continue
    const digest = createHash('sha256')
      .update(JSON.stringify([group, title, body]))
      .digest('hex')
    const n = counts.get(digest) ?? 0
    counts.set(digest, n + 1)
    result.push({ key: digest.slice(0, 20) + '-' + n, title, group, body, digest, start, list })
  }
  return result
}

export function validAdvice(text: string, list: boolean) {
  const blocks = md.parse(text, {}).filter((t) => !t.level && t.map)
  return (
    blocks.length === 1 &&
    (list
      ? ['bullet_list_open', 'ordered_list_open'].includes(blocks[0].type)
      : blocks[0].type === 'paragraph_open') &&
    !/!\[|<[^>]+>|\]\(/.test(text)
  )
}
