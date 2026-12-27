import { z } from 'zod'
import {
  APP_ZOOM_LEVEL_MAX,
  APP_ZOOM_LEVEL_MIN,
  AUTO_ACCESS_CHOICES,
  BROWSER_AUTOMATION_MODES,
  BROWSER_SEARCH_ENGINES,
  CLOCK_TIME_ZONES,
  DOWNLOAD_LOCATION_MODES,
  EDITOR_FONT_FAMILY_MAX_LENGTH,
  PERMISSION_MODES,
  SUPPORTED_AGENT_PROVIDERS,
  THEME_SOURCES,
  type AppSettings,
} from './settings-constants'
import { MAX_BINDINGS_PER_COMMAND, MAX_KEYBINDING_OVERRIDES } from './keybindings'
import { storedConnection } from './model-connections'
import { openCodeEfforts } from './opencode'
import { WEB_SEARCH_RESULT_COUNTS } from './web-search/web-search-types'
import { searchPolicySchema } from './ipc/web-search-contract'
import { deskSlot, ownerRuntimeFixed, ownerRuntimeOrder } from './ipc/owner-preferences'
import {
  hostAddressSchema,
  hostAliasSchema,
  hostLinksSchema,
  hostNameSchema,
  hostNoteSchema,
  hostPortSchema,
  hostUserSchema,
} from './ipc/hosts'
import { MAX_HOSTS } from './hosts'
import { bindingSchema } from './ipc/cloud-services'
import { agentRoleDraftSchema } from './ipc/agent-schema'
import { defaultRuntimeModelsSchema } from './agent-model'

export const SETTINGS_GENERAL_FILE = 'general.json'
export const SETTINGS_KEYBINDINGS_FILE = 'keybindings.json'
export const SETTINGS_MODELS_PROVIDERS_FILE = 'models-and-providers.json'
export const SETTINGS_WEB_SEARCH_FILE = 'web-search.json'
export const SETTINGS_MCP_SERVERS_FILE = 'mcp-servers.json'
export const SETTINGS_BOT_DEFAULTS_FILE = 'bot-defaults.json'
export const SETTINGS_REMOTE_HOSTS_FILE = 'remote-and-hosts.json'
export const SETTINGS_DATA_CLOUD_FILE = 'data-and-cloud.json'
export const SETTINGS_ROLES_FILE = 'roles.json'
export const SETTINGS_AGENTS_MD_FILE = 'AGENTS.md'
export const SETTINGS_GITIGNORE_FILE = '.gitignore'

export const SETTINGS_GITIGNORE_START = '# BEGIN CCLink Studio settings excludes v1'
export const SETTINGS_GITIGNORE_END = '# END CCLink Studio settings excludes v1'

export const ALL_DECLARATIVE_SETTINGS_FILES = [
  SETTINGS_GENERAL_FILE,
  SETTINGS_KEYBINDINGS_FILE,
  SETTINGS_MODELS_PROVIDERS_FILE,
  SETTINGS_WEB_SEARCH_FILE,
  SETTINGS_MCP_SERVERS_FILE,
  SETTINGS_BOT_DEFAULTS_FILE,
  SETTINGS_REMOTE_HOSTS_FILE,
  SETTINGS_DATA_CLOUD_FILE,
  SETTINGS_ROLES_FILE,
] as const

export type DeclarativeSettingsFileName = (typeof ALL_DECLARATIVE_SETTINGS_FILES)[number]

const pathString = z.string().max(32_768)

export const keybindingOverridesDeclarativeSchema = z
  .array(
    z
      .object({
        commandId: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
        bindings: z
          .array(
            z
              .object({
                code: z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,31}$/),
                modifiers: z.array(z.enum(['primary', 'control', 'alt', 'shift'])).max(4),
              })
              .strict(),
          )
          .max(MAX_BINDINGS_PER_COMMAND),
      })
      .strict(),
  )
  .max(MAX_KEYBINDING_OVERRIDES)

