import {
  botDefaultsDeclarativeSchema,
  dataAndCloudDeclarativeSchema,
  mcpServersDeclarativeSchema,
  modelsAndProvidersDeclarativeSchema,
  remoteAndHostsDeclarativeSchema,
  rolesDeclarativeSchema,
  SETTINGS_BOT_DEFAULTS_FILE,
  SETTINGS_DATA_CLOUD_FILE,
  SETTINGS_MCP_SERVERS_FILE,
  SETTINGS_MODELS_PROVIDERS_FILE,
  SETTINGS_REMOTE_HOSTS_FILE,
  SETTINGS_ROLES_FILE,
  SETTINGS_WEB_SEARCH_FILE,
  webSearchDeclarativeSettingsSchema,
  type BotDefaultsDeclarativeSettings,
  type DataAndCloudDeclarativeSettings,
  type McpServersDeclarativeSettings,
  type ModelsAndProvidersDeclarativeSettings,
  type RemoteAndHostsDeclarativeSettings,
  type RolesDeclarativeSettings,
  type WebSearchDeclarativeSettings,
} from '../../shared/settings-declarative-schema'
import type { CodexHostPolicy } from '../../shared/hosts'
import type { AppSettings } from '../../shared/ipc/settings'
import type { AgentRoleRegistry } from '../agent/agent-role-registry'
import type { CloudService } from '../cloud-services/service'
import type { CodexHostConnectionStore } from '../codexhost/codexhost-connection-store'
import type { ModelConnections } from '../credentials/model-connections'
import type { DataSourceService } from '../data-source/data-source-service'
import type { HostService } from '../hosts/host-service'
import type { McpClientManager } from '../mcp/client-manager'
import type { OwnerPreferences } from '../owner/owner-preferences'
import type { OpenCodeManager } from '../runtime-components/opencode-manager'
import type { WebSearchService } from '../web-search/web-search-service'
import {
  checkBotDefaultsPrivilegeEscalation,
  checkDataAndCloudPrivilegeEscalation,
  checkMcpServersPrivilegeEscalation,
  checkRemoteHostsPrivilegeEscalation,
} from './settings-security-guards'
import type { SettingsService } from './settings-service'
import {
  formatZodIssues,
  type ExternalSettingsApplyOutcome,
  type SettingsWorkspaceSyncService,
} from './settings-workspace-sync'

function toJsonText(payload: unknown): string {
  return JSON.stringify(payload, null, 2) + '\n'
}

function isCleanHttpBaseUrl(value: string): boolean {
  if (!value) return true
  try {
    const url = new URL(value)
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    )
  } catch {
    return false
  }
}

function classifyDomainApplyError(
  file: string,
  fieldPath: string,
  error: unknown,
  detectedAt: string,
) {
  const rawMessage = error instanceof Error ? error.message : String(error)
  if (rawMessage.startsWith('RUNTIME_SWITCH_PENDING:')) {
    return {
      ok: false as const,
      status: 'degraded' as const,
      issues: [
        {
          file,
          fieldPath,
          code: 'RUNTIME_SWITCH_PENDING' as const,
          message: rawMessage.slice('RUNTIME_SWITCH_PENDING:'.length).trim(),
          detectedAt,
        },
      ],
    }
  }
  return {
    ok: false as const,
    status: 'invalid' as const,
    issues: [
      {
        file,
        fieldPath,
        code: 'APPLY_FAILED' as const,
        message: rawMessage,
        detectedAt,
      },
    ],
  }
}

