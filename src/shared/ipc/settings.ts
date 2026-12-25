export type {
  BackendType,
  PermissionMode,
  ZoomMode,
  DeviceMode,
  AgentEngine,
  ClaudeRuntimeSource,
  CadBackend,
  UpdateTrack,
  Provider,
  ApiFormat,
  ProviderPreset,
  ThemeSourceSetting,
  AppSettings,
} from '../settings-constants'

export {
  PROVIDER_PRESETS,
  DEFAULT_SETTINGS,
  THEME_SOURCES,
  getPresetBaseUrl,
} from '../settings-constants'

import type { NetworkProxyMode } from '../network-proxy'
import type { AppSettings } from '../settings-constants'
import type {
  ClaudeRuntimeProbeResult,
  ClaudeRuntimeSelection,
  ClaudeRuntimeStatus,
} from '../claude-runtime'
import { defineIpcCall } from './contract'

export interface SettingsOperationResult {
  success: boolean
  error?: string
  /** 设置已落盘，部分系统外观未能同步。 */
  warning?: string
  settings?: AppSettings
}

/** One explicit save for the Claude connection; secrets never enter AppSettings snapshots. */
export interface ClaudeConnectionInput {
  provider: AppSettings['provider']
  apiBaseUrl: string
  modelName: string
  apiKey?: string
}

export interface ClaudeConnectionSaveResult extends SettingsOperationResult {
  status?: SettingsSecretStatus
  runtimeWarning?: string
}

export type SettingsSecretKey = 'apiKey' | 'codexApiKey' | 'meshyApiKey'

export interface SettingsSecretStatus {
  apiKeyConfigured: boolean
  codexApiKeyConfigured: boolean
  meshyApiKeyConfigured: boolean
  storageAvailable: boolean
  migrationBlocked: boolean
  legacyCredentialsDetected: boolean
}

export interface SettingsSecretOperationResult {
  success: boolean
  error?: string
  status?: SettingsSecretStatus
}

export interface ClaudeCodeStatus {
  installed: boolean
  path: string | null
  source: 'bundled' | 'configured' | 'known-path' | 'shell-path' | 'spawn-path' | 'not-found'
  error?: string
}

export interface ClaudeRuntimeStatusResult {
  success: boolean
  error?: string
  status?: ClaudeRuntimeStatus
}

export interface ClaudeRuntimeProbeOperationResult {
  success: boolean
  error?: string
  result?: ClaudeRuntimeProbeResult
}

export type ClaudeModelConnectionErrorCode =
  | 'AUTH_REQUIRED'
  | 'API_FORMAT_UNSUPPORTED'
  | 'MODEL_REQUIRED'
  | 'RUNTIME_UNAVAILABLE'
  | 'AUTHENTICATION_FAILED'
  | 'MODEL_NOT_FOUND'
  | 'RATE_LIMITED'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROXY_GATEWAY_ERROR'
  | 'NETWORK_UNAVAILABLE'
  | 'REQUEST_TIMEOUT'
  | 'REQUEST_FAILED'

export type ClaudeModelConnectionTestResult =
  | {
      success: true
      message: string
      model: string
      durationMs: number
      totalCostUsd?: number
    }
  | {
      success: false
      code: ClaudeModelConnectionErrorCode
      message: string
      durationMs: number
    }

export interface ClaudeModelConnectionTestOperationResult {
  success: boolean
  error?: string
  result?: ClaudeModelConnectionTestResult
}

export interface ClaudeCodeDetectionResult {
  success: boolean
  error?: string
  status?: ClaudeCodeStatus
}

export interface NetworkProxyStatus {
  mode: NetworkProxyMode
  proxyUrl: string | null
  appliedAt: string | null
  sessionCount: number
  warning?: string
  error?: string
}

export interface LocalProxyDetectionResult {
  found: boolean
  url?: string
  probedPorts: number[]
}

export interface NetworkProxyTestEntry {
  label: string
  url: string
  ok: boolean
  status?: number
  durationMs: number
  error?: string
}

export interface NetworkProxyTestResult {
  status: NetworkProxyStatus
  entries: NetworkProxyTestEntry[]
}

export interface ProxyCoreStatus {
  /** 当前平台是否提供内置内核组件 */
  available: boolean
  installedVersion: string | null
  runningVersion: string | null
  phase: 'stopped' | 'starting' | 'running' | 'failed'
  /** 只暴露订阅主机名，不暴露带令牌的完整链接 */
  subscriptionHost: string | null
  mixedPort: number | null
  nodeCount: number
  selected: string | null
  restarts: number
  error?: string
}

