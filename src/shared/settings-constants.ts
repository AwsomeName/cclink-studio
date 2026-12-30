import type { VoiceBarMode, VoiceBarSize } from './voice-bar'
import type { RuntimeOrders } from './runtime-order'
import type { NetworkProxyMode } from './network-proxy'
import type { DefaultRuntimeModels } from './agent-model'
import type { UpdateTrack } from './update/update-track'
import type { KeybindingOverride } from './keybindings'

export type { UpdateTrack } from './update/update-track'

/**
 * settings-constants — 跨进程共享的设置常量
 *
 * 主进程和渲染进程均可导入此文件，消除重复定义。
 * 新增提供商或修改默认值时只需改这一处。
 */

/** Agent 后端类型 */
export type BackendType = 'claude-code' | 'http-api'

/** Agent 引擎。M9 开源底座优先支持本机 Claude Code 完整工具模式。 */
export type AgentEngine = 'local-claude-code'

/** Claude Code 运行时来源。 */
export type ClaudeRuntimeSource = 'bundled' | 'managed' | 'system' | 'custom'

/** 当前 Studio 允许按需安装的 Claude Code Runtime 版本。 */
export const MANAGED_CLAUDE_RUNTIME_VERSION = '2.1.211'

// ADR 0078. Retired modes are accepted only by the on-disk migration.
export const PERMISSION_MODES = ['auto', 'full', 'strict'] as const
export const AUTO_ACCESS_CHOICES = ['pending', 'workspace', 'machine', 'migrated'] as const

/** 权限模式 */
export type PermissionMode = (typeof PERMISSION_MODES)[number]

/** 浏览器缩放模式 */
export type ZoomMode = 'fit' | 'manual'

/** 浏览器设备模式 */
export type DeviceMode = 'desktop' | 'mobile'

/** API 提供商 */
export type Provider =
  | 'anthropic'
  | 'deepseek'
  | 'glm'
  | 'qwen'
  | 'moonshot'
  | 'siliconflow'
  | 'openai'
  | 'custom'

/** API 格式 */
export type ApiFormat = 'anthropic' | 'openai'

/** Current local Claude Code backend support. OpenAI values remain type-readable for migration. */
export const SUPPORTED_AGENT_API_FORMATS = ['anthropic'] as const
export const SUPPORTED_AGENT_PROVIDERS = [
  'anthropic',
  'deepseek',
  'glm',
  'qwen',
  'moonshot',
  'siliconflow',
  'custom',
] as const satisfies readonly Provider[]

export function isSupportedAgentApiConfiguration(input: {
  provider: Provider
  apiFormat: ApiFormat
  backendType: BackendType
}): boolean {
  return (
    input.apiFormat === 'anthropic' &&
    input.backendType === 'claude-code' &&
    SUPPORTED_AGENT_PROVIDERS.includes(input.provider as (typeof SUPPORTED_AGENT_PROVIDERS)[number])
  )
}

/** CAD 转换后端 */
export type CadBackend = 'none' | 'local-freecad' | 'managed-freecad' | 'occt-experimental'

/** 提供商预设配置 */
export interface ProviderPreset {
  /** 显示名称 */
  label: string
  /** Anthropic 兼容端点（空字符串表示不支持） */
  anthropicBaseUrl: string
  /** OpenAI 兼容端点（空字符串表示不支持） */
  openaiBaseUrl: string
  /** 默认模型名 */
  defaultModel: string
}

/** 所有持久化的应用设置 */
export const DOWNLOAD_LOCATION_MODES = ['system', 'custom', 'ask'] as const
export type DownloadLocationMode = (typeof DOWNLOAD_LOCATION_MODES)[number]

export const BROWSER_AUTOMATION_MODES = ['on-demand', 'legacy-cdp'] as const
export type BrowserAutomationMode = (typeof BROWSER_AUTOMATION_MODES)[number]

export const THEME_SOURCES = ['dark', 'light', 'system'] as const
export type ThemeSourceSetting = (typeof THEME_SOURCES)[number]

