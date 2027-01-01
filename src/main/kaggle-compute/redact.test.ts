import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { redact } from './redact'
const cases: { lines: string[]; hide?: string[]; cut?: boolean }[] = JSON.parse(
  readFileSync(join(import.meta.dirname, 'redact-cases.json'), 'utf8'),
)
it.each(cases)('filters $lines', ({ lines, hide, cut }) => {
  const text = redact([...lines, 'epoch 9 loss=0.25'].join('\n'))
  if (hide) {
    expect(text).toContain('[已隐藏]')
    for (const value of hide) expect(text).not.toContain(value)
  } else expect(text).toContain(lines.join('\n'))
  if (!cut) expect(text).toContain('epoch 9 loss=0.25')
})