export interface ProxyCoreNode {
  name: string
  delayMs?: number
}

export interface ProxyCoreOperationResult {
  success: boolean
  error?: string
  status: ProxyCoreStatus
}

export interface ProxyCoreNodesResult {
  success: boolean
  error?: string
  selected: string | null
  nodes: ProxyCoreNode[]
}

export const DOWNLOAD_DIRECTORY_ISSUE_CODES = [
  'unset',
  'missing',
  'volume_unmounted',
  'not_directory',
  'permission_denied',
  'read_only',
  'forbidden_path',
  'disk_full',
  'probe_failed',
  'fallback_conflict',
] as const
export type DownloadDirectoryIssueCode = (typeof DOWNLOAD_DIRECTORY_ISSUE_CODES)[number]
export interface DownloadDirectoryChoice extends SettingsOperationResult {
  canceled?: boolean
  errorCode?: DownloadDirectoryIssueCode | 'settings_write_failed'
}
export interface DownloadDirectoryIssue {
  code: DownloadDirectoryIssueCode
  message: string
}
export interface DownloadLocationStatus {
  mode: AppSettings['downloadLocationMode']
  systemDownloadsLabel: string
  dialogDirectoryLabel?: string
  customDirectoryLabel: string
  willTrySystemFallback?: boolean
  issue?: DownloadDirectoryIssue
}

export const DECLARATIVE_SETTINGS_FILE_NAMES = [
  'general.json',
  'keybindings.json',
  'models-and-providers.json',
  'web-search.json',
  'mcp-servers.json',
  'bot-defaults.json',
  'remote-and-hosts.json',
  'data-and-cloud.json',
  'roles.json',
] as const
export type DeclarativeSettingsFileName = (typeof DECLARATIVE_SETTINGS_FILE_NAMES)[number]

export const SETTINGS_SYNC_ISSUE_CODES = [
  'INVALID_JSON',
  'SCHEMA_INVALID',
  'SECRET_DETECTED_IN_DECLARATIVE_FILE',
  'PRIVILEGE_ESCALATION_BLOCKED',
  'UNSAFE_FILE',
  'RUNTIME_SWITCH_PENDING',
  'APPLY_FAILED',
] as const
export type SettingsSyncIssueCode = (typeof SETTINGS_SYNC_ISSUE_CODES)[number]

export const SETTINGS_DECLARATIVE_FILE_STATUSES = [
  'uninitialized',
  'synced',
  'invalid',
  'blocked',
  'degraded',
] as const
export type SettingsDeclarativeFileStatus = (typeof SETTINGS_DECLARATIVE_FILE_STATUSES)[number]

export interface SettingsSyncIssue {
  file: string
  fieldPath: string
  code: SettingsSyncIssueCode
  message: string
  detectedAt: string
}

export interface SettingsDeclarativeFileState {
  file: string
  status: SettingsDeclarativeFileStatus
  revision: string | null
  updatedAt: string | null
}

export interface SettingsSyncDiagnosticsSnapshot {
  workspacePath: string | null
  bound: boolean
  watching: boolean
  files: SettingsDeclarativeFileState[]
  issues: SettingsSyncIssue[]
}

export interface SettingsSyncOperationResult {
  success: boolean
  error?: string
  diagnostics: SettingsSyncDiagnosticsSnapshot
}

export interface SettingsChangedEvent {
  settings: AppSettings
  diagnostics: SettingsSyncDiagnosticsSnapshot
  source: 'ipc' | 'file-sync'
}

export const settingsIpcEvents = {
  changed: 'settings:changed',
} as const

function isBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength && !value.includes('\0')
}

