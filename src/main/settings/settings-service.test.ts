import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => mockState.userDataDir },
  clipboard: { writeText: vi.fn() },
  shell: { openPath: vi.fn(async () => '') },
}))

import { MANAGED_CLAUDE_RUNTIME_VERSION } from '../../shared/settings-constants'
import { SettingsService } from './settings-service'
import { ModelConnections } from '../credentials/model-connections'
import { WebSearchService } from '../web-search/web-search-service'
import { CredentialService } from '../credentials/credential-service'
import { PlaintextCredentialStore } from '../credentials/plaintext-credential-store'

let tempDir = ''

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'cclink-studio-settings-'))
  mockState.userDataDir = tempDir
})

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true })
})

it('persists the selected automation mode and resets to on-demand', async () => {
  const first = createSettingsService()
  await first.loadState()
  expect(first.getAll().browserAutomationMode).toBe('on-demand')
  await first.set({ browserAutomationMode: 'legacy-cdp' })
  const restarted = createSettingsService()
  await restarted.loadState()
  expect(restarted.getAll().browserAutomationMode).toBe('legacy-cdp')
  await restarted.resetKey('browserAutomationMode')
  const saved = JSON.parse(await readFile(join(tempDir, 'settings.json'), 'utf8'))
  expect(saved.browserAutomationMode).toBe('on-demand')
})

describe('macOS shortcut settings', () => {
  it('uses the terminal only for a new profile and keeps blank bindings across an upgrade and restart', async () => {
    const fresh = createSettingsService()
    await fresh.loadState()
    expect(fresh.getAll()).toMatchObject({
      macShortcutLayout: 'standard',
      macNewTabTarget: 'terminal',
    })
    const overrides = [{ commandId: 'workbench.newTab', bindings: [] }]
    await writeFile(
      join(tempDir, 'settings.json'),
      JSON.stringify({ keybindingOverrides: overrides }),
    )
    const old = createSettingsService()
    await old.loadState()
    expect(old.getAll()).toMatchObject({
      macShortcutLayout: 'pending',
      macNewTabTarget: 'markdown',
      keybindingOverrides: overrides,
    })
    const backup = { layout: 'pending' as const, target: 'markdown' as const, overrides }
    await old.set({
      macShortcutLayout: 'standard',
      macNewTabTarget: 'terminal',
      macShortcutBackup: backup,
    })
    const restarted = createSettingsService()
    await restarted.loadState()
    expect(restarted.getAll()).toMatchObject({
      macShortcutLayout: 'standard',
      macNewTabTarget: 'terminal',
      macShortcutBackup: backup,
      keybindingOverrides: overrides,
    })
  })
  it.each(['{broken', '[]', 'null'])(
    'keeps a damaged profile in compatibility mode (%s)',
    async (raw) => {
      await writeFile(join(tempDir, 'settings.json'), raw)
      const service = createSettingsService()
      await service.loadState()
      expect(service.getAll()).toMatchObject({
        macShortcutLayout: 'pending',
        macNewTabTarget: 'markdown',
      })
      expect(await readFile(join(tempDir, 'settings.json'), 'utf8')).toBe(raw)
    },
  )
})

describe('SettingsService workspace startup', () => {
  it('preserves an existing workspace on upgrade and persists the compatibility decision', async () => {
    await writeFile(
      join(tempDir, 'settings.json'),
      JSON.stringify({ lastWorkspacePath: '/existing/workspace' }),
    )
    const service = createSettingsService()
    await service.loadState()
    expect(service.getAll()).toMatchObject({
      lastWorkspacePath: '/existing/workspace',
      startupWorkspaceTarget: 'resume',
      defaultWorkspacePath: '',
    })
    expect(
      JSON.parse(await readFile(join(tempDir, 'settings.json'), 'utf8')).startupWorkspaceTarget,
    ).toBe('resume')
  })
  it('does not treat unreadable settings as permission to create a new default', async () => {
    await writeFile(join(tempDir, 'settings.json'), '{broken')
    const service = createSettingsService()
    await service.loadState()
    expect(service.getAll().startupWorkspaceTarget).toBe('unfiled')
    expect(await readFile(join(tempDir, 'settings.json'), 'utf8')).toBe('{broken')
  })
})