export const generalDeclarativeSettingsSchema = z
  .object({
    schemaVersion: z.literal(1),
    appearance: z
      .object({
        themeSource: z.enum(THEME_SOURCES),
        appZoomLevel: z.number().finite().min(APP_ZOOM_LEVEL_MIN).max(APP_ZOOM_LEVEL_MAX),
        clockTimeZone: z.enum(CLOCK_TIME_ZONES),
        workbenchName: z.string().max(128),
        workbenchIconFile: z.string().max(256),
      })
      .strict(),
    editor: z
      .object({
        editorFontFamily: z.string().max(EDITOR_FONT_FAMILY_MAX_LENGTH),
        editorFontSize: z.number().finite().int().min(11).max(24),
        editorTabSize: z.number().finite().int().min(1).max(16),
        editorWordWrap: z.boolean(),
        markdownAutoSave: z.boolean(),
        editorLineNumbers: z.boolean(),
        showHiddenFiles: z.boolean(),
      })
      .strict(),
    notifications: z
      .object({
        notifySchedule: z.boolean(),
        notifyCondition: z.boolean(),
        notifyApproval: z.boolean(),
        notifySuccess: z.boolean(),
        notifyFailure: z.boolean(),
        notifyMessage: z.boolean(),
        notifyPreview: z.boolean(),
      })
      .strict(),
    voiceInput: z
      .object({
        voiceInputDeviceId: z.string().max(512),
        voiceInputSilenceTimeoutSec: z.number().finite().int().min(0).max(600),
      })
      .strict(),
    workspace: z
      .object({
        startupWorkspaceTarget: z.enum(['resume', 'default', 'unfiled']),
        updateTrack: z.enum(['stable', 'beta']),
      })
      .strict(),
    browser: z
      .object({
        browserAutomationMode: z.enum(BROWSER_AUTOMATION_MODES),
        defaultZoomMode: z.enum(['fit', 'manual']),
        browserAddressBarAutoHide: z.boolean(),
        browserNightMode: z.boolean().optional(),
        browserSearchEngine: z.enum(BROWSER_SEARCH_ENGINES),
        defaultDeviceMode: z.enum(['desktop', 'mobile']),
        downloadLocationMode: z.enum(DOWNLOAD_LOCATION_MODES),
        customDownloadDirectory: pathString,
      })
      .strict(),
    network: z
      .object({
        networkProxyMode: z.enum(['off', 'manual', 'direct', 'core']),
        networkProxyUrl: z.string().trim().max(512),
        networkProxyBypass: z.string().max(4096),
      })
      .strict(),
    cad: z
      .object({
        cadBackend: z.enum(['none', 'local-freecad', 'managed-freecad', 'occt-experimental']),
        freecadPath: pathString,
        cadCacheEnabled: z.boolean(),
        cadCacheLimitMb: z.number().finite().int().min(128).max(1_048_576),
      })
      .strict(),
    gitBackup: z
      .object({
        gitBackupUsername: z.string().max(256),
      })
      .strict(),
    agent: z
      .object({
        permissionMode: z.enum(PERMISSION_MODES),
        autoProjectAccess: z.enum(AUTO_ACCESS_CHOICES),
        personalSpaceFullAccess: z.boolean(),
        promptSuggestions: z.boolean(),
        disabledAgentToolModules: z.array(z.string().min(1).max(256)).max(128),
        defaultAgentRoleRef: z
          .object({
            roleId: z
              .string()
              .trim()
              .min(1)
              .max(128)
              .regex(/^[A-Za-z0-9._-]+$/),
            version: z.number().int().positive().max(1_000_000),
          })
          .strict(),
        defaultRuntimeModels: defaultRuntimeModelsSchema.default({}),
        claudeRuntimeSource: z.enum(['bundled', 'managed', 'system', 'custom']),
        claudeCodePath: pathString,
        claudeManagedVersion: z
          .string()
          .max(64)
          .regex(/^$|^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/),
      })
      .strict(),
  })
  .strict()

export type GeneralDeclarativeSettings = z.infer<typeof generalDeclarativeSettingsSchema>

export const keybindingsDeclarativeSettingsSchema = z
  .object({
    schemaVersion: z.literal(1),
    macShortcutLayout: z.enum(['pending', 'classic', 'standard']),
    macNewTabTarget: z.enum(['terminal', 'markdown']),
    macShortcutBackup: z
      .object({
        layout: z.enum(['pending', 'classic', 'standard']),
        target: z.enum(['terminal', 'markdown']),
        overrides: keybindingOverridesDeclarativeSchema,
      })
      .strict()
      .nullable(),
    keybindingOverrides: keybindingOverridesDeclarativeSchema,
  })
  .strict()

export type KeybindingsDeclarativeSettings = z.infer<typeof keybindingsDeclarativeSettingsSchema>

