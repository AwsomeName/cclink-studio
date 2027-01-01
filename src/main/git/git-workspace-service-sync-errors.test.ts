import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatGitSyncEventLine, GIT_SYNC_REASON_LABELS } from '../../shared/git/git-sync-events'
import { GitBackupError } from '../git-backup/git-backup-error'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { gitIpcContracts } from '../../shared/git'
import { invokeTrustedLocally, TrustedIpcRegistrationScope } from '../ipc/trusted-renderer-guard'
import { registerGitIpc } from './git-ipc'
import { GitWorkspaceService } from './git-workspace-service'
import { SyncDataError, transferErrorCode } from './sync-transfer-error'

const transferRepository = vi.hoisted(() => vi.fn())
vi.mock('./git-transfer', () => ({ transferRepository }))
vi.mock('../workspace/workspace-settings-files', () => ({
  readWorkspaceSettings: async () => ({
    settings: { version: 1, name: '公司', type: 'company' },
  }),
}))
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
}))

let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-sync-errors-')))
  transferRepository.mockReset()
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function service(afterUpdate?: () => Promise<void>) {
  const sections: Record<string, unknown> = {}
  const state = {
    listLocalWorkspaces: () => [{ workspacePath: root, projectId: 'p' }],
    resolveLocalWorkspace: async () => ({ valid: true, workspacePath: root }),
    verifyLocalIdentity: async () => undefined,
    getFixedSpaces: () => ({ personal: null }),
    getSnapshot: async () => ({ sections }),
    getWorkbenchSnapshot: async () => ({ sections }),
    setSection: async (_key: string, section: string, value: unknown) => {
      sections[section] = value
    },
  } as unknown as WorkspaceStateService
  return new GitWorkspaceService(state, {
    assertPrivateRepository: async () => ({ fullName: 'me/library' }),
    resolveAuthentication: async () => ({ username: 'me', token: 't' }),
    projectHooks: async () => ({ afterUpdate }),
    companyPreview: async () => {
      throw Error('no such table: customer_cases https://user:secret@example.org')
    },
  })
}

describe('project sync failure reporting', () => {
  it('registers the checkout before import and keeps it openable on company data failure', async () => {
    const path = join(root, 'copy')
    const url = 'https://github.com/me/library.git'
    let registered
    const git = service(async () => {
      registered = await git.getProjectSyncState(path)
      throw new SyncDataError('unsupported company version')
    })
    transferRepository.mockImplementationOnce(async () => {
      await mkdir(join(path, '.git/info'), { recursive: true })
      return { workspacePath: path, branch: 'main', head: 'abc' }
    })
    const copy = await git.transfer({
      action: 'clone',
      projectSync: true,
      url,
      destinationParent: root,
      destinationName: 'copy',
    })
    expect(registered).toMatchObject({
      remoteUrl: url,
      workspacePath: path,
      originRef: 'refs/heads/main',
    })
    expect(copy).toMatchObject({
      remoteUrl: url,
      workspacePath: path,
      companyImportError: 'COMPANY_DATA_ERROR',
    })
    expect(await git.getProjectSyncState(path)).toEqual(copy)
    expect((await git.listSyncEvents(path)).at(-1)).toMatchObject({
      outcome: 'failed',
      reasonCode: 'COMPANY_DATA_ERROR',
    })
  })

  it.each([
    [new SyncDataError('no such table: customer_cases'), 'COMPANY_DATA_ERROR'],
    [new SyncDataError('正在同步时读取失败'), 'COMPANY_DATA_ERROR'],
    [new GitBackupError('NETWORK_ERROR', 'offline'), 'NETWORK_ERROR'],
    [Error('unexpected'), 'GIT_TRANSFER_FAILED'],
  ] as const)('classifies %s consistently for IPC and history', async (error, code) => {
    expect(transferErrorCode(error)).toBe(code)
    const git = service()
    transferRepository.mockRejectedValueOnce(error)
    await expect(
      git.transfer({
        action: 'project-sync',
        workspacePath: root,
        url: 'https://github.com/me/library.git',
      }),
    ).rejects.toBe(error)
    const event = (await git.listSyncEvents(root)).at(-1)!
    expect(event.reasonCode).toBe(code)
    if (code === 'COMPANY_DATA_ERROR') {
      expect(GIT_SYNC_REASON_LABELS[code]).toBe('公司数据异常')
      expect(formatGitSyncEventLine(event)).toContain('公司数据异常')
      expect(formatGitSyncEventLine(event)).not.toContain('GIT_TRANSFER_FAILED')
    }
  })

  it('returns the same company error from the registered transfer contract and redacts diagnostics', async () => {
    const git = service()
    const ipcRegistrations = new TrustedIpcRegistrationScope()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      registerGitIpc(git, {
        assert: () => {},
        isTrusted: () => true,
        workspaceActivation: () => ({ workspacePath: root, generation: 1 }),
        ipcRegistrations,
      })
      transferRepository.mockRejectedValueOnce(new SyncDataError('缺表 token=fixture-secret'))
      const result = await invokeTrustedLocally(gitIpcContracts.transfer, {
        action: 'project-sync',
        workspacePath: root,
        url: 'https://github.com/me/library.git',
      })
      expect(result).toMatchObject({
        success: false,
        error: { code: 'COMPANY_DATA_ERROR', operation: 'project-sync' },
      })
      expect(warn.mock.calls.flat().join(' ')).not.toContain('fixture-secret')
      const event = (await git.listSyncEvents(root)).at(-1)!
      expect(event.reasonCode).toBe('COMPANY_DATA_ERROR')
      expect(formatGitSyncEventLine(event)).not.toContain('fixture-secret')
    } finally {
      ipcRegistrations.dispose()
      warn.mockRestore()
    }
  })

  it('keeps file counts and returns a sanitized company preview issue', async () => {
    await writeFile(join(root, 'note.md'), 'hello')
    const preview = await service().previewProjectSync(root)
    expect(preview.files).toBe(1)
    expect(preview.companyIssue).toContain('customer_cases')
    expect(preview.companyIssue).not.toContain('secret')
    expect(preview.company).toBeUndefined()
  })
})
