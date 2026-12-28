import { z } from 'zod'
import type { AppSettings } from '../settings-constants'
import { DECLARATIVE_SETTINGS_FILE_NAMES, type DeclarativeSettingsFileName } from './settings'
import {
  APP_ZOOM_LEVEL_MAX,
  APP_ZOOM_LEVEL_MIN,
  BROWSER_AUTOMATION_MODES,
  BROWSER_SEARCH_ENGINES,
  DOWNLOAD_LOCATION_MODES,
  CLOCK_TIME_ZONES,
  EDITOR_FONT_FAMILY_MAX_LENGTH,
  PERMISSION_MODES,
  AUTO_ACCESS_CHOICES,
  SUPPORTED_AGENT_PROVIDERS,
  THEME_SOURCES,
} from '../settings-constants'
import { MAX_BINDINGS_PER_COMMAND, MAX_KEYBINDING_OVERRIDES } from '../keybindings'
import { runtimeOrdersSchema } from '../runtime-order'
import { defaultRuntimeModelsSchema } from '../agent-model'

const downloadDirectoryArgs = z.tuple([])
export function parseDownloadDirectoryArgs(args: unknown[]): [] {
  return downloadDirectoryArgs.parse(args)
}

const shortString = z.string().max(4096)
const pathString = z.string().max(32_768)

const overridesSchema = z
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

const settingsUpdateSchema = z
  .object({
    componentSetupPageSeenVersion: z.number().int().min(0).max(1_000),
    updateTrack: z.enum(['stable', 'beta']),
    agentEngine: z.literal('local-claude-code'),
    backendType: z.literal('claude-code'),
    permissionMode: z.enum(PERMISSION_MODES),
    autoProjectAccess: z.enum(AUTO_ACCESS_CHOICES),
    promptSuggestions: z.boolean(),
    personalSpaceFullAccess: z.boolean(),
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
    defaultRuntimeModels: defaultRuntimeModelsSchema,
    runtimeOrders: runtimeOrdersSchema,
    claudeRuntimeSource: z.enum(['bundled', 'managed', 'system', 'custom']),
    claudeCodePath: pathString,
    claudeManagedVersion: z
      .string()
      .max(64)
      .regex(/^$|^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/),
    browserAutomationMode: z.enum(BROWSER_AUTOMATION_MODES),
    defaultZoomMode: z.enum(['fit', 'manual']),
    browserAddressBarAutoHide: z.boolean(),
    browserNightMode: z.boolean(),
    tabTwoRowsMigrated: z.boolean(),
    tabTwoRowsNoticePending: z.boolean(),
    downloadLocationMode: z.enum(DOWNLOAD_LOCATION_MODES),
    browserSearchEngine: z.enum(BROWSER_SEARCH_ENGINES),
    defaultDeviceMode: z.enum(['desktop', 'mobile']),
    provider: z.enum(SUPPORTED_AGENT_PROVIDERS),
    apiFormat: z.literal('anthropic'),
    apiBaseUrl: shortString,
    modelName: shortString,
    cadBackend: z.enum(['none', 'local-freecad', 'managed-freecad', 'occt-experimental']),
    freecadPath: pathString,
    cadCacheEnabled: z.boolean(),
    cadCacheLimitMb: z.number().finite().int().min(128).max(1_048_576),
    editorFontFamily: z.string().max(EDITOR_FONT_FAMILY_MAX_LENGTH),
    editorFontSize: z.number().finite().min(6).max(96),
    editorTabSize: z.number().finite().int().min(1).max(16),
    editorWordWrap: z.boolean(),
    markdownAutoSave: z.boolean(),
    editorLineNumbers: z.boolean(),
    voiceInputDeviceId: z.string().max(512),
    voiceInputSilenceTimeoutSec: z.number().finite().int().min(0).max(600),
    notifySchedule: z.boolean(),
    notifyCondition: z.boolean(),
    notifyApproval: z.boolean(),
    notifySuccess: z.boolean(),
    notifyFailure: z.boolean(),
    notifyMessage: z.boolean(),
    notifyPreview: z.boolean(),
    clockTimeZone: z.enum(CLOCK_TIME_ZONES),
    themeSource: z.enum(THEME_SOURCES),
    appZoomLevel: z.number().finite().min(APP_ZOOM_LEVEL_MIN).max(APP_ZOOM_LEVEL_MAX),
    recentWorkspacePaths: z.array(pathString).max(100),
    startupWorkspaceTarget: z.enum(['resume', 'default', 'unfiled']),
    gitBackupUsername: z.string().max(256),
    showHiddenFiles: z.boolean(),
    networkProxyMode: z.enum(['off', 'manual', 'direct', 'core']),
    networkProxyUrl: z.string().trim().max(512),
    networkProxyBypass: z.string().max(4096),
    macShortcutLayout: z.enum(['pending', 'classic', 'standard']),
    macNewTabTarget: z.enum(['terminal', 'markdown']),
    macShortcutBackup: z
      .object({
        layout: z.enum(['pending', 'classic', 'standard']),
        target: z.enum(['terminal', 'markdown']),
        overrides: overridesSchema,
      })
      .strict()
      .nullable(),
    keybindingOverrides: overridesSchema,
  })
  .strict()
  .partial()

