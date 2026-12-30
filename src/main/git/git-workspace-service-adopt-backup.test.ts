import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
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
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-adopt-backup-')))
  // A folder Studio's manual Git backup turned into a repository.
  git('init', '--quiet', '--initial-branch=main')
  git('remote', 'add', 'cclink-backup', BACKUP)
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
    getWorkbenchSnapshot: async () => ({ sections }),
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

  it('blocks both automatic destinations after an interrupted project switch', async () => {
    const svc = service(BACKUP)
    await sync(svc, { adoptBackup: true })
    const next = 'https://github.com/me/new-library.git'
    transferRepository.mockImplementationOnce(async (_input, ctx) => {
      await ctx.beforeSyncWrite?.(next)
      throw Error('interrupted')
    })
    await expect(sync(svc, { url: next, trigger: 'manual' })).rejects.toThrow('interrupted')
    expect(await svc.getProjectSyncState(root)).toMatchObject({
      remoteUrl: BACKUP,
      pendingRemoteUrl: next,
    })
    await expect(
      svc.transfer({ action: 'project-sync', workspacePath: root, trigger: 'hourly' }),
    ).rejects.toThrow('待核对')
    await expect(sync(svc, { url: next, trigger: 'account-resume' })).rejects.toThrow('待核对')
    expect(transferRepository).toHaveBeenCalledTimes(2)
    transferRepository.mockResolvedValueOnce({ workspacePath: root, remoteUrl: next })
    await sync(svc, { url: next, trigger: 'manual' })
    expect((await svc.getProjectSyncState(root))?.remoteUrl).toBe(next)
    expect((await svc.getProjectSyncState(root))?.pendingRemoteUrl).toBeUndefined()
  })

  it('does not adopt an externally redirected backup', async () => {
    git('remote', 'set-url', 'cclink-backup', 'https://github.com/me/other.git')
    await expect(sync(service(BACKUP), { adoptBackup: true })).rejects.toThrow('上游')
    expect(transferRepository).not.toHaveBeenCalled()
    expect(git('remote')).toBe('cclink-backup')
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
