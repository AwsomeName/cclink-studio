import { describe, expect, it } from 'vitest'
import type { GitTransferSnapshot } from '@shared/git'
import { pullBlockedReason } from './git-remote-updates'

const check = (p: Partial<GitTransferSnapshot>): GitTransferSnapshot =>
  ({
    head: 'a',
    target: 'b',
    diverged: false,
    localChanges: '',
    diffTruncated: false,
    ...p,
  }) as GitTransferSnapshot

describe('pullBlockedReason', () => {
  it('allows only a clean fast-forward that was fully previewed', () => {
    expect(pullBlockedReason(check({}))).toBeNull()
    expect(pullBlockedReason(check({ target: 'a' }))).toBe('已经是最新版本')
    expect(pullBlockedReason(check({ diverged: true }))).toMatch(/分叉/)
    expect(pullBlockedReason(check({ localChanges: '?? new.md\n' }))).toMatch(/不会覆盖/)
    expect(pullBlockedReason(check({ diffTruncated: true }))).toMatch(/预览范围/)
  })
})
