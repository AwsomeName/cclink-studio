import { describe, expect, it } from 'vitest'
import { createEmptyWebAffairDraft, isWebAffairDraftEmpty } from './web-affair-draft'

describe('web affair draft tab', () => {
  it('marks user-entered draft content as non-empty', () => {
    const draft = createEmptyWebAffairDraft()
    expect(isWebAffairDraftEmpty(draft)).toBe(true)
    expect(isWebAffairDraftEmpty({ ...draft, objective: '提交 Apple 审核' })).toBe(false)
  })
})