export function toGeneralDeclarativeSettings(settings: AppSettings): GeneralDeclarativeSettings {
  return {
    schemaVersion: 1,
    appearance: {
      themeSource: settings.themeSource,
      appZoomLevel: settings.appZoomLevel,
      clockTimeZone: settings.clockTimeZone,
      workbenchName: settings.workbenchName,
      workbenchIconFile: settings.workbenchIconFile,
    },
    editor: {
      editorFontFamily: settings.editorFontFamily,
      editorFontSize: settings.editorFontSize,
      editorTabSize: settings.editorTabSize,
      editorWordWrap: settings.editorWordWrap,
      markdownAutoSave: settings.markdownAutoSave,
      editorLineNumbers: settings.editorLineNumbers,
      showHiddenFiles: settings.showHiddenFiles,
    },
    notifications: {
      notifySchedule: settings.notifySchedule,
      notifyCondition: settings.notifyCondition,
      notifyApproval: settings.notifyApproval,
      notifySuccess: settings.notifySuccess,
      notifyFailure: settings.notifyFailure,
      notifyMessage: settings.notifyMessage,
      notifyPreview: settings.notifyPreview,
    },
    voiceInput: {
      voiceInputDeviceId: settings.voiceInputDeviceId,
      voiceInputSilenceTimeoutSec: settings.voiceInputSilenceTimeoutSec,
    },
    workspace: {
      startupWorkspaceTarget: settings.startupWorkspaceTarget,
      updateTrack: settings.updateTrack,
    },
    browser: {
      browserAutomationMode: settings.browserAutomationMode,
      defaultZoomMode: settings.defaultZoomMode,
      browserAddressBarAutoHide: settings.browserAddressBarAutoHide,
      browserNightMode: settings.browserNightMode,
      browserSearchEngine: settings.browserSearchEngine,
      defaultDeviceMode: settings.defaultDeviceMode,
      downloadLocationMode: settings.downloadLocationMode,
      customDownloadDirectory: settings.customDownloadDirectory,
    },
    network: {
      networkProxyMode: settings.networkProxyMode,
      networkProxyUrl: settings.networkProxyUrl,
      networkProxyBypass: settings.networkProxyBypass,
    },
    cad: {
      cadBackend: settings.cadBackend,
      freecadPath: settings.freecadPath,
      cadCacheEnabled: settings.cadCacheEnabled,
      cadCacheLimitMb: settings.cadCacheLimitMb,
    },
    gitBackup: {
      gitBackupUsername: settings.gitBackupUsername,
    },
    agent: {
      permissionMode: settings.permissionMode,
      autoProjectAccess: settings.autoProjectAccess,
      personalSpaceFullAccess: settings.personalSpaceFullAccess,
      promptSuggestions: settings.promptSuggestions,
      disabledAgentToolModules: [...settings.disabledAgentToolModules],
      defaultAgentRoleRef: { ...settings.defaultAgentRoleRef },
      defaultRuntimeModels: { ...settings.defaultRuntimeModels },
      claudeRuntimeSource: settings.claudeRuntimeSource,
      claudeCodePath: settings.claudeCodePath,
      claudeManagedVersion: settings.claudeManagedVersion,
    },
  }
}

export function flattenGeneralDeclarativeSettings(
  input: GeneralDeclarativeSettings,
): Partial<AppSettings> {
  return {
    ...input.appearance,
    ...input.editor,
    ...input.notifications,
    ...input.voiceInput,
    ...input.workspace,
    ...input.browser,
    ...input.network,
    ...input.cad,
    ...input.gitBackup,
    ...input.agent,
  }
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (typeof left !== typeof right || left === null || right === null) return false
  if (typeof left !== 'object') return false
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => deepEqual(item, right[index]))
  }
  if (Array.isArray(right)) return false
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord)
  const rightKeys = Object.keys(rightRecord)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every(
    (key) => Object.hasOwn(rightRecord, key) && deepEqual(leftRecord[key], rightRecord[key]),
  )
}

export function diffGeneralDeclarativeSettings(
  current: AppSettings,
  parsed: GeneralDeclarativeSettings,
): Partial<AppSettings> {
  const flat = flattenGeneralDeclarativeSettings(parsed)
  const diff: Partial<AppSettings> = {}
  for (const key of Object.keys(flat) as Array<keyof typeof flat>) {
    if (!deepEqual(current[key], flat[key])) {
      ;(diff as Record<string, unknown>)[key] = flat[key]
    }
  }
  return diff
}

export function toKeybindingsDeclarativeSettings(
  settings: AppSettings,
): KeybindingsDeclarativeSettings {
  return {
    schemaVersion: 1,
    macShortcutLayout: settings.macShortcutLayout,
    macNewTabTarget: settings.macNewTabTarget,
    macShortcutBackup: settings.macShortcutBackup
      ? {
          layout: settings.macShortcutBackup.layout,
          target: settings.macShortcutBackup.target,
          overrides: settings.macShortcutBackup.overrides.map((override) => ({
            commandId: override.commandId,
            bindings: override.bindings.map((binding) => ({
              code: binding.code,
              modifiers: [...binding.modifiers],
            })),
          })),
        }
      : null,
    keybindingOverrides: settings.keybindingOverrides.map((override) => ({
      commandId: override.commandId,
      bindings: override.bindings.map((binding) => ({
        code: binding.code,
        modifiers: [...binding.modifiers],
      })),
    })),
  }
}

export function diffKeybindingsDeclarativeSettings(
  current: AppSettings,
  parsed: KeybindingsDeclarativeSettings,
): Partial<AppSettings> {
  const flat: Pick<
    AppSettings,
    'macShortcutLayout' | 'macNewTabTarget' | 'macShortcutBackup' | 'keybindingOverrides'
  > = {
    macShortcutLayout: parsed.macShortcutLayout,
    macNewTabTarget: parsed.macNewTabTarget,
    macShortcutBackup: parsed.macShortcutBackup,
    keybindingOverrides: parsed.keybindingOverrides,
  }
  const diff: Partial<AppSettings> = {}
  for (const key of Object.keys(flat) as Array<keyof typeof flat>) {
    if (!deepEqual(current[key], flat[key])) {
      ;(diff as Record<string, unknown>)[key] = flat[key]
    }
  }
  return diff
}