export function attachModelsAndProvidersSyncAdapter(
  sync: SettingsWorkspaceSyncService,
  deps: {
    settingsService: SettingsService
    modelConnections?: ModelConnections | null
    openCode?: OpenCodeManager | null
    applyLegacyClaudeUpdate: (
      partial: Partial<AppSettings>,
    ) => Promise<ExternalSettingsApplyOutcome>
  },
): () => void {
  const file = SETTINGS_MODELS_PROVIDERS_FILE
  const buildSnapshot = (): ModelsAndProvidersDeclarativeSettings => {
    const legacy = deps.settingsService.legacyConnection()
    const pref = deps.openCode?.legacyPreferences
    return {
      schemaVersion: 1,
      connections: deps.modelConnections ? deps.modelConnections.toDeclarativeConnections() : [],
      legacyClaude: {
        provider:
          legacy.provider as ModelsAndProvidersDeclarativeSettings['legacyClaude']['provider'],
        apiBaseUrl: legacy.apiBaseUrl,
        modelName: legacy.modelName,
        apiFormat: 'anthropic',
      },
      openCodePreferences: pref ? { model: pref.model, effort: pref.effort } : null,
    }
  }

  sync.registerDomainHandler({
    file,
    serialize: () => toJsonText(buildSnapshot()),
    validateAndApply: async (rawJson, { nowIso }) => {
      const parsed = modelsAndProvidersDeclarativeSchema.safeParse(rawJson)
      if (!parsed.success) {
        return {
          ok: false,
          status: 'invalid',
          issues: formatZodIssues(file, parsed.error, nowIso),
        }
      }
      if (!isCleanHttpBaseUrl(parsed.data.legacyClaude.apiBaseUrl)) {
        return {
          ok: false,
          status: 'invalid',
          issues: [
            {
              file,
              fieldPath: 'legacyClaude.apiBaseUrl',
              code: 'SCHEMA_INVALID',
              message: '请输入不含凭证、查询参数和片段的 HTTP(S) API 地址',
              detectedAt: nowIso,
            },
          ],
        }
      }

      let changed = false
      if (deps.modelConnections) {
        try {
          if (await deps.modelConnections.applyDeclarativeConnections(parsed.data.connections)) {
            changed = true
          }
        } catch (error) {
          return classifyDomainApplyError(file, 'connections', error, nowIso)
        }
      } else if (parsed.data.connections.length > 0) {
        return {
          ok: false,
          status: 'invalid',
          issues: [
            {
              file,
              fieldPath: 'connections',
              code: 'APPLY_FAILED',
              message: '模型连接服务尚未就绪，无法更新服务商连接绑定',
              detectedAt: nowIso,
            },
          ],
        }
      }

      if (deps.openCode) {
        try {
          if (await deps.openCode.applyDeclarativePreferences(parsed.data.openCodePreferences)) {
            changed = true
          }
        } catch (error) {
          return classifyDomainApplyError(file, 'openCodePreferences', error, nowIso)
        }
      }

      const currentLegacy = deps.settingsService.legacyConnection()
      const legacyDiff: Partial<AppSettings> = {}
      if (parsed.data.legacyClaude.provider !== currentLegacy.provider) {
        legacyDiff.provider = parsed.data.legacyClaude.provider
      }
      if (parsed.data.legacyClaude.apiBaseUrl !== currentLegacy.apiBaseUrl) {
        legacyDiff.apiBaseUrl = parsed.data.legacyClaude.apiBaseUrl
      }
      if (parsed.data.legacyClaude.modelName !== currentLegacy.modelName) {
        legacyDiff.modelName = parsed.data.legacyClaude.modelName
      }
      if (Object.keys(legacyDiff).length > 0) {
        const outcome = await deps.applyLegacyClaudeUpdate(legacyDiff)
        if (!outcome.ok) {
          return {
            ok: false,
            status: outcome.code === 'RUNTIME_SWITCH_PENDING' ? 'degraded' : 'invalid',
            issues: [
              {
                file,
                fieldPath: `legacyClaude.${Object.keys(legacyDiff)[0]}`,
                code: outcome.code,
                message: outcome.message,
                detectedAt: nowIso,
              },
            ],
          }
        }
        changed = true
      }

      return { ok: true, changed }
    },
  })

  const disposers: Array<() => void> = []
  if (deps.modelConnections) {
    disposers.push(
      deps.modelConnections.onDidChange(() => {
        void sync.syncDomainFromMemory(file)
      }),
    )
  }
  if (deps.openCode) {
    disposers.push(
      deps.openCode.onDidChange(() => {
        void sync.syncDomainFromMemory(file)
      }),
    )
  }
  disposers.push(
    deps.settingsService.onDidChange((_settings, source) => {
      if (source === 'ipc') {
        void sync.syncDomainFromMemory(file)
      }
    }),
  )
  return () => {
    for (const dispose of disposers) dispose()
  }
}

