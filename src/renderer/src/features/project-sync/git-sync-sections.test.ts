import { describe, expect, it } from 'vitest'
import type { GitRepositorySnapshot } from '@shared/git'
import { describeWorkspaceSettingsInGit } from './GitSyncSections'

const path = '.cclink-studio/workspace-settings.json'
function git(partial: Partial<GitRepositorySnapshot>): GitRepositorySnapshot {
  return { changes: [], workspaceSettingsTracked: false, ...partial } as GitRepositorySnapshot
}
const change = (p: Partial<GitRepositorySnapshot['changes'][number]>) => ({
  path,
  originalPath: null,
  stagedStatus: null,
  unstagedStatus: null,
  untracked: false,
  conflicted: false,
  ...p,
})

describe('describeWorkspaceSettingsInGit', () => {
  it('never reads as both "only on this computer" and "uncommitted"', () => {
    expect(describeWorkspaceSettingsInGit(git({ changes: [change({ untracked: true })] }))).toEqual(
      { label: '未纳入 Git（只在这台电脑）', canStage: true },
    )
    expect(describeWorkspaceSettingsInGit(git({})).label).toContain('被忽略')
    expect(
      describeWorkspaceSettingsInGit(
        git({ workspaceSettingsTracked: true, changes: [change({ stagedStatus: 'A' })] }),
      ),
    ).toEqual({ label: '已暂存，等待你提交', canStage: false })
    expect(
      describeWorkspaceSettingsInGit(
        git({ workspaceSettingsTracked: true, changes: [change({ unstagedStatus: 'M' })] }),
      ).canStage,
    ).toBe(true)
    expect(describeWorkspaceSettingsInGit(git({ workspaceSettingsTracked: true }))).toEqual({
      label: '已纳入 Git，没有未提交的修改',
      canStage: false,
    })
  })
})
