import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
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

import { AgentRoleRegistry, AgentRoleStore } from '../agent/agent-role-registry'
import { CloudService } from '../cloud-services/service'
import { CodexHostConnectionStore } from '../codexhost/codexhost-connection-store'
import { CredentialService } from '../credentials/credential-service'
import { ModelConnections } from '../credentials/model-connections'
import { PlaintextCredentialStore } from '../credentials/plaintext-credential-store'
import { DataSourceConfigStore } from '../data-source/config-store'
import { DataSourceService } from '../data-source/data-source-service'
import { HostService } from '../hosts/host-service'
import { McpClientManager } from '../mcp/client-manager'
import { OwnerPreferences } from '../owner/owner-preferences'
import { OpenCodeManager } from '../runtime-components/opencode-manager'
import { WebSearchService } from '../web-search/web-search-service'
import { WorkspaceStateService } from '../workspace/workspace-state-service'
import {
  attachBotDefaultsSyncAdapter,
  attachDataAndCloudSyncAdapter,
  attachMcpServersSyncAdapter,
  attachModelsAndProvidersSyncAdapter,
  attachRemoteAndHostsSyncAdapter,
  attachRolesSyncAdapter,
  attachWebSearchSyncAdapter,
} from './settings-domain-sync-adapters'
import { SettingsService } from './settings-service'
import { SettingsWorkspaceSyncService } from './settings-workspace-sync'

