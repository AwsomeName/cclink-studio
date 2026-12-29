import { expect, it } from 'vitest'
import { isAccessQr } from './codexhost-access'

it('accepts every QR version without a quiet zone', () => {
  for (let size = 21; size <= 177; size += 4)
    expect(isAccessQr({ size, modules: '1'.padEnd(size * size, '0') })).toBe(true)
})

it('rejects invalid dimensions, lengths, non-binary data and markup', () => {
  const modules = '0'.repeat(21 * 21)
  for (const value of [
    undefined,
    null,
    {},
    '<svg/>',
    ...[17, 22, 25.5, 181].map((size) => ({ size, modules: '1'.repeat(size * size) })),
    { size: '21', modules },
    { size: 21, modules: modules.slice(1) },
    { size: 21, modules: modules + '1' },
    { size: 21, modules: modules.slice(1) + '2' },
    { size: 21, modules: modules.slice(1) + '\n' },
    { size: 21, modules: Array.from(modules) },
  ])
    expect(isAccessQr(value)).toBe(false)
})