export const GENERAL_FIELD_PATHS: Readonly<Record<string, string>> = {
  themeSource: 'appearance.themeSource',
  appZoomLevel: 'appearance.appZoomLevel',
  clockTimeZone: 'appearance.clockTimeZone',
  workbenchName: 'appearance.workbenchName',
  workbenchIconFile: 'appearance.workbenchIconFile',
  editorFontFamily: 'editor.editorFontFamily',
  editorFontSize: 'editor.editorFontSize',
  editorTabSize: 'editor.editorTabSize',
  editorWordWrap: 'editor.editorWordWrap',
  markdownAutoSave: 'editor.markdownAutoSave',
  editorLineNumbers: 'editor.editorLineNumbers',
  showHiddenFiles: 'editor.showHiddenFiles',
  notifySchedule: 'notifications.notifySchedule',
  notifyCondition: 'notifications.notifyCondition',
  notifyApproval: 'notifications.notifyApproval',
  notifySuccess: 'notifications.notifySuccess',
  notifyFailure: 'notifications.notifyFailure',
  notifyMessage: 'notifications.notifyMessage',
  notifyPreview: 'notifications.notifyPreview',
  voiceInputDeviceId: 'voiceInput.voiceInputDeviceId',
  voiceInputSilenceTimeoutSec: 'voiceInput.voiceInputSilenceTimeoutSec',
  startupWorkspaceTarget: 'workspace.startupWorkspaceTarget',
  updateTrack: 'workspace.updateTrack',
  browserAutomationMode: 'browser.browserAutomationMode',
  defaultZoomMode: 'browser.defaultZoomMode',
  browserAddressBarAutoHide: 'browser.browserAddressBarAutoHide',
  browserNightMode: 'browser.browserNightMode',
  browserSearchEngine: 'browser.browserSearchEngine',
  defaultDeviceMode: 'browser.defaultDeviceMode',
  downloadLocationMode: 'browser.downloadLocationMode',
  customDownloadDirectory: 'browser.customDownloadDirectory',
  networkProxyMode: 'network.networkProxyMode',
  networkProxyUrl: 'network.networkProxyUrl',
  networkProxyBypass: 'network.networkProxyBypass',
  cadBackend: 'cad.cadBackend',
  freecadPath: 'cad.freecadPath',
  cadCacheEnabled: 'cad.cadCacheEnabled',
  cadCacheLimitMb: 'cad.cadCacheLimitMb',
  gitBackupUsername: 'gitBackup.gitBackupUsername',
  permissionMode: 'agent.permissionMode',
  autoProjectAccess: 'agent.autoProjectAccess',
  personalSpaceFullAccess: 'agent.personalSpaceFullAccess',
  promptSuggestions: 'agent.promptSuggestions',
  disabledAgentToolModules: 'agent.disabledAgentToolModules',
  defaultAgentRoleRef: 'agent.defaultAgentRoleRef',
  defaultRuntimeModels: 'agent.defaultRuntimeModels',
  claudeRuntimeSource: 'agent.claudeRuntimeSource',
  claudeCodePath: 'agent.claudeCodePath',
  claudeManagedVersion: 'agent.claudeManagedVersion',
}

export const SETTINGS_USER_NOTES_START = '<!-- USER-NOTES-START -->'
export const SETTINGS_USER_NOTES_END = '<!-- USER-NOTES-END -->'

// ─── Phase 2 Domain Declarative Schemas ─────────────────────────────────────

export const modelsAndProvidersDeclarativeSchema = z
  .object({
    schemaVersion: z.literal(1),
    connections: z.array(storedConnection).max(64),
    legacyClaude: z
      .object({
        provider: z.enum(SUPPORTED_AGENT_PROVIDERS),
        apiBaseUrl: z.string().trim().max(2048),
        modelName: z.string().trim().max(256),
        apiFormat: z.literal('anthropic'),
      })
      .strict(),
    openCodePreferences: z
      .object({
        model: z
          .string()
          .trim()
          .min(1)
          .max(128)
          .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/[\]-]{0,127}$/),
        effort: z.enum(openCodeEfforts),
      })
      .strict()
      .nullable(),
  })
  .strict()

export type ModelsAndProvidersDeclarativeSettings = z.infer<
  typeof modelsAndProvidersDeclarativeSchema
>

const webSearchProviderDeclarativeSchema = z
  .object({
    enabled: z.boolean(),
    keyless: z.boolean(),
    credentialId: z.string().trim().min(1).max(128).nullable(),
  })
  .strict()