export function attachWebSearchSyncAdapter(
  sync: SettingsWorkspaceSyncService,
  webSearchService: WebSearchService,
): () => void {
  const file = SETTINGS_WEB_SEARCH_FILE
  sync.registerDomainHandler({
    file,
    serialize: (): string => {
      const snapshot: WebSearchDeclarativeSettings = webSearchService.toDeclarativeSettings()
      return toJsonText(snapshot)
    },
    validateAndApply: async (rawJson, { nowIso }) => {
      const parsed = webSearchDeclarativeSettingsSchema.safeParse(rawJson)
      if (!parsed.success) {
        return {
          ok: false,
          status: 'invalid',
          issues: formatZodIssues(file, parsed.error, nowIso),
        }
      }
      try {
        const changed = await webSearchService.applyDeclarativeSettings(parsed.data)
        return { ok: true, changed }
      } catch (error) {
        return classifyDomainApplyError(file, '$', error, nowIso)
      }
    },
  })

  return webSearchService.onDidChange(() => {
    void sync.syncDomainFromMemory(file)
  })
}

export function attachMcpServersSyncAdapter(
  sync: SettingsWorkspaceSyncService,
  mcpClientMgr: McpClientManager,
): () => void {
  const file = SETTINGS_MCP_SERVERS_FILE
  sync.registerDomainHandler({
    file,
    serialize: (): string => {
      const snapshot: McpServersDeclarativeSettings = mcpClientMgr.toDeclarativeSettings()
      return toJsonText(snapshot)
    },
    validateAndApply: async (rawJson, { nowIso }) => {
      const parsed = mcpServersDeclarativeSchema.safeParse(rawJson)
      if (!parsed.success) {
        return {
          ok: false,
          status: 'invalid',
          issues: formatZodIssues(file, parsed.error, nowIso),
        }
      }
      const current = mcpClientMgr.toDeclarativeSettings()
      const privilegeIssues = checkMcpServersPrivilegeEscalation(current, parsed.data, file, nowIso)
      if (privilegeIssues.length > 0) {
        return { ok: false, status: 'blocked', issues: privilegeIssues }
      }
      try {
        const changed = await mcpClientMgr.applyDeclarativeSettings(parsed.data)
        return { ok: true, changed }
      } catch (error) {
        return classifyDomainApplyError(file, 'servers', error, nowIso)
      }
    },
  })

  return mcpClientMgr.onDidChange(() => {
    void sync.syncDomainFromMemory(file)
  })
}

export function attachBotDefaultsSyncAdapter(
  sync: SettingsWorkspaceSyncService,
  ownerPreferences: OwnerPreferences,
): () => void {
  const file = SETTINGS_BOT_DEFAULTS_FILE
  sync.registerDomainHandler({
    file,
    serialize: async (): Promise<string> => {
      const snapshot: BotDefaultsDeclarativeSettings =
        await ownerPreferences.toDeclarativeSettings()
      return toJsonText(snapshot)
    },
    validateAndApply: async (rawJson, { nowIso }) => {
      const parsed = botDefaultsDeclarativeSchema.safeParse(rawJson)
      if (!parsed.success) {
        return {
          ok: false,
          status: 'invalid',
          issues: formatZodIssues(file, parsed.error, nowIso),
        }
      }
      const current = await ownerPreferences.toDeclarativeSettings()
      const privilegeIssues = checkBotDefaultsPrivilegeEscalation(
        current,
        parsed.data,
        file,
        nowIso,
      )
      if (privilegeIssues.length > 0) {
        const hasPrivilegeBlock = privilegeIssues.some(
          (i) => i.code === 'PRIVILEGE_ESCALATION_BLOCKED',
        )
        return {
          ok: false,
          status: hasPrivilegeBlock ? 'blocked' : 'invalid',
          issues: privilegeIssues,
        }
      }
      try {
        const changed = await ownerPreferences.applyDeclarativeSettings(parsed.data)
        return { ok: true, changed }
      } catch (error) {
        return classifyDomainApplyError(file, '$', error, nowIso)
      }
    },
  })

  return ownerPreferences.onDidChange(() => {
    void sync.syncDomainFromMemory(file)
  })
}

