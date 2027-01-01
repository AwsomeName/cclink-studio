import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const execFileAsync = promisify(execFile)
const mockPaths = vi.hoisted(() => ({ home: '', userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'home' ? mockPaths.home : mockPaths.userData),
  },
  clipboard: { writeText: vi.fn() },
  shell: { openPath: vi.fn(async () => '') },
}))

import { CredentialService } from '../credentials/credential-service'
import { PlaintextCredentialStore } from '../credentials/plaintext-credential-store'
import { SettingsService } from '../settings/settings-service'
import { WorkspaceStateService } from '../workspace/workspace-state-service'
import { GitBackupProjectStore } from './git-backup-project-store'
import { GitBackupService } from './git-backup-service'
import { GitBackupError } from './git-backup-error'
import { GitClient } from './git-client'
import { GitExecutor } from './git-executor'
import type { GitHubClient } from './github-client'

let tempDir = ''

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'cclink-studio-git-backup-service-'))
  mockPaths.home = tempDir
  mockPaths.userData = join(tempDir, 'user-data')
  await mkdir(mockPaths.userData, { recursive: true })
})

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('GitBackupService', () => {
  async function accountFixture(verifyAccount = async (username: string) => username) {
    const credentials = createCredentialService()
    const settings = new SettingsService(credentials)
    await settings.loadState()
    const getRepositoryVisibility = vi.fn<GitHubClient['getRepositoryVisibility']>()
    const service = new GitBackupService(settings, {} as WorkspaceStateService, credentials, {
      gitClient: { detect: async () => ({ available: true, version: 'test' }) } as GitClient,
      githubClientFactory: () =>
        ({ verifyAccount, getRepositoryVisibility }) as unknown as GitHubClient,
    })
    return { credentials, settings, service, getRepositoryVisibility }
  }

  it('recovers authorization and candidate IDs after reloading a failed credential store', async () => {
    const store = new PlaintextCredentialStore(
      join(mockPaths.userData, 'credentials/credentials.json'),
    )
    const credentials = new CredentialService(store)
    const settings = new SettingsService(credentials)
    await settings.loadState()
    const service = new GitBackupService(settings, {} as WorkspaceStateService, credentials, {
      gitClient: { detect: async () => ({ available: true, version: 'test' }) } as GitClient,
      githubClientFactory: () =>
        ({
          verifyIdentity: async () => ({ login: 'user', id: 17 }),
          listPrivateRepositories: async () => [{ fullName: 'user/project', repositoryId: 23 }],
        }) as unknown as GitHubClient,
    })
    expect((await service.saveAccount({ username: 'user', token: 'fixture-only' })).success).toBe(
      true,
    )
    const old = service.accountSnapshot()
    vi.spyOn(store, 'load').mockRejectedValueOnce(Error('temporarily unreadable'))
    await credentials.reload()
    await service.load()
    expect((await service.getAccountStatus()).tokenConfigured).toBe(false)
    expect(() => service.accountSnapshot()).toThrow()
    expect((await credentials.reload()).status).toBe('ready')
    expect((await service.getAccountStatus()).tokenConfigured).toBe(true)
    expect(old.assertCurrent).toThrow()
    const list = await service.listPrivateRepositories()
    expect(list).toMatchObject({
      success: true,
      accountId: 17,
      generation: service.accountSnapshot().generation,
      repositories: [{ repositoryId: 23 }],
    })
    expect(JSON.stringify(list)).not.toContain('fixture-only')
  })

  it('checks the previewed GitHub account, visibility and write access and refuses a changed token', async () => {
    const verify = vi.fn(async (username: string) => username)
    const { service, credentials, getRepositoryVisibility } = await accountFixture(verify)
    await service.saveAccount({ username: 'user', token: 'test-token' })
    const check = () =>
      service.assertPrivateRepository('https://github.com/team/notes.git', undefined, 'user')
    const repo = { fullName: 'team/notes', private: true, push: true }
    getRepositoryVisibility
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...repo, private: false })
      .mockResolvedValueOnce({ ...repo, push: false })
      .mockResolvedValueOnce(repo)
      .mockImplementationOnce(async () => {
        await credentials.removeCredential('git:github')
        return repo
      })
    await expect(check()).rejects.toMatchObject({ code: 'INVALID_REPOSITORY' })
    await expect(check()).rejects.toMatchObject({ code: 'REPOSITORY_NOT_PRIVATE' })
    await expect(check()).rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED' })
    await expect(check()).resolves.toEqual({ fullName: repo.fullName })
    await expect(check()).rejects.toMatchObject({ code: 'ACCOUNT_NOT_CONFIGURED' })
    expect(verify).toHaveBeenCalledWith('user')
  })

  it('invalidates verified account status when advanced management replaces or removes the Token', async () => {
    const { credentials, service } = await accountFixture()
    expect((await service.saveAccount({ username: 'old-user', token: 'old-token' })).success).toBe(
      true,
    )
    expect((await service.testAccount()).account?.connected).toBe(true)
    await credentials.setCredential({
      id: 'git:github',
      kind: 'token',
      fields: { token: 'new-token' },
    })
    expect(await service.getAccountStatus()).toMatchObject({
      tokenConfigured: true,
      connected: false,
    })
    expect((await service.testAccount()).account?.connected).toBe(true)
    await credentials.removeCredential('git:github')
    expect(await service.getAccountStatus()).toMatchObject({
      tokenConfigured: false,
      connected: false,
    })
  })

  it('does not apply an in-flight verification to a subsequently removed Token', async () => {
    let finish!: (login: string) => void
    const { credentials, service } = await accountFixture(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await service.saveAccount({ username: 'user', token: 'token' })
    const pending = service.testAccount()
    await credentials.removeCredential('git:github')
    finish('user')
    expect((await pending).account?.connected).toBe(false)
  })

  it('restores the previous Token when saving the new account settings fails', async () => {
    const { credentials, settings, service } = await accountFixture()
    await service.saveAccount({ username: 'old-user', token: 'old-token' })
    await rm(join(mockPaths.userData, 'settings.json'))
    await mkdir(join(mockPaths.userData, 'settings.json'))
    expect(await service.saveAccount({ username: 'new-user', token: 'new-token' })).toMatchObject({
      success: false,
    })
    expect(settings.getAll().gitBackupUsername).toBe('old-user')
    expect(credentials.resolveCredential('git:github')?.token).toBe('old-token')
  })
  it('never resurrects a removed credential when settings persistence loses a race', async () => {
    const { credentials, settings, service } = await accountFixture()
    await service.saveAccount({ username: 'old-user', token: 'old-token' })
    vi.spyOn(settings, 'set').mockImplementationOnce(async () => {
      await credentials.removeCredential('git:github')
      throw Error('write failed')
    })
    expect(await service.saveAccount({ username: 'new-user', token: 'new-token' })).toMatchObject({
      success: false,
      errorCode: 'ACCOUNT_NOT_CONFIGURED',
    })
    expect(credentials.resolveCredential('git:github')).toBeNull()
  })

  it('invalidates connected status after restoring identical bytes and limits saved authentication to repository URLs', async () => {
    const { credentials, service } = await accountFixture()
    await service.saveAccount({ username: 'user', token: 'test-token' })
    const old = (await service.testAccount()).account!
    await credentials.reload()
    const next = await service.getAccountStatus()
    expect(next.connected).toBe(false)
    expect(next.generation).not.toBe(old.generation)
    for (const address of [
      'https://github.com:8888/user/repo',
      'https://github.com/user/repo?token=demo',
      'https://github.com/login',
      'https://example.com/user/repo',
      'https://me@github.com/user/repo',
    ])
      expect(await service.getAuthenticationForRemote(address)).toBeNull()
  })
  it('backs up manually without force operations and blocks tracked secrets', async () => {
    const workspacePath = join(tempDir, 'project')
    const remotePath = join(tempDir, 'backup.git')
    await mkdir(workspacePath)
    await execFileAsync('git', ['init', '--bare', remotePath])

    const credentialService = createCredentialService()
    const settingsService = new SettingsService(credentialService)
    await settingsService.loadState()
    const workspaceStateService = new WorkspaceStateService()
    await workspaceStateService.loadState()
    const projectId = await workspaceStateService.getLocalProjectId(workspacePath)
    expect(projectId).toBeTruthy()

    const projectStore = new GitBackupProjectStore()
    await projectStore.set({
      projectId: projectId!,
      remoteUrl: remotePath,
      repositoryLabel: 'local/backup',
      remoteName: 'cclink-backup',
      lastBackupAt: null,
    })
    const service = new GitBackupService(
      settingsService,
      workspaceStateService,
      credentialService,
      {
        projectStore,
        gitClient: new GitClient(
          new GitExecutor({ askPassDirectory: join(tempDir, 'askpass'), timeoutMs: 20_000 }),
        ),
        now: () => new Date('2026-07-17T12:00:00.000Z'),
      },
    )
    await service.load()

    await writeFile(join(workspacePath, 'README.md'), '# manual backup\n', 'utf-8')
    const first = await service.backup({ workspacePath })
    expect(first).toMatchObject({ success: true, status: 'backed-up' })
    const { stdout } = await execFileAsync('git', [
      '--git-dir',
      remotePath,
      'show',
      'refs/heads/main:README.md',
    ])
    expect(stdout).toBe('# manual backup\n')

    const unchanged = await service.backup({ workspacePath })
    expect(unchanged).toMatchObject({ success: true, status: 'no-changes' })

    const subproject = join(workspacePath, 'child')
    await mkdir(subproject)
    const childId = await workspaceStateService.getLocalProjectId(subproject)
    await projectStore.set({ ...(await projectStore.get(projectId!))!, projectId: childId! })
    const historyPaths = [
      '.cclink-studio/workspace-brief.json',
      'sibling/.cclink-studio/workspace-brief.json',
    ]
    for (const path of historyPaths) {
      await mkdir(join(workspacePath, path, '..'), { recursive: true })
      await writeFile(
        join(workspacePath, path),
        JSON.stringify({ version: 1, summary: 'ghp_abcdefghijklmnopqrstuv', facts: [] }),
      )
    }
    const git = (args: string[]) =>
      execFileAsync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], {
        cwd: workspacePath,
      })
    await git(['add', '-f', '--', ...historyPaths])
    await git(['commit', '-m', 'historical brief'])
    await git(['rm', '--', ...historyPaths])
    await git(['commit', '-m', 'remove briefs'])
    const before = await git(['--git-dir', remotePath, 'rev-parse', 'main'])
    const historical = await service.backup({ workspacePath: subproject })
    expect(historical).toMatchObject({
      success: false,
      errorCode: 'SENSITIVE_FILES',
      sensitiveFiles: expect.arrayContaining(historyPaths),
    })
    expect(await git(['--git-dir', remotePath, 'rev-parse', 'main'])).toEqual(before)

    await writeFile(join(workspacePath, '.env'), 'SECRET=do-not-upload\n', 'utf-8')
    await execFileAsync('git', ['add', '--force', '.env'], { cwd: workspacePath })
    const blocked = await service.backup({ workspacePath })
    expect(blocked).toMatchObject({
      success: false,
      status: 'failed',
      errorCode: 'SENSITIVE_FILES',
      sensitiveFiles: ['.env'],
    })
  }, 15_000)

  it.each([
    'failed push',
    'switch during scan',
    'switch during history',
    'switch during workspace resolution',
  ] as const)(
    'keeps one backup authorization and does not persist a failed first binding (%s)',
    async (scenario) => {
      const workspacePath = join(tempDir, 'failed-project')
      await mkdir(workspacePath)
      const credentialService = createCredentialService()
      const settingsService = new SettingsService(credentialService)
      await settingsService.loadState()
      const workspaceStateService = new WorkspaceStateService()
      await workspaceStateService.loadState()
      const projectId = await workspaceStateService.getLocalProjectId(workspacePath)
      const projectStore = new GitBackupProjectStore()
      const changeAccount = async () => {
        expect(
          (await service.saveAccount({ username: 'other', token: 'other-fixture' })).success,
        ).toBe(true)
      }
      const failingGitClient = {
        detect: async () => ({ available: true, version: 'git version test' }),
        repositoryRoot: async (root: string) => root,
        isRepository: async () => false,
        initialize: async () => undefined,
        ensureLocalExcludes: async () => undefined,
        listCandidateFiles: async () => {
          if (scenario === 'switch during scan') await changeAccount()
          return []
        },
        hasChanges: async () => true,
        hasHead: async () => false,
        stageAll: async () => ({ stdout: '', stderr: '' }),
        inspectCclinkStudioIndex: async () => [],
        inspectSharedTaskIndexSecrets: async () => [],
        inspectSharedTaskIndexDefinitions: async () => [],
        inspectCclinkStudioOutgoingHistory: async () => [],
        inspectSharedTaskOutgoingContent: async () => {
          if (scenario === 'switch during history') await changeAccount()
          return { invalid: [], sensitive: [] }
        },
        commit: async () => ({ stdout: '', stderr: '' }),
        setRemote: async () => undefined,
        currentBranch: async () => 'main',
        branchHead: async () => 'a'.repeat(40),
        knownRemoteBase: async () => null,
        push: async () => {
          throw new GitBackupError('NETWORK_ERROR', 'network unavailable')
        },
      } as unknown as GitClient
      const service = new GitBackupService(
        settingsService,
        workspaceStateService,
        credentialService,
        {
          projectStore,
          gitClient: failingGitClient,
          githubClientFactory: () =>
            ({
              verifyIdentity: async (login: string) => ({ login, id: login === 'user' ? 1 : 2 }),
              getOrCreatePrivateRepository: async (username: string) => ({
                private: true,
                name: 'project',
                fullName: username + '/project',
                cloneUrl: 'https://github.com/' + username + '/project.git',
              }),
            }) as unknown as GitHubClient,
        },
      )
      await service.load()
      const anonymous = scenario === 'failed push'
      if (!anonymous)
        expect(
          (await service.saveAccount({ username: 'user', token: 'fixture-only' })).success,
        ).toBe(true)
      const capture = vi.spyOn(service, 'accountSnapshot')
      const push = vi.spyOn(failingGitClient, 'push')
      const running = service.backup({
        workspacePath,
        repositoryInput: anonymous ? 'https://github.com/user/project.git' : 'project',
      })
      if (scenario === 'switch during workspace resolution') await changeAccount()
      expect(await running).toMatchObject({
        success: false,
        errorCode: anonymous ? 'NETWORK_ERROR' : 'ACCOUNT_NOT_CONFIGURED',
      })
      expect(push).toHaveBeenCalledTimes(anonymous ? 1 : 0)
      if (!anonymous) expect(capture).toHaveBeenCalledOnce()
      expect(await projectStore.get(projectId!)).toBeNull()
    },
  )
})

function createCredentialService(): CredentialService {
  return new CredentialService(
    new PlaintextCredentialStore(join(mockPaths.userData, 'credentials/credentials.json')),
    { userDataPath: mockPaths.userData },
  )
}
