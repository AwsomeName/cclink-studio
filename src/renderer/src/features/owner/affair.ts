export { affair, material, receipt, type Affair } from '@shared/owner/affair'
import { receipt, type Affair } from '@shared/owner/affair'
export { affairStatus as next } from '@shared/owner/affair-status'
import { z } from 'zod'
export function verify(a: Affair, data: unknown) {
  const parsed = z.array(receipt).safeParse(data)
  if (!parsed.success || parsed.data.length !== a.sources.length)
    throw Error('未交齐每份材料的摘录。')
  return a.sources.map((s, index) => {
    const hit = parsed.data.find((r) => r.index === index + 1)
    if (!hit || !hit.quote.trim() || !s.text.includes(hit.quote))
      throw Error('「' + s.name + '」的引文与原文不符，未交付。')
    return hit
  })
}
export function brief(a: Affair) {
  return a.result
    ? [
        '# ' + a.title,
        a.goal,
        ...a.result.map((r) => '## ' + a.sources[r.index - 1].name + '\n\n' + r.quote),
      ].join('\n\n')
    : ''
}