describe('SettingsService secrets', () => {
  it('does not delete the live key if persisting cleared settings fails', async () => {
    const service = createSettingsService()
    await service.loadState()
    await service.setSecret('apiKey', 'still-active')
    await rm(join(tempDir, 'settings.json'))
    await mkdir(join(tempDir, 'settings.json'))
    await expect(service.clearSecret('apiKey')).rejects.toThrow()
    expect(service.getRuntimeSettings().apiKey).toBe('still-active')
  })
  it('saves a Claude connection without putting its key in settings or public snapshots', async () => {
    const service = createSettingsService()
    await service.loadState()
    const result = await service.saveClaudeConnection({
      provider: 'custom',
      apiBaseUrl: 'https://models.example/anthropic',
      modelName: 'test-model',
      apiKey: 'test-connection-key',
    })
    expect(result).toMatchObject({ provider: 'custom', modelName: 'test-model', apiKey: '' })
    expect(await readFile(join(tempDir, 'settings.json'), 'utf8')).not.toContain(
      'test-connection-key',
    )
    expect(service.getRuntimeSettings().apiKey).toBe('test-connection-key')
    await expect(
      service.saveClaudeConnection({
        provider: 'custom',
        apiBaseUrl: 'https://another.example',
        modelName: 'test-model',
      }),
    ).rejects.toThrow('重新填写')
    expect(service.getAll().apiBaseUrl).toBe('https://models.example/anthropic')
  })

  it('keeps a saved Claude key on the original endpoint across generic edits and field resets', async () => {
    const service = createSettingsService()
    await service.loadState()
    await service.saveClaudeConnection({
      provider: 'custom',
      apiBaseUrl: 'https://initial.example/anthropic',
      modelName: 'custom-model',
      apiKey: 'fixture-key',
    })
    await expect(service.set({ apiBaseUrl: 'https://another.example/anthropic' })).rejects.toThrow(
      '重新填写',
    )
    await expect(service.set({ provider: 'deepseek' })).rejects.toThrow('重新填写')
    await expect(service.resetKey('apiBaseUrl')).rejects.toThrow('重新填写')
    await expect(service.resetKey('provider')).rejects.toThrow('重新填写')
    await service.set({ modelName: 'another-model' })
    expect(service.getRuntimeSettings()).toMatchObject({
      apiKey: 'fixture-key',
      apiBaseUrl: 'https://initial.example/anthropic',
      modelName: 'another-model',
    })
  })

  it('restores the old key when the connection settings file cannot be replaced', async () => {
    const service = createSettingsService()
    await service.loadState()
    await service.saveClaudeConnection({
      provider: 'custom',
      apiBaseUrl: 'https://old.example',
      modelName: 'old-model',
      apiKey: 'old-key',
    })
    await rm(join(tempDir, 'settings.json'))
    await mkdir(join(tempDir, 'settings.json'))
    await expect(
      service.saveClaudeConnection({
        provider: 'custom',
        apiBaseUrl: 'https://new.example',
        modelName: 'new-model',
        apiKey: 'new-key',
      }),
    ).rejects.toThrow('原配置已保留')
    expect(service.getRuntimeSettings()).toMatchObject({
      apiBaseUrl: 'https://old.example',
      modelName: 'old-model',
      apiKey: 'old-key',
    })
    const credentials = JSON.parse(
      await readFile(join(tempDir, 'credentials/credentials.json'), 'utf8'),
    )
    expect(credentials.records['agent:default'].fields.apiKey).toBe('old-key')
  })

  it('leaves settings unchanged when the credential file has an external conflict', async () => {
    const service = createSettingsService()
    await service.loadState()
    await service.saveClaudeConnection({
      provider: 'custom',
      apiBaseUrl: 'https://old.example',
      modelName: 'old-model',
      apiKey: 'old-key',
    })
    const before = await readFile(join(tempDir, 'settings.json'), 'utf8')
    await writeFile(
      join(tempDir, 'credentials/credentials.json'),
      '{"schemaVersion":1,"records":{}}',
    )
    await expect(
      service.saveClaudeConnection({
        provider: 'custom',
        apiBaseUrl: 'https://new.example',
        modelName: 'new-model',
        apiKey: 'new-key',
      }),
    ).rejects.toThrow()
    expect(await readFile(join(tempDir, 'settings.json'), 'utf8')).toBe(before)
  })
  it('migrates legacy plaintext secrets without exposing them to the renderer', async () => {
    await writeFile(
      join(tempDir, 'settings.json'),
      JSON.stringify({
        provider: 'openai',
        apiKey: 'legacy-agent-secret',
        meshyApiKey: 'legacy-meshy-secret',
      }),
      'utf-8',
    )

    const service = createSettingsService()
    await service.loadState()

    expect(service.getAll()).toMatchObject({
      provider: 'anthropic',
      apiFormat: 'anthropic',
      backendType: 'claude-code',
      apiKey: '',
      meshyApiKey: '',
    })
    expect(service.getRuntimeSettings()).toMatchObject({
      apiKey: 'legacy-agent-secret',
      meshyApiKey: 'legacy-meshy-secret',
    })
    expect(service.getSecretStatus()).toMatchObject({
      apiKeyConfigured: true,
      meshyApiKeyConfigured: true,
      migrationBlocked: false,
    })

    const settingsFile = await readFile(join(tempDir, 'settings.json'), 'utf-8')
    expect(settingsFile).not.toContain('apiKey')
    expect(settingsFile).not.toContain('meshyApiKey')
    expect(settingsFile).not.toContain('legacy-agent-secret')
    expect(settingsFile).not.toContain('"provider": "openai"')
    const credentialFile = JSON.parse(
      await readFile(join(tempDir, 'credentials/credentials.json'), 'utf-8'),
    )
    expect(credentialFile.records['agent:default'].fields.apiKey).toBe('legacy-agent-secret')
    expect(credentialFile.records['extension:meshy:default'].fields.apiKey).toBe(
      'legacy-meshy-secret',
    )
  })

  it('migrates and rejects unsupported OpenAI Compatible runtime settings', async () => {
    await writeFile(
      join(tempDir, 'settings.json'),
      JSON.stringify({
        provider: 'openai',
        apiFormat: 'openai',
        backendType: 'http-api',
        apiBaseUrl: 'https://api.openai.com/v1',
        modelName: 'gpt-canary',
      }),
      'utf8',
    )
    const service = createSettingsService()

    await service.loadState()

    expect(service.getAll()).toMatchObject({
      provider: 'anthropic',
      apiFormat: 'anthropic',
      backendType: 'claude-code',
      apiBaseUrl: 'https://api.anthropic.com',
      modelName: 'claude-sonnet-4-6',
    })
    await expect(service.set({ apiFormat: 'openai' })).rejects.toThrow('尚未实现')
    await expect(service.set({ backendType: 'http-api' })).rejects.toThrow('尚未实现')
    await expect(service.set({ provider: 'openai' })).rejects.toThrow('尚未实现')
  })

  it('updates local credentials only through the dedicated API', async () => {
    const service = createSettingsService()
    await service.loadState()

    await expect(service.set({ apiKey: 'not-allowed' })).rejects.toThrow(
      '敏感设置必须通过专用凭证接口更新',
    )
    await service.setSecret('apiKey', 'new-agent-secret')

    expect(service.getAll().apiKey).toBe('')
    expect(service.getRuntimeSettings().apiKey).toBe('new-agent-secret')
    expect(service.getSecretStatus().apiKeyConfigured).toBe(true)
    expect(await readFile(join(tempDir, 'settings.json'), 'utf-8')).not.toContain('apiKey')

    await service.clearSecret('apiKey')
    expect(service.getRuntimeSettings().apiKey).toBe('')
    expect(service.getSecretStatus().apiKeyConfigured).toBe(false)
  })

  it('keeps the Codex ACP key separate from the Claude key', async () => {
    const service = createSettingsService()
    await service.loadState()

    await service.setSecret('apiKey', 'claude-secret')
    await service.setSecret('codexApiKey', 'codex-secret')

    expect(service.getAll()).toMatchObject({ apiKey: '', codexApiKey: '' })
    expect(service.getRuntimeSettings()).toMatchObject({
      apiKey: 'claude-secret',
      codexApiKey: 'codex-secret',
    })
    expect(service.getSecretStatus()).toMatchObject({
      apiKeyConfigured: true,
      codexApiKeyConfigured: true,
    })
    const settingsFile = await readFile(join(tempDir, 'settings.json'), 'utf-8')
    expect(settingsFile).not.toContain('claude-secret')
    expect(settingsFile).not.toContain('codex-secret')

    await service.clearSecret('codexApiKey')
    expect(service.getRuntimeSettings()).toMatchObject({
      apiKey: 'claude-secret',
      codexApiKey: '',
    })
  })

  it('preserves legacy plaintext when the credential file is damaged', async () => {
    const legacySettings = JSON.stringify(
      { provider: 'anthropic', apiKey: 'must-not-be-lost' },
      null,
      2,
    )
    await writeFile(join(tempDir, 'settings.json'), legacySettings, 'utf-8')
    await mkdir(join(tempDir, 'credentials'), { recursive: true })
    await writeFile(join(tempDir, 'credentials/credentials.json'), '{broken', 'utf-8')

    const service = createSettingsService()
    await service.loadState()

    expect(service.getAll().apiKey).toBe('')
    expect(service.getRuntimeSettings().apiKey).toBe('')
    expect(service.getSecretStatus()).toMatchObject({
      apiKeyConfigured: false,
      storageAvailable: false,
      migrationBlocked: true,
    })
    await expect(service.set({ modelName: 'blocked-write' })).rejects.toThrow(
      '旧版明文凭证尚未迁移',
    )
    expect(service.getAll().modelName).not.toBe('blocked-write')
    expect(await readFile(join(tempDir, 'settings.json'), 'utf-8')).toBe(legacySettings)
  })
})

