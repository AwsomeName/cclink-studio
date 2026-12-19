import { describe, expect, it } from 'vitest'
import type { GitRepositorySnapshot, GitTransferSnapshot } from '@shared/git'
import { canCheckUpstream, homeGitStatus, matchesReview } from './home-git-status'

const repo = {
  workspacePath: '/a',
  branch: 'main',
  headOid: 'aa',
  upstream: 'origin/main',
  availability: 'available',
  upstreamProtocol: 'https',
  ahead: 0,
  behind: 0,
  checkedAt: 'now',
} as GitRepositorySnapshot

describe('workspace home Git actions', () => {
  it('only checks supported upstreams', () => {
    expect(canCheckUpstream(repo)).toBe(true)
    for (const diff of [
      { availability: 'not-repository' },
      { detached: true },
      { conflictedCount: 1 },
      { headOid: null },
      { upstream: null },
      { upstreamProtocol: 'ssh' },
    ] as Partial<GitRepositorySnapshot>[])
      expect(canCheckUpstream({ ...repo, ...diff })).toBe(false)
  })
  it('does not report unchecked or unborn branches as synced', () => {
    expect(homeGitStatus({ ...repo, checkedAt: undefined })).toBe('未检查远端')
    expect(homeGitStatus({ ...repo, unborn: true })).toBe('尚无提交')
    expect(homeGitStatus({ ...repo, ahead: 2, behind: 1, changeCount: 5 })).toBe(
      '5 个改动 · 待拉取 1 · 待推送 2',
    )
    expect(homeGitStatus({ ...repo, availability: 'not-repository' })).toBe('未启用 Git')
  })
  it('invalidates a preview when the project, branch, commit or check has changed', () => {
    const check = {
      workspacePath: '/a',
      branch: 'main',
      head: 'aa',
      checkedAt: 'now',
    } as GitTransferSnapshot
    expect(matchesReview(repo, check)).toBe(true)
    for (const diff of [
      { workspacePath: '/b' },
      { branch: 'dev' },
      { headOid: 'cc' },
      { checkedAt: 'earlier' },
      { checkedAt: undefined },
    ])
      expect(matchesReview({ ...repo, ...diff }, check)).toBe(false)
  })
})
