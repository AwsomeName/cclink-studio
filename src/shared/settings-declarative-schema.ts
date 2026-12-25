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

export const codexHostDeclarativeMachineSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(64),
    origin: z.string().min(1).max(512),
    originKind: z.enum(['loopback', 'lan', 'tailscale', 'https', 'relay-v2']),
    policy: z
      .object({
        allowAi: z.boolean(),
        production: z.boolean(),
        note: hostNoteSchema.optional(),
      })
      .strict(),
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

本目录（\`~/CCLink Studio/设置\`）是 CCLink Studio 的固定设置能力空间（ADR 0094）。
你（设置 Agent）可以直接读取并修改本目录下的声明式配置文件；主进程校验通过后会**实时热更新内存状态与左侧设置界面**，无需重启应用。

## 文件职责

- \`general.json\`：外观主题（\`appearance.themeSource\`: \`"dark" | "light" | "system"\`）、界面缩放（\`-5\` 至 \`5\`）、时区、编辑器（字号 \`11\`–\`24\`、字体、Tab 宽度、自动换行、自动保存、行号、隐藏文件）、通知偏好、语音输入、启动工作空间、浏览器、网络代理、CAD 后端、GitHub 备份用户名及 Agent 基础运行偏好。
- \`keybindings.json\`：macOS 快捷键布局（\`"standard" | "classic" | "pending"\`）、新标签目标（\`"terminal" | "markdown"\`）与自定义快捷键覆盖表 \`keybindingOverrides\`。
- \`models-and-providers.json\`：服务商连接非敏感元数据（账户标签 \`label\`、已验证模型列表 \`models\`、Claude / OpenCode / Search 用途绑定 \`bindings\` 与推理强度 \`effort\`）、内置 Claude 旧版连接参数与 OpenCode 默认模型偏好；真实 API Key 按连接 \`id\` 留守 \`userData\` 凭证库。
- \`web-search.json\`：联网搜索总开关、密钥来源、月度上限 \`monthlyLimit\`、单次结果条数（\`5 | 10 | 20\`）、各 Agent 后端访问开关 \`backends\`、多源路由策略 \`policy\`（\`"single" | "priority" | "parallel" | "agent"\` 及 \`order\` 排序）与各搜索源开关；24 个月 \`usage\` 用量账本与在线验证时间戳留守 \`userData/web-search/state.json\`。
- \`mcp-servers.json\`：外部 MCP 服务器非敏感声明（\`serverId\`、\`name\`、\`transport\`、\`command\`、\`args\`、\`url\`、\`enabled\`、\`enabledRoots\` 及不透明的 \`credentialRef\`）；敏感环境变量 \`env\` 与请求头 \`headers\` 严禁写入本文件。
- \`bot-defaults.json\`：Bot 全局默认主对话算力位 \`deskSlot\`、信息源开关 \`sources\`、顶栏提醒开关、统筹/检索算力位优先级 \`runtimes\`、固定开关 \`runtimeFixed\`、单事务联网上限 \`webLimit\`，以及已登记参考目录投影 \`roots\`。
- \`remote-and-hosts.json\`：SSH 主机非敏感清单 \`sshHosts\` 与已配对 CodexHost 主机非敏感元数据 \`codexHostMachines\`（名称、备注、端口、AI 访问与生产环境策略）；SSH 密码与 CodexHost 访问 \`token\` 留守 \`userData\`。
- \`data-and-cloud.json\`：只读数据源连接声明 \`dataSources\`（强制 \`readOnly: true\`，凭证按 \`authRef\` 引用）与项目 Cloudflare 服务绑定声明 \`cloudBindings\`（部署流水 \`history\`、实时观测 \`last\` 与审批票据留守 \`userData\`）。
- \`roles.json\`：本地创建或导入的自定义 Agent 角色库（含角色职责、边界、推荐技能引用与 \`soulMarkdown\` 正文，内置角色只读不落盘）。

## 安全与权限红线（主进程强制拦截）

1. **严禁写入任何明文密钥或令牌（\`SECRET_DETECTED_IN_DECLARATIVE_FILE\`）**：
   - API Key、Access/Refresh Token、SSH 密码、数据库密码、外部 MCP 的 \`env\`/\`headers\`、CodexHost 令牌、代理订阅链接与 Cookie 全部保存在受保护的 \`userData\` 凭证库中，永不进入本目录。
   - 若文件内出现敏感字段（如 \`apiKey\`、\`token\`、\`password\`、\`secret\`、MCP \`env\`/\`headers\`）或疑似密钥文本（如 \`sk-*\`、\`ghp_*\`、\`Bearer \`、PEM 私钥、带认证 URL），主进程将拒绝加载该文件并保持原运行态。遇到需要配置密钥的操作，请引导用户在左侧设置界面中填写。
2. **严禁通过改写文件静默扩权（\`PRIVILEGE_ESCALATION_BLOCKED\`）**：
   - 本机路径与外观类：\`browser.customDownloadDirectory\`、\`appearance.workbenchName\`、\`appearance.workbenchIconFile\`、\`bot-defaults.json\` 新增或更改 \`roots[].path\`（须系统选择器校验 \`dev/ino\`）、\`mcp-servers.json\` 新增 \`enabledRoots\` 或篡改已授权项目的启动命令/地址、\`data-and-cloud.json\` 新增本地项目云绑定或篡改已绑凭证数据源的 \`endpoint\`，均必须在设置界面操作。
   - 权限与生产保护类：提高 \`agent.permissionMode\`（如 \`strict → auto/full\`）、将 \`agent.autoProjectAccess\` 设为 \`"machine"\`、开启 \`agent.personalSpaceFullAccess\`、恢复已禁用的 \`agent.disabledAgentToolModules\`、将主机或 CodexHost 的 \`allowAi\` 从 \`false\` 改为 \`true\`、将 \`production\` 从 \`true\` 改为 \`false\`、或将数据源 \`readOnly\` 改为 \`false\`，必须由用户本人在 Studio 界面确认；向更严格方向收窄可直接修改文件生效。
3. **错误不覆盖保护**：
   - 当 JSON 语法或字段值不合法时，主进程不会覆盖你的修改，并会在设置页顶部与「运行状态与诊断」输出精确字段路径与原因，修正后保存即可恢复同步。

${SETTINGS_USER_NOTES_START}
${userNotes}
${SETTINGS_USER_NOTES_END}
`
}