describe('SettingsService Claude runtime migration', () => {
  it('moves the retired bundled selection to the same managed runtime version', async () => {
    await writeFile(
      join(tempDir, 'settings.json'),
      JSON.stringify({
        claudeRuntimeSource: 'bundled',
        claudeCodePath: '/should/not/survive',
        componentSetupPageSeenVersion: 1,
      }),
      'utf8',
    )

    const service = createSettingsService()
    await service.loadState()

    expect(service.getAll()).toMatchObject({
      claudeRuntimeSource: 'managed',
      claudeManagedVersion: '2.1.211',
      claudeCodePath: '',
      componentSetupPageSeenVersion: 1,
    })
    expect(JSON.parse(await readFile(join(tempDir, 'settings.json'), 'utf8'))).toMatchObject({
      claudeRuntimeSource: 'managed',
      claudeManagedVersion: '2.1.211',
      claudeCodePath: '',
    })
  })

  it('defaults a fresh install to the Studio managed runtime', async () => {
    const service = createSettingsService()
    await service.loadState()

    expect(service.getAll()).toMatchObject({
      claudeRuntimeSource: 'managed',
      claudeManagedVersion: MANAGED_CLAUDE_RUNTIME_VERSION,
      claudeCodePath: '',
    })
  })

  it('keeps a legacy install without a runtime source on the system runtime', async () => {
    await writeFile(join(tempDir, 'settings.json'), JSON.stringify({ modelName: 'x' }), 'utf8')

    const service = createSettingsService()
    await service.loadState()

    expect(service.getAll()).toMatchObject({
      claudeRuntimeSource: 'system',
      claudeManagedVersion: '',
      claudeCodePath: '',
    })
  })

  it('does not rewrite saved system or custom selections to the new default', async () => {
    await writeFile(
      join(tempDir, 'settings.json'),
      JSON.stringify({ claudeRuntimeSource: 'custom', claudeCodePath: '/opt/homebrew/bin/claude' }),
      'utf8',
    )

    const service = createSettingsService()
    await service.loadState()

    expect(service.getAll()).toMatchObject({
      claudeRuntimeSource: 'custom',
      claudeCodePath: '/opt/homebrew/bin/claude',
    })
  })

  it('migrates a legacy configured path to the custom runtime source', async () => {
    await writeFile(
      join(tempDir, 'settings.json'),
      JSON.stringify({ claudeCodePath: '/usr/local/bin/claude' }),
      'utf8',
    )

    const service = createSettingsService()
    await service.loadState()

    expect(service.getAll()).toMatchObject({
      claudeRuntimeSource: 'custom',
      claudeCodePath: '/usr/local/bin/claude',
    })
    expect(JSON.parse(await readFile(join(tempDir, 'settings.json'), 'utf8'))).toMatchObject({
      claudeRuntimeSource: 'custom',
      claudeCodePath: '/usr/local/bin/claude',
    })
  })

  it('normalizes path-only updates and source changes as one setting transaction', async () => {
    const service = createSettingsService()
    await service.loadState()

    await service.set({ claudeCodePath: '/opt/homebrew/bin/claude' })
    expect(service.getAll()).toMatchObject({
      claudeRuntimeSource: 'custom',
      claudeCodePath: '/opt/homebrew/bin/claude',
    })

    await service.set({ claudeRuntimeSource: 'system' })
    expect(service.getAll()).toMatchObject({
      claudeRuntimeSource: 'system',
      claudeCodePath: '',
    })
  })

  it('persists a managed version and clears mutually exclusive runtime fields', async () => {
    const service = createSettingsService()
    await service.loadState()
    await service.set({ claudeCodePath: '/opt/homebrew/bin/claude' })

    await service.set({
      claudeRuntimeSource: 'managed',
      claudeManagedVersion: '2.1.211',
    })

    expect(service.getAll()).toMatchObject({
      claudeRuntimeSource: 'managed',
      claudeManagedVersion: '2.1.211',
      claudeCodePath: '',
    })
    const replacementAppService = createSettingsService()
    await replacementAppService.loadState()
    expect(replacementAppService.getAll()).toMatchObject({
      claudeRuntimeSource: 'managed',
      claudeManagedVersion: '2.1.211',
      claudeCodePath: '',
    })
  })
})

