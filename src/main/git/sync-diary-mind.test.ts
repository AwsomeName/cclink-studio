import { describe, expect, it } from 'vitest'
import { MIND_RECORD_FILE } from '../../shared/personal-mind'
import { diaryScope } from './sync-diary'

describe('My Space sync and the 心理 record file', () => {
  it('never shares 心理.md, which sits in the space root', () => {
    const scope = diaryScope({ directory: '日记', planDirectory: '计划' })
    expect(scope.shareable(MIND_RECORD_FILE)).toBe(false)
    expect(scope.pathspecs).not.toContain(MIND_RECORD_FILE)
    expect(scope.shareable('日记/2026/11/1130_周一.md')).toBe(true)
  })
})
