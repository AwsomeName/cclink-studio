import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const transferRepository = vi.hoisted(() => vi.fn())
vi.mock('./git-transfer', () => ({ transferRepository }))
vi.mock('../workspace/workspace-settings-files', () => ({
  readWorkspaceSettings: async () => ({
    settings: { version: 1, name: '资料库', type: 'general' },
  }),
}))
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { GitWorkspaceService } from './git-workspace-service'

const BACKUP = 'https://github.com/me/library-backup.git'
let root = ''
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-adopt-backup-')))
  // A folder Studio's manual Git backup turned into a repository.
  await mkdir(join(root, '.git', 'info'), { recursive: true })
  transferRepository.mockReset()
  transferRepository.mockResolvedValue({ workspacePath: root, remoteUrl: BACKUP })
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function service(backupRemote: string | null) {
  const sections: Record<string, unknown> = {}
  const state = {
    listLocalWorkspaces: () => [{ workspacePath: root, projectId: 'p' }],
    verifyLocalIdentity: async () => undefined,
    getFixedSpaces: () => ({ personal: null }),
    getSnapshot: async () => ({ sections }),
    setSection: async (_key: string, section: string, value: unknown) => {
      sections[section] = value
    },
  } as unknown as WorkspaceStateService
  return new GitWorkspaceService(state, {
    backupRemote: async () => backupRemote,
    assertPrivateRepository: async () => ({ fullName: 'me/library-backup' }),
    resolveAuthentication: async () => ({ username: 'me', token: 't' }),
    projectHooks: async () => ({}),
  })
}

const sync = (svc: GitWorkspaceService, extra: Record<string, unknown>) =>
  svc.transfer({ action: 'project-sync', workspacePath: root, url: BACKUP, ...extra })

describe('改为自动同步（沿用原仓库） for manual-backup repositories (ADR 0026)', () => {
  it('takes over the backup repository with its own address and marks it as project sync', async () => {
    const svc = service(BACKUP)
    await sync(svc, { adoptBackup: true })
    expect(transferRepository).toHaveBeenCalledOnce()
    expect(transferRepository.mock.calls[0][0].url).toBe(BACKUP)
    // Marked, so later rounds and the preview treat it as a project-sync repository.
    expect(await readFile(join(root, '.git', 'info', 'exclude'), 'utf8')).toContain(
      'CCLink Studio project sync',
    )
  })

  it('refuses without the explicit takeover, with another address, or without a backup', async () => {
    await expect(sync(service(BACKUP), {})).rejects.toThrow('左下角 Git')
    await expect(
      sync(service(BACKUP), { adoptBackup: true, url: 'https://github.com/me/other.git' }),
    ).rejects.toThrow('左下角 Git')
    await expect(sync(service(null), { adoptBackup: true })).rejects.toThrow('左下角 Git')
    expect(transferRepository).not.toHaveBeenCalled()
  })
})