export interface AppSettings {
  /** 已展示过的组件管理首次配置页版本；0 表示从未展示。 */
  componentSetupPageSeenVersion: number
  /** 应用内更新订阅轨道。 */
  updateTrack: UpdateTrack
  /** Agent 引擎 */
  agentEngine: AgentEngine
  /** Agent 后端类型（内部使用，由 apiFormat 决定） */
  backendType: BackendType
  /** 普通本机对话的下一句建议 */
  promptSuggestions: boolean
  /** Agent 权限模式 */
  permissionMode: PermissionMode
  autoProjectAccess: (typeof AUTO_ACCESS_CHOICES)[number]
  /** “我的空间”里用户亲自发起的对话可访问全机（ADR 0060）。 */
  personalSpaceFullAccess: boolean
  /** 被用户禁用的内置 Agent 工具模块 */
  disabledAgentToolModules: string[]
  /** 各本机算力位的默认模型偏好（不修改外部 CLI 自身配置）。 */
  defaultRuntimeModels: DefaultRuntimeModels
  /** Device-local preferences. Never an API billing grant. */
  runtimeOrders: RuntimeOrders
  /** Claude Code 运行时来源。 */
  claudeRuntimeSource: ClaudeRuntimeSource
  /** 自定义 Claude Code CLI 路径；仅在 claudeRuntimeSource=custom 时生效。 */
  claudeCodePath: string
  /** Studio 管理的 Claude Runtime 固定版本；仅在 claudeRuntimeSource=managed 时生效。 */
  claudeManagedVersion: string
  /** 下次启动时使用的网页接管方式 */
  browserAutomationMode: BrowserAutomationMode
  /** 新浏览器 Tab 默认缩放模式 */
  defaultZoomMode: ZoomMode
  /** 把网页的本页栏并入切页栏（单行紧凑模式）；左右分栏时仍是两行。 */
  browserAddressBarAutoHide: boolean
  /** 所有内嵌浏览器窗口共享网页夜览。 */
  browserNightMode: boolean
  /** 是否已完成两行顶栏默认值的升级迁移；新安装默认 true。 */
  tabTwoRowsMigrated: boolean
  /** 升级迁移将单行改为两行后，待在工作台提示一次。 */
  tabTwoRowsNoticePending: boolean
  downloadLocationMode: DownloadLocationMode
  customDownloadDirectory: string
  lastDownloadDirectory: string
  /** 地址栏输入非网址时使用的搜索引擎。 */
  browserSearchEngine: BrowserSearchEngine
  /** 新浏览器 Tab 默认设备模式 */
  defaultDeviceMode: DeviceMode

  // ─── API 提供商配置 ───

  /** API 提供商 */
  provider: Provider
  /** API 格式（决定用哪个后端：anthropic → CLI, openai → HTTP） */
  apiFormat: ApiFormat
  /** API 基础地址（根据 provider + apiFormat 自动填充） */
  apiBaseUrl: string
  /** API 密钥 */
  apiKey: string
  /** 已停用的 Codex ACP 旧密钥（ADR 0028）；只用于显示和删除，不再使用。 */
  codexApiKey: string
  /** 模型名称 */
  modelName: string

  // ─── Meshy 3D 资产生成 ───

  /** Meshy API 密钥 */
  meshyApiKey: string

  // ─── CAD / 结构件预览 ───

  /** STEP/STP CAD 转换后端 */
  cadBackend: CadBackend
  /** 本机 FreeCAD/FreeCADCmd 可执行文件路径 */
  freecadPath: string
  /** 是否启用 CAD 转换缓存 */
  cadCacheEnabled: boolean
  /** CAD 转换缓存上限（MB） */
  cadCacheLimitMb: number

  // ─── 编辑器设置（前瞻性：当前 MarkdownEditor 暂未消费，Tiptap 集成后启用） ───

  /** 编辑器字体族 */
  editorFontFamily: string
  /** 编辑器字号 (px) */
  editorFontSize: number
  /** Tab 宽度（空格数） */
  editorTabSize: number
  /** 是否自动换行 */
  editorWordWrap: boolean
  /** Automatically save named local Markdown documents after editing pauses. */
  markdownAutoSave: boolean
  /** 是否显示行号 */
  editorLineNumbers: boolean

  // ─── 语音输入 ───

  /** 浮动语音控制栏的开关和静音状态，默认关闭。 */
  voiceBarMode: VoiceBarMode
  /** 重新打开控制栏时恢复的状态，随打开状态一起写入。 */
  voiceBarLastOnMode: Exclude<VoiceBarMode, 'off'>
  /** 控制栏尺寸，紧凑为 44px，宽松为 52px。 */
  voiceBarSize: VoiceBarSize
  /** 录音用的麦克风 deviceId；空串＝跟随系统默认。不可用时自动退回系统默认。 */
  voiceInputDeviceId: string
  /** 一直没听到说话多少秒后自动结束；0＝不自动结束（仍受单次 3 分钟上限约束）。 */
  voiceInputSilenceTimeoutSec: number

  // ─── 外观增强 ───

  /** 应用颜色主题；dark / light / system（跟随系统）。 */
  themeSource: ThemeSourceSetting
  /** 工作台自定义名称；空串＝使用默认名称。只能通过个性化接口修改。 */
  workbenchName: string
  /** 自定义图标在 userData/personalization 下的文件名；空串＝默认图标。 */
  workbenchIconFile: string

