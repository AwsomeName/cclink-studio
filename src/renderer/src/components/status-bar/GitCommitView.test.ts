import { describe, expect, it } from 'vitest'
import type { GitRepositorySnapshot } from '@shared/git'
import { createDefaultCommitMessage } from './GitCommitView'

describe('GitCommitView', () => {
  it('generates a useful commit message when the user leaves the field empty', () => {
    expect(createDefaultCommitMessage(snapshot(['README.md']), ['README.md'])).toBe(
      '更新 README.md',
    )
    expect(
      createDefaultCommitMessage(snapshot(['README.md', 'package.json']), [
        'README.md',
        'package.json',
      ]),
    ).toBe('更新 2 个文件')
  })
})

function snapshot(paths: string[]): GitRepositorySnapshot {
  return {
    workspacePath: '/workspace/project',
    availability: 'available',
    repositoryRoot: '/workspace/project',
    repositoryName: 'project',
    branch: 'main',
    headOid: 'abcdef1',
    detached: false,
    unborn: false,
    upstream: 'origin/main',
    ahead: 0,
    behind: 0,
    changeCount: paths.length,
    stagedCount: 0,
    unstagedCount: paths.length,
    untrackedCount: 0,
    conflictedCount: 0,
    changes: paths.map((path) => ({
      path,
      originalPath: null,
      stagedStatus: null,
      unstagedStatus: 'M',
      untracked: false,
      conflicted: false,
    })),
    additions: 2,
    deletions: 1,
    lineStatsIncomplete: false,
    refreshedAt: '2026-08-20T00:00:00.000Z',
    revision: 'a'.repeat(64),
  }
}

describe('bigChangeWarning', () => {
  const change = (path: string, staged: string | null, unstaged: string | null) => ({
    path,
    originalPath: null,
    stagedStatus: staged,
    unstagedStatus: unstaged,
    untracked: false,
    conflicted: false,
  })
  const snap = (deletions: number, changes: ReturnType<typeof change>[]) =>
    ({ deletions, changes }) as unknown as GitRepositorySnapshot

  it('warns past the line or file limit and counts only files being committed', async () => {
    const { bigChangeWarning } = await import('./GitCommitView')
    const edited = [change('a.md', 'M', null)]
    expect(bigChangeWarning(snap(9582, edited), [], '500-20')).toEqual({
      deletedLines: 9582,
      deletedFiles: 0,
    })
    expect(bigChangeWarning(snap(9582, []), [], '500-20')).toBeNull()
    expect(bigChangeWarning(snap(10, []), [], '500-20')).toBeNull()
    const deletions = Array.from({ length: 25 }, (_, i) => change(`f${i}`, null, 'D'))
    expect(bigChangeWarning(snap(10, deletions), [], '500-20')).toBeNull()
    expect(
      bigChangeWarning(
        snap(10, deletions),
        deletions.map((c) => c.path),
        '500-20',
      ),
    ).toEqual({ deletedLines: 10, deletedFiles: 25 })
    expect(bigChangeWarning(snap(9582, deletions), [], 'off')).toBeNull()
  })
})