describe('SettingsService component setup onboarding', () => {
  it('keeps a fresh install eligible for the first-run component page', async () => {
    const service = createSettingsService()
    await service.loadState()

    expect(service.getAll().componentSetupPageSeenVersion).toBe(0)
  })

  it('does not treat an existing installation as a fresh install after upgrade', async () => {
    await writeFile(
      join(tempDir, 'settings.json'),
      JSON.stringify({ updateTrack: 'stable' }),
      'utf8',
    )

    const service = createSettingsService()
    await service.loadState()

    expect(service.getAll().componentSetupPageSeenVersion).toBe(1)
    expect(
      JSON.parse(await readFile(join(tempDir, 'settings.json'), 'utf8'))
        .componentSetupPageSeenVersion,
    ).toBe(1)
  })

  it('preserves the onboarding marker when user settings are reset', async () => {
    const service = createSettingsService()
    await service.loadState()
    await service.set({ componentSetupPageSeenVersion: 1 })

    await service.reset()

    expect(service.getAll().componentSetupPageSeenVersion).toBe(1)
  })
})

describe('SettingsService two-row tab bar migration', () => {
  it('migrates legacy browserAddressBarAutoHide=true to false once and queues the upgrade notice', async () => {
    await writeFile(
      join(tempDir, 'settings.json'),
      JSON.stringify({ browserAddressBarAutoHide: true }),
      'utf8',
    )

    const service = createSettingsService()
    await service.loadState()

    expect(service.getAll()).toMatchObject({
      browserAddressBarAutoHide: false,
      tabTwoRowsMigrated: true,
      tabTwoRowsNoticePending: true,
    })
    expect(JSON.parse(await readFile(join(tempDir, 'settings.json'), 'utf8'))).toMatchObject({
      browserAddressBarAutoHide: false,
      tabTwoRowsMigrated: true,
      tabTwoRowsNoticePending: true,
    })
  })

  it('migrates legacy browserAddressBarAutoHide=false without queueing a notice', async () => {
    await writeFile(
      join(tempDir, 'settings.json'),
      JSON.stringify({ browserAddressBarAutoHide: false }),
      'utf8',
    )

    const service = createSettingsService()
    await service.loadState()

    expect(service.getAll()).toMatchObject({
      browserAddressBarAutoHide: false,
      tabTwoRowsMigrated: true,
      tabTwoRowsNoticePending: false,
    })
    expect(JSON.parse(await readFile(join(tempDir, 'settings.json'), 'utf8'))).toMatchObject({
      browserAddressBarAutoHide: false,
      tabTwoRowsMigrated: true,
      tabTwoRowsNoticePending: false,
    })
  })

  it('respects user re-enabling browserAddressBarAutoHide=true across restarts after migration', async () => {
    await writeFile(
      join(tempDir, 'settings.json'),
      JSON.stringify({ browserAddressBarAutoHide: true }),
      'utf8',
    )

    const firstLaunch = createSettingsService()
    await firstLaunch.loadState()
    await firstLaunch.set({ tabTwoRowsNoticePending: false, browserAddressBarAutoHide: true })

    const secondLaunch = createSettingsService()
    await secondLaunch.loadState()

    expect(secondLaunch.getAll()).toMatchObject({
      browserAddressBarAutoHide: true,
      tabTwoRowsMigrated: true,
      tabTwoRowsNoticePending: false,
    })
  })

  it('defaults a fresh install without settings.json to two rows with no notice', async () => {
    const service = createSettingsService()
    await service.loadState()

    expect(service.getAll()).toMatchObject({
      browserAddressBarAutoHide: false,
      tabTwoRowsMigrated: true,
      tabTwoRowsNoticePending: false,
    })
  })
})

