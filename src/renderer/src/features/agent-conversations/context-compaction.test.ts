import { expect, it } from 'vitest'
import { compactionResultText } from './context-compaction'

it.each([
  ['manual', 223_000, 31_000, '上下文已压缩：223k → 31k'],
  ['auto', 244_000, 32_000, '上下文已自动压缩：244k → 32k'],
  ['manual', 55_700, 56_200, '压缩已执行，但占用没有明显减少：56k → 56k'],
  ['manual', null, 31_000, '上下文已压缩，当前占用 31k'],
  ['manual', 223_000, null, '上下文已压缩，新的占用会在下次回复后显示'],
] as const)('states the measured effect: %s %s → %s', (trigger, preTokens, postTokens, text) => {
  expect(compactionResultText({ trigger, preTokens, postTokens })).toBe(text)
})