const settingsSecretKeySchema = z.enum(['apiKey', 'codexApiKey', 'meshyApiKey'])
const settingsSecretValueSchema = z.string().max(8192)
const claudeRuntimeSelectionSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('bundled') }).strict(),
  z
    .object({
      source: z.literal('managed'),
      version: z
        .string()
        .min(1)
        .max(64)
        .regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/),
    })
    .strict(),
  z.object({ source: z.literal('system') }).strict(),
  z.object({ source: z.literal('custom'), customPath: pathString }).strict(),
])
const settingsKeys = new Set<string>([
  ...settingsUpdateSchema.keyof().options,
  'apiKey',
  'codexApiKey',
  'meshyApiKey',
])
const settingsKeySchema = z.custom<keyof AppSettings>(
  (value) => typeof value === 'string' && settingsKeys.has(value),
  'Unknown settings key',
)

export function parseSettingsUpdate(value: unknown): Partial<AppSettings> {
  return settingsUpdateSchema.parse(value) as Partial<AppSettings>
}

export function parseSettingsSecretKey(value: unknown): 'apiKey' | 'codexApiKey' | 'meshyApiKey' {
  return settingsSecretKeySchema.parse(value)
}

export function parseSettingsSecretValue(value: unknown): string {
  return settingsSecretValueSchema.parse(value)
}

export function parseClaudeConnectionInput(value: unknown) {
  return z
    .object({
      provider: settingsUpdateSchema.shape.provider.unwrap(),
      apiBaseUrl: z
        .string()
        .trim()
        .min(1)
        .max(2048)
        .refine((value) => {
          try {
            const url = new URL(value)
            return (
              ['http:', 'https:'].includes(url.protocol) &&
              !url.username &&
              !url.password &&
              !url.search &&
              !url.hash
            )
          } catch {
            return false
          }
        }, '请输入不含凭证、查询参数和片段的 HTTP(S) API 地址'),
      modelName: z.string().trim().min(1).max(256),
      apiKey: z.string().trim().min(1).max(8192).optional(),
    })
    .strict()
    .parse(value)
}

export function parseSettingsKey(value: unknown): keyof AppSettings {
  return settingsKeySchema.parse(value)
}

export function parseClaudeRuntimeSelection(value: unknown) {
  return claudeRuntimeSelectionSchema.parse(value)
}

export function parseProxyCoreSubscriptionInput(value: unknown): string {
  return z.string().trim().min(1).max(4096).parse(value)
}

export function parseProxyCoreNodeName(value: unknown): string {
  return z.string().min(1).max(512).parse(value)
}

const declarativeSettingsFileNameSchema = z.enum(DECLARATIVE_SETTINGS_FILE_NAMES)

export function parseDeclarativeSettingsFileName(value: unknown): DeclarativeSettingsFileName {
  return declarativeSettingsFileNameSchema.parse(value)
}