export const webSearchDeclarativeSettingsSchema = z
  .object({
    schemaVersion: z.literal(1),
    enabled: z.boolean(),
    keySource: z.enum(['agent', 'own']),
    monthlyLimit: z.number().int().min(0).max(1_000_000),
    resultCount: z
      .number()
      .int()
      .refine(
        (value): value is (typeof WEB_SEARCH_RESULT_COUNTS)[number] =>
          (WEB_SEARCH_RESULT_COUNTS as readonly number[]).includes(value),
        '联网搜索单次返回条数仅支持 5、10 或 20',
      ),
    backends: z
      .object({
        codex: z.boolean(),
        claudeCode: z.boolean(),
        opencode: z.boolean().optional(),
        agy: z.boolean().optional(),
        owner: z.boolean(),
      })
      .strict(),
    policy: searchPolicySchema,
    deepseekEnabled: z.boolean(),
    providers: z
      .object({
        deepseek: webSearchProviderDeclarativeSchema,
        you: webSearchProviderDeclarativeSchema,
        tavily: webSearchProviderDeclarativeSchema,
        exa: webSearchProviderDeclarativeSchema,
        doubao: webSearchProviderDeclarativeSchema,
      })
      .strict(),
  })
  .strict()

export type WebSearchDeclarativeSettings = z.infer<typeof webSearchDeclarativeSettingsSchema>

export const mcpServerDeclarativeEntrySchema = z
  .object({
    serverId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'MCP serverId 格式无效'),
    name: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/, 'MCP 名称格式无效')
      .refine((name) => name !== 'cclink_studio', '不允许使用保留名称 "cclink_studio"'),
    transport: z.enum(['stdio', 'http', 'sse']),
    command: z.string().min(1).max(32_768).optional(),
    args: z.array(z.string().max(8_192)).max(128).optional(),
    url: z.string().min(1).max(32_768).optional(),
    enabled: z.boolean(),
    enabledRoots: z.array(z.string().min(1).max(8_192)).max(128).optional(),
    credentialRef: z
      .object({
        credentialId: z.string().min(1).max(256),
        revision: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
      })
      .strict()
      .optional(),
  })
  .strict()

export const mcpServersDeclarativeSchema = z
  .object({
    schemaVersion: z.literal(2),
    servers: z.array(mcpServerDeclarativeEntrySchema).max(64),
  })
  .strict()

export type McpServersDeclarativeSettings = z.infer<typeof mcpServersDeclarativeSchema>

export const botDefaultsRootDeclarativeSchema = z
  .object({
    id: z.string().uuid(),
    label: z.string().trim().min(1).max(200),
    path: z.string().min(1).max(32_768),
  })
  .strict()

export const botDefaultsDeclarativeSchema = z
  .object({
    schemaVersion: z.literal(1),
    deskSlot: deskSlot,
    sources: z
      .object({
        github: z.boolean(),
        docs: z.boolean(),
        thirdParty: z.boolean(),
      })
      .strict(),
    reminders: z
      .object({
        topbarCount: z.boolean(),
      })
      .strict(),
    runtimes: ownerRuntimeOrder,
    runtimeFixed: ownerRuntimeFixed,
    webLimit: z.number().int().min(1).max(200),
    roots: z.array(botDefaultsRootDeclarativeSchema).max(32),
  })
  .strict()

export type BotDefaultsDeclarativeSettings = z.infer<typeof botDefaultsDeclarativeSchema>

export const sshHostDeclarativeSchema = z
  .object({
    id: z.string().uuid(),
    name: hostNameSchema,
    source: z.enum(['manual', 'ssh-config']),
    alias: hostAliasSchema.optional(),
    address: hostAddressSchema,
    port: hostPortSchema,
    user: hostUserSchema.optional(),
    auth: z.enum(['key', 'password']),
    credentialId: z.string().max(128).nullable().optional(),
    lan: z.boolean(),
    production: z.boolean(),
    allowAi: z.boolean(),
    note: hostNoteSchema,
    links: hostLinksSchema,
  })
  .strict()

export const codexHostPolicySchema = z.preprocess(
  (value) => {
    if (
      value &&
      typeof value === 'object' &&
      'allowAi' in value &&
      typeof value.allowAi === 'boolean' &&
      !('blockAi' in value)
    ) {
      const { allowAi: _obsolete, ...rest } = value
      return { ...rest, blockAi: false }
    }
    return value
  },
  z.strictObject({
    blockAi: z.boolean(),
    production: z.boolean(),
    note: hostNoteSchema.optional(),
  }),
)

export const codexHostDeclarativeMachineSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(64),
    origin: z.string().min(1).max(512),
    originKind: z.enum(['loopback', 'lan', 'tailscale', 'https', 'relay-v2']),
    policy: codexHostPolicySchema,
  })
  .strict()

export const remoteAndHostsDeclarativeSchema = z
  .object({
    schemaVersion: z.literal(1),
    sshHosts: z.array(sshHostDeclarativeSchema).max(MAX_HOSTS),
    codexHostMachines: z.array(codexHostDeclarativeMachineSchema).max(64),
  })
  .strict()

