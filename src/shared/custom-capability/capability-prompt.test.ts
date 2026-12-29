import { expect, it } from 'vitest'
import { capabilityPrompt, originalCapabilityPrompt } from './capability-prompt'
const info = {
  capabilityId: 'demo',
  mode: 'work' as const,
  name: '工作',
  instructionsHash: 'a'.repeat(64),
}
it('counts UTF-8 bytes including context, never trims the request', () => {
  const space = 8192 - Buffer.byteLength(capabilityPrompt('', info))
  const text = '中' + 'x'.repeat(space - 3)
  const wire = capabilityPrompt(text, info, 8192)
  expect(Buffer.byteLength(wire)).toBe(8192)
  expect(originalCapabilityPrompt(wire)).toBe(text)
  expect(() => capabilityPrompt(text + '!', info, 8192)).toThrow('8 KiB')
})
it('shortens only the selection and recognizes exactly one complete canonical suffix', () => {
  const text = '正文\n\n[Studio 自定义能力 v1 开始]\n{}\n[Studio 自定义能力 v1 结束]'
  const wire = capabilityPrompt(text, { ...info, selection: '中文🌲'.repeat(3000) }, 8192)
  expect(Buffer.byteLength(wire)).toBeLessThanOrEqual(8192)
  expect(wire).toContain('选区摘要已缩短')
  expect(originalCapabilityPrompt(wire)).toBe(text)
  for (const value of [
    text,
    wire + '更多正文',
    wire.slice(0, -1),
    wire.replace('选区摘要已缩短', '不同标记'),
  ])
    expect(originalCapabilityPrompt(value)).toBe(value)
})
