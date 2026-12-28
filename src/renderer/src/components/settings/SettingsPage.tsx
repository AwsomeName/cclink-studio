import { UpdateInstallationRow } from '../update/UpdateInstallationRow'
import { revealSettingsItem } from './settings-navigation'
import { WechatSettings } from '../../features/wechat-inbox/WechatSettings'
import { OwnerSettings } from '../../features/owner/owner-settings'
import { BrowserAutomationSettings } from './BrowserAutomationSettings'
import { DownloadLocationSettings } from './DownloadLocationSettings'
import { NetworkProxySettings } from './NetworkProxySettings'
import { DiagnosticsSettings } from './DiagnosticsSettings'
import { SettingsSyncDiagnosticsView } from './SettingsSyncDiagnosticsView'
import { DataSourcesPanel } from '../data-sources/DataSourcesPanel'
import { RemoteDevicesSection } from './RemoteDevicesSection'
import { WebResourcesSidebar } from '../../features/web-resources/WebResourcesSidebar'
import { AgentRolesSidebar } from '../../features/agent-roles/AgentRolesSidebar'
import { notifyAgentRolesChanged } from '../../features/agent-profiles/use-agent-profiles'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AppSettings, CadBackend } from '@shared/ipc/settings'
import type { SettingsSecretStatus } from '@shared/ipc/settings'
import {
  APP_ZOOM_LEVEL_MAX,
  APP_ZOOM_LEVEL_MIN,
  BROWSER_SEARCH_ENGINES,
  CLOCK_TIME_ZONES,
  MANAGED_CLAUDE_RUNTIME_VERSION,
  appZoomPercent,
} from '@shared/settings-constants'
import { BROWSER_SEARCH_ENGINE_LABELS } from '../../features/browser/browser-address'
import type {
  ClaudeRuntimeSelection,
  ClaudeRuntimeSource,
  ClaudeRuntimeStatus,
} from '@shared/claude-runtime'
import type { CadBackendStatus, CadCacheStatus } from '@shared/ipc/cad'
import type { CredentialMetadata, CredentialServiceStatus } from '@shared/ipc/credentials'
import { useSettingsStore } from '../../stores'
import { stepAppZoomLevel, updateAppZoomLevel } from '../../stores/settings-store'
import { refreshMcp } from '../../stores/external-mcp-store'
import { registerSettingsLeaveGuard, useAppPageStore } from '../../stores/app-page-store'
import { useThemeStore, type Theme } from '../../stores/theme-store'
import {
  IconCloud,
  IconConversation,
  IconFile,
  IconDatabase,
  IconGlobe,
  IconKeyboard,
  IconMic,
  IconClock,
  IconLink,
  IconMonitor,
  IconFolder,
  IconPaintbrush,
  IconRobot,
  IconSearch,
  IconSettings,
  IconTool,
} from '../common/Icons'
import { Toggle } from '../common/Toggle'
import {
  PersonalizationSettings,
  type PersonalizationDraftHandle,
} from '../../features/personalization/PersonalizationSettings'
import { studioClockParts } from '../../utils/studio-clock'
import { usePersonalizationStore } from '../../features/personalization/personalization-store'
import { UnsavedChangesDialog } from './UnsavedChangesDialog'
import './appearance-settings.css'
import { EditorSettings } from './EditorSettings'
import { SettingsRow, type AppSettingKey } from './SettingsRow'
import { ReminderPanel } from '../../features/reminders/ReminderPanel'
import { VoiceInputSettings } from '../../features/voice-input/VoiceInputSettings'
import { AgentCapabilitiesSettings } from './AgentCapabilitiesSettings'
import { ComponentManagementSettings } from './ComponentManagementSettings'
import { KeybindingsSettings } from './KeybindingsSettings'
import { ModelUsageSettings } from './model-usage/ModelUsageSettings'
import { ComputeSlotsSettings } from './compute-slots/ComputeSlotsSettings'
import { OPEN_CODE_KEY } from '@shared/opencode'
import {
  ApiConnectionsSettings,
  ServiceConnectionForm,
  connectionServiceFromSection,
  isMediaCloudService,
} from './api-connections-settings'
import type { ConnectionServiceId } from './api-connections-settings'
import { ProviderSettings, GoQuotaPanel } from './provider-settings'
import './api-connections-settings.css'
import { modelProviders, providerConsumers, type ModelProvider } from '@shared/model-connections'
import './settings-layout.css'
import { WebSearchUsageSection } from './model-usage/web-search-usage'
import { searchSettings, settingTarget, type SettingsSectionId } from './settings-search'
import { resolvePreset } from '../../features/global-search/mcp-catalog'

const SETTINGS_SECTIONS: Array<{
  id: SettingsSectionId
  label: string
  group: string
  icon: (props: { size?: number }) => React.ReactElement
}> = [
  { id: 'appearance', label: '外观', group: '通用', icon: IconPaintbrush },
  { id: 'editor', label: '编辑器', group: '通用', icon: IconFile },
  { id: 'shortcuts', label: '快捷键', group: '通用', icon: IconKeyboard },
  { id: 'reminders', label: '通知与提醒', group: '通用', icon: IconClock },
  { id: 'voice-input', label: '语音输入', group: '通用', icon: IconMic },
  { id: 'provider-keys', label: '服务商与密钥', group: '模型与服务', icon: IconLink },
  { id: 'search-service', label: '联网搜索', group: '模型与服务', icon: IconGlobe },
  { id: 'connections', label: '素材与云服务', group: '模型与服务', icon: IconLink },
  { id: 'compute-slots', label: '运行时额度', group: '模型与服务', icon: IconMonitor },
  { id: 'model-usage', label: '模型用量', group: '模型与服务', icon: IconDatabase },
  { id: 'roles', label: '角色', group: 'Agent', icon: IconRobot },
  { id: 'agent-models', label: 'Agent 与模型', group: 'Agent', icon: IconRobot },
  { id: 'agent-capabilities', label: 'Agent 行为与工具', group: 'Agent', icon: IconRobot },
  { id: 'owner-defaults', label: 'Bot 全局默认', group: 'Agent', icon: IconRobot },
  { id: 'web-accounts', label: '网站与账号', group: '账号与数据', icon: IconGlobe },
  { id: 'personal-wechat', label: '个人微信', group: '账号与数据', icon: IconConversation },
  { id: 'data-connections', label: '数据源连接', group: '账号与数据', icon: IconDatabase },
  { id: 'cclink', label: 'CCLink', group: '远程与共享', icon: IconCloud },
  { id: 'codexhost', label: 'CodexHost', group: '远程与共享', icon: IconMonitor },
  { id: 'studio-pairing', label: '局域网目录共享', group: '远程与共享', icon: IconFolder },
  { id: 'browser', label: '浏览器', group: '工作台', icon: IconGlobe },
  { id: 'network', label: '网络与代理', group: '工作台', icon: IconLink },
  { id: 'git-backup', label: 'Git 备份', group: '工作台', icon: IconLink },
  { id: 'cad', label: '硬件与 CAD', group: '工作台', icon: IconMonitor },
  { id: 'components', label: '组件管理', group: '系统与应用', icon: IconTool },
  { id: 'diagnostics', label: '运行状态与诊断', group: '系统与应用', icon: IconTool },
  { id: 'updates', label: '更新', group: '系统与应用', icon: IconCloud },
  { id: 'about', label: '关于', group: '系统与应用', icon: IconSettings },
]

function normalizeSection(section?: string): SettingsSectionId {
  if (section?.startsWith('codexhost:')) return 'codexhost'
  if (section?.startsWith('cclink:')) return 'cclink'
  if (section === 'remote-devices') return 'cclink'
  if (
    section === 'connections:opencode' ||
    section === 'connections:claude' ||
    section === 'connections:claude-advanced' ||
    section === 'agent'
  )
    return 'agent-models'
  if (section === 'connections:github') return 'git-backup'
  if (section === 'connections:datasource') return 'data-connections'
  if (section === 'connections:web-search') return 'search-service'
  if (!section || section === 'connections' || section === 'credentials') return 'provider-keys'
  if (section === 'image-generation' || section.startsWith('connections:')) return 'connections'
  return SETTINGS_SECTIONS.some((item) => item.id === section)
    ? (section as SettingsSectionId)
    : 'appearance'
}

interface SettingsLocation {
  hostTarget?: 'component' | 'incoming'
  section: SettingsSectionId
  service: ConnectionServiceId
  provider?: ModelProvider
}

const locationKey = 'cclink-studio-settings-location-v1'
let unsavedLocation: string | undefined