export type RemoteAndHostsDeclarativeSettings = z.infer<typeof remoteAndHostsDeclarativeSchema>

const fieldNamesListSchema = z.array(z.string().trim().min(1).max(256)).max(64).optional()

const dataSourceFieldMappingDeclarativeSchema = z
  .object({
    title: fieldNamesListSchema,
    content: fieldNamesListSchema,
    sourceUrl: fieldNamesListSchema,
    author: fieldNamesListSchema,
    publishedAt: fieldNamesListSchema,
    collectedAt: fieldNamesListSchema,
    updatedAt: fieldNamesListSchema,
    tags: fieldNamesListSchema,
  })
  .strict()

export const dataSourceDeclarativeEntrySchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/, '数据源 ID 格式无效'),
    type: z.literal('elasticsearch'),
    scope: z.enum(['workspace', 'global']),
    name: z.string().trim().min(1).max(128),
    endpoint: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .refine(
        (val) => /^https?:\/\//i.test(val),
        '数据源 endpoint 必须以 http:// 或 https:// 开头',
      ),
    defaultCollection: z.string().trim().min(1).max(256).optional(),
    authRef: z.string().trim().min(1).max(256).optional(),
    readOnly: z.boolean(),
    timeoutMs: z.number().int().min(1000).max(60_000).optional(),
    maxRows: z.number().int().min(1).max(500).optional(),
    fieldMapping: dataSourceFieldMappingDeclarativeSchema.optional(),
  })
  .strict()

export const cloudBindingDeclarativeEntrySchema = z
  .object({
    root: z.string().min(1).max(4096),
    directory: z.string().max(4096),
    binding: bindingSchema,
  })
  .strict()

export const dataAndCloudDeclarativeSchema = z
  .object({
    schemaVersion: z.literal(1),
    dataSources: z.array(dataSourceDeclarativeEntrySchema).max(128),
    cloudBindings: z.array(cloudBindingDeclarativeEntrySchema).max(256),
  })
  .strict()

export type DataAndCloudDeclarativeSettings = z.infer<typeof dataAndCloudDeclarativeSchema>

const roleIdDeclarativeSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, '角色标识格式无效')

export const roleVersionDeclarativeSchema = agentRoleDraftSchema
  .extend({
    roleId: roleIdDeclarativeSchema,
    version: z.number().int().positive().max(1_000_000),
    source: z.enum(['local', 'imported']),
    createdAt: z.number().finite().nonnegative(),
  })
  .strict()

export const roleRecordDeclarativeSchema = z
  .object({
    roleId: roleIdDeclarativeSchema,
    archived: z.boolean(),
    versions: z.array(roleVersionDeclarativeSchema).min(1).max(256),
  })
  .strict()

export const rolesDeclarativeSchema = z
  .object({
    schemaVersion: z.literal(1),
    roles: z.array(roleRecordDeclarativeSchema).max(256),
  })
  .strict()

export type RolesDeclarativeSettings = z.infer<typeof rolesDeclarativeSchema>

export function buildSettingsGitignoreContent(existingContent = ''): string {
  const managedBlock = [
    SETTINGS_GITIGNORE_START,
    '/.cclink-studio/*',
    '!/.cclink-studio/workspace-settings.json',
    '/.settings-sync-*.tmp',
    '.DS_Store',
    '*.bak',
    SETTINGS_GITIGNORE_END,
  ].join('\n')
  const start = existingContent.indexOf(SETTINGS_GITIGNORE_START)
  const end = existingContent.indexOf(SETTINGS_GITIGNORE_END)
  if (start >= 0 && end > start) {
    const after = end + SETTINGS_GITIGNORE_END.length
    return `${existingContent.slice(0, start)}${managedBlock}${existingContent.slice(after)}`
  }
  const prefix =
    existingContent && !existingContent.endsWith('\n') ? `${existingContent}\n` : existingContent
  return `${prefix}${managedBlock}\n`
}