describe('SettingsService keybinding persistence', () => {
  it('serializes concurrent setting updates without losing either change', async () => {
    const service = createSettingsService()
    await service.loadState()

    await Promise.all([
      service.set({ editorFontSize: 19 }),
      service.set({
        keybindingOverrides: [
          {
            commandId: 'workbench.find',
            bindings: [{ code: 'KeyK', modifiers: ['primary'] }],
          },
        ],
      }),
    ])

    const persisted = JSON.parse(await readFile(join(tempDir, 'settings.json'), 'utf8'))
    expect(persisted).toMatchObject({
      editorFontSize: 19,
      keybindingOverrides: [
        {
          commandId: 'workbench.find',
          bindings: [{ code: 'KeyK', modifiers: ['primary'] }],
        },
      ],
    })
    expect((await readdir(tempDir)).some((file) => file.includes('.tmp-'))).toBe(false)
  })

  it('clears only keybinding overrides when the shortcuts page restores defaults', async () => {
    const service = createSettingsService()
    await service.loadState()
    await service.set({
      editorFontSize: 21,
      keybindingOverrides: [
        {
          commandId: 'workbench.find',
          bindings: [{ code: 'KeyK', modifiers: ['primary'] }],
        },
      ],
    })

    await service.set({ keybindingOverrides: [] })

    expect(service.getAll()).toMatchObject({ editorFontSize: 21, keybindingOverrides: [] })
  })

  it('returns a defensive copy of nested keybinding state', async () => {
    const service = createSettingsService()
    await service.loadState()
    await service.set({
      keybindingOverrides: [
        {
          commandId: 'workbench.find',
          bindings: [{ code: 'KeyK', modifiers: ['primary'] }],
        },
      ],
    })
    const snapshot = service.getAll()
    snapshot.keybindingOverrides[0].bindings[0].code = 'KeyX'

    expect(service.getAll().keybindingOverrides[0].bindings[0].code).toBe('KeyK')
  })
})

