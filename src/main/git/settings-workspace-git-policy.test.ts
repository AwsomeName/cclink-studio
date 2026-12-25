import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const execFileAsync = promisify(execFile)
const paths = vi.hoisted(() => ({ userData: '', home: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return paths.userData
      if (name === 'home') return paths.home
      return join(paths.home, 'Documents')
    },
  },
}))

import { buildSettingsAgentsMarkdown } from '../../shared/settings-declarative-schema'
import { CredentialService } from '../credentials/credential-service'
import { PlaintextCredentialStore } from '../credentials/plaintext-credential-store'
import { GitBackupProjectStore } from '../git-backup/git-backup-project-store'
import { GitBackupService } from '../git-backup/git-backup-service'
import { SettingsService } from '../settings/settings-service'
import { SettingsWorkspaceSyncService } from '../settings/settings-workspace-sync'
import { WorkspaceStateService } from '../workspace/workspace-state-service'
import { GitWorkspaceService } from './git-workspace-service'
import { hasSettingsWorkspaceFileSecret } from './settings-workspace-git-policy'

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

describe('Settings Fixed Workspace Git anti-secret-leakage & runtime exclusion guard (ADR 0094 Phase 3)', () => {
  let rootDir: string
  let credentialService: CredentialService
  let settingsService: SettingsService
  let workspaceStateService: WorkspaceStateService
  let syncService: SettingsWorkspaceSyncService | null = null
  let gitWorkspaceService: GitWorkspaceService
  let gitBackupService: GitBackupService

  beforeEach(async () => {
    rootDir = await realpath(await mkdtemp(join(tmpdir(), 'settings-git-guard-')))
    paths.userData = join(rootDir, 'userData')
    paths.home = join(rootDir, 'home')
    await mkdir(paths.userData, { recursive: true })
    await mkdir(paths.home, { recursive: true })

    credentialService = new CredentialService(
      new PlaintextCredentialStore(join(paths.userData, 'credentials.json')),
      { userDataPath: paths.userData },
    )
    await credentialService.load()

    settingsService = new SettingsService(credentialService)
    await settingsService.loadState()

    workspaceStateService = new WorkspaceStateService()
    await workspaceStateService.loadState()

    syncService = new SettingsWorkspaceSyncService({
      getSettings: () => settingsService.getAll(),
      applyExternalUpdate: async (partial) => {
        await settingsService.applyValidatedFileSync(partial)
        return { ok: true }
      },
      debounceMs: 25,
    })
    workspaceStateService.setSettingsWorkspaceReadyListener((path) => syncService!.attach(path))

    gitWorkspaceService = new GitWorkspaceService(workspaceStateService)
    gitBackupService = new GitBackupService(
      settingsService,
      workspaceStateService,
      credentialService,
      {
        projectStore: new GitBackupProjectStore(join(paths.userData, 'git-backup-projects.json')),
      },
    )
    await gitBackupService.load()
  })

  afterEach(async () => {
    await syncService?.dispose()
    syncService = null
    await workspaceStateService.flush()
    await rm(rootDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })

  it('produces zero false positives on managed AGENTS.md and clean declarative files while catching JSON/Markdown secrets', () => {
    expect(hasSettingsWorkspaceFileSecret('AGENTS.md', buildSettingsAgentsMarkdown())).toBe(false)
    expect(
      hasSettingsWorkspaceFileSecret(
        'general.json',
        JSON.stringify({ schemaVersion: 1, appearance: { themeSource: 'dark' } }, null, 2),
      ),
    ).toBe(false)
    expect(
      hasSettingsWorkspaceFileSecret(
        'mcp-servers.json',
        JSON.stringify({
          schemaVersion: 2,
          servers: [{ serverId: 's1', env: { API_TOKEN: 'secret-env-val' } }],
        }),
      ),
    ).toBe(true)
    expect(
      hasSettingsWorkspaceFileSecret(
        'models-and-providers.json',
        '{"apiKey": "custom-secret-value-not-matching-sk"}',
      ),
    ).toBe(true)
    expect(
      hasSettingsWorkspaceFileSecret(
        'AGENTS.md',
        '# Notes\nMy personal key is sk-ant-api03-1234567890abcdef123456\n',
      ),
    ).toBe(true)
  })

  it('excludes .cclink-studio/state/ by default, allows clean declarative commits/pushes, and blocks staged or historical secrets with redacted diagnostics', async () => {
    const settingsRoot = await workspaceStateService.resolveFixedSpace('settings')
    const remoteBare = join(rootDir, 'remote-settings.git')
    await mkdir(remoteBare, { recursive: true })
    await runGit(remoteBare, ['init', '--bare', '-b', 'main'])

    await runGit(settingsRoot, ['init', '-b', 'main'])
    await runGit(settingsRoot, ['config', 'user.name', 'Settings Tester'])
    await runGit(settingsRoot, ['config', 'user.email', 'tester@cclink.local'])
    await runGit(settingsRoot, ['remote', 'add', 'origin', remoteBare])

    // Simulate settings Agent chat transcript & temp file inside .cclink-studio/state/ and root
    await mkdir(join(settingsRoot, '.cclink-studio', 'state'), { recursive: true })
    await writeFile(
      join(settingsRoot, '.cclink-studio', 'state', 'conversations.json'),
      JSON.stringify({ messages: [{ text: 'private chat transcript' }] }),
    )
    await writeFile(join(settingsRoot, '.settings-sync-temp123.tmp'), '{"partial":true}')

    // 1. Verify .cclink-studio/state/ and .settings-sync-*.tmp are excluded from Git snapshot changes
    const initialSnap = await gitWorkspaceService.getSnapshot(settingsRoot)
    const changePaths = initialSnap.changes.map((c) => c.path)
    expect(changePaths).toContain('general.json')
    expect(changePaths).toContain('keybindings.json')
    expect(changePaths).toContain('AGENTS.md')
    expect(changePaths.some((p) => p.startsWith('.cclink-studio/state'))).toBe(false)
    expect(changePaths.some((p) => p.includes('.settings-sync-'))).toBe(false)

    // 2. Clean declarative files commit & push cleanly
    const cleanCommit = await gitWorkspaceService.commit({
      workspacePath: settingsRoot,
      expectedRevision: initialSnap.revision,
      message: 'chore: initial declarative settings',
      pathsToStage: changePaths,
    })
    expect(cleanCommit.success).toBe(true)

    // Establish upstream tracking for pushLocked
    await runGit(settingsRoot, ['push', '-u', 'origin', 'main'])

    // 3. Hand-pasted secret in JSON file is BLOCKED on commit without echoing the secret
    const leakedSecret = 'sk-proj-superSecretSettingsLeak9988776655'
    const brokenModelsPath = join(settingsRoot, 'models-and-providers.json')
    await writeFile(
      brokenModelsPath,
      JSON.stringify({ schemaVersion: 1, apiKey: leakedSecret }, null, 2),
    )

    const dirtySnap = await gitWorkspaceService.getSnapshot(settingsRoot)
    const blockedCommit = await gitWorkspaceService.commit({
      workspacePath: settingsRoot,
      expectedRevision: dirtySnap.revision,
      message: 'oops secret in json',
      pathsToStage: ['models-and-providers.json'],
    })
    expect(blockedCommit.success).toBe(false)
    expect(blockedCommit.message).toContain('models-and-providers.json')
    expect(blockedCommit.message).not.toContain(leakedSecret)

    // Also verify GitBackupService blocks backup on the same secret without echoing it
    const backupRun = await gitBackupService.backup({
      workspacePath: settingsRoot,
      repositoryInput: 'https://github.com/tester/settings-backup.git',
    })
    expect(backupRun.success).toBe(false)
    expect(backupRun.message).toContain('models-and-providers.json')
    expect(backupRun.message).not.toContain(leakedSecret)

    // 4. Even if user committed a secret via external `git commit` in Terminal, Studio Push & Backup block outgoing history!
    await runGit(settingsRoot, ['commit', '-m', 'bypass commit from terminal'])
    const afterBypassSnap = await gitWorkspaceService.getSnapshot(settingsRoot)
    expect(afterBypassSnap.headOid).toBeTruthy()

    const blockedPush = await gitWorkspaceService.push({
      workspacePath: settingsRoot,
      expectedHeadOid: afterBypassSnap.headOid!,
    })
    expect(blockedPush.success).toBe(false)
    expect(blockedPush.message).toContain('models-and-providers.json')
    expect(blockedPush.message).not.toContain(leakedSecret)

    const blockedHistoryBackup = await gitBackupService.backup({
      workspacePath: settingsRoot,
      repositoryInput: 'https://github.com/tester/settings-backup.git',
    })
    expect(blockedHistoryBackup.success).toBe(false)
    expect(blockedHistoryBackup.message).toContain('models-and-providers.json')
    expect(blockedHistoryBackup.message).not.toContain(leakedSecret)

    // 5. After resetting the bad commit and removing the secret, commit & push succeed cleanly
    await runGit(settingsRoot, ['reset', '--hard', 'HEAD~1'])
    await writeFile(
      brokenModelsPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          connections: [],
          legacyClaude: {
            provider: 'anthropic',
            apiBaseUrl: '',
            modelName: '',
            apiFormat: 'anthropic',
          },
          openCodePreferences: null,
        },
        null,
        2,
      ),
    )
    const fixedSnap = await gitWorkspaceService.getSnapshot(settingsRoot)
    const fixedCommit = await gitWorkspaceService.commit({
      workspacePath: settingsRoot,
      expectedRevision: fixedSnap.revision,
      message: 'chore: clean models config',
      pathsToStage: ['models-and-providers.json'],
    })
    expect(fixedCommit.success).toBe(true)

    const fixedPush = await gitWorkspaceService.push({
      workspacePath: settingsRoot,
      expectedHeadOid: fixedCommit.snapshot.headOid!,
    })
    expect(fixedPush.success).toBe(true)
  }, 20_000)
})