function rememberLocation({ section, service, provider }: SettingsLocation): void {
  // 只记录稳定的导航项，绝不存储原始跳转参数（可能含设备或账号 ID）。
  const raw = JSON.stringify({
    section,
    service: section === 'connections' || section === 'agent-models' ? service : undefined,
    provider: section === 'provider-keys' || section === 'agent-models' ? provider : undefined,
  })
  try {
    localStorage.setItem(locationKey, raw)
    unsavedLocation = undefined
  } catch {
    unsavedLocation = raw
  }
}

function lastLocation(): SettingsLocation | undefined {
  try {
    const raw = unsavedLocation ?? localStorage.getItem(locationKey)
    if (!raw) return
    const saved = JSON.parse(raw)
    const section = SETTINGS_SECTIONS.find((item) => item.id === saved?.section)?.id
    if (!section) return
    if (section === 'connections') {
      const service = saved.service
      if (service === 'github') return { section: 'git-backup', service: 'claude' }
      if (service === 'claude') return { section: 'agent-models', service: 'claude' }
      if (service === 'datasource') return { section: 'data-connections', service: 'claude' }
      if (!isMediaCloudService(service)) return
      return { section, service }
    }
    if (section === 'agent-models' || section === 'provider-keys') {
      const provider = modelProviders.find((value) => value === saved.provider)
      if (saved.provider !== undefined && !provider) return
      if (section === 'agent-models') {
        const service = saved.service
        if (service !== 'claude' && service !== 'opencode') return
        if (provider && !providerConsumers[provider].includes(service)) return
        return { section, service, provider }
      }
      return { section, service: 'claude', provider }
    }
    return { section, service: 'claude' }
  } catch {
    // 记录损坏或本机存储不可读，沿用首次打开的默认页。
    return
  }
}

function cadBackendLabel(value: CadBackend): string {
  switch (value) {
    case 'none':
      return '未启用'
    case 'local-freecad':
      return '本机 FreeCAD'
    case 'managed-freecad':
      return '托管 FreeCAD（未实现）'
    case 'occt-experimental':
      return 'OpenCascade 实验后端'
  }
}

function cadStatusLabel(status: CadBackendStatus | null): string {
  if (!status) return '尚未检测'
  if (status.available) {
    const version = status.version ? ` · ${status.version}` : ''
    const path = status.path ? ` · ${status.path}` : ''
    return `${cadBackendLabel(status.kind)} 可用${version}${path}`
  }
  return status.error?.message ?? `${cadBackendLabel(status.kind)} 不可用`
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

export interface SettingsShellProps {
  sidebarVisible: boolean
  sidebarWidth: number
  resizeHandle?: React.ReactNode
  onClose: () => void
}

interface SettingsPageProps {
  initialSection?: string
  /** 外部再次请求定位分区时递增，即使分区与上次相同也重新定位。 */
  sectionRequest?: number
  /** 嵌入主三栏壳层（.main-area）时提供统一左栏宽度、拖拽条与返回回调。 */
  shell?: SettingsShellProps
}

const THEME_CHOICES: ReadonlyArray<{ value: Theme; label: string }> = [
  { value: 'dark', label: '深色' },
  { value: 'light', label: '浅色' },
  { value: 'system', label: '跟随系统' },
]

function ThemeSegmented({
  value,
  onChange,
}: {
  value: Theme
  onChange: (theme: Theme) => void
}): React.ReactElement {
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  return (
    <div
      className="appearance-segmented"
      role="radiogroup"
      aria-labelledby="appearance-theme-label"
    >
      {THEME_CHOICES.map((choice, index) => {
        const checked = value === choice.value
        return (
          <button
            key={choice.value}
            ref={(node) => {
              buttons.current[index] = node
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            onClick={() => onChange(choice.value)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
              event.preventDefault()
              const offset = event.key === 'ArrowRight' ? 1 : -1
              const next = (index + offset + THEME_CHOICES.length) % THEME_CHOICES.length
              onChange(THEME_CHOICES[next].value)
              buttons.current[next]?.focus()
            }}
          >
            <span className={`appearance-swatch ${choice.value}`} aria-hidden="true" />
            <span>{choice.label}</span>
          </button>
        )
      })}
    </div>
  )
}

function timeZoneLabel(zone: string): string {
  if (zone === 'system') return '跟随系统'
  if (zone === 'Asia/Shanghai') return '中国大陆（Asia/Shanghai）'
  return zone
}

function TimeZoneSample({ zone }: { zone: string }): React.ReactElement {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(timer)
  }, [])
  const { year, month, day, time, second, timeZone } = studioClockParts(now, zone)
  const text = `当前示例：${year}/${month}/${day} ${time}:${second}（${timeZone}）`
  return (
    <span className="appearance-meta appearance-clock" title={text}>
      {text}
    </span>
  )
}

/** 缩放失败时错误已写入设置 store，并在页首显示。 */
const ignoreZoomError = (): undefined => undefined

