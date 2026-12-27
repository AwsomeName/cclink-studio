import { it, expect } from 'vitest'
import {
  areArticlePublishingRuntimeSnapshotsEqual as equal,
  type ArticlePublishingRuntimeSnapshot,
} from './article-publishing-types'
const snapshot: ArticlePublishingRuntimeSnapshot = {
  tabId: 't',
  browserViewRuntimeGeneration: 1,
  webContentsId: 2,
  playwrightConnectionGeneration: 3,
  playwrightPageBindingGeneration: 4,
  agentRunId: 'a',
  browserTaskRunId: 'b',
}
it('matches independent copies', () => expect(equal(snapshot, { ...snapshot })).toBe(true))
it.each(Object.entries(snapshot))('requires matching %s', (key, value) => {
  expect(
    equal(snapshot, { ...snapshot, [key]: typeof value === 'number' ? value + 1 : undefined }),
  ).toBe(false)
})