  /** 应用缩放级别（Electron webFrame zoom level, 0 = 100%） */
  appZoomLevel: number
  /** Mac 通知偏好只控制横幅，计划的启用状态独立保存。 */
  notifySchedule: boolean
  notifyCondition: boolean
  notifyApproval: boolean
  notifySuccess: boolean
  notifyFailure: boolean
  notifyMessage: boolean
  notifyPreview: boolean
  /** 状态栏、对话消息和编辑器插入时间戳使用的 IANA 时区，system 表示跟随系统 */
  clockTimeZone: string

  // ─── 工作区 ───

  /** 上次打开的工作区路径（空串 = 未选过，启动时自动恢复） */
  lastWorkspacePath: string
  /** 默认本地空间的实际路径；空串表示尚未登记。 */
  defaultWorkspacePath: string
  /** 启动选择与运行中的活跃 Workspace 状态分离。 */
  startupWorkspaceTarget: 'resume' | 'default' | 'unfiled'
  /** 最近打开的工作区路径列表（产品侧显示为最近项目） */
  recentWorkspacePaths: string[]

  // ─── 手动 Git 备份 ───

  /** GitHub 用户名；访问 Token 保存到统一凭证文件，不进入普通设置。 */
  gitBackupUsername: string

  // ─── 文件浏览 ───

  /** 文件树是否显示隐藏文件（. 开头） */
  showHiddenFiles: boolean

  // ─── 网络与代理（只作用于 Studio 自己的流量） ───

  /** off=关闭（默认，不接管）；manual=使用下方代理地址；direct=全部直连；core=内置内核 */
  networkProxyMode: NetworkProxyMode
  /** 代理地址，例如 http://127.0.0.1:7890；只在 manual 模式生效 */
  networkProxyUrl: string
  /** 额外直连名单（逗号或换行分隔）；回环地址始终直连 */
  networkProxyBypass: string

  /** 用户对命令默认快捷键的覆盖；空数组表示全部使用默认值。 */
  macShortcutLayout: 'pending' | 'classic' | 'standard'
  macNewTabTarget: 'terminal' | 'markdown'
  macShortcutBackup: {
    layout: AppSettings['macShortcutLayout']
    target: AppSettings['macNewTabTarget']
    overrides: KeybindingOverride[]
  } | null
  keybindingOverrides: KeybindingOverride[]
}

export const APP_ZOOM_LEVEL_MIN = -5
export const APP_ZOOM_LEVEL_MAX = 5
/** 约等于每次放大或缩小 10%。 */
export const APP_ZOOM_LEVEL_STEP = 0.5

export function clampAppZoomLevel(level: number): number {
  return Math.min(APP_ZOOM_LEVEL_MAX, Math.max(APP_ZOOM_LEVEL_MIN, level))
}

/** Electron zoom level 换算成界面百分比（0 = 100%）。 */
export function appZoomPercent(level: number): number {
  return Math.round(100 * 1.2 ** level)
}

export const EDITOR_FONT_SIZE_MIN = 11
export const EDITOR_FONT_SIZE_MAX = 24

/** 历史设置可能超出范围或带小数，写入前统一收回有效整数。 */
export function clampEditorFontSize(size: number): number {
  return Math.min(EDITOR_FONT_SIZE_MAX, Math.max(EDITOR_FONT_SIZE_MIN, Math.round(size)))
}

/** 编辑器字体族的长度上限，设置页校验与 IPC schema 共用。 */
export const EDITOR_FONT_FAMILY_MAX_LENGTH = 1024

/** 所有提供商的预设（唯一权威来源） */
export const PROVIDER_PRESETS: Record<Provider, ProviderPreset> = {
  anthropic: {
    label: 'Anthropic',
    anthropicBaseUrl: 'https://api.anthropic.com',
    openaiBaseUrl: '',
    defaultModel: 'claude-sonnet-4-6',
  },
  deepseek: {
    label: 'DeepSeek',
    anthropicBaseUrl: 'https://api.deepseek.com/anthropic',
    openaiBaseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
  },
  glm: {
    label: '智谱 GLM',
    anthropicBaseUrl: 'https://open.bigmodel.cn/api/anthropic',
    openaiBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
  },
  qwen: {
    label: '通义千问',
    anthropicBaseUrl: 'https://coding.dashscope.aliyuncs.com',
    openaiBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
  },
  moonshot: {
    label: 'Moonshot/Kimi',
    anthropicBaseUrl: 'https://api.moonshot.cn/anthropic',
    openaiBaseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
  },
  siliconflow: {
    label: '硅基流动',
    anthropicBaseUrl: 'https://api.siliconflow.cn/',
    openaiBaseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
  },
  openai: {
    label: 'OpenAI',
    anthropicBaseUrl: '',
    openaiBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
  },
  custom: { label: '自定义', anthropicBaseUrl: '', openaiBaseUrl: '', defaultModel: '' },
}

export const CLOCK_TIME_ZONES = ['system', 'UTC', ...Intl.supportedValuesOf('timeZone')]