export function attachRolesSyncAdapter(
  sync: SettingsWorkspaceSyncService,
  agentRoleRegistry: AgentRoleRegistry,
): () => void {
  const file = SETTINGS_ROLES_FILE
  sync.registerDomainHandler({
    file,
    serialize: (): string => {
      const snapshot: RolesDeclarativeSettings = agentRoleRegistry.toDeclarativeSettings()
      return toJsonText(snapshot)
    },
    validateAndApply: async (rawJson, { nowIso }) => {
      const parsed = rolesDeclarativeSchema.safeParse(rawJson)
      if (!parsed.success) {
        return {
          ok: false,
          status: 'invalid',
          issues: formatZodIssues(file, parsed.error, nowIso),
        }
      }
      try {
        const changed = await agentRoleRegistry.applyDeclarativeSettings(parsed.data)
        return { ok: true, changed }
      } catch (error) {
        return classifyDomainApplyError(file, 'roles', error, nowIso)
      }
    },
  })

  return agentRoleRegistry.onDidChange(() => {
    void sync.syncDomainFromMemory(file)
  })
}

export function attachRemoteAndHostsSyncAdapter(
  sync: SettingsWorkspaceSyncService,
  deps: {
    hostService: HostService
    codexHostConnections?: CodexHostConnectionStore | null
  },
): () => void {
  const file = SETTINGS_REMOTE_HOSTS_FILE
  const buildSnapshot = (): RemoteAndHostsDeclarativeSettings => {
    const sshHosts = deps.hostService.toDeclarativeSshHosts()
    const machines = deps.codexHostConnections?.listPersisted() ?? []
    const codexHostMachines = machines.map((machine) => {
      const policy = deps.hostService.getCodexHostPolicy(machine.id)
      return {
        id: machine.id,
        name: machine.name,
        origin: machine.origin,
        originKind: machine.originKind,
        policy: {
          blockAi: policy.blockAi,
          production: policy.production,
          ...(policy.note ? { note: policy.note } : {}),
        },
      }
    })
    return {
      schemaVersion: 1,
      sshHosts,
      codexHostMachines,
    }
  }

  sync.registerDomainHandler({
    file,
    serialize: () => toJsonText(buildSnapshot()),
    validateAndApply: async (rawJson, { nowIso }) => {
      const parsed = remoteAndHostsDeclarativeSchema.safeParse(rawJson)
      if (!parsed.success) {
        return {
          ok: false,
          status: 'invalid',
          issues: formatZodIssues(file, parsed.error, nowIso),
        }
      }
      const current = buildSnapshot()
      const privilegeIssues = checkRemoteHostsPrivilegeEscalation(
        current,
        parsed.data,
        file,
        nowIso,
        {
          isKnownCodexHostOrigin: (machineId, origin, originKind) =>
            deps.codexHostConnections?.isKnownOrigin(machineId, origin, originKind) ?? false,
        },
      )
      if (privilegeIssues.length > 0) {
        return { ok: false, status: 'blocked', issues: privilegeIssues }
      }

      const currentById = new Map(current.codexHostMachines.map((m) => [m.id, m]))
      const normalizedLegacyRoute = parsed.data.codexHostMachines.some((machine) => {
        const existing = currentById.get(machine.id)
        return Boolean(
          existing &&
          (machine.origin !== existing.origin || machine.originKind !== existing.originKind),
        )
      })

      try {
        let changed = false
        if (deps.codexHostConnections) {
          for (const machine of parsed.data.codexHostMachines) {
            if (deps.codexHostConnections.renameFromDeclarativeSync(machine.id, machine.name)) {
              changed = true
            }
          }
        }
        const codexHostPolicies: Record<string, CodexHostPolicy> = {}
        for (const machine of parsed.data.codexHostMachines) {
          codexHostPolicies[machine.id] = {
            blockAi: machine.policy.blockAi,
            production: machine.policy.production,
            ...(machine.policy.note ? { note: machine.policy.note } : {}),
          }
        }
        if (
          await deps.hostService.applyDeclarativeState({
            sshHosts: parsed.data.sshHosts,
            codexHostPolicies,
          })
        ) {
          changed = true
        }
        return {
          ok: true,
          changed,
          ...(normalizedLegacyRoute ||
          (rawJson as RemoteAndHostsDeclarativeSettings).codexHostMachines.some(
            (m) => 'allowAi' in m.policy,
          )
            ? { rewriteCanonical: true }
            : {}),
        }
      } catch (error) {
        return classifyDomainApplyError(file, '$', error, nowIso)
      }
    },
  })

  const disposers: Array<() => void> = [
    deps.hostService.onDidChange(() => {
      void sync.syncDomainFromMemory(file)
    }),
  ]
  if (deps.codexHostConnections) {
    disposers.push(
      deps.codexHostConnections.onDidChange(() => {
        void sync.syncDomainFromMemory(file)
      }),
    )
  }
  return () => {
    for (const dispose of disposers) dispose()
  }
}