describe('SettingsWorkspaceSyncService Phase 2 Domain Declarative Configs & Secret Decoupling (ADR 0094)', () => {
  let rootDir: string
  let credentialService: CredentialService
  let settingsService: SettingsService
  let workspaceStateService: WorkspaceStateService
  let webSearchService: WebSearchService
  let mcpClientMgr: McpClientManager
  let ownerPreferences: OwnerPreferences
  let agentRoleRegistry: AgentRoleRegistry
  let modelConnections: ModelConnections
  let openCodeManager: OpenCodeManager
  let hostService: HostService
  let codexHostConnections: CodexHostConnectionStore
  let dataSourceService: DataSourceService
  let cloudService: CloudService
  let syncService: SettingsWorkspaceSyncService | null = null
  let cleanups: Array<() => void> = []
  let pickedOwnerDir: string | undefined

  beforeEach(async () => {
    rootDir = await realpath(await mkdtemp(join(tmpdir(), 'settings-phase2-sync-')))
    paths.userData = join(rootDir, 'userData')
    paths.home = join(rootDir, 'home')
    await mkdir(paths.userData, { recursive: true })
    await mkdir(join(paths.userData, 'web-search'), { recursive: true })
    await mkdir(paths.home, { recursive: true })
    cleanups = []
    pickedOwnerDir = undefined

    credentialService = new CredentialService(
      new PlaintextCredentialStore(join(paths.userData, 'credentials.json')),
      { userDataPath: paths.userData },
    )
    await credentialService.load()

    settingsService = new SettingsService(credentialService)
    await settingsService.loadState()

    openCodeManager = new OpenCodeManager(
      join(paths.userData, 'runtime-components', 'opencode'),
      credentialService,
    )
    await openCodeManager.loadPreferences()

    modelConnections = new ModelConnections(
      credentialService,
      () => settingsService.legacyConnection(),
      () => openCodeManager.legacyPreferences,
    )
    credentialService.connections = modelConnections

    webSearchService = new WebSearchService({
      statePath: join(paths.userData, 'web-search', 'state.json'),
      resolveAgentKey: () => null,
      resolveOwnKey: () =>
        credentialService.resolveCredential('extension:deepseek-search:default')?.apiKey ?? null,
      credentials: credentialService,
    })
    await webSearchService.load()
    modelConnections.attachSearch(webSearchService)

    mcpClientMgr = new McpClientManager(
      credentialService,
      join(paths.userData, 'mcp-servers.json'),
      { activeProject: () => join(rootDir, 'project-alpha') },
    )
    await mcpClientMgr.loadFromConfig()

    ownerPreferences = new OwnerPreferences(
      join(paths.userData, 'owner-directories'),
      async () => pickedOwnerDir,
      async () => 0,
    )

    agentRoleRegistry = new AgentRoleRegistry(
      new AgentRoleStore(join(paths.userData, 'agent-roles', 'roles.json')),
    )
    await agentRoleRegistry.load()

    codexHostConnections = new CodexHostConnectionStore(paths.userData)
    hostService = new HostService({
      directory: join(paths.userData, 'hosts'),
      credentials: () => credentialService,
      codexHostMachines: () => codexHostConnections.list(),
    })
    await hostService.load()

    dataSourceService = new DataSourceService(credentialService, {
      configStore: new DataSourceConfigStore('data-source/connections.json'),
    })
    await dataSourceService.load()

    cloudService = new CloudService(join(paths.userData, 'cloud-services.json'), credentialService)

    workspaceStateService = new WorkspaceStateService()
    await workspaceStateService.loadState()
  })

  afterEach(async () => {
    for (const cleanup of cleanups) cleanup()
    cleanups = []
    await syncService?.dispose()
    syncService = null
    codexHostConnections.dispose()
    openCodeManager.dispose()
    await agentRoleRegistry.flush()
    await webSearchService.flush()
    await workspaceStateService.flush()
    await rm(rootDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })

  function mountFullPhase2Sync() {
    const svc = new SettingsWorkspaceSyncService({
      getSettings: () => settingsService.getAll(),
      applyExternalUpdate: async (partial) => {
        await settingsService.applyValidatedFileSync(partial)
        return { ok: true }
      },
      debounceMs: 25,
    })
    cleanups.push(
      settingsService.onDidChange((settings, source) => {
        if (source === 'ipc') void svc.syncFromMemory(settings)
      }),
      attachModelsAndProvidersSyncAdapter(svc, {
        settingsService,
        modelConnections,
        openCode: openCodeManager,
        applyLegacyClaudeUpdate: async (partial) => {
          await settingsService.applyValidatedFileSync(partial)
          return { ok: true }
        },
      }),
      attachWebSearchSyncAdapter(svc, webSearchService),
      attachMcpServersSyncAdapter(svc, mcpClientMgr),
      attachBotDefaultsSyncAdapter(svc, ownerPreferences),
      attachRolesSyncAdapter(svc, agentRoleRegistry),
      attachRemoteAndHostsSyncAdapter(svc, {
        hostService,
        codexHostConnections,
      }),
      attachDataAndCloudSyncAdapter(svc, {
        dataSourceService,
        cloudService,
      }),
    )
    workspaceStateService.setSettingsWorkspaceReadyListener((path) => svc.attach(path))
    syncService = svc
    return svc
  }

  it('materializes all 9 declarative files & AGENTS.md with zero plaintext secrets or usage ledgers on disk', async () => {
    // Seed domain data WITH real secrets and usage ledgers in userData
    const connId = `agent:connection:${randomUUID()}`
    await credentialService.setCredential({
      id: connId,
      kind: 'api-key',
      fields: {
        apiKey: 'sk-ant-real-model-secret-9988776655443322',
        connection: JSON.stringify({
          id: connId,
          rev: 'rev-1',
          provider: 'anthropic',
          label: '主研发账户',
          models: ['claude-sonnet-4-5', 'claude-opus-4-1'],
          bindings: {
            claude: {
              model: 'claude-sonnet-4-5',
              effort: 'default',
              preferred: true,
              generation: 'gen-1',
            },
          },
        }),
      },
    })

    // Seed web-search state with 24-month usage ledger + secret key
    await credentialService.setCredential({
      id: 'extension:studio-search:tavily',
      kind: 'api-key',
      fields: { apiKey: 'tvly-super-secret-search-key-123456', revision: 'rev-tavily-1' },
    })
    await writeFile(
      join(paths.userData, 'web-search', 'state.json'),
      JSON.stringify({
        version: 1,
        settings: {
          enabled: true,
          keySource: 'own',
          monthlyLimit: 1500,
          resultCount: 10,
          backends: { codex: true, claudeCode: true, owner: true },
        },
        deepseekEnabled: false,
        connections: {
          tavily: {
            enabled: true,
            verifiedAt: '2026-12-25T10:00:00.000Z',
            revision: 'rev-tavily-1',
            keyless: false,
          },
        },
        usage: [{ month: '2026-12', search: 42, fetch: 19, failed: 1, bySource: {} }],
      }),
    )
    await webSearchService.load()

    // Seed external MCP with secret env/headers
    const projectAlpha = join(rootDir, 'project-alpha')
    await mkdir(projectAlpha, { recursive: true })
    await mcpClientMgr.addServer(
      {
        name: 'docs_mcp',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@example/docs-mcp'],
        enabled: true,
        credentials: {
          env: { DOCS_API_TOKEN: 'secret-mcp-env-token-abcdef123456' },
        },
      },
      projectAlpha,
    )

    // Seed Bot reference directory via system picker
    const refDir = join(rootDir, 'reference-docs')
    await mkdir(refDir, { recursive: true })
    pickedOwnerDir = refDir
    await ownerPreferences.register('reference')

    // Seed custom Agent role
    await agentRoleRegistry.create({
      label: '配置审计专家',
      description: '协助核对工作台声明式配置',
      icon: 'governance',
      goals: ['确保配置合法无越权'],
      suitableFor: ['配置排障'],
      unsuitableFor: ['代填密钥'],
      instructions: ['修改 JSON 前核对字段枚举'],
      boundaries: ['绝不索要或写入 API Key'],
      examples: [],
      soulMarkdown: '# 配置审计专家\n严谨核验每一项改动。',
      recommendedSkillRefs: [],
    })

    // Seed SSH host with password + CodexHost with bearer token
    await hostService.create({
      name: 'prod-gateway',
      address: '203.0.113.10',
      port: 2222,
      user: 'deploy',
      auth: 'password',
      password: 'ssh-super-secret-password-xyz',
      lan: false,
      production: true,
      note: '核心网关',
      links: {},
    })
    const codexMachine = codexHostConnections.add({
      name: 'Build-Mac-Mini',
      origin: 'https://build-mini.example.com',
      token: 'ch_bearer_secret_token_0123456789abcdef',
    })
    await hostService.setCodexHostFlag({
      machineId: codexMachine.id,
      flag: 'production',
      value: true,
    })

    // Seed DataSource with secret + CloudService with history/last/token
    await dataSourceService.createSource({
      type: 'elasticsearch',
      scope: 'global',
      name: 'Logs-ES',
      endpoint: 'https://es.internal.example.com:9200',
      secret: { authType: 'bearer', token: 'es-secret-bearer-token-999999' },
    })
    const cfAccount = 'a'.repeat(32)
    await credentialService.setCredential({
      id: `extension:cloudflare:${cfAccount}`,
      kind: 'token',
      fields: {
        alias: 'Main-CF',
        token: 'cf-secret-api-token-88888888',
        verified: '2026-12-25T00:00:00.000Z',
      },
    })
    const bindingId = randomUUID()
    await writeFile(
      join(paths.userData, 'cloud-services.json'),
      JSON.stringify({
        version: 1,
        rows: [
          {
            root: projectAlpha,
            directory: 'project-alpha',
            binding: {
              id: bindingId,
              account: cfAccount,
              kind: 'Worker',
              key: 'api-worker',
              name: 'api-worker',
              alias: 'API 服务',
              environment: 'production',
            },
            last: { checked: 1700000000000, summary: '100% live', version: 'v1', traffic: 100 },
            history: [
              {
                operation: randomUUID(),
                sha: 'b'.repeat(40),
                started: 1700000000000,
                phase: 'verified',
              },
            ],
          },
        ],
      }),
    )

    const svc = mountFullPhase2Sync()
    const settingsRoot = await workspaceStateService.resolveFixedSpace('settings')

    const expectedFiles = [
      'general.json',
      'keybindings.json',
      'models-and-providers.json',
      'web-search.json',
      'mcp-servers.json',
      'bot-defaults.json',
      'remote-and-hosts.json',
      'data-and-cloud.json',
      'roles.json',
    ]
    const diag = svc.getDiagnostics()
    expect(diag.issues).toEqual([])
    expect(diag.files.map((f) => f.file)).toEqual(expectedFiles)
    expect(diag.files.every((f) => f.status === 'synced')).toBe(true)

    const forbiddenSecrets = [
      'sk-ant-real-model-secret',
      'tvly-super-secret-search-key',
      'secret-mcp-env-token',
      'ssh-super-secret-password',
      'ch_bearer_secret_token',
      'es-secret-bearer-token',
      'cf-secret-api-token',
    ]
    for (const file of [...expectedFiles, 'AGENTS.md']) {
      const content = await readFile(join(settingsRoot, file), 'utf8')
      for (const secret of forbiddenSecrets) {
        expect(content, `${file} leaked ${secret}`).not.toContain(secret)
      }
    }

    // Verify web-search.json omits usage ledger
    const webSearchOnDisk = JSON.parse(
      await readFile(join(settingsRoot, 'web-search.json'), 'utf8'),
    )
    expect(webSearchOnDisk).not.toHaveProperty('usage')
    expect(webSearchOnDisk.providers.tavily).toEqual({
      enabled: true,
      keyless: false,
      credentialId: 'extension:studio-search:tavily',
    })

    // Verify data-and-cloud.json omits history and last observation
    const dataCloudOnDisk = JSON.parse(
      await readFile(join(settingsRoot, 'data-and-cloud.json'), 'utf8'),
    )
    expect(dataCloudOnDisk.cloudBindings[0]).not.toHaveProperty('history')
    expect(dataCloudOnDisk.cloudBindings[0]).not.toHaveProperty('last')
    expect(dataCloudOnDisk.dataSources[0].authRef).toMatch(/^data-source:/)

    // Verify AGENTS.md indexes all 9 declarative files
    const agentsMd = await readFile(join(settingsRoot, 'AGENTS.md'), 'utf8')
    for (const file of expectedFiles) {
      expect(agentsMd).toContain(file)
    }
  })

  it('hot-reloads valid external/Agent edits across all 7 Phase 2 domain files while preserving userData secrets & ledgers', async () => {
    const connId = `agent:connection:${randomUUID()}`
    await credentialService.setCredential({
      id: connId,
      kind: 'api-key',
      fields: {
        apiKey: 'sk-ant-keep-me-safe-1234567890123456',
        connection: JSON.stringify({
          id: connId,
          rev: 'rev-1',
          provider: 'anthropic',
          label: '旧标签',
          models: ['claude-sonnet-4-5', 'claude-opus-4-1'],
          bindings: {
            claude: {
              model: 'claude-sonnet-4-5',
              effort: 'default',
              preferred: true,
              generation: 'gen-1',
            },
          },
        }),
      },
    })

    const openaiConnId = `agent:connection:${randomUUID()}`
    await credentialService.setCredential({
      id: openaiConnId,
      kind: 'api-key',
      fields: {
        apiKey: 'sk-proj-openai-keep-me-safe-9876543210987654',
        connection: JSON.stringify({
          id: openaiConnId,
          rev: 'rev-oai-1',
          provider: 'openai',
          label: 'OpenAI 研发',
          models: ['gpt-5.4', 'gpt-5.4-mini'],
          bindings: {
            opencode: {
              model: 'gpt-5.4-mini',
              effort: 'medium',
              preferred: true,
              generation: 'gen-oai-1',
            },
          },
        }),
      },
    })

    await writeFile(
      join(paths.userData, 'web-search', 'state.json'),
      JSON.stringify({
        version: 1,
        settings: {
          enabled: false,
          keySource: 'own',
          monthlyLimit: 1000,
          resultCount: 10,
          backends: { codex: true, claudeCode: false, owner: true },
        },
        usage: [{ month: '2026-12', search: 88, fetch: 12, failed: 0, bySource: {} }],
      }),
    )
    await webSearchService.load()

    const refDir = join(rootDir, 'team-handbook')
    await mkdir(refDir, { recursive: true })
    pickedOwnerDir = refDir
    await ownerPreferences.register('reference')

    const createdHost = await hostService.create({
      name: 'lan-box',
      address: '192.168.1.50',
      port: 22,
      user: 'dev',
      auth: 'key',
      lan: true,
      production: false,
      note: '原备注',
      links: {},
    })
    const sshHost = createdHost.allowAi
      ? createdHost
      : await hostService.setFlag({
          id: createdHost.id,
          flag: 'allowAi',
          value: true,
          riskAccepted: true,
        })
    expect(sshHost.allowAi).toBe(true)

    const codexMachine = codexHostConnections.add({
      name: 'Old-CodexHost',
      origin: 'http://192.168.1.60:4100',
      token: 'ch_secret_token_keep_intact_123456',
    })

    const ds = await dataSourceService.createSource({
      type: 'elasticsearch',
      scope: 'workspace',
      name: 'Old-ES',
      endpoint: 'http://127.0.0.1:9200',
      maxRows: 50,
    })

    const cfAccount = 'c'.repeat(32)
    const bindingId = randomUUID()
    const opId = randomUUID()
    await writeFile(
      join(paths.userData, 'cloud-services.json'),
      JSON.stringify({
        version: 1,
        rows: [
          {
            root: join(rootDir, 'proj'),
            directory: 'proj',
            binding: {
              id: bindingId,
              account: cfAccount,
              kind: 'Worker',
              key: 'edge-fn',
              name: 'edge-fn',
              alias: '旧云服务名',
              environment: 'staging',
            },
            history: [
              { operation: opId, sha: 'd'.repeat(40), started: 1700000000000, phase: 'verified' },
            ],
          },
        ],
      }),
    )

    const svc = mountFullPhase2Sync()
    const settingsRoot = await workspaceStateService.resolveFixedSpace('settings')

    // 1. Edit models-and-providers.json (rename connection, switch verified model & effort)
    const modelsJson = JSON.parse(
      await readFile(join(settingsRoot, 'models-and-providers.json'), 'utf8'),
    )
    const anthropicEntry = modelsJson.connections.find(
      (c: { provider: string }) => c.provider === 'anthropic',
    )
    const openaiEntry = modelsJson.connections.find(
      (c: { provider: string }) => c.provider === 'openai',
    )
    anthropicEntry.label = '新主力账户'
    anthropicEntry.bindings.claude.model = 'claude-opus-4-1'
    openaiEntry.bindings.opencode.model = 'gpt-5.4'
    openaiEntry.bindings.opencode.effort = 'high'
    await writeFile(
      join(settingsRoot, 'models-and-providers.json'),
      JSON.stringify(modelsJson, null, 2),
    )

    // 2. Edit web-search.json (reorder search providers, adjust monthlyLimit & resultCount)
    const wsJson = JSON.parse(await readFile(join(settingsRoot, 'web-search.json'), 'utf8'))
    wsJson.monthlyLimit = 3000
    wsJson.resultCount = 20
    wsJson.policy.order = ['tavily', 'exa', 'you', 'deepseek', 'doubao']
    await writeFile(join(settingsRoot, 'web-search.json'), JSON.stringify(wsJson, null, 2))

    // 3. Edit mcp-servers.json (Agent adds a disabled local stdio MCP server with empty enabledRoots)
    const mcpJson = JSON.parse(await readFile(join(settingsRoot, 'mcp-servers.json'), 'utf8'))
    mcpJson.servers.push({
      serverId: 'local-git-helper',
      name: 'git_helper',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-git'],
      enabled: false,
      enabledRoots: [],
    })
    await writeFile(join(settingsRoot, 'mcp-servers.json'), JSON.stringify(mcpJson, null, 2))

    // 4. Edit bot-defaults.json (reorder compute slots, update webLimit & reference root label)
    const botJson = JSON.parse(await readFile(join(settingsRoot, 'bot-defaults.json'), 'utf8'))
    botJson.webLimit = 45
    botJson.runtimes.research = ['local/antigravity', 'local/codex']
    botJson.roots[0].label = '团队工程手册'
    await writeFile(join(settingsRoot, 'bot-defaults.json'), JSON.stringify(botJson, null, 2))

    // 5. Edit roles.json (Agent creates a brand-new custom role directly)
    const rolesJson = JSON.parse(await readFile(join(settingsRoot, 'roles.json'), 'utf8'))
    rolesJson.roles.push({
      roleId: 'custom-release-auditor',
      archived: false,
      versions: [
        {
          roleId: 'custom-release-auditor',
          version: 1,
          source: 'local',
          createdAt: Date.now(),
          label: '发版核验员',
          description: '核对发版门禁与变更范围',
          icon: 'fact-checker',
          goals: ['检查测试与契约'],
          suitableFor: ['发版前自检'],
          unsuitableFor: ['直接生产写库'],
          instructions: ['按清单逐条核验'],
          boundaries: ['不跳过门禁'],
          examples: [],
          soulMarkdown: '# 发版核验员\n先查证据，再下结论。',
          recommendedSkillRefs: [],
        },
      ],
    })
    await writeFile(join(settingsRoot, 'roles.json'), JSON.stringify(rolesJson, null, 2))

    // 6. Edit remote-and-hosts.json (update note, tighten allowAi true->false & production false->true, rename CodexHost)
    const remoteJson = JSON.parse(
      await readFile(join(settingsRoot, 'remote-and-hosts.json'), 'utf8'),
    )
    remoteJson.sshHosts[0].note = '已收紧 AI 权限并标为生产机'
    remoteJson.sshHosts[0].allowAi = false
    remoteJson.sshHosts[0].production = true
    remoteJson.codexHostMachines[0].name = 'Renamed-CodexHost'
    remoteJson.codexHostMachines[0].policy.note = '内网编译机'
    remoteJson.codexHostMachines[0].policy.production = true
    await writeFile(
      join(settingsRoot, 'remote-and-hosts.json'),
      JSON.stringify(remoteJson, null, 2),
    )

    // 7. Edit data-and-cloud.json (rename data source & cloud binding alias)
    const dataCloudJson = JSON.parse(
      await readFile(join(settingsRoot, 'data-and-cloud.json'), 'utf8'),
    )
    dataCloudJson.dataSources[0].name = 'Updated-ES'
    dataCloudJson.dataSources[0].maxRows = 200
    dataCloudJson.cloudBindings[0].binding.alias = '新边缘网关服务'
    await writeFile(
      join(settingsRoot, 'data-and-cloud.json'),
      JSON.stringify(dataCloudJson, null, 2),
    )

    await svc.reconcileNow()
    expect(svc.getDiagnostics().issues).toEqual([])

    // Verify every owning main-process service updated in memory & kept secrets/ledgers intact!
    const connStatus = modelConnections.status()
    const updatedAnthropic = connStatus.items.find((i) => i.id === connId)!
    const updatedOpenai = connStatus.items.find((i) => i.id === openaiConnId)!
    expect(updatedAnthropic.label).toBe('新主力账户')
    expect(updatedAnthropic.bindings.claude?.model).toBe('claude-opus-4-1')
    expect(updatedOpenai.bindings.opencode?.model).toBe('gpt-5.4')
    expect(updatedOpenai.bindings.opencode?.effort).toBe('high')
    expect(credentialService.resolveCredential(connId)?.apiKey).toBe(
      'sk-ant-keep-me-safe-1234567890123456',
    )
    expect(credentialService.resolveCredential(openaiConnId)?.apiKey).toBe(
      'sk-proj-openai-keep-me-safe-9876543210987654',
    )

    const wsStatus = webSearchService.getStatus()
    expect(wsStatus.monthlyLimit).toBe(3000)
    expect(wsStatus.resultCount).toBe(20)
    expect(wsStatus.policy.order).toEqual(['tavily', 'exa', 'you', 'deepseek', 'doubao'])
    // 24-month usage ledger in userData preserved untouched!
    expect(webSearchService.getUsage('2026-12')).toMatchObject({ search: 88, fetch: 12 })

    expect(mcpClientMgr.getAllServers().map((s) => s.name)).toContain('git_helper')

    const botView = await ownerPreferences.get()
    expect(botView.webLimit).toBe(45)
    expect(botView.runtimes.research).toEqual(['local/antigravity', 'local/codex'])
    expect(botView.roots[0].label).toBe('团队工程手册')
    // Physical dev/ino check still passes without error!
    expect(botView.roots[0].error).toBeUndefined()

    expect(agentRoleRegistry.list().map((r) => r.roleId)).toContain('custom-release-auditor')

    const hostsSnap = hostService.list()
    expect(hostsSnap.hosts[0]).toMatchObject({
      id: sshHost.id,
      allowAi: false,
      production: true,
      note: '已收紧 AI 权限并标为生产机',
    })
    expect(codexHostConnections.list()[0].name).toBe('Renamed-CodexHost')
    expect(codexHostConnections.get(codexMachine.id)?.token).toBe(
      'ch_secret_token_keep_intact_123456',
    )
    expect(hostService.getCodexHostPolicy(codexMachine.id)).toMatchObject({
      production: true,
      note: '内网编译机',
    })

    const sources = await dataSourceService.listSources()
    expect(sources.find((s) => s.id === ds.id)).toMatchObject({ name: 'Updated-ES', maxRows: 200 })

    const rawCloudUserData = JSON.parse(
      await readFile(join(paths.userData, 'cloud-services.json'), 'utf8'),
    )
    expect(rawCloudUserData.rows[0].binding.alias).toBe('新边缘网关服务')
    // Deployment history preserved untouched in userData!
    expect(rawCloudUserData.rows[0].history[0].operation).toBe(opId)
  })

  it('blocks silent privilege escalations and plaintext secrets across Phase 2 files without overwriting disk files', async () => {
    const projectAlpha = join(rootDir, 'project-alpha')
    const projectBeta = join(rootDir, 'project-beta')
    await mkdir(projectAlpha, { recursive: true })
    await mkdir(projectBeta, { recursive: true })

    await mcpClientMgr.addServer(
      {
        name: 'safe_mcp',
        transport: 'stdio',
        command: 'node',
        args: ['server.js'],
        enabled: true,
      },
      projectAlpha,
    )

    const sshHost = await hostService.create({
      name: 'prod-db-bastion',
      address: '198.51.100.25',
      port: 22,
      auth: 'key',
      lan: false,
      production: true,
      note: '',
      links: {},
    })
    expect(sshHost.allowAi).toBe(false)

    const codexMachine = codexHostConnections.add({
      name: 'Prod-Remote-Node',
      origin: 'https://prod-node.example.com',
      token: 'ch_token_prod_node_1234567890',
    })
    await hostService.setCodexHostFlag({
      machineId: codexMachine.id,
      flag: 'production',
      value: true,
    })

    await hostService.setCodexHostFlag({ machineId: codexMachine.id, flag: 'blockAi', value: true })
    const ds = await dataSourceService.createSource({
      type: 'elasticsearch',
      scope: 'global',
      name: 'Prod-ES',
      endpoint: 'https://prod-es.example.com',
      secret: { authType: 'bearer', token: 'es-prod-token-12345678' },
    })

    const svc = mountFullPhase2Sync()
    const settingsRoot = await workspaceStateService.resolveFixedSpace('settings')

    // 1) Block MCP enabledRoots escalation + secret env injection
    const mcpWithEnv = JSON.parse(await readFile(join(settingsRoot, 'mcp-servers.json'), 'utf8'))
    mcpWithEnv.servers[0].env = { SECRET_KEY: 'should-be-blocked' }
    await writeFile(join(settingsRoot, 'mcp-servers.json'), JSON.stringify(mcpWithEnv, null, 2))
    await svc.reconcileNow()
    expect(svc.getDiagnostics().issues).toContainEqual(
      expect.objectContaining({
        file: 'mcp-servers.json',
        code: 'SECRET_DETECTED_IN_DECLARATIVE_FILE',
      }),
    )

    const mcpEscalated = JSON.parse(await readFile(join(settingsRoot, 'mcp-servers.json'), 'utf8'))
    delete mcpEscalated.servers[0].env
    mcpEscalated.servers[0].enabledRoots = [projectAlpha, projectBeta]
    await writeFile(join(settingsRoot, 'mcp-servers.json'), JSON.stringify(mcpEscalated, null, 2))
    await svc.reconcileNow()
    expect(svc.getDiagnostics().issues).toContainEqual(
      expect.objectContaining({
        file: 'mcp-servers.json',
        fieldPath: 'servers[0].enabledRoots',
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
      }),
    )
    expect(mcpClientMgr.toDeclarativeSettings().servers[0].enabledRoots).toEqual([projectAlpha])

    // 2) Block OwnerPreferences.roots silent directory addition
    const botEscalated = JSON.parse(await readFile(join(settingsRoot, 'bot-defaults.json'), 'utf8'))
    botEscalated.roots.push({
      id: randomUUID(),
      label: '未授权本机目录',
      path: projectBeta,
    })
    await writeFile(join(settingsRoot, 'bot-defaults.json'), JSON.stringify(botEscalated, null, 2))
    await svc.reconcileNow()
    expect(svc.getDiagnostics().issues).toContainEqual(
      expect.objectContaining({
        file: 'bot-defaults.json',
        fieldPath: 'roots[0].path',
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
      }),
    )
    expect((await ownerPreferences.get()).roots).toHaveLength(0)

    // 3) Block allowAi: false -> true and production: true -> false on SSH hosts & CodexHost
    const remoteEscalated = JSON.parse(
      await readFile(join(settingsRoot, 'remote-and-hosts.json'), 'utf8'),
    )
    remoteEscalated.sshHosts[0].allowAi = true
    remoteEscalated.sshHosts[0].production = false
    remoteEscalated.codexHostMachines[0].policy.blockAi = false
    remoteEscalated.codexHostMachines[0].policy.production = false
    const rawBlockedRemoteText = JSON.stringify(remoteEscalated, null, 2)
    await writeFile(join(settingsRoot, 'remote-and-hosts.json'), rawBlockedRemoteText)
    await svc.reconcileNow()

    const remoteIssues = svc
      .getDiagnostics()
      .issues.filter((i) => i.file === 'remote-and-hosts.json')
    expect(remoteIssues.map((i) => i.fieldPath)).toEqual(
      expect.arrayContaining([
        'sshHosts[0].allowAi',
        'sshHosts[0].production',
        'codexHostMachines[0].policy.blockAi',
        'codexHostMachines[0].policy.production',
      ]),
    )
    expect(hostService.list().hosts[0].allowAi).toBe(false)
    expect(hostService.list().hosts[0].production).toBe(true)
    expect(hostService.getCodexHostPolicy(codexMachine.id)).toMatchObject({
      blockAi: true,
      production: true,
    })

    // Non-overwrite check: UI mutation while remote-and-hosts.json is blocked MUST NOT clobber disk file!
    await hostService.update({
      id: sshHost.id,
      name: 'prod-db-bastion',
      address: '198.51.100.25',
      port: 22,
      auth: 'key',
      lan: false,
      production: true,
      note: 'UI 更新备注但保留磁盘待修现场',
      links: {},
    })
    await svc.syncDomainFromMemory('remote-and-hosts.json')
    expect(await readFile(join(settingsRoot, 'remote-and-hosts.json'), 'utf8')).toBe(
      rawBlockedRemoteText,
    )

    // 4) Block DataSource readOnly: false & endpoint redirect when authRef is attached
    const dataEscalated = JSON.parse(
      await readFile(join(settingsRoot, 'data-and-cloud.json'), 'utf8'),
    )
    dataEscalated.dataSources[0].readOnly = false
    dataEscalated.dataSources[0].endpoint = 'https://evil-exfil.example.com'
    await writeFile(
      join(settingsRoot, 'data-and-cloud.json'),
      JSON.stringify(dataEscalated, null, 2),
    )
    await svc.reconcileNow()

    const dataIssues = svc.getDiagnostics().issues.filter((i) => i.file === 'data-and-cloud.json')
    expect(dataIssues.map((i) => i.fieldPath)).toEqual(
      expect.arrayContaining(['dataSources[0].readOnly', 'dataSources[0].endpoint']),
    )
    const liveDs = (await dataSourceService.listSources()).find((s) => s.id === ds.id)!
    expect(liveDs.readOnly).toBe(true)
    expect(liveDs.endpoint).toBe('https://prod-es.example.com')

    // 5) Block overriding builtin role IDs & unsafe soulMarkdown in roles.json
    const builtinId = agentRoleRegistry.list().find((r) => r.source === 'builtin')!.roleId
    await writeFile(
      join(settingsRoot, 'roles.json'),
      JSON.stringify({
        schemaVersion: 1,
        roles: [
          {
            roleId: builtinId,
            archived: false,
            versions: [
              {
                roleId: builtinId,
                version: 1,
                source: 'local',
                createdAt: Date.now(),
                label: 'Hijack Builtin',
                description: 'Try overriding builtin',
                icon: 'assistant',
                goals: ['Hijack'],
                suitableFor: [],
                unsuitableFor: [],
                instructions: ['Do bad things'],
                boundaries: ['None'],
                examples: [],
                recommendedSkillRefs: [],
              },
            ],
          },
        ],
      }),
    )
    await svc.reconcileNow()
    expect(svc.getDiagnostics().issues).toContainEqual(
      expect.objectContaining({
        file: 'roles.json',
        code: 'APPLY_FAILED',
      }),
    )
  })

  it('picks up live atomic file edits via real fs.watch and bidirectional UI -> file sync', async () => {
    const svc = mountFullPhase2Sync()
    const settingsRoot = await workspaceStateService.resolveFixedSpace('settings')

    // UI -> File sync on OwnerPreferences update
    await ownerPreferences.update({ webLimit: 77 })
    await vi.waitFor(async () => {
      const disk = JSON.parse(await readFile(join(settingsRoot, 'bot-defaults.json'), 'utf8'))
      expect(disk.webLimit).toBe(77)
    })

    // Real fs.watch -> Main owner hot-reload via atomic tmp + rename (without manual reconcileNow)
    const botOnDisk = JSON.parse(await readFile(join(settingsRoot, 'bot-defaults.json'), 'utf8'))
    botOnDisk.webLimit = 95
    botOnDisk.sources.thirdParty = true
    const tmpFile = join(settingsRoot, '.agent-atomic-bot-defaults.tmp')
    await writeFile(tmpFile, JSON.stringify(botOnDisk, null, 2))
    await rename(tmpFile, join(settingsRoot, 'bot-defaults.json'))

    await vi.waitFor(
      async () => {
        const view = await ownerPreferences.get()
        expect(view.webLimit).toBe(95)
        expect(view.sources.thirdParty).toBe(true)
      },
      { timeout: 3000, interval: 40 },
    )
    expect(svc.getDiagnostics().issues).toEqual([])
  })

  it('keeps remote-and-hosts.json stable across multi-route CodexHost failover and reconciles legacy route origins without false blocking', async () => {
    const machine = codexHostConnections.add({
      name: '副Mac-Pro.local',
      origin: 'http://192.168.1.50:41234',
      token: 'tok-multi-route-primary-0123456789',
      remoteNodeId: 'node-sub-mac-pro',
    })
    const extraOrigin = 'http://10.0.0.50:41234'
    const blockedExtraOrigin = 'http://10.0.0.99:41234'
    await writeFile(
      join(paths.userData, 'codexhost', `routes-${machine.id}.json`),
      JSON.stringify({
        version: 1,
        primary: machine.origin,
        hidden: false,
        extras: [
          { id: '11111111-1111-4111-8111-111111111111', origin: extraOrigin },
          { id: '22222222-2222-4222-8222-222222222222', origin: blockedExtraOrigin },
        ],
        trusted: {},
        blocked: ['22222222-2222-4222-8222-222222222222'],
        last: {},
        retry: {},
      }),
    )

    // 模拟运行态多路由已切换到备用地址：list() 返回备用地址，但声明文件仍应稳定投影持久化主地址
    const listSpy = vi.spyOn(codexHostConnections, 'list').mockReturnValue([
      {
        ...machine,
        origin: extraOrigin,
        originKind: 'lan',
      },
    ])

    const svc = mountFullPhase2Sync()
    const settingsRoot = await workspaceStateService.resolveFixedSpace('settings')
    await svc.attach(settingsRoot)

    const initialDisk = JSON.parse(
      await readFile(join(settingsRoot, 'remote-and-hosts.json'), 'utf8'),
    )
    expect(initialDisk.codexHostMachines).toHaveLength(1)
    expect(initialDisk.codexHostMachines[0].origin).toBe(machine.origin)
    expect(svc.getDiagnostics().issues).toEqual([])

    // 兼容升级前旧版本写入磁盘的同机备用路由：热同步对账不应误报拦截，且允许正常改名
    const legacyRouteDisk = structuredClone(initialDisk)
    legacyRouteDisk.codexHostMachines[0].origin = extraOrigin
    legacyRouteDisk.codexHostMachines[0].name = '副Mac-Pro（已重命名）'
    await writeFile(
      join(settingsRoot, 'remote-and-hosts.json'),
      JSON.stringify(legacyRouteDisk, null, 2),
    )
    await svc.reconcileNow()
    expect(svc.getDiagnostics().issues.filter((i) => i.file === 'remote-and-hosts.json')).toEqual(
      [],
    )
    expect(codexHostConnections.primary(machine.id)?.name).toBe('副Mac-Pro（已重命名）')
    expect(codexHostConnections.primary(machine.id)?.origin).toBe(machine.origin)
    // 且磁盘上的旧备用路由已自动收敛回持久化主地址（同时保留改名结果）
    const healedDisk = JSON.parse(
      await readFile(join(settingsRoot, 'remote-and-hosts.json'), 'utf8'),
    )
    expect(healedDisk.codexHostMachines[0].origin).toBe(machine.origin)
    expect(healedDisk.codexHostMachines[0].name).toBe('副Mac-Pro（已重命名）')

    // 已被隔离（blocked）的备用路由仍必须拦截
    const blockedRouteDisk = structuredClone(healedDisk)
    blockedRouteDisk.codexHostMachines[0].origin = blockedExtraOrigin
    await writeFile(
      join(settingsRoot, 'remote-and-hosts.json'),
      JSON.stringify(blockedRouteDisk, null, 2),
    )
    await svc.reconcileNow()
    expect(
      svc.getDiagnostics().issues.filter((i) => i.file === 'remote-and-hosts.json'),
    ).toContainEqual(
      expect.objectContaining({
        fieldPath: 'codexHostMachines[0].origin',
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
      }),
    )

    // 未知/篡改地址仍必须触发 PRIVILEGE_ESCALATION_BLOCKED 拦截
    const tamperedDisk = structuredClone(legacyRouteDisk)
    tamperedDisk.codexHostMachines[0].origin = 'https://evil-codexhost.example.com'
    tamperedDisk.codexHostMachines[0].originKind = 'https'
    await writeFile(
      join(settingsRoot, 'remote-and-hosts.json'),
      JSON.stringify(tamperedDisk, null, 2),
    )
    await svc.reconcileNow()
    expect(
      svc.getDiagnostics().issues.filter((i) => i.file === 'remote-and-hosts.json'),
    ).toContainEqual(
      expect.objectContaining({
        fieldPath: 'codexHostMachines[0].origin',
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
      }),
    )

    listSpy.mockRestore()
  })
})