export function parseSettingsSyncDiagnostics(
  value: unknown,
): SettingsSyncDiagnosticsSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const candidate = value as Partial<SettingsSyncDiagnosticsSnapshot>
  if (
    candidate.workspacePath !== null &&
    (!isBoundedString(candidate.workspacePath, 4096) || candidate.workspacePath.length === 0)
  )
    return null
  if (typeof candidate.bound !== 'boolean' || typeof candidate.watching !== 'boolean') return null
  if (!Array.isArray(candidate.files) || candidate.files.length > 32) return null
  if (!Array.isArray(candidate.issues) || candidate.issues.length > 64) return null

  const validStatuses = new Set<string>(SETTINGS_DECLARATIVE_FILE_STATUSES)
  const files: SettingsDeclarativeFileState[] = []
  for (const rawFile of candidate.files) {
    if (!rawFile || typeof rawFile !== 'object' || Array.isArray(rawFile)) return null
    const entry = rawFile as Partial<SettingsDeclarativeFileState>
    if (
      !isBoundedString(entry.file, 128) ||
      entry.file.length === 0 ||
      typeof entry.status !== 'string' ||
      !validStatuses.has(entry.status) ||
      (entry.revision !== null && !isBoundedString(entry.revision, 128)) ||
      (entry.updatedAt !== null && !isBoundedString(entry.updatedAt, 64))
    )
      return null
    files.push({
      file: entry.file,
      status: entry.status as SettingsDeclarativeFileStatus,
      revision: entry.revision,
      updatedAt: entry.updatedAt,
    })
  }

  const validCodes = new Set<string>(SETTINGS_SYNC_ISSUE_CODES)
  const issues: SettingsSyncIssue[] = []
  for (const rawIssue of candidate.issues) {
    if (!rawIssue || typeof rawIssue !== 'object' || Array.isArray(rawIssue)) return null
    const issue = rawIssue as Partial<SettingsSyncIssue>
    if (
      !isBoundedString(issue.file, 128) ||
      issue.file.length === 0 ||
      !isBoundedString(issue.fieldPath, 256) ||
      typeof issue.code !== 'string' ||
      !validCodes.has(issue.code) ||
      !isBoundedString(issue.message, 1024) ||
      issue.message.length === 0 ||
      !isBoundedString(issue.detectedAt, 64)
    )
      return null
    issues.push({
      file: issue.file,
      fieldPath: issue.fieldPath,
      code: issue.code as SettingsSyncIssueCode,
      message: issue.message,
      detectedAt: issue.detectedAt,
    })
  }

  return {
    workspacePath: candidate.workspacePath,
    bound: candidate.bound,
    watching: candidate.watching,
    files,
    issues,
  }
}

export function parseSettingsChangedEvent(value: unknown): SettingsChangedEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const candidate = value as Partial<SettingsChangedEvent>
  if (candidate.source !== 'ipc' && candidate.source !== 'file-sync') return null
  const diagnostics = parseSettingsSyncDiagnostics(candidate.diagnostics)
  if (!diagnostics) return null
  const settings = candidate.settings
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null
  const record = settings as unknown as Record<string, unknown>
  // Never allow populated secret slots across the preload event boundary.
  if (record.apiKey !== '' || record.codexApiKey !== '' || record.meshyApiKey !== '') return null
  if (
    typeof record.editorFontSize !== 'number' ||
    typeof record.appZoomLevel !== 'number' ||
    typeof record.permissionMode !== 'string'
  )
    return null
  return {
    settings: settings as AppSettings,
    diagnostics,
    source: candidate.source,
  }
}

export interface SettingsApiContract {
  chooseDownloadDirectory(): Promise<DownloadDirectoryChoice>
  getDownloadLocationStatus(): Promise<DownloadLocationStatus>
  revealDownloadDirectory(): Promise<void>
  getActiveBrowserAutomationMode(): Promise<AppSettings['browserAutomationMode']>
  getAll(): Promise<AppSettings>
  getSyncDiagnostics(): Promise<SettingsSyncDiagnosticsSnapshot>
  restoreDeclarativeFile(file: DeclarativeSettingsFileName): Promise<SettingsSyncOperationResult>
  reconcileDeclarativeFiles(): Promise<SettingsSyncOperationResult>
  onChanged(callback: (event: SettingsChangedEvent) => void): () => void
  getSecretStatus(): Promise<SettingsSecretStatus>
  set(updates: Partial<AppSettings>): Promise<SettingsOperationResult>
  setSecret(key: SettingsSecretKey, value: string): Promise<SettingsSecretOperationResult>
  saveClaudeConnection(input: ClaudeConnectionInput): Promise<ClaudeConnectionSaveResult>
  clearSecret(key: SettingsSecretKey): Promise<SettingsSecretOperationResult>
  reset(): Promise<SettingsOperationResult>
  resetKey(key: keyof AppSettings): Promise<SettingsOperationResult>
  detectClaudeCode(): Promise<ClaudeCodeDetectionResult>
  getClaudeRuntimeStatus(): Promise<ClaudeRuntimeStatusResult>
  probeClaudeRuntime(selection: ClaudeRuntimeSelection): Promise<ClaudeRuntimeProbeOperationResult>
  testClaudeModelConnection(
    selection: ClaudeRuntimeSelection,
  ): Promise<ClaudeModelConnectionTestOperationResult>
  getNetworkProxyStatus(): Promise<NetworkProxyStatus>
  detectLocalProxy(): Promise<LocalProxyDetectionResult>
  testNetworkProxy(): Promise<NetworkProxyTestResult>
  getProxyCoreStatus(): Promise<ProxyCoreStatus>
  saveProxyCoreSubscription(url: string): Promise<ProxyCoreOperationResult>
  clearProxyCoreSubscription(): Promise<ProxyCoreOperationResult>
  restartProxyCore(): Promise<ProxyCoreOperationResult>
  listProxyCoreNodes(): Promise<ProxyCoreNodesResult>
  selectProxyCoreNode(name: string): Promise<ProxyCoreNodesResult>
}