export function attachDataAndCloudSyncAdapter(
  sync: SettingsWorkspaceSyncService,
  deps: {
    dataSourceService?: DataSourceService | null
    cloudService?: CloudService | null
  },
): () => void {
  const file = SETTINGS_DATA_CLOUD_FILE
  const buildSnapshot = async (): Promise<DataAndCloudDeclarativeSettings> => {
    const [dataSources, cloudBindings] = await Promise.all([
      deps.dataSourceService ? deps.dataSourceService.toDeclarativeSources() : Promise.resolve([]),
      deps.cloudService ? deps.cloudService.toDeclarativeBindings() : Promise.resolve([]),
    ])
    return {
      schemaVersion: 1,
      dataSources,
      cloudBindings,
    }
  }

  sync.registerDomainHandler({
    file,
    serialize: async () => toJsonText(await buildSnapshot()),
    validateAndApply: async (rawJson, { nowIso }) => {
      const parsed = dataAndCloudDeclarativeSchema.safeParse(rawJson)
      if (!parsed.success) {
        return {
          ok: false,
          status: 'invalid',
          issues: formatZodIssues(file, parsed.error, nowIso),
        }
      }
      const current = await buildSnapshot()
      const privilegeIssues = checkDataAndCloudPrivilegeEscalation(
        current,
        parsed.data,
        file,
        nowIso,
      )
      if (privilegeIssues.length > 0) {
        return { ok: false, status: 'blocked', issues: privilegeIssues }
      }

      try {
        let changed = false
        if (deps.dataSourceService) {
          if (await deps.dataSourceService.applyDeclarativeSources(parsed.data.dataSources)) {
            changed = true
          }
        } else if (parsed.data.dataSources.length > 0) {
          return {
            ok: false,
            status: 'invalid',
            issues: [
              {
                file,
                fieldPath: 'dataSources',
                code: 'APPLY_FAILED',
                message: '本地数据源服务未启用，无法应用数据源配置',
                detectedAt: nowIso,
              },
            ],
          }
        }
        if (deps.cloudService) {
          if (await deps.cloudService.applyDeclarativeBindings(parsed.data.cloudBindings)) {
            changed = true
          }
        } else if (parsed.data.cloudBindings.length > 0) {
          return {
            ok: false,
            status: 'invalid',
            issues: [
              {
                file,
                fieldPath: 'cloudBindings',
                code: 'APPLY_FAILED',
                message: '云服务未就绪，无法应用 Cloudflare 绑定配置',
                detectedAt: nowIso,
              },
            ],
          }
        }
        return { ok: true, changed }
      } catch (error) {
        return classifyDomainApplyError(file, '$', error, nowIso)
      }
    },
  })

  const disposers: Array<() => void> = []
  if (deps.dataSourceService) {
    disposers.push(
      deps.dataSourceService.onDidChange(() => {
        void sync.syncDomainFromMemory(file)
      }),
    )
  }
  if (deps.cloudService) {
    disposers.push(
      deps.cloudService.onDidChange(() => {
        void sync.syncDomainFromMemory(file)
      }),
    )
  }
  return () => {
    for (const dispose of disposers) dispose()
  }
}
