import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

import { CredentialService } from '../credentials/credential-service'
import { PlaintextCredentialStore } from '../credentials/plaintext-credential-store'
import { initializeBrowserAutomationMode } from '../playwright/browser-automation-mode'
import { WorkspaceStateService } from '../workspace/workspace-state-service'
import { SettingsService } from './settings-service'
import { SettingsWorkspaceSyncService } from './settings-workspace-sync'

describe('SettingsWorkspaceSyncService (ADR 0094 Phase 1)', () => {
  let rootDir: string
  let credentialService: CredentialService
  let settingsService: SettingsService
  let workspaceStateService: WorkspaceStateService
  let syncService: SettingsWorkspaceSyncService | null = null

  beforeEach(async () => {
    rootDir = await realpath(await mkdtemp(join(tmpdir(), 'settings-fixed-sync-')))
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
  })

  afterEach(async () => {
    await syncService?.dispose()
    syncService = null
    await workspaceStateService.flush()
    await rm(rootDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })

  function createSyncService(options?: {
    onDiagnostics?: (issuesCount: number) => void
    switchBusy?: () => boolean
  }) {
    const svc = new SettingsWorkspaceSyncService({
      getSettings: () => settingsService.getAll(),
      applyExternalUpdate: async (partial) => {
        if (options?.switchBusy?.()) {
          return {
            ok: false,
            code: 'RUNTIME_SWITCH_PENDING',
            message: 'Agent 正在响应，运行时配置将在任务结束后才能切换',
          }
        }
        try {
          await settingsService.applyValidatedFileSync(partial)
          return { ok: true }
        } catch (error) {
          return {
            ok: false,
            code: 'APPLY_FAILED',
            message: error instanceof Error ? error.message : String(error),
          }
        }
      },
      onDiagnosticsChanged: (diag) => {
        options?.onDiagnostics?.(diag.issues.length)
      },
      debounceMs: 30,
    })
    settingsService.onDidChange((settings, source) => {
      if (source === 'ipc') void svc.syncFromMemory(settings)
    })
    workspaceStateService.setSettingsWorkspaceReadyListener((path) => svc.attach(path))
    syncService = svc
    return svc
  }

  it('binds ~/CCLink Studio/设置 on demand before materializing general.json, keybindings.json and AGENTS.md without secrets', async () => {
    await settingsService.set({
      themeSource: 'light',
      editorFontSize: 17,
      browserAutomationMode: 'legacy-cdp',
    })
    await settingsService.setSecret('meshyApiKey', 'msy_secret_key_should_stay_in_userdata')

    createSyncService()
    expect(workspaceStateService.getFixedSpaces().settings).toBeUndefined()

    const settingsRoot = await workspaceStateService.resolveFixedSpace('settings')
    expect(settingsRoot).toBe(join(paths.home, 'CCLink Studio', '设置'))
    expect(workspaceStateService.getFixedSpaces().settings?.workspacePath).toBe(settingsRoot)

    const generalRaw = await readFile(join(settingsRoot, 'general.json'), 'utf8')
    const keybindingsRaw = await readFile(join(settingsRoot, 'keybindings.json'), 'utf8')
    const agentsGuide = await readFile(join(settingsRoot, 'AGENTS.md'), 'utf8')

    expect(generalRaw).not.toContain('msy_secret_key')
    expect(generalRaw).not.toContain('apiKey')
    expect(generalRaw).not.toContain('meshyApiKey')
    const general = JSON.parse(generalRaw)
    expect(general.appearance.themeSource).toBe('light')
    expect(general.editor.editorFontSize).toBe(17)
    expect(general.browser.browserAutomationMode).toBe('legacy-cdp')
    expect(JSON.parse(keybindingsRaw).schemaVersion).toBe(1)
    expect(agentsGuide).toContain('general.json')
    expect(syncService!.getDiagnostics()).toMatchObject({
      workspacePath: settingsRoot,
      bound: true,
      issues: [],
    })
  })

  it('syncs UI IPC updates to declarative files and external file edits back to SettingsService and userData boot snapshot', async () => {
    const svc = createSyncService()
    const settingsRoot = await workspaceStateService.resolveFixedSpace('settings')

    // 1. UI IPC -> declarative file (and skips writing declarative files on MRU-only updates)
    await settingsService.set({
      themeSource: 'system',
      appZoomLevel: 1.5,
      keybindingOverrides: [
        { commandId: 'settings.open', bindings: [{ code: 'KeyS', modifiers: ['primary', 'alt'] }] },
      ],
    })
    await svc.syncFromMemory(settingsService.getAll())

    const generalOnDisk = JSON.parse(await readFile(join(settingsRoot, 'general.json'), 'utf8'))
    expect(generalOnDisk.appearance.themeSource).toBe('system')
    expect(generalOnDisk.appearance.appZoomLevel).toBe(1.5)

    const keybindingsOnDisk = JSON.parse(
      await readFile(join(settingsRoot, 'keybindings.json'), 'utf8'),
    )
    expect(keybindingsOnDisk.keybindingOverrides).toHaveLength(1)

    // 2. External / Agent edit on disk -> hot-reloads SettingsService & mirrors browserAutomationMode to userData/settings.json
    generalOnDisk.appearance.themeSource = 'light'
    generalOnDisk.editor.editorFontSize = 20
    generalOnDisk.browser.browserAutomationMode = 'legacy-cdp'
    // Tightening permission mode from auto -> strict via file edit is permitted
    generalOnDisk.agent.permissionMode = 'strict'
    await writeFile(join(settingsRoot, 'general.json'), JSON.stringify(generalOnDisk, null, 2))
    await svc.reconcileNow()

    expect(settingsService.getAll()).toMatchObject({
      themeSource: 'light',
      editorFontSize: 20,
      browserAutomationMode: 'legacy-cdp',
      permissionMode: 'strict',
    })
    expect(svc.getDiagnostics().issues).toEqual([])

    const bootMirror = JSON.parse(await readFile(join(paths.userData, 'settings.json'), 'utf8'))
    expect(bootMirror.browserAutomationMode).toBe('legacy-cdp')
    expect(typeof initializeBrowserAutomationMode).toBe('function')
  })

  it('preserves user/Agent malformed JSON or invalid schema edits on disk without corrupting live settings', async () => {
    const svc = createSyncService()
    const settingsRoot = await workspaceStateService.resolveFixedSpace('settings')
    await settingsService.set({ editorFontSize: 15 })
    await svc.syncFromMemory(settingsService.getAll())

    const brokenText = '{ "schemaVersion": 1, broken json '
    await writeFile(join(settingsRoot, 'general.json'), brokenText, 'utf8')
    await svc.reconcileNow()

    expect(settingsService.getAll().editorFontSize).toBe(15)
    expect(await readFile(join(settingsRoot, 'general.json'), 'utf8')).toBe(brokenText)
    expect(svc.getDiagnostics().issues[0]).toMatchObject({
      file: 'general.json',
      code: 'INVALID_JSON',
    })

    // MRU update AND declarative UI update must not clobber the user's unfixed general.json on disk
    await settingsService.set({ recentWorkspacePaths: ['/tmp/project-a'] })
    await svc.syncFromMemory(settingsService.getAll())
    expect(await readFile(join(settingsRoot, 'general.json'), 'utf8')).toBe(brokenText)

    await settingsService.set({ editorFontSize: 18 })
    await svc.syncFromMemory(settingsService.getAll())
    expect(settingsService.getAll().editorFontSize).toBe(18)
    expect(await readFile(join(settingsRoot, 'general.json'), 'utf8')).toBe(brokenText)
    expect(svc.getDiagnostics().issues[0]).toMatchObject({
      file: 'general.json',
      code: 'INVALID_JSON',
    })

    // Invalid enum value reports exact fieldPath
    const validBase = JSON.parse(
      JSON.stringify({
        ...JSON.parse(
          JSON.stringify(
            (await import('../../shared/settings-declarative-schema')).toGeneralDeclarativeSettings(
              settingsService.getAll(),
            ),
          ),
        ),
      }),
    )
    validBase.appearance.themeSource = 'neon-purple'
    await writeFile(join(settingsRoot, 'general.json'), JSON.stringify(validBase, null, 2), 'utf8')
    await svc.reconcileNow()
    expect(settingsService.getAll().themeSource).toBe('dark')
    expect(svc.getDiagnostics().issues[0]).toMatchObject({
      file: 'general.json',
      fieldPath: 'appearance.themeSource',
      code: 'SCHEMA_INVALID',
    })
  })

  it('blocks plaintext secret tokens and forbidden secret keys with redacted diagnostics', async () => {
    const svc = createSyncService()
    const settingsRoot = await workspaceStateService.resolveFixedSpace('settings')
    const base = JSON.parse(await readFile(join(settingsRoot, 'general.json'), 'utf8'))

    const fakeSecret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456'
    base.gitBackup.gitBackupUsername = fakeSecret
    base.apiKey = 'leaked-raw-key'
    await writeFile(join(settingsRoot, 'general.json'), JSON.stringify(base, null, 2), 'utf8')
    await svc.reconcileNow()

    expect(settingsService.getAll().gitBackupUsername).toBe('')
    const issues = svc.getDiagnostics().issues
    expect(issues.length).toBeGreaterThanOrEqual(1)
    expect(issues.every((i) => i.code === 'SECRET_DETECTED_IN_DECLARATIVE_FILE')).toBe(true)
    for (const issue of issues) {
      expect(issue.message).not.toContain(fakeSecret)
      expect(issue.message).not.toContain('leaked-raw-key')
    }
  })

  it('blocks silent privilege escalation on permissionMode, autoProjectAccess, personalSpaceFullAccess, disabledAgentToolModules, customDownloadDirectory and symlink escape', async () => {
    await settingsService.set({
      permissionMode: 'strict',
      autoProjectAccess: 'workspace',
      personalSpaceFullAccess: false,
      disabledAgentToolModules: ['terminal'],
    })
    const svc = createSyncService()
    const settingsRoot = await workspaceStateService.resolveFixedSpace('settings')
    const base = JSON.parse(await readFile(join(settingsRoot, 'general.json'), 'utf8'))

    base.agent.permissionMode = 'full'
    base.agent.autoProjectAccess = 'machine'
    base.agent.personalSpaceFullAccess = true
    base.agent.disabledAgentToolModules = []
    base.browser.customDownloadDirectory = '/Users/victim/Desktop'
    base.appearance.workbenchName = 'Spoofed Workbench'

    await writeFile(join(settingsRoot, 'general.json'), JSON.stringify(base, null, 2), 'utf8')
    await svc.reconcileNow()

    expect(settingsService.getAll()).toMatchObject({
      permissionMode: 'strict',
      autoProjectAccess: 'workspace',
      personalSpaceFullAccess: false,
      disabledAgentToolModules: ['terminal'],
      customDownloadDirectory: '',
      workbenchName: '',
    })
    const blockedFields = svc.getDiagnostics().issues.map((issue) => issue.fieldPath)
    expect(blockedFields).toEqual(
      expect.arrayContaining([
        'agent.permissionMode',
        'agent.autoProjectAccess',
        'agent.personalSpaceFullAccess',
        'agent.disabledAgentToolModules',
        'browser.customDownloadDirectory',
        'appearance.workbenchName',
      ]),
    )

    // Symlink escape on keybindings.json is rejected via lstat / O_NOFOLLOW
    const outsideFile = join(rootDir, 'outside-keybindings.json')
    await writeFile(outsideFile, await readFile(join(settingsRoot, 'keybindings.json'), 'utf8'))
    await rm(join(settingsRoot, 'keybindings.json'))
    await symlink(outsideFile, join(settingsRoot, 'keybindings.json'))
    await svc.reconcileNow()
    expect(
      svc
        .getDiagnostics()
        .issues.some((issue) => issue.file === 'keybindings.json' && issue.code === 'UNSAFE_FILE'),
    ).toBe(true)
  })

  it('materializes .gitignore excluding .cclink-studio/state and restores an invalid/blocked file only when restoreFileFromMemory is explicitly invoked', async () => {
    await settingsService.set({ editorFontSize: 19, themeSource: 'light' })
    const svc = createSyncService()
    const settingsRoot = await workspaceStateService.resolveFixedSpace('settings')

    const gitignoreRaw = await readFile(join(settingsRoot, '.gitignore'), 'utf8')
    expect(gitignoreRaw).toContain('/.cclink-studio/*')
    expect(gitignoreRaw).toContain('/.settings-sync-*.tmp')

    // Corrupt general.json on disk
    const corruptedText = '{ invalid json that user is editing'
    await writeFile(join(settingsRoot, 'general.json'), corruptedText, 'utf8')
    await svc.reconcileNow()
    expect(svc.getDiagnostics().issues).toContainEqual(
      expect.objectContaining({ file: 'general.json', code: 'INVALID_JSON' }),
    )

    // Normal UI update MUST NOT overwrite corrupted general.json
    await settingsService.set({ editorFontSize: 21 })
    await svc.syncFromMemory(settingsService.getAll())
    expect(await readFile(join(settingsRoot, 'general.json'), 'utf8')).toBe(corruptedText)

    // Explicit user action restoreFileFromMemory('general.json') atomically restores authoritative state & clears issues
    const restored = await svc.restoreFileFromMemory('general.json')
    expect(restored.success).toBe(true)
    expect(restored.diagnostics.issues).toEqual([])
    const restoredGeneral = JSON.parse(await readFile(join(settingsRoot, 'general.json'), 'utf8'))
    expect(restoredGeneral.editor.editorFontSize).toBe(21)
    expect(restoredGeneral.appearance.themeSource).toBe('light')
  })
})