function createSettingsService(): SettingsService {
  return new SettingsService(
    new CredentialService(
      new PlaintextCredentialStore(join(tempDir, 'credentials/credentials.json')),
      { userDataPath: tempDir },
    ),
  )
}

it('remembers chosen folders across launches, rejects public path updates, and resets only the mode', async () => {
  const service = createSettingsService()
  await service.loadState()
  await expect(service.set({ downloadLocationMode: 'custom' })).rejects.toThrow('选择器')
  await expect(service.set({ customDownloadDirectory: '/fake' })).rejects.toThrow('选择器')
  await service.saveChosenDownloadDirectory('/chosen', 'custom')
  await service.saveChosenDownloadDirectory('/ask', 'last')
  const restored = createSettingsService()
  await restored.loadState()
  expect(restored.getAll()).toMatchObject({
    customDownloadDirectory: '/chosen',
    downloadLocationMode: 'custom',
    lastDownloadDirectory: '/ask',
  })
  await restored.resetKey('downloadLocationMode')
  expect(restored.getAll()).toMatchObject({
    customDownloadDirectory: '/chosen',
    downloadLocationMode: 'system',
  })
})

it('turns the network proxy off by default and migrates the legacy follow-system value', async () => {
  const fresh = createSettingsService()
  await fresh.loadState()
  expect(fresh.getAll().networkProxyMode).toBe('off')

  await writeFile(join(tempDir, 'settings.json'), JSON.stringify({ networkProxyMode: 'system' }))
  const legacy = createSettingsService()
  await legacy.loadState()
  expect(legacy.getAll().networkProxyMode).toBe('off')

  await writeFile(join(tempDir, 'settings.json'), JSON.stringify({ networkProxyMode: 'manual' }))
  const chosen = createSettingsService()
  await chosen.loadState()
  expect(chosen.getAll().networkProxyMode).toBe('manual')
})