export const BROWSER_SEARCH_ENGINES = ['bing', 'google', 'baidu', 'duckduckgo'] as const
export type BrowserSearchEngine = (typeof BROWSER_SEARCH_ENGINES)[number]

/** 默认设置值（唯一权威来源） */
export const DEFAULT_SETTINGS: AppSettings = {
  componentSetupPageSeenVersion: 0,
  updateTrack: 'stable',
  agentEngine: 'local-claude-code',
  backendType: 'claude-code',
  promptSuggestions: true,
  permissionMode: 'auto',
  autoProjectAccess: 'pending',
  personalSpaceFullAccess: true,
  disabledAgentToolModules: [],
  defaultRuntimeModels: {},
  runtimeOrders: {},
  // 新安装默认使用 Studio 管理版本（ADR 0051）；已有安装保存的 system/custom 不改写。
  claudeRuntimeSource: 'managed',
  claudeCodePath: '',
  claudeManagedVersion: MANAGED_CLAUDE_RUNTIME_VERSION,
  browserAutomationMode: 'on-demand',
  defaultZoomMode: 'fit',
  browserAddressBarAutoHide: false,
  browserNightMode: false,
  tabTwoRowsMigrated: true,
  tabTwoRowsNoticePending: false,
  downloadLocationMode: 'system',
  customDownloadDirectory: '',
  lastDownloadDirectory: '',
  browserSearchEngine: 'bing',
  defaultDeviceMode: 'desktop',

  provider: 'anthropic',
  apiFormat: 'anthropic',
  apiBaseUrl: 'https://api.anthropic.com',
  apiKey: '',
  codexApiKey: '',
  modelName: 'claude-sonnet-4-6',

  // Meshy
  meshyApiKey: '',

  // CAD / 结构件预览
  cadBackend: 'none',
  freecadPath: '',
  cadCacheEnabled: true,
  cadCacheLimitMb: 1024,

  // 编辑器
  editorFontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
  editorFontSize: 14,
  editorTabSize: 2,
  editorWordWrap: true,
  markdownAutoSave: true,
  editorLineNumbers: true,

  // 语音输入
  voiceBarMode: 'off',
  voiceBarLastOnMode: 'announce',
  voiceBarSize: 'compact',
  voiceInputDeviceId: '',
  voiceInputSilenceTimeoutSec: 60,

  // 外观
  themeSource: 'dark',
  workbenchName: '',
  workbenchIconFile: '',
  appZoomLevel: 0,
  notifySchedule: true,
  notifyCondition: true,
  notifyApproval: true,
  notifySuccess: true,
  notifyFailure: true,
  notifyMessage: true,
  notifyPreview: true,
  clockTimeZone: 'system',

  // 工作区
  lastWorkspacePath: '',
  defaultWorkspacePath: '',
  startupWorkspaceTarget: 'default',
  recentWorkspacePaths: [],

  // 手动 Git 备份
  gitBackupUsername: '',

  // 文件浏览
  showHiddenFiles: false,
  networkProxyMode: 'off',
  networkProxyUrl: '',
  networkProxyBypass: '',

  // 快捷键
  macShortcutLayout: 'standard',
  macNewTabTarget: 'terminal',
  macShortcutBackup: null,
  keybindingOverrides: [],
}

export function normalizeClaudeRuntimeSettingsUpdate(
  current: Pick<AppSettings, 'claudeRuntimeSource' | 'claudeCodePath' | 'claudeManagedVersion'>,
  update: Partial<AppSettings>,
): Partial<AppSettings> {
  const normalized = { ...update }
  if (update.claudeRuntimeSource) {
    normalized.claudeCodePath =
      update.claudeRuntimeSource === 'custom'
        ? (update.claudeCodePath ?? current.claudeCodePath)
        : ''
    normalized.claudeManagedVersion =
      update.claudeRuntimeSource === 'managed'
        ? (update.claudeManagedVersion ?? current.claudeManagedVersion)
        : ''
  } else if (typeof update.claudeCodePath === 'string') {
    normalized.claudeRuntimeSource = update.claudeCodePath.trim() ? 'custom' : 'system'
    normalized.claudeManagedVersion = ''
  } else if (typeof update.claudeManagedVersion === 'string') {
    normalized.claudeRuntimeSource = update.claudeManagedVersion.trim() ? 'managed' : 'system'
    normalized.claudeCodePath = ''
  }
  return normalized
}

/**
 * 根据 provider + apiFormat 获取对应的 base URL
 */
export function getPresetBaseUrl(provider: Provider, apiFormat: ApiFormat): string {
  const preset = PROVIDER_PRESETS[provider]
  return apiFormat === 'anthropic' ? preset.anthropicBaseUrl : preset.openaiBaseUrl
}