export function buildSettingsAgentsMarkdown(existingContent?: string): string {
  let userNotes = '在此记录你的个人配置偏好备注，Studio 更新说明模板时会保留本区块内容。'
  if (existingContent) {
    const startIdx = existingContent.indexOf(SETTINGS_USER_NOTES_START)
    const endIdx = existingContent.indexOf(SETTINGS_USER_NOTES_END)
    if (startIdx >= 0 && endIdx > startIdx) {
      const extracted = existingContent
        .slice(startIdx + SETTINGS_USER_NOTES_START.length, endIdx)
        .trim()
      if (extracted) userNotes = extracted
    }
  }

  return `# CCLink Studio 设置空间（声明式配置目录）

本目录（\`~/CCLink Studio/设置\`）是 CCLink Studio 的第 5 个固定能力空间（ADR 0094）。
你（设置 Agent）可直接读取并编辑本目录下的 9 个声明式 JSON 文件；主进程通过严格 Schema 与安全守卫校验后**实时热更新内存状态与左侧设置界面**，无需重启应用。

## 受管声明文件与核心字段契约（9 项）

1. \`general.json\`（\`schemaVersion: 1\`）
   - \`appearance\`：\`themeSource\`（\`"dark" | "light" | "system"\`）、\`appZoomLevel\`（\`-5\` 至 \`5\`）、\`clockTimeZone\`；\`workbenchName\` 与 \`workbenchIconFile\` 仅限外观面板修改。
   - \`editor\`：\`editorFontFamily\`、\`editorFontSize\`（整数 \`11\`–\`24\`）、\`editorTabSize\`（\`1\`–\`16\`）、\`editorWordWrap\`、\`markdownAutoSave\`、\`editorLineNumbers\`、\`showHiddenFiles\`。
   - \`notifications\` / \`voiceInput\` / \`workspace\`（\`startupWorkspaceTarget\`: \`"resume" | "default" | "unfiled"\`，\`updateTrack\`: \`"stable" | "beta"\`）。
   - \`browser\`：\`browserAutomationMode\`（\`"on-demand" | "legacy-cdp"\`）、\`defaultZoomMode\`（\`"fit" | "manual"\`）、\`browserAddressBarAutoHide\`、\`browserNightMode\`（网页夜览，布尔值）、\`browserSearchEngine\`、\`defaultDeviceMode\`（\`"desktop" | "mobile"\`）、\`downloadLocationMode\`（\`"system" | "custom" | "ask"\`）；\`customDownloadDirectory\` 仅限系统文件夹选择器修改。
   - \`network\`：\`networkProxyMode\`（\`"off" | "manual" | "direct" | "core"\`）、\`networkProxyUrl\`、\`networkProxyBypass\`。
   - \`cad\` / \`gitBackup\`（\`gitBackupUsername\`）。
   - \`agent\`：\`permissionMode\`（\`"strict" | "auto" | "full"\`，仅允许向更严格档位收窄）、\`autoProjectAccess\`（\`"workspace" | "machine" | "migrated"\`）、\`personalSpaceFullAccess\`、\`promptSuggestions\`、\`disabledAgentToolModules\`（仅允许追加禁用项）、\`defaultAgentRoleRef\`（\`{ roleId, version }\`）、\`defaultRuntimeModels\`（各本机算力位默认模型偏好）、\`claudeRuntimeSource\`（\`"managed" | "system" | "custom" | "bundled"\`）、\`claudeCodePath\`、\`claudeManagedVersion\`。
2. \`keybindings.json\`（\`schemaVersion: 1\`）
   - \`macShortcutLayout\`（\`"standard" | "classic" | "pending"\`）、\`macNewTabTarget\`（\`"terminal" | "markdown"\`）、\`macShortcutBackup\`、\`keybindingOverrides\`（\`Array<{ commandId, bindings: Array<{ code, modifiers }> }\>\`，其中 \`modifiers\` 取自 \`"primary" | "control" | "alt" | "shift"\`）。
3. \`models-and-providers.json\`（\`schemaVersion: 1\`）
   - \`connections\`：已保存账户的 \`label\`、已验证 \`models\`（只读校验列表）及 \`bindings\`（\`claude\` / \`opencode\` / \`search\` 的 \`model\`、\`effort\`、\`preferred\`、\`generation\`）；其中 \`effort\` 对 \`claude\`/\`search\` 固定为 \`"default"\`，对 OpenAI \`opencode\` 支持 \`"default" | "low" | "medium" | "high" | "xhigh"\`，对 DeepSeek \`opencode\` 支持 \`"default" | "on" | "off"\`。
   - \`legacyClaude\`（\`provider\`、\`apiBaseUrl\`、\`modelName\`、\`apiFormat: "anthropic"\`）与 \`openCodePreferences\`（\`{ model, effort } | null\`）。
4. \`web-search.json\`（\`schemaVersion: 1\`）
   - \`enabled\`、\`keySource\`（\`"agent" | "own"\`）、\`monthlyLimit\`（\`0\`–\`1000000\`）、\`resultCount\`（\`5 | 10 | 20\`）、\`backends\`（\`codex\`、\`claudeCode\`、\`opencode\`、\`agy\`、\`owner\`）。
   - \`policy\`：\`strategy\`（\`"single" | "priority" | "parallel" | "agent"\`）、\`single\`、\`order\`（必须无重复包含全部 5 个服务 \`["deepseek", "you", "tavily", "exa", "doubao"]\`）、\`concurrency\`（\`1\`–\`5\`）。
   - \`deepseekEnabled\` 与 \`providers\`（仅已在界面完成在线验证的搜索源可设为 \`enabled: true\`；24 个月调用统计账本保存在 \`userData\`）。
5. \`mcp-servers.json\`（\`schemaVersion: 2\`）
   - \`servers\`：\`Array<{ serverId, name, transport: "stdio" | "http" | "sse", command?, args?, url?, enabled, enabledRoots?, credentialRef? }>\`（可新增 \`enabled: false, enabledRoots: []\` 的无凭据服务，或编辑未启用项目服务的参数）。
6. \`bot-defaults.json\`（\`schemaVersion: 1\`）
   - \`deskSlot\`（\`"local/codex" | "local/claude-code"\`）、\`sources\`（\`github\`、\`docs\`、\`thirdParty\`）、\`reminders.topbarCount\`、\`webLimit\`（\`1\`–\`200\`）。
   - \`runtimes\`（\`coordinate\` 与 \`research\` 算力位优先级数组，可选本机算力位 \`"local/codex" | "local/claude-code" | "local/antigravity"\`）与 \`runtimeFixed\`（\`coordinate\`、\`research\` 布尔值）。
   - \`roots\`：仅允许修改已有参考目录的 \`label\` 或移除条目，新增目录路径必须走系统文件夹选择器。
7. \`remote-and-hosts.json\`（\`schemaVersion: 1\`）
   - \`sshHosts\`：支持维护主机 \`name\`、\`port\`、\`user\`、\`lan\`、\`note\`、\`links\`，以及收紧 \`allowAi: false\` 或开启 \`production: true\`（新增主机须保持 \`allowAi: false\`、\`source: "manual"\`）。
   - \`codexHostMachines\`：支持修改已配对主机 \`name\`、\`policy.note\`，以及收紧 \`policy.blockAi: true\` 或开启 \`policy.production: true\`。
8. \`data-and-cloud.json\`（\`schemaVersion: 1\`）
   - \`dataSources\`：只读 Elasticsearch 数据源声明（强制 \`readOnly: true\`，\`scope: "workspace" | "global"\`，\`timeoutMs: 1000..60000\`，\`maxRows: 1..500\`）。
   - \`cloudBindings\`：支持修改已绑定 Cloudflare 资源的显示 \`binding.alias\`、\`binding.environment\`（\`"staging" | "production"\`）或移除非部署中的绑定。
9. \`roles.json\`（\`schemaVersion: 1\`）
   - \`roles\`：本地自定义角色列表 \`Array<{ roleId, archived, versions }>\`；每个版本需包含 \`roleId\`、递增整数 \`version\`、\`source\`（\`"local" | "imported"\`）、\`createdAt\`、\`label\`、\`description\`、\`icon\`（\`"assistant" | "challenger" | "fact-checker" | "product" | "architect" | "governance" | "rights"\`）、非空 \`goals\`/\`instructions\`/\`boundaries\`、\`suitableFor\`、\`unsuitableFor\`、\`examples\`、\`recommendedSkillRefs\` 及可选 \`soulMarkdown\`（禁止内嵌 HTML 脚本或远程图片）。内置角色只读不可覆盖。

## 安全与权限红线（主进程与 Git 双重强制拦截）

1. **零明文凭证（\`SECRET_DETECTED_IN_DECLARATIVE_FILE\`）**：
   - 所有第三方凭证值均保存在受保护的 \`userData\` 目录，本目录只允许保留不透明引用 ID（如 \`credentialId\`、\`credentialRef\`、\`authRef\`）。
   - 严禁在任何 JSON 或 Markdown 文件中写入敏感凭证键名（包括 \`apiKey\`、\`token\`、\`secret\`、\`password\` 及外部 MCP 的 \`env\`/\`headers\`）或真实凭据串；主进程热同步与 Studio Git 提交/推送门禁均会直接拦截。需要录入或更换凭据时，请引导用户在左侧设置界面操作。
2. **防静默扩权（\`PRIVILEGE_ESCALATION_BLOCKED\`）**：
   - 凡涉及授予新本机目录访问权（自定义下载目录、Bot \`roots\` 新路径、MCP \`enabledRoots\` 新项目、新云服务目录绑定）、调高 Agent 权限档位、开启全机访问、解禁已禁用工具模块、开启 SSH \`allowAi\`、解除 CodexHost \`blockAi\`（撤销记录不在设置文件中）、解除 \`production\` 保护或更改已绑凭据数据源 \`endpoint\`，均必须由用户本人在 Studio 界面确认；向更严格方向收窄可直接改文件即时生效。
3. **错误现场保留与排障恢复**：
   - 当文件存在 JSON 语法错误、Schema 不匹配或触发安全拦截时，主进程会保持上次合法运行态且**绝不覆盖你编辑的文件**；设置页顶部横幅与「运行状态与诊断」会列出精确文件名与字段路径，修正保存后立即恢复同步（用户也可在界面显式点击「恢复为当前生效配置」重写该文件）。
   - 本目录若初始化 Git 仓库，\`.cclink-studio/state/\` 会话记录与临时文件已默认排除，切勿强制暂存。

${SETTINGS_USER_NOTES_START}
${userNotes}
${SETTINGS_USER_NOTES_END}
`
}