it('never assigns a newly saved Claude key to a missing legacy search account, including after restart', async () => {
  const file = join(tempDir, 'web-search.json')
  const start = async () => {
    const credentials = new CredentialService(
      new PlaintextCredentialStore(join(tempDir, 'credentials.json')),
      { userDataPath: tempDir },
    )
    const settings = new SettingsService(credentials)
    await settings.loadState()
    const registry = new ModelConnections(
      credentials,
      () => settings.legacyConnection(),
      () => undefined,
    )
    credentials.connections = registry
    const web = new WebSearchService({
      statePath: file,
      resolveAgentKey: () => null,
      resolveOwnKey: () => null,
    })
    await web.load()
    registry.attachSearch(web)
    return { registry, web, settings }
  }
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      usage: [],
      settings: {
        keySource: 'agent',
        enabled: true,
        monthlyLimit: 17,
        resultCount: 5,
        backends: { codex: true, claudeCode: false, owner: false },
      },
    }),
  )
  const app = await start()
  expect(app.web.getStatus().state).toBe('missing-key')
  await app.settings.saveClaudeConnection({
    apiKey: 'fixture',
    provider: 'deepseek',
    apiBaseUrl: 'https://api.deepseek.com/anthropic',
    modelName: 'deepseek-flash',
  })
  for (const { web, registry } of [app, await start()]) {
    expect(registry.preferred('claude')?.provider).toBe('deepseek')
    expect(registry.preferred('search')).toBeUndefined()
    expect(web.getStatus().state).toBe('missing-key')
  }
})

it.each(['categorized', 'auto-except-destructive'])(
  'migrates %s without widening access, including on restart',
  async (permissionMode) => {
    const file = join(tempDir, 'settings.json')
    await writeFile(file, JSON.stringify({ permissionMode, autoProjectAccess: 'machine' }))
    const service = createSettingsService()
    await service.loadState()
    expect(service.getAll()).toMatchObject({
      permissionMode: 'strict',
      autoProjectAccess: 'migrated',
    })
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
      permissionMode: 'strict',
      autoProjectAccess: 'migrated',
    })
    await service.set({ autoProjectAccess: 'workspace' })
    const next = createSettingsService()
    await next.loadState()
    expect(next.getAll()).toMatchObject({
      permissionMode: 'strict',
      autoProjectAccess: 'workspace',
    })
  },
)
it('never expands an existing auto setting before opt-in', async () => {
  await writeFile(join(tempDir, 'settings.json'), JSON.stringify({ permissionMode: 'auto' }))
  const service = createSettingsService()
  await service.loadState()
  expect(service.getAll().autoProjectAccess).toBe('pending')
  await service.set({ autoProjectAccess: 'machine' })
  const next = createSettingsService()
  await next.loadState()
  expect(next.getAll().autoProjectAccess).toBe('machine')
})

