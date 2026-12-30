import { expect, it } from 'vitest'
import { codexHostContextUsage } from './codexhost-context-usage'

it('projects window tokens, falls back to a percentage and never guesses', () => {
  expect(
    codexHostContextUsage(
      { usage: { contextUsedTokens: 64_600, contextWindowTokens: 258_400, totalTokens: 9e6 } },
      7,
    ),
  ).toMatchObject({ totalTokens: 64_600, maxTokens: 258_400, percentage: 25, capturedAt: 7 })
  expect(codexHostContextUsage({ usage: { contextUsagePercent: 41.26 } })).toMatchObject({
    maxTokens: 0,
    percentage: 41.3,
  })
  expect(codexHostContextUsage({ usage: null })).toBeUndefined()
  expect(codexHostContextUsage({ usage: { totalTokens: 1000 } })).toBeUndefined()
  expect(
    codexHostContextUsage({ usage: { contextUsedTokens: 5, contextWindowTokens: 0 } }),
  ).toBeUndefined()
})