export const settingsIpc = {
  chooseDownloadDirectory: defineIpcCall<[], DownloadDirectoryChoice>(
    'settings:chooseDownloadDirectory',
  ),
  getDownloadLocationStatus: defineIpcCall<[], DownloadLocationStatus>(
    'settings:getDownloadLocationStatus',
  ),
  revealDownloadDirectory: defineIpcCall<[], void>('settings:revealDownloadDirectory'),
  getActiveBrowserAutomationMode: defineIpcCall<[], AppSettings['browserAutomationMode']>(
    'settings:getActiveBrowserAutomationMode',
  ),
  getAll: defineIpcCall<[], AppSettings>('settings:getAll'),
  getSyncDiagnostics: defineIpcCall<[], SettingsSyncDiagnosticsSnapshot>(
    'settings:getSyncDiagnostics',
  ),
  restoreDeclarativeFile: defineIpcCall<[DeclarativeSettingsFileName], SettingsSyncOperationResult>(
    'settings:restoreDeclarativeFile',
  ),
  reconcileDeclarativeFiles: defineIpcCall<[], SettingsSyncOperationResult>(
    'settings:reconcileDeclarativeFiles',
  ),
  getSecretStatus: defineIpcCall<[], SettingsSecretStatus>('settings:getSecretStatus'),
  set: defineIpcCall<[Partial<AppSettings>], SettingsOperationResult>('settings:set'),
  saveClaudeConnection: defineIpcCall<[ClaudeConnectionInput], ClaudeConnectionSaveResult>(
    'settings:saveClaudeConnection',
  ),
  setSecret: defineIpcCall<[SettingsSecretKey, string], SettingsSecretOperationResult>(
    'settings:setSecret',
  ),
  clearSecret: defineIpcCall<[SettingsSecretKey], SettingsSecretOperationResult>(
    'settings:clearSecret',
  ),
  reset: defineIpcCall<[], SettingsOperationResult>('settings:reset'),
  resetKey: defineIpcCall<[keyof AppSettings], SettingsOperationResult>('settings:resetKey'),
  detectClaudeCode: defineIpcCall<[], ClaudeCodeDetectionResult>('settings:detectClaudeCode'),
  getClaudeRuntimeStatus: defineIpcCall<[], ClaudeRuntimeStatusResult>(
    'settings:getClaudeRuntimeStatus',
  ),
  probeClaudeRuntime: defineIpcCall<[ClaudeRuntimeSelection], ClaudeRuntimeProbeOperationResult>(
    'settings:probeClaudeRuntime',
  ),
  testClaudeModelConnection: defineIpcCall<
    [ClaudeRuntimeSelection],
    ClaudeModelConnectionTestOperationResult
  >('settings:testClaudeModelConnection'),
  getNetworkProxyStatus: defineIpcCall<[], NetworkProxyStatus>('settings:getNetworkProxyStatus'),
  detectLocalProxy: defineIpcCall<[], LocalProxyDetectionResult>('settings:detectLocalProxy'),
  testNetworkProxy: defineIpcCall<[], NetworkProxyTestResult>('settings:testNetworkProxy'),
  getProxyCoreStatus: defineIpcCall<[], ProxyCoreStatus>('settings:getProxyCoreStatus'),
  saveProxyCoreSubscription: defineIpcCall<[string], ProxyCoreOperationResult>(
    'settings:saveProxyCoreSubscription',
  ),
  clearProxyCoreSubscription: defineIpcCall<[], ProxyCoreOperationResult>(
    'settings:clearProxyCoreSubscription',
  ),
  restartProxyCore: defineIpcCall<[], ProxyCoreOperationResult>('settings:restartProxyCore'),
  listProxyCoreNodes: defineIpcCall<[], ProxyCoreNodesResult>('settings:listProxyCoreNodes'),
  selectProxyCoreNode: defineIpcCall<[string], ProxyCoreNodesResult>(
    'settings:selectProxyCoreNode',
  ),
} as const