export function SettingsPage({
  initialSection,
  sectionRequest,
  shell,
}: SettingsPageProps = {}): React.ReactElement {
  const workspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const [target, setTarget] = useState<{ key?: string; preset?: string }>({})
  const content = useRef<HTMLElement>(null)
  const [location, setLocation] = useState<SettingsLocation>(
    () =>
      (!initialSection && lastLocation()) || {
        section: settingTarget(initialSection)?.sectionId ?? normalizeSection(initialSection),
        service: connectionServiceFromSection(initialSection),
      },
  )
  const { section: activeSection, service: connectionService, provider: focusProvider } = location
  const [formKey, setFormKey] = useState(0)
  useEffect(() => rememberLocation(location), [location])
  const [connectionBusy, setConnectionBusy] = useState(false)
  const [serviceFormBusy, setServiceFormBusy] = useState(false)
  const [providerDirty, setProviderDirty] = useState(false)
  const [serviceFormDirty, setServiceFormDirty] = useState(false)
  const connectionDirty = providerDirty || serviceFormDirty
  const [searchQuery, setSearchQuery] = useState('')
  const [codexMessage, setCodexMessage] = useState<string | null>(null)
  const [secretStatus, setSecretStatus] = useState<SettingsSecretStatus | null>(null)
  const [secretBusy, setSecretBusy] = useState(false)
  const [claudeRuntimeStatus, setClaudeRuntimeStatus] = useState<ClaudeRuntimeStatus | null>(null)
  const [claudeRuntimeSource, setClaudeRuntimeSource] = useState<ClaudeRuntimeSource>('system')
  const [claudeRuntimePath, setClaudeRuntimePath] = useState('')
  const [claudeManagedVersion, setClaudeManagedVersion] = useState('')
  const [claudeRuntimeBusy, setClaudeRuntimeBusy] = useState(false)
  const [claudeRuntimeMessage, setClaudeRuntimeMessage] = useState<string | null>(null)
  const [cadStatus, setCadStatus] = useState<CadBackendStatus | null>(null)
  const [cadCacheStatus, setCadCacheStatus] = useState<CadCacheStatus | null>(null)
  const [cadChecking, setCadChecking] = useState(false)
  const [cadActionError, setCadActionError] = useState<string | null>(null)
  const [credentialStatus, setCredentialStatus] = useState<CredentialServiceStatus | null>(null)
  const [credentialMetadata, setCredentialMetadata] = useState<CredentialMetadata[]>([])
  const [credentialBusy, setCredentialBusy] = useState(false)
  const [credentialMessage, setCredentialMessage] = useState<string | null>(null)
  const [revealedCredentialFields, setRevealedCredentialFields] = useState<Record<string, string>>(
    {},
  )
  const revealGeneration = useRef(0)
  const revealTimers = useRef(new Set<ReturnType<typeof setTimeout>>())
  const settings = useSettingsStore((state) => state.settings)
  const syncDiagnostics = useSettingsStore((state) => state.syncDiagnostics)
  const fileSyncCounters = useSettingsStore((state) => state.fileSyncCounters)
  const rolesSyncRev = fileSyncCounters['roles.json'] ?? 0
  const mcpSyncRev = fileSyncCounters['mcp-servers.json'] ?? 0
  const botDefaultsSyncRev = fileSyncCounters['bot-defaults.json'] ?? 0
  const remoteHostsSyncRev = fileSyncCounters['remote-and-hosts.json'] ?? 0
  const dataCloudSyncRev = fileSyncCounters['data-and-cloud.json'] ?? 0
  const modelsSyncRev = fileSyncCounters['models-and-providers.json'] ?? 0
  const webSearchSyncRev = fileSyncCounters['web-search.json'] ?? 0
  const loading = useSettingsStore((state) => state.loading)
  const error = useSettingsStore((state) => state.error)
  const loadSettings = useSettingsStore((state) => state.loadSettings)
  const updateSettings = useSettingsStore((state) => state.updateSettings)
  const resetSettings = useSettingsStore((state) => state.resetSettings)
  const resetSetting = useSettingsStore((state) => state.resetSetting)
  const theme = useThemeStore((state) => state.theme)
  const setTheme = useThemeStore((state) => state.setTheme)

  const refreshSecretStatus = useCallback(async (): Promise<void> => {
    try {
      setSecretStatus(await window.cclinkStudio.settings.getSecretStatus())
    } catch (nextError: unknown) {
      setCodexMessage(nextError instanceof Error ? nextError.message : String(nextError))
    }
  }, [])

  const refreshCredentialStatus = useCallback(async (): Promise<void> => {
    try {
      const result = await window.cclinkStudio.credentials.listMetadata()
      setCredentialStatus(result.status ?? (await window.cclinkStudio.credentials.getStatus()))
      setCredentialMetadata(result.metadata ?? [])
      if (!result.success) setCredentialMessage(result.error ?? '无法读取本地凭证状态')
    } catch (nextError: unknown) {
      const message = nextError instanceof Error ? nextError.message : String(nextError)
      setCredentialMessage(message)
      setCredentialMetadata([])
      setCredentialStatus({
        status: 'failed',
        filePath: '',
        configuredCount: 0,
        legacyEncryptedFiles: [],
        message,
      })
    }
  }, [])

  const refreshConnections = useCallback(async (): Promise<void> => {
    await Promise.all([refreshCredentialStatus(), refreshSecretStatus(), loadSettings()])
  }, [refreshCredentialStatus, refreshSecretStatus, loadSettings])

  const refreshClaudeRuntimeStatus = useCallback(async (): Promise<void> => {
    try {
      const result = await window.cclinkStudio.settings.getClaudeRuntimeStatus()
      if (!result.success || !result.status) {
        setClaudeRuntimeMessage(result.error ?? '无法读取 Claude Code 运行时状态')
        return
      }
      setClaudeRuntimeStatus(result.status)
    } catch (nextError: unknown) {
      setClaudeRuntimeMessage(nextError instanceof Error ? nextError.message : String(nextError))
    }
  }, [])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  useEffect(() => {
    if (initialSection) {
      const preset = initialSection.startsWith('mcp:')
        ? resolvePreset(initialSection.slice(4))
        : undefined
      const hit = settingTarget(preset ? 'search:externalMcp' : initialSection)
      navigateRef.current(
        hit?.sectionId ?? normalizeSection(initialSection),
        hit ? (hit.service ?? 'claude') : connectionServiceFromSection(initialSection),
        hit?.provider,
        hit?.focusHost ? 'component' : undefined,
        () => {
          setSearchQuery('')
          setTarget({ key: hit?.key, preset: preset?.id })
        },
      )
    }
  }, [initialSection, sectionRequest])

  useEffect(() => {
    if (activeSection === 'agent-models') {
      void refreshSecretStatus()
    }
  }, [activeSection, refreshSecretStatus])

  useEffect(() => {
    if (
      activeSection === 'connections' ||
      activeSection === 'provider-keys' ||
      activeSection === 'agent-models' ||
      activeSection === 'git-backup'
    ) {
      void refreshCredentialStatus()
    } else {
      setRevealedCredentialFields({})
    }
    return () => {
      revealGeneration.current += 1
      for (const timer of revealTimers.current) clearTimeout(timer)
      revealTimers.current.clear()
    }
  }, [activeSection, refreshCredentialStatus])

  useEffect(() => {
    setClaudeRuntimeSource(settings.claudeRuntimeSource)
    setClaudeRuntimePath(settings.claudeCodePath)
    setClaudeManagedVersion(settings.claudeManagedVersion)
  }, [settings.claudeCodePath, settings.claudeManagedVersion, settings.claudeRuntimeSource])

  useEffect(() => {
    if (activeSection === 'agent-models') void refreshClaudeRuntimeStatus()
  }, [activeSection, refreshClaudeRuntimeStatus])

  const connectionsBusy =
    connectionBusy || serviceFormBusy || credentialBusy || secretBusy || claudeRuntimeBusy
  const [providerSyncRev, setProviderSyncRev] = useState(0)
  const [connectionsSyncRev, setConnectionsSyncRev] = useState(0)

  useEffect(() => {
    if (rolesSyncRev > 0) notifyAgentRolesChanged()
  }, [rolesSyncRev])

  useEffect(() => {
    if (mcpSyncRev > 0) void refreshMcp().catch(() => undefined)
  }, [mcpSyncRev])

  const providerFileRevision = modelsSyncRev + webSearchSyncRev
  useEffect(() => {
    if (providerFileRevision === 0 || connectionDirty || connectionsBusy) return
    setProviderSyncRev(providerFileRevision)
  }, [providerFileRevision, connectionDirty, connectionsBusy])

  const connectionsFileRevision = modelsSyncRev + dataCloudSyncRev
  useEffect(() => {
    if (connectionsFileRevision === 0 || connectionDirty || connectionsBusy) return
    setConnectionsSyncRev(connectionsFileRevision)
    if (
      activeSection === 'connections' ||
      activeSection === 'git-backup' ||
      activeSection === 'agent-models'
    ) {
      void refreshConnections()
    }
    if (activeSection === 'agent-models') {
      void refreshClaudeRuntimeStatus()
    }
  }, [
    connectionsFileRevision,
    connectionDirty,
    connectionsBusy,
    activeSection,
    refreshConnections,
    refreshClaudeRuntimeStatus,
  ])

  const searchResults = useMemo(
    () => (searchQuery.trim() ? searchSettings(searchQuery) : []),
    [searchQuery],
  )

  const update = (partial: Partial<AppSettings>): void => {
    void updateSettings(partial)
  }

  const resetOne = (key: AppSettingKey): void => {
    void resetSetting(key)
  }

  const runtimeSelectionDraft = (): ClaudeRuntimeSelection =>
    claudeRuntimeSource === 'custom'
      ? { source: 'custom', customPath: claudeRuntimePath }
      : claudeRuntimeSource === 'managed'
        ? { source: 'managed', version: claudeManagedVersion }
        : { source: claudeRuntimeSource }

  const probeClaudeRuntime = async (): Promise<void> => {
    setClaudeRuntimeBusy(true)
    setClaudeRuntimeMessage(null)
    try {
      const response =
        await window.cclinkStudio.settings.probeClaudeRuntime(runtimeSelectionDraft())
      if (!response.success || !response.result) {
        setClaudeRuntimeMessage(response.error ?? 'Claude Code 运行时探测失败')
      } else if (!response.result.success) {
        setClaudeRuntimeMessage(
          `${response.result.failure.code}: ${response.result.failure.message}`,
        )
      } else {
        setClaudeRuntimeMessage(
          `可用 · Claude Code ${response.result.runtime.claudeCodeVersion} · ${response.result.runtime.executablePath}`,
        )
      }
    } catch (nextError: unknown) {
      setClaudeRuntimeMessage(nextError instanceof Error ? nextError.message : String(nextError))
    } finally {
      setClaudeRuntimeBusy(false)
    }
  }

  const applyClaudeRuntime = async (): Promise<void> => {
    setClaudeRuntimeBusy(true)
    setClaudeRuntimeMessage(null)
    try {
      const success = await updateSettings({
        claudeRuntimeSource,
        claudeCodePath: claudeRuntimeSource === 'custom' ? claudeRuntimePath : '',
        claudeManagedVersion: claudeRuntimeSource === 'managed' ? claudeManagedVersion : '',
      })
      if (!success) return
      setClaudeRuntimeMessage('Claude Code 运行时已切换')
      await refreshClaudeRuntimeStatus()
    } finally {
      setClaudeRuntimeBusy(false)
    }
  }

  const refreshCadStatus = (): void => {
    const cadApi = window.cclinkStudio?.cad
    if (!cadApi) {
      setCadActionError('CAD 转换 API 未加载，请重启 CCLink Studio。')
      return
    }
    setCadChecking(true)
    setCadActionError(null)
    Promise.all([cadApi.getBackendStatus(), cadApi.getCacheStatus()])
      .then(([nextStatus, nextCacheStatus]) => {
        setCadStatus(nextStatus)
        setCadCacheStatus(nextCacheStatus)
      })
      .catch((nextError: unknown) => {
        setCadActionError(nextError instanceof Error ? nextError.message : String(nextError))
      })
      .finally(() => setCadChecking(false))
  }

  const clearCadCache = (): void => {
    const cadApi = window.cclinkStudio?.cad
    if (!cadApi) {
      setCadActionError('CAD 转换 API 未加载，请重启 CCLink Studio。')
      return
    }
    setCadChecking(true)
    setCadActionError(null)
    cadApi
      .clearCache()
      .then((nextCacheStatus) => setCadCacheStatus(nextCacheStatus))
      .catch((nextError: unknown) => {
        setCadActionError(nextError instanceof Error ? nextError.message : String(nextError))
      })
      .finally(() => setCadChecking(false))
  }

  const clearCodexApiKey = async (): Promise<void> => {
    setSecretBusy(true)
    setCodexMessage(null)
    try {
      const result = await window.cclinkStudio.settings.clearSecret('codexApiKey')
      if (!result.success || !result.status) {
        setCodexMessage(result.error ?? 'Codex API Key 清除失败')
        return
      }
      setSecretStatus(result.status)
      setCodexMessage('旧版 Codex ACP 的 API Key 已删除')
    } catch (nextError: unknown) {
      setCodexMessage(nextError instanceof Error ? nextError.message : String(nextError))
    } finally {
      setSecretBusy(false)
    }
  }

  const runCredentialAction = async (
    action: () => Promise<{ success: boolean; error?: string }>,
    successMessage: string,
  ): Promise<void> => {
    revealGeneration.current += 1
    setCredentialBusy(true)
    setCredentialMessage(null)
    try {
      const result = await action()
      setCredentialMessage(result.success ? successMessage : (result.error ?? '凭证操作失败'))
      setRevealedCredentialFields({})
      await refreshConnections()
    } catch (nextError: unknown) {
      setCredentialMessage(nextError instanceof Error ? nextError.message : String(nextError))
    } finally {
      setCredentialBusy(false)
    }
  }

  const revealCredentialField = async (id: string, field: string): Promise<void> => {
    const key = `${id}:${field}`
    const generation = revealGeneration.current
    if (revealedCredentialFields[key] !== undefined) {
      setRevealedCredentialFields((current) => {
        const next = { ...current }
        delete next[key]
        return next
      })
      return
    }
    setCredentialBusy(true)
    setCredentialMessage(null)
    try {
      const result = await window.cclinkStudio.credentials.revealField(id, field)
      if (generation !== revealGeneration.current) return
      if (!result.success || result.value === undefined) {
        setCredentialMessage(result.error ?? '无法显示凭证字段')
        return
      }
      setRevealedCredentialFields((current) => ({ ...current, [key]: result.value! }))
      const timer = setTimeout(() => {
        revealTimers.current.delete(timer)
        setRevealedCredentialFields((current) => {
          if (current[key] === undefined) return current
          const next = { ...current }
          delete next[key]
          return next
        })
      }, 30_000)
      revealTimers.current.add(timer)
    } catch {
      if (generation === revealGeneration.current)
        setCredentialMessage('无法显示凭证字段，请重试。')
    } finally {
      setCredentialBusy(false)
    }
  }

  const resetAll = async (): Promise<void> => {
    if (
      !window.confirm(
        '把所有设置恢复为默认值？不只是本页，无法撤销。\n\n' +
          '会删除旧版或自定义 Claude Code 密钥和 Meshy 密钥。已迁移或新建的服务商账户及关联会保留。' +
          '会清空工作台名称和图标、GitHub 用户名、自定义快捷键、网络代理和最近项目列表。' +
          '项目文件不受影响。',
      )
    )
      return
    await resetSettings()
    await usePersonalizationStore.getState().load()
    // 先应用重置后的外观，再查询替身。桌面权限弹窗不应挡住其他设置刷新。
    void usePersonalizationStore.getState().loadAlias()

    await refreshSecretStatus()
    await refreshCredentialStatus()
  }

  const [missing, setMissing] = useState(false)
  useEffect(() => {
    setMissing(false)
    if (!target.key || target.preset) return
    const row = content.current?.querySelector<HTMLElement>(
      '[data-setting-key="' + target.key + '"]',
    )
    if (!row) {
      setMissing(true)
      return
    }
    row.classList.add('settings-search-hit')
    row.scrollIntoView?.({ block: target.key === 'externalMcp' ? 'start' : 'center' })
    const control = row.querySelector<HTMLElement>(
      'input:not(:disabled),select:not(:disabled),button:not(:disabled):not(.settings-reset-setting)',
    )
    ;(target.key === 'externalMcp' ? row : (control ?? row)).focus({ preventScroll: true })
    return () => row.classList.remove('settings-search-hit')
  }, [target])

  // 外观页名称与图标草稿的唯一离开守卫：侧栏、搜索、外部定向和返回工作台共用。
  const draftRef = useRef<PersonalizationDraftHandle | null>(null)
  const [pendingLeave, setPendingLeave] = useState<{ proceed: () => void } | null>(null)
  const guardLeave = useCallback((proceed: () => void): boolean => {
    if (!draftRef.current) return false
    if (draftRef.current.busy) return true
    setPendingLeave((pending) => pending ?? { proceed })
    return true
  }, [])
  useEffect(() => registerSettingsLeaveGuard(guardLeave), [guardLeave])

  const navigateSettings = (
    section: SettingsSectionId,
    service = connectionService,
    provider?: ModelProvider,
    hostTarget?: SettingsLocation['hostTarget'],
    /** 真正完成导航后执行；被守卫拦下时延后到用户确认离开。 */
    onNavigated?: () => void,
  ): boolean => {
    if (section === 'connections' && service === 'opencode') section = 'agent-models'
    if (section === 'connections' && service === 'claude') section = 'agent-models'
    if (section === 'connections' && service === 'github') section = 'git-backup'
    if (section === 'connections' && service === 'datasource') section = 'data-connections'
    if (section === 'connections' && service === 'web-search') section = 'search-service'
    if (
      section === activeSection &&
      hostTarget === location.hostTarget &&
      provider === focusProvider &&
      (!['connections', 'agent-models'].includes(section) || service === connectionService)
    ) {
      onNavigated?.()
      return true
    }
    if (
      section !== activeSection &&
      guardLeave(() => navigateRef.current(section, service, provider, hostTarget, onNavigated))
    )
      return false
    if (
      ['connections', 'agent-models', 'provider-keys', 'search-service', 'git-backup'].includes(
        activeSection,
      )
    ) {
      if (connectionsBusy) return false
      if (
        connectionDirty &&
        !window.confirm('放弃尚未保存的输入并切换页面？已保存的配置保持不变。')
      )
        return false
    }
    setProviderDirty(false)
    setServiceFormDirty(false)
    if (section === 'agent-models' && service !== 'claude') service = 'opencode'
    setTarget({})
    setLocation({ section, service, provider, hostTarget })
    // 外部定位或搜索切换时重置表单，页内选择则沿用表单自身的清理与确认流程。
    setFormKey((key) => key + 1)
    onNavigated?.()
    return true
  }
  const navigateRef = useRef(navigateSettings)
  navigateRef.current = navigateSettings

  const activeSectionMeta =
    SETTINGS_SECTIONS.find((section) => section.id === activeSection) ?? SETTINGS_SECTIONS[0]
  const hasShell = Boolean(shell)
  useLayoutEffect(() => {
    if (!hasShell) return
    useAppPageStore.getState().setSettingsActiveSection({
      id: activeSectionMeta.id,
      group: activeSectionMeta.group,
      label: activeSectionMeta.label,
    })
    return () => useAppPageStore.getState().setSettingsActiveSection(undefined)
  }, [hasShell, activeSectionMeta.id, activeSectionMeta.group, activeSectionMeta.label])

  const sidebarBody = (
    <>
      {shell && (
        <div className="studio-settings-nav-head">
          <b>⚙ Studio 设置</b>
          <span className="studio-settings-scope-pill">全局</span>
        </div>
      )}
      <div className="settings-search">
        <IconSearch size={14} />
        <input
          type="text"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          placeholder="搜索设置"
        />
      </div>

      {searchResults.length > 0 ? (
        <div className="settings-search-results">
          {searchResults.map((result) => (
            <button
              key={`${result.sectionId}:${result.label}`}
              type="button"
              className="settings-search-result"
              disabled={
                [
                  'connections',
                  'git-backup',
                  'provider-keys',
                  'agent-models',
                  'search-service',
                ].includes(activeSection) && connectionsBusy
              }
              onClick={() => {
                navigateSettings(
                  result.sectionId,
                  result.service ?? 'claude',
                  result.provider,
                  result.focusHost ? 'component' : undefined,
                  () => {
                    setSearchQuery('')
                    setTarget({ key: result.key })
                  },
                )
              }}
            >
              <span>{result.label}</span>
              <small>{result.description}</small>
            </button>
          ))}
        </div>
      ) : (
        <nav className="settings-nav">
          {SETTINGS_SECTIONS.map((section, index) => {
            const Icon = section.icon
            return (
              <Fragment key={section.id}>
                {(index === 0 || SETTINGS_SECTIONS[index - 1].group !== section.group) && (
                  <div className="settings-nav-group">{section.group}</div>
                )}
                <button
                  type="button"
                  ref={activeSection === section.id ? revealSettingsItem : undefined}
                  className={`settings-nav-item ${activeSection === section.id ? 'active' : ''}`}
                  disabled={
                    [
                      'connections',
                      'git-backup',
                      'provider-keys',
                      'agent-models',
                      'search-service',
                    ].includes(activeSection) && connectionsBusy
                  }
                  onClick={() => {
                    // 重复点击当前栏目时保留已选服务和正在编辑的表单。
                    if (section.id === activeSection) return
                    navigateSettings(
                      section.id,
                      section.id === 'connections' ? 'meshy' : connectionService,
                    )
                  }}
                >
                  <Icon size={16} />
                  <span>{section.label}</span>
                </button>
              </Fragment>
            )
          })}
        </nav>
      )}
    </>
  )

  const mainContent = (
    <main ref={content} className="settings-content" data-section={activeSection}>
      {missing && <p role="alert">此设置当前不可用，请检查所在分区。</p>}
      {![
        'appearance',
        'editor',
        'shortcuts',
        'reminders',
        'voice-input',
        'diagnostics',
        'components',
        'model-usage',
        'compute-slots',
        'owner-defaults',
        'connections',
        'provider-keys',
        'agent-models',
        'search-service',
        'data-connections',
        'cclink',
        'codexhost',
        'studio-pairing',
        'web-accounts',
        'personal-wechat',
        'roles',
      ].includes(activeSection) && (
        <div className="settings-header">
          <h2>{SETTINGS_SECTIONS.find((section) => section.id === activeSection)?.label}</h2>
          <button
            type="button"
            className="settings-reset-all"
            title="把所有设置页恢复为默认值，不只是本页"
            onClick={() => void resetAll()}
          >
            恢复所有设置
          </button>
        </div>
      )}

      {loading && <div className="settings-description">正在加载设置...</div>}
      {error && <div className="settings-error">{error}</div>}
      <SettingsSyncDiagnosticsView diagnostics={syncDiagnostics} variant="banner" />

      {activeSection === 'web-accounts' && (
        <section className="settings-section">
          <h2>网站与账号</h2>
          <p className="settings-description">
            本机网站账号与登录状态；任务使用账号仍遵循原任务授权。
          </p>
          <WebResourcesSidebar
            workspaceRef={workspaceRef}
            workspacePath={workspaceRef.kind === 'local' ? workspaceRef.path : null}
          />
        </section>
      )}
      {activeSection === 'personal-wechat' && <WechatSettings />}
      {activeSection === 'roles' && (
        <section className="settings-section">
          <h2>角色</h2>
          <p className="settings-description">
            复用原角色库。角色用于会话与任务，不改变当前项目类型。
          </p>
          <AgentRolesSidebar key={rolesSyncRev} />
        </section>
      )}
      {activeSection === 'data-connections' && (
        <section className="settings-section">
          <h2>数据源连接</h2>
          <DataSourcesPanel key={dataCloudSyncRev} configuration />
        </section>
      )}
      {(activeSection === 'cclink' ||
        activeSection === 'codexhost' ||
        activeSection === 'studio-pairing') && (
        <RemoteDevicesSection
          key={`${activeSection}:${remoteHostsSyncRev}`}
          service={activeSection}
          initialIncoming={location.hostTarget === 'incoming'}
          onManageHost={() => navigateSettings('components', undefined, undefined, 'component')}
          onOpenQuota={() => navigateSettings('compute-slots')}
        />
      )}
      {activeSection === 'diagnostics' && <DiagnosticsSettings navigate={navigateSettings} />}
      {activeSection === 'appearance' && (
        <div className="appearance-settings">
          <div className="appearance-shell">
            <h2 className="appearance-title">外观</h2>
            <section className="appearance-section" aria-labelledby="appearance-interface">
              <div className="appearance-section-head">
                <h3 id="appearance-interface">界面</h3>
                <span>立即生效</span>
              </div>
              <div className="settings-row" data-setting-key="theme" tabIndex={-1}>
                <div className="settings-label">
                  <span id="appearance-theme-label">主题</span>
                  <span className="settings-description">选择界面配色方案。</span>
                </div>
                <div className="settings-control">
                  <ThemeSegmented value={theme} onChange={setTheme} />
                </div>
              </div>

              <SettingsRow settingKey="appZoomLevel" settings={settings} onReset={resetOne}>
                <div className="settings-label">
                  <span>应用缩放</span>
                  <span className="settings-description">按百分比调整界面比例，默认 100%。</span>
                </div>
                <div className="settings-control appearance-buttons">
                  <div className="appearance-stepper">
                    <button
                      type="button"
                      aria-label="缩小界面"
                      disabled={settings.appZoomLevel <= APP_ZOOM_LEVEL_MIN}
                      onClick={() => void stepAppZoomLevel(-1).catch(ignoreZoomError)}
                    >
                      −
                    </button>
                    <output aria-live="polite">{appZoomPercent(settings.appZoomLevel)}%</output>
                    <button
                      type="button"
                      aria-label="放大界面"
                      disabled={settings.appZoomLevel >= APP_ZOOM_LEVEL_MAX}
                      onClick={() => void stepAppZoomLevel(1).catch(ignoreZoomError)}
                    >
                      +
                    </button>
                  </div>
                  <button
                    type="button"
                    className="appearance-btn"
                    disabled={settings.appZoomLevel === 0}
                    onClick={() => void updateAppZoomLevel(0).catch(ignoreZoomError)}
                  >
                    恢复 100%
                  </button>
                </div>
              </SettingsRow>

              <SettingsRow settingKey="clockTimeZone" settings={settings} onReset={resetOne}>
                <div className="settings-label">
                  <label htmlFor="clock-time-zone">时区</label>
                  <span className="settings-description">
                    状态栏、对话消息和编辑器插入的时间戳都使用此时区。
                  </span>
                </div>
                <div className="settings-control appearance-stack">
                  <select
                    id="clock-time-zone"
                    className="settings-select appearance-field"
                    value={settings.clockTimeZone}
                    onChange={(event) => update({ clockTimeZone: event.target.value })}
                  >
                    {CLOCK_TIME_ZONES.map((zone) => (
                      <option key={zone} value={zone}>
                        {timeZoneLabel(zone)}
                      </option>
                    ))}
                  </select>
                  <TimeZoneSample zone={settings.clockTimeZone} />
                </div>
              </SettingsRow>
            </section>
            <PersonalizationSettings draftRef={draftRef} />
          </div>
        </div>
      )}

      {activeSection === 'updates' && (
        <section className="settings-section">
          <div className="settings-group">
            <SettingsRow settingKey="updateTrack" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>更新通道</span>
                <span className="settings-description">
                  测试通道会接收公开的预发布版和正式版，草稿版本永远不会下发。
                  切换后需重新检查更新。
                </span>
              </div>
              <div className="settings-control">
                <select
                  className="settings-select"
                  value={settings.updateTrack}
                  onChange={(event) =>
                    update({ updateTrack: event.target.value as AppSettings['updateTrack'] })
                  }
                >
                  <option value="stable">稳定版</option>
                  <option value="beta">测试版（包含预发布）</option>
                </select>
              </div>
            </SettingsRow>
            <UpdateInstallationRow />
            {settings.updateTrack === 'beta' && (
              <div className="settings-row">
                <div className="settings-label">
                  <span>测试风险</span>
                  <span className="settings-description">
                    测试版可能存在未完成能力或兼容问题；可随时切回稳定版。
                  </span>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {activeSection === 'owner-defaults' && (
        <div className="owner-dialog own-global-defaults">
          <OwnerSettings key={botDefaultsSyncRev} />
        </div>
      )}
      {activeSection === 'components' && (
        <ComponentManagementSettings
          focusHost={location.hostTarget === 'component'}
          onHost={() => navigateSettings('codexhost', undefined, undefined, 'incoming')}
        />
      )}
      {activeSection === 'compute-slots' && (
        <>
          <ComputeSlotsSettings onOpenModelUsage={() => navigateSettings('model-usage')} />
          <GoQuotaPanel
            manage={() => {
              navigateSettings('agent-models', 'opencode', 'opencode-go')
            }}
          />
        </>
      )}
      {activeSection === 'model-usage' && (
        <>
          <ModelUsageSettings onOpenRuntimeQuota={() => navigateSettings('compute-slots')} />
          <WebSearchUsageSection onOpenSettings={() => navigateSettings('search-service')} />
        </>
      )}

      {(activeSection === 'provider-keys' ||
        activeSection === 'agent-models' ||
        activeSection === 'search-service') && (
        <ProviderSettings
          key={`${formKey}:${providerSyncRev}`}
          section={activeSection}
          selected={focusProvider}
          agent={connectionService === 'claude' ? 'claude' : 'opencode'}
          onSelect={(service, provider) =>
            setLocation({ section: activeSection, service, provider })
          }
          onRefresh={refreshConnections}
          onBusy={setConnectionBusy}
          onDirty={setProviderDirty}
          externalDirty={serviceFormDirty}
          navigate={(section, service, provider) => {
            navigateSettings(section, service, provider)
          }}
          claudeAdvanced={
            <div className="mc-detail">
              <details className="mc-adv-box">
                <summary>
                  <span>Claude Code 运行时</span>
                  <span
                    className={`connections-status ${claudeRuntimeStatus?.active ? 'success' : ''}`}
                  >
                    {claudeRuntimeStatus?.active
                      ? `${claudeRuntimeStatus.state} · ${claudeRuntimeStatus.active.source}`
                      : (claudeRuntimeStatus?.state ?? '未检测')}
                  </span>
                </summary>
                <div className="mc-adv-box-body">
                  <fieldset className="connections-storage-controls" disabled={connectionsBusy}>
                    <div className="settings-group">
                      <SettingsRow
                        settingKey="claudeRuntimeSource"
                        settings={settings}
                        onReset={resetOne}
                      >
                        <div className="settings-label">
                          <span>Claude Code 运行时</span>
                          <span className="settings-description">
                            所有运行时均使用 Studio 独立配置和 API Key，不读取或修改本机 Claude
                            登录。
                          </span>
                        </div>
                        <div className="settings-control">
                          <select
                            className="settings-select"
                            value={claudeRuntimeSource}
                            onChange={(event) => {
                              const source = event.target.value as ClaudeRuntimeSource
                              setClaudeRuntimeSource(source)
                              if (source === 'managed' && !claudeManagedVersion) {
                                setClaudeManagedVersion(MANAGED_CLAUDE_RUNTIME_VERSION)
                              }
                            }}
                          >
                            <option value="managed">Studio 管理版本（安装后自动启用）</option>
                            <option value="system">系统安装</option>
                            <option value="custom">自定义路径</option>
                          </select>
                          <button
                            className="settings-secondary-btn"
                            type="button"
                            disabled={claudeRuntimeBusy}
                            onClick={() => void probeClaudeRuntime()}
                          >
                            检测
                          </button>
                          <button
                            className="settings-secondary-btn"
                            type="button"
                            disabled={claudeRuntimeBusy}
                            onClick={() => void applyClaudeRuntime()}
                          >
                            应用
                          </button>
                        </div>
                      </SettingsRow>
                      {claudeRuntimeSource === 'custom' && (
                        <SettingsRow
                          settingKey="claudeCodePath"
                          settings={settings}
                          onReset={resetOne}
                        >
                          <div className="settings-label">
                            <span>自定义可执行文件</span>
                            <span className="settings-description">
                              必须是可执行文件的绝对路径。
                            </span>
                          </div>
                          <div className="settings-control">
                            <input
                              className="settings-input"
                              value={claudeRuntimePath}
                              onChange={(event) => {
                                setClaudeRuntimePath(event.target.value)
                              }}
                            />
                          </div>
                        </SettingsRow>
                      )}
                      {claudeRuntimeSource === 'managed' && (
                        <SettingsRow
                          settingKey="claudeManagedVersion"
                          settings={settings}
                          onReset={resetOne}
                        >
                          <div className="settings-label">
                            <span>Studio 管理版本</span>
                            <span className="settings-description">
                              在“组件管理”安装后自动启用，无需填写路径。配置和聊天记录保存在 Studio
                              独立目录。
                            </span>
                          </div>
                          <div className="settings-control">
                            <input
                              className="settings-input"
                              value={claudeManagedVersion}
                              readOnly
                              placeholder={MANAGED_CLAUDE_RUNTIME_VERSION}
                            />
                          </div>
                        </SettingsRow>
                      )}
                      <div className="settings-row">
                        <div className="settings-label">
                          <span>当前状态</span>
                          <span className="settings-description">
                            {claudeRuntimeStatus?.failure
                              ? `${claudeRuntimeStatus.state} · ${claudeRuntimeStatus.failure.code}: ${claudeRuntimeStatus.failure.message}`
                              : claudeRuntimeStatus?.active
                                ? `${claudeRuntimeStatus.state} · ${claudeRuntimeStatus.active.source} · Claude Code ${claudeRuntimeStatus.active.claudeCodeVersion}`
                                : '尚未激活 Claude Code 运行时'}
                          </span>
                        </div>
                        {claudeRuntimeMessage && (
                          <div className="settings-control">
                            <span className="settings-description">{claudeRuntimeMessage}</span>
                          </div>
                        )}
                      </div>
                      {(secretStatus?.codexApiKeyConfigured || codexMessage) && (
                        <div
                          className="settings-row settings-secret-row"
                          data-retired-codex-acp-key
                        >
                          <div className="settings-label">
                            <span>旧版 Codex ACP 的 API Key</span>
                            <span className="settings-description">
                              Codex ACP 已停用，这把 Key 不再使用。Codex
                              现在使用本机登录，不需要它。
                            </span>
                          </div>
                          <div className="settings-secret-control">
                            {secretStatus?.codexApiKeyConfigured && (
                              <button
                                className="settings-danger-btn"
                                type="button"
                                disabled={secretBusy}
                                onClick={() => void clearCodexApiKey()}
                              >
                                删除旧版 Codex ACP 的 API Key
                              </button>
                            )}
                            {codexMessage && (
                              <span className="settings-description">{codexMessage}</span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </fieldset>
                  <div className="mc-inline">
                    <button
                      type="button"
                      className="mc-btn-sm"
                      onClick={() => navigateSettings('components')}
                    >
                      安装或管理运行组件
                    </button>
                  </div>
                </div>
              </details>

              <details
                className="mc-adv-box"
                open={initialSection === 'connections:claude-advanced'}
              >
                <summary>
                  <span>其他预设与自定义接口（智谱 / 通义 / Kimi / 自定义 Base URL）</span>
                  <span
                    className={`connections-status ${
                      credentialMetadata.some(
                        (record) => record.id === 'agent:default' && record.configured,
                      )
                        ? 'success'
                        : ''
                    }`}
                  >
                    {credentialMetadata.some(
                      (record) => record.id === 'agent:default' && record.configured,
                    )
                      ? '已保存'
                      : '未配置'}
                  </span>
                </summary>
                <ServiceConnectionForm
                  key={`claude:${connectionsSyncRev}`}
                  service="claude"
                  busy={connectionsBusy}
                  settings={settings}
                  metadata={credentialMetadata}
                  storageStatus={credentialStatus}
                  onRefresh={refreshConnections}
                  onComponents={() => navigateSettings('components')}
                  hideHeading
                  hideRuntimeDetails
                  setBusy={setServiceFormBusy}
                  setDirty={setServiceFormDirty}
                />
              </details>
            </div>
          }
          storageSettings={
            <details className="mc-adv-box">
              <summary>
                <span>本地凭证存储与高级维护</span>
                <span
                  className={`connections-status ${
                    credentialStatus?.status === 'ready' ? 'success' : ''
                  }`}
                >
                  {credentialStatus
                    ? `${credentialStatus.status} · ${credentialStatus.configuredCount} 项凭证`
                    : '正在读取…'}
                </span>
              </summary>
              <div className="mc-adv-box-body">
                <fieldset className="connections-storage-controls" disabled={connectionsBusy}>
                  <section className="settings-section">
                    <h2>本地凭证</h2>
                    <div className="settings-group">
                      <div className="settings-row">
                        <div className="settings-label">
                          <span>凭证文件</span>
                          <span className="settings-description">
                            {credentialStatus?.filePath ?? '正在读取…'}
                          </span>
                          <span className="settings-description">
                            状态：{credentialStatus?.status ?? 'unknown'} · 已配置{' '}
                            {credentialStatus?.configuredCount ?? 0} 项
                          </span>
                          <span className="settings-description">
                            凭证以明文保存在本机，拥有当前系统用户权限的程序可以读取。
                          </span>
                        </div>
                        <div className="settings-control settings-control-inline">
                          <button
                            type="button"
                            disabled={credentialBusy}
                            onClick={() =>
                              void runCredentialAction(
                                () => window.cclinkStudio.credentials.openDirectory(),
                                '已打开凭证目录',
                              )
                            }
                          >
                            打开目录
                          </button>
                          <button
                            type="button"
                            disabled={credentialBusy}
                            onClick={() =>
                              void runCredentialAction(
                                () => window.cclinkStudio.credentials.reload(),
                                '已重新加载磁盘版本',
                              )
                            }
                          >
                            重新加载
                          </button>
                        </div>
                      </div>

                      {credentialStatus?.message && (
                        <div className="settings-row">
                          <div className="settings-label">
                            <span>状态提示</span>
                            <span className="settings-description">{credentialStatus.message}</span>
                          </div>
                        </div>
                      )}

                      {credentialStatus && credentialStatus.legacyEncryptedFiles.length > 0 && (
                        <div className="settings-row">
                          <div className="settings-label">
                            <span>旧版加密文件</span>
                            <span className="settings-description">
                              无法在不访问系统钥匙串的情况下迁移，请重新输入对应凭证。
                            </span>
                            {credentialStatus.legacyEncryptedFiles.map((filePath) => (
                              <span key={filePath} className="settings-description">
                                {filePath}
                              </span>
                            ))}
                          </div>
                          <div className="settings-control">
                            <button
                              type="button"
                              disabled={credentialBusy}
                              onClick={() => {
                                if (!window.confirm('确认删除检测到的全部旧版加密凭证文件？'))
                                  return
                                void runCredentialAction(
                                  () => window.cclinkStudio.credentials.removeLegacyFiles(),
                                  '旧版加密凭证文件已删除',
                                )
                              }}
                            >
                              删除旧文件
                            </button>
                          </div>
                        </div>
                      )}

                      {credentialMetadata.map((credential) =>
                        credential.id === OPEN_CODE_KEY ||
                        credential.id.startsWith('extension:studio-search:') ||
                        credential.id.startsWith('agent:connection:') ||
                        credential.id === 'agent:default' ||
                        credential.id === 'extension:deepseek-search:default' ? (
                          <div className="settings-row" key={credential.id}>
                            <span>
                              {credential.id === OPEN_CODE_KEY
                                ? 'OpenCode · OpenAI'
                                : credential.id === 'agent:default'
                                  ? '内置 Claude Code'
                                  : credential.id === 'extension:deepseek-search:default'
                                    ? 'DeepSeek · 联网搜索'
                                    : credential.consumers.join(' · ')}{' '}
                              · ••••••••
                            </span>
                            <button
                              type="button"
                              className="settings-secondary-btn"
                              onClick={() =>
                                navigateSettings(
                                  credential.id.startsWith('extension:studio-search:')
                                    ? 'search-service'
                                    : credential.id === 'agent:default'
                                      ? 'agent-models'
                                      : 'provider-keys',
                                  credential.id === 'agent:default' ? 'claude' : undefined,
                                )
                              }
                            >
                              管理密钥
                            </button>
                          </div>
                        ) : (
                          <div key={credential.id} className="settings-row">
                            <div className="settings-label">
                              <span>{credential.id}</span>
                              <span className="settings-description">
                                {credential.kind} ·{' '}
                                {credential.consumers.join('、') || '暂无消费者'} · 更新于{' '}
                                {credential.updatedAt ?? '未知'}
                              </span>
                              {credential.fieldNames.map((field) => {
                                const key = `${credential.id}:${field}`
                                const revealed = revealedCredentialFields[key]
                                return (
                                  <span key={field} className="settings-description">
                                    {field}: {revealed ?? '••••••••'}
                                  </span>
                                )
                              })}
                            </div>
                            <div className="settings-control settings-control-inline">
                              {credential.fieldNames.map((field) => {
                                const key = `${credential.id}:${field}`
                                return (
                                  <span
                                    key={field}
                                    className="settings-control settings-control-inline"
                                  >
                                    <button
                                      type="button"
                                      disabled={credentialBusy}
                                      onClick={() =>
                                        void revealCredentialField(credential.id, field)
                                      }
                                    >
                                      {revealedCredentialFields[key] === undefined
                                        ? '显示'
                                        : '隐藏'}{' '}
                                      {field}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={credentialBusy}
                                      onClick={() =>
                                        void runCredentialAction(
                                          () =>
                                            window.cclinkStudio.credentials.copyField(
                                              credential.id,
                                              field,
                                            ),
                                          `已复制 ${credential.id}.${field}`,
                                        )
                                      }
                                    >
                                      复制
                                    </button>
                                  </span>
                                )
                              })}
                              <button
                                type="button"
                                disabled={credentialBusy}
                                onClick={() => {
                                  if (
                                    !window.confirm(
                                      `确认清除 ${credential.consumers.join('、') || credential.id} 的凭证？相关功能将需要重新配置。`,
                                    )
                                  )
                                    return
                                  void runCredentialAction(
                                    () => window.cclinkStudio.credentials.remove(credential.id),
                                    `已清除 ${credential.id}`,
                                  )
                                }}
                              >
                                清除
                              </button>
                            </div>
                          </div>
                        ),
                      )}

                      {credentialMetadata.length === 0 && (
                        <div className="settings-row">
                          <div className="settings-label">
                            <span>尚未保存凭证</span>
                            <span className="settings-description">
                              从上方添加模型密钥，或前往「素材与云服务」「Git 备份」配置对应服务。
                            </span>
                          </div>
                        </div>
                      )}

                      <div className="settings-row">
                        <div className="settings-label">
                          <span>清除全部</span>
                          <span className="settings-description">
                            只清除 CCLink Studio 管理的第三方凭证，不删除项目配置。
                          </span>
                        </div>
                        <div className="settings-control">
                          <button
                            type="button"
                            disabled={credentialBusy || credentialMetadata.length === 0}
                            onClick={() => {
                              if (
                                !window.confirm(
                                  `确认清除 ${credentialMetadata.length} 项凭证？受影响功能：${credentialMetadata.flatMap((item) => item.consumers).join('、')}。此操作不可撤销。`,
                                )
                              )
                                return
                              void runCredentialAction(
                                () => window.cclinkStudio.credentials.clearAll(),
                                '全部本地凭证已清除',
                              )
                            }}
                          >
                            清除全部
                          </button>
                        </div>
                      </div>

                      {credentialMessage && (
                        <div className="settings-description">{credentialMessage}</div>
                      )}
                    </div>
                  </section>
                </fieldset>
              </div>
            </details>
          }
        />
      )}
      {activeSection === 'connections' && (
        <ApiConnectionsSettings
          key={connectionsSyncRev}
          service={connectionService}
          busy={connectionsBusy}
          onSelectService={(service) => navigateSettings('connections', service)}
          onBusyChange={setServiceFormBusy}
          onDirtyChange={setServiceFormDirty}
          settings={settings}
          metadata={credentialMetadata}
          storageStatus={credentialStatus}
          onRefresh={refreshConnections}
          onComponents={() => navigateSettings('components')}
        />
      )}

      {activeSection === 'agent-capabilities' && (
        <AgentCapabilitiesSettings request={target} settings={settings} updateSettings={update} />
      )}

      {activeSection === 'browser' && <DownloadLocationSettings />}
      {activeSection === 'browser' && (
        <section className="settings-section">
          <h3>网页</h3>
          <div className="settings-group">
            <SettingsRow settingKey="defaultZoomMode" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>默认缩放</span>
                <span className="settings-description">新浏览器 Tab 的默认缩放模式。</span>
              </div>
              <div className="settings-control">
                <select
                  className="settings-select"
                  value={settings.defaultZoomMode}
                  onChange={(event) =>
                    update({
                      defaultZoomMode: event.target.value as AppSettings['defaultZoomMode'],
                    })
                  }
                >
                  <option value="fit">适应宽度</option>
                  <option value="manual">手动缩放</option>
                </select>
              </div>
            </SettingsRow>

            <SettingsRow
              settingKey="browserAddressBarAutoHide"
              settings={settings}
              onReset={resetOne}
            >
              <div className="settings-label">
                <span>把本页栏并入切页栏</span>
                <span className="settings-description">
                  只对网页生效，适合小屏幕。开启后网址和网页按钮放进标签那一行；左右分栏时仍是两行。
                </span>
              </div>
              <div className="settings-control">
                <Toggle
                  checked={settings.browserAddressBarAutoHide}
                  onChange={(checked) => update({ browserAddressBarAutoHide: checked })}
                />
              </div>
            </SettingsRow>

            <SettingsRow settingKey="browserNightMode" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>网页夜览</span>
                <span className="settings-description">
                  将所有浏览器窗口中的浅色网页调暗，保留网站原有的深色主题。也可在本页栏切换。
                </span>
              </div>
              <div className="settings-control">
                <Toggle
                  checked={settings.browserNightMode}
                  onChange={(checked) => update({ browserNightMode: checked })}
                />
              </div>
            </SettingsRow>

            <SettingsRow settingKey="browserSearchEngine" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>地址栏搜索引擎</span>
                <span className="settings-description">
                  地址栏输入的不是网址时，用它搜索；开头加 ? 可强制搜索。
                </span>
              </div>
              <div className="settings-control">
                <select
                  className="settings-select"
                  value={settings.browserSearchEngine}
                  onChange={(event) =>
                    update({
                      browserSearchEngine: event.target.value as AppSettings['browserSearchEngine'],
                    })
                  }
                >
                  {BROWSER_SEARCH_ENGINES.map((engine) => (
                    <option key={engine} value={engine}>
                      {BROWSER_SEARCH_ENGINE_LABELS[engine]}
                    </option>
                  ))}
                </select>
              </div>
            </SettingsRow>

            <SettingsRow settingKey="defaultDeviceMode" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>默认设备模式</span>
                <span className="settings-description">桌面或移动视口。</span>
              </div>
              <div className="settings-control">
                <select
                  className="settings-select"
                  value={settings.defaultDeviceMode}
                  onChange={(event) =>
                    update({
                      defaultDeviceMode: event.target.value as AppSettings['defaultDeviceMode'],
                    })
                  }
                >
                  <option value="desktop">桌面</option>
                  <option value="mobile">移动</option>
                </select>
              </div>
            </SettingsRow>
          </div>
        </section>
      )}

      {activeSection === 'browser' && (
        <section className="settings-section">
          <h3>Agent 接管网页</h3>
          <SettingsRow settingKey="browserAutomationMode" settings={settings} onReset={resetOne}>
            <BrowserAutomationSettings />
          </SettingsRow>
        </section>
      )}

      {activeSection === 'network' && <NetworkProxySettings settings={settings} />}

      {activeSection === 'editor' && (
        <EditorSettings settings={settings} update={update} onReset={resetOne} />
      )}

      {activeSection === 'git-backup' && (
        <section className="api-connections mc" aria-label="Git 备份">
          <header className="mc-row mc-header">
            <div>
              <h1>Git 备份</h1>
              <small>
                配置 GitHub 账号与 Personal Access Token，供 Git 备份、Bot 调研和项目管理使用。
              </small>
            </div>
            <span className="connections-scope-badge">本机全局</span>
          </header>
          <ServiceConnectionForm
            key={`github:${connectionsSyncRev}`}
            service="github"
            busy={connectionsBusy}
            settings={settings}
            metadata={credentialMetadata}
            storageStatus={credentialStatus}
            onRefresh={refreshConnections}
            onComponents={() => navigateSettings('components')}
            refreshOnFocus
            setBusy={setServiceFormBusy}
            setDirty={setServiceFormDirty}
          />
        </section>
      )}

      {activeSection === 'cad' && (
        <section className="settings-section">
          <div className="settings-group">
            <SettingsRow settingKey="cadBackend" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>STEP/STP 预览后端</span>
                <span className="settings-description">
                  开源壳只配置用户本机已有 FreeCAD，不下载 CAD 运行时。
                </span>
              </div>
              <div className="settings-control">
                <select
                  className="settings-select"
                  value={settings.cadBackend}
                  onChange={(event) =>
                    update({ cadBackend: event.target.value as AppSettings['cadBackend'] })
                  }
                >
                  <option value="none">未启用</option>
                  <option value="local-freecad">本机 FreeCAD</option>
                  <option value="managed-freecad" disabled>
                    托管 FreeCAD（未实现）
                  </option>
                  <option value="occt-experimental">OpenCascade 实验后端</option>
                </select>
              </div>
            </SettingsRow>

            <SettingsRow settingKey="freecadPath" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>FreeCAD 路径</span>
                <span className="settings-description">
                  可填写 FreeCADCmd / FreeCAD 可执行文件路径；留空时自动查找常见安装位置和 PATH。
                </span>
              </div>
              <div className="settings-control">
                <input
                  className="settings-input"
                  value={settings.freecadPath}
                  placeholder="/Applications/FreeCAD.app/Contents/MacOS/FreeCADCmd"
                  onChange={(event) => update({ freecadPath: event.target.value })}
                />
              </div>
            </SettingsRow>

            <div className="settings-row">
              <div className="settings-label">
                <span>后端检测</span>
                <span className="settings-description">{cadStatusLabel(cadStatus)}</span>
                {cadStatus?.error?.detail && (
                  <span className="settings-description">{cadStatus.error.detail}</span>
                )}
                {cadActionError && <span className="settings-description">{cadActionError}</span>}
              </div>
              <div className="settings-control settings-control-inline">
                <button type="button" onClick={refreshCadStatus} disabled={cadChecking}>
                  {cadChecking ? '检测中' : '检测'}
                </button>
              </div>
            </div>

            <SettingsRow settingKey="cadCacheEnabled" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>启用 CAD 转换缓存</span>
                <span className="settings-description">
                  缓存 STEP/STP 转换后的预览 mesh 和尺寸 metadata。
                </span>
              </div>
              <div className="settings-control">
                <Toggle
                  checked={settings.cadCacheEnabled}
                  onChange={(checked) => update({ cadCacheEnabled: checked })}
                />
              </div>
            </SettingsRow>

            <SettingsRow settingKey="cadCacheLimitMb" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>CAD 缓存上限</span>
                <span className="settings-description">{settings.cadCacheLimitMb} MB</span>
              </div>
              <div className="settings-control">
                <input
                  className="settings-input"
                  type="number"
                  min={128}
                  step={128}
                  value={settings.cadCacheLimitMb}
                  onChange={(event) => update({ cadCacheLimitMb: Number(event.target.value) })}
                />
              </div>
            </SettingsRow>

            <div className="settings-row">
              <div className="settings-label">
                <span>转换缓存</span>
                <span className="settings-description">
                  {cadCacheStatus
                    ? `${cadCacheStatus.entryCount} 项 · ${formatBytes(cadCacheStatus.bytes)} · ${cadCacheStatus.cachePath}`
                    : '尚未读取缓存状态'}
                </span>
              </div>
              <div className="settings-control settings-control-inline">
                <button type="button" onClick={refreshCadStatus} disabled={cadChecking}>
                  刷新
                </button>
                <button type="button" onClick={clearCadCache} disabled={cadChecking}>
                  清理缓存
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {activeSection === 'reminders' && (
        <section className="settings-section">
          <ReminderPanel />
        </section>
      )}
      {activeSection === 'voice-input' && (
        <VoiceInputSettings
          settings={settings}
          update={update}
          onReset={resetOne}
          onOpenShortcuts={() => navigateSettings('shortcuts')}
          onOpenComponents={() => navigateSettings('components', undefined, undefined, 'component')}
        />
      )}

      {activeSection === 'shortcuts' && (
        <section className="settings-section">
          <KeybindingsSettings />
        </section>
      )}

      {activeSection === 'about' && (
        <section className="settings-section">
          <div className="settings-group">
            <div className="settings-row">
              <div className="settings-label">
                <span>CCLink Studio</span>
                <span className="settings-description">
                  开源桌面工作台壳，不内置官方生产 API、账号、订阅、云同步或网络工作区服务。
                </span>
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-label">
                <span>当前阶段</span>
                <span className="settings-description">
                  官方账号、同步、发布和网络运行时由 cclink-dev 与 chat-cc 承接，本仓库保留本地
                  Agent、浏览器、编辑器、文件和终端能力。
                </span>
              </div>
            </div>
          </div>
        </section>
      )}
    </main>
  )

  return (
    <div className="settings-page">
      {shell ? (
        <>
          <aside
            id="workspace-sidebar"
            className={`workspace-sidebar-shell settings-sidebar studio-settings-sidebar ${shell.sidebarVisible ? '' : 'collapsed'}`}
            inert={!shell.sidebarVisible}
            style={{
              width: shell.sidebarWidth,
              minWidth: shell.sidebarWidth,
              opacity: shell.sidebarVisible ? 1 : 0,
            }}
          >
            <div className="studio-settings-sidebar-inner">{sidebarBody}</div>
          </aside>
          {shell.sidebarVisible && shell.resizeHandle}
          <div className="studio-settings-center">
            <header className="studio-settings-center-header">
              <div className="studio-settings-crumb">
                <span>Studio 设置</span>
                <span aria-hidden="true">›</span>
                <span>{activeSectionMeta.group}</span>
                <span aria-hidden="true">›</span>
                <strong>{activeSectionMeta.label}</strong>
              </div>
              <span className="studio-settings-scope-note">全局设置，对所有项目生效</span>
              <button type="button" onClick={shell.onClose}>
                返回工作台
              </button>
            </header>
            <div className="studio-settings-panel-body">{mainContent}</div>
          </div>
        </>
      ) : (
        <>
          <aside className="settings-sidebar">{sidebarBody}</aside>
          {mainContent}
        </>
      )}
      {pendingLeave && (
        <UnsavedChangesDialog
          onCancel={() => setPendingLeave(null)}
          onDiscard={() => {
            draftRef.current?.discard()
            setPendingLeave(null)
            draftRef.current = null
            pendingLeave.proceed()
          }}
          onSaveAndLeave={async () => {
            const draft = draftRef.current
            const saved = draft ? await draft.save() : true
            setPendingLeave(null)
            if (saved) {
              draftRef.current = null
              pendingLeave.proceed()
            }
          }}
        />
      )}
    </div>
  )
}