it('persists browser night mode across restarts, emits file updates and resets independently', async () => {
  await writeFile(join(tempDir, 'settings.json'), JSON.stringify({ browserNightMode: 'yes' }))
  const service = createSettingsService()
  await service.loadState()
  expect(service.getAll().browserNightMode).toBe(false)
  const changed = vi.fn()
  service.onDidChange(changed)
  await service.set({ browserNightMode: true })
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ browserNightMode: true }), 'ipc')
  const next = createSettingsService()
  await next.loadState()
  expect(next.getAll().browserNightMode).toBe(true)
  next.onDidChange(changed)
  await next.applyValidatedFileSync({ browserNightMode: false })
  expect(changed).toHaveBeenCalledWith(
    expect.objectContaining({ browserNightMode: false }),
    'file-sync',
  )
  await next.set({ browserNightMode: true })
  expect((await next.resetKey('browserNightMode')).browserNightMode).toBe(false)
})

it('normalizes and persists device and host runtime preferences independently', async () => {
  const { parseSettingsUpdate } = await import('../../shared/ipc/settings-schema')
  const first = createSettingsService()
  await first.loadState()
  expect(first.getAll().runtimeOrders).toEqual({})
  expect(() => parseSettingsUpdate({ runtimeOrders: { local: ['unknown'] } })).toThrow()
  expect(() => parseSettingsUpdate({ runtimeOrders: { hosts: { a: ['opencode'] } } })).toThrow()
  const legacy = ['agy', 'claude-code', 'codex', 'claude-local']
  expect(parseSettingsUpdate({ runtimeOrders: { local: legacy } }).runtimeOrders?.local).toEqual([
    ...legacy,
    'opencode',
  ])
  expect(() => parseSettingsUpdate({ runtimeOrders: { hosts: { a: ['agy'] } } })).toThrow()
  await first.set(
    parseSettingsUpdate({
      runtimeOrders: {
        local: ['opencode', 'agy', 'agy'],
        hosts: { a: ['claude-code'], b: ['antigravity'] },
      },
    }),
  )
  const restarted = createSettingsService()
  await restarted.loadState()
  expect(restarted.getAll().runtimeOrders).toEqual({
    local: ['opencode', 'agy', 'codex', 'claude-local', 'claude-code'],
    hosts: {
      a: ['claude-code', 'codex', 'antigravity'],
      b: ['antigravity', 'codex', 'claude-code'],
    },
  })
  await restarted.resetKey('runtimeOrders')
  expect(restarted.getAll().runtimeOrders).toEqual({})
})

it('commits mode and last-on together, restores them and keeps the previous snapshot on failure', async () => {
  const first = createSettingsService()
  await first.loadState()
  expect(first.getAll()).toMatchObject({
    voiceBarMode: 'off',
    voiceBarLastOnMode: 'announce',
    voiceBarSize: 'compact',
  })
  const changes = vi.fn()
  first.onDidChange(changes)
  await first.set({ voiceBarMode: 'quiet', voiceBarSize: 'relaxed' })
  expect(changes).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ voiceBarMode: 'quiet', voiceBarLastOnMode: 'quiet' }),
    'ipc',
  )
  await first.set({ voiceBarMode: 'off' })
  const next = createSettingsService()
  await next.loadState()
  expect(next.getAll()).toMatchObject({
    voiceBarMode: 'off',
    voiceBarLastOnMode: 'quiet',
    voiceBarSize: 'relaxed',
  })
  await next.applyValidatedFileSync({ voiceBarMode: 'announce' })
  await rm(join(tempDir, 'settings.json'))
  await mkdir(join(tempDir, 'settings.json'))
  await expect(next.set({ voiceBarMode: 'quiet' })).rejects.toThrow()
  expect(next.getAll()).toMatchObject({ voiceBarMode: 'announce', voiceBarLastOnMode: 'announce' })
})
