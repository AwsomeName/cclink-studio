import { revealSettingsItem } from './settings-navigation'
import { isMacPlatform } from '@shared/keybindings'
import { WechatSettings } from '../../features/wechat-inbox/WechatSettings'
import { OwnerSettings } from '../../features/owner/owner-settings'
import { BrowserAutomationSettings } from './BrowserAutomationSettings'
import { DownloadLocationSettings } from './DownloadLocationSettings'
import { NetworkProxySettings } from './NetworkProxySettings'
import { DiagnosticsSettings } from './DiagnosticsSettings'
import { DataSourcesPanel } from '../data-sources/DataSourcesPanel'
import { LoginStartupRow } from './LoginStartupRow'
import { RemoteDevicesSection } from './RemoteDevicesSection'
import { WebResourcesSidebar } from '../../features/web-resources/WebResourcesSidebar'
import { AgentRolesSidebar } from '../../features/agent-roles/AgentRolesSidebar'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import type { AppSettings, CadBackend } from '@shared/ipc/settings'
import type { SettingsSecretStatus } from '@shared/ipc/settings'
import {
  APP_ZOOM_LEVEL_MAX,
  APP_ZOOM_LEVEL_MIN,
  BROWSER_SEARCH_ENGINES,
  CLOCK_TIME_ZONES,
  MANAGED_CLAUDE_RUNTIME_VERSION,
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
import { PersonalizationSettings } from '../../features/personalization/PersonalizationSettings'
import { usePersonalizationStore } from '../../features/personalization/personalization-store'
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
  connectionServiceFromSection,
  isConnectionService,
} from './api-connections-settings'
import type { ConnectionServiceId } from './api-connections-settings'
import './api-connections-settings.css'
import { ProviderSettings, GoQuotaPanel } from './provider-settings'
import { modelProviders, providerConsumers, type ModelProvider } from '@shared/model-connections'
import './settings-layout.css'
import { WebSearchUsageSection } from './model-usage/web-search-usage'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'
type SettingsSectionId =
  | 'diagnostics'
  | 'data-connections'
  | 'cclink'
  | 'codexhost'
  | 'studio-pairing'
  | 'web-accounts'
  | 'personal-wechat'
  | 'roles'
  | 'appearance'
  | 'updates'
  | 'components'
  | 'connections'
  | 'provider-keys'
  | 'agent-models'
  | 'search-service'
  | 'agent-capabilities'
  | 'owner-defaults'
  | 'compute-slots'
  | 'model-usage'
  | 'browser'
  | 'network'
  | 'editor'
  | 'git-backup'
  | 'cad'
  | 'shortcuts'
  | 'reminders'
  | 'voice-input'
  | 'about'
type AppSettingKey = Extract<keyof AppSettings, string>

const SETTINGS_SECTIONS: Array<{
  id: SettingsSectionId
  label: string
  group: string
  icon: (props: { size?: number }) => React.ReactElement
}> = [
  { id: 'web-accounts', label: '网站与账号', group: '资源管理', icon: IconGlobe },
  { id: 'personal-wechat', label: '个人微信', group: '资源管理', icon: IconConversation },
  { id: 'roles', label: '角色', group: '资源管理', icon: IconRobot },
  { id: 'data-connections', label: '数据源连接', group: '资源管理', icon: IconDatabase },
  { id: 'cclink', label: 'CCLink', group: '资源管理', icon: IconCloud },
  { id: 'codexhost', label: 'CodexHost', group: '资源管理', icon: IconMonitor },
  { id: 'studio-pairing', label: '局域网目录共享', group: '资源管理', icon: IconFolder },
  { id: 'appearance', label: '外观', group: '通用', icon: IconPaintbrush },
  { id: 'editor', label: '编辑器', group: '通用', icon: IconFile },
  { id: 'shortcuts', label: '快捷键', group: '通用', icon: IconKeyboard },
  { id: 'reminders', label: '通知与提醒', group: '通用', icon: IconClock },
  { id: 'voice-input', label: '语音输入', group: '通用', icon: IconMic },
  { id: 'provider-keys', label: '服务商与密钥', group: 'AI 与服务', icon: IconLink },
  { id: 'agent-models', label: 'Agent 与模型', group: 'AI 与服务', icon: IconRobot },
  { id: 'search-service', label: '联网搜索', group: 'AI 与服务', icon: IconGlobe },
  { id: 'connections', label: '其他服务连接', group: 'AI 与服务', icon: IconLink },
  { id: 'agent-capabilities', label: 'Agent 行为与工具', group: 'AI 与服务', icon: IconRobot },
  { id: 'compute-slots', label: '运行时额度', group: 'AI 与服务', icon: IconMonitor },
  { id: 'owner-defaults', label: 'Bot 全局默认', group: 'AI 与服务', icon: IconRobot },
  { id: 'model-usage', label: '模型用量', group: 'AI 与服务', icon: IconDatabase },
  { id: 'components', label: '组件管理', group: 'AI 与服务', icon: IconTool },
  { id: 'browser', label: '浏览器', group: '工作台', icon: IconGlobe },
  { id: 'network', label: '网络与代理', group: '工作台', icon: IconLink },
  { id: 'git-backup', label: 'Git 备份', group: '工作台', icon: IconLink },
  { id: 'cad', label: '硬件与 CAD', group: '工作台', icon: IconMonitor },
  { id: 'diagnostics', label: '运行状态与诊断', group: '应用', icon: IconTool },
  { id: 'updates', label: '更新', group: '应用', icon: IconCloud },
  { id: 'about', label: '关于', group: '应用', icon: IconSettings },
]

const SETTINGS_SEARCH_INDEX: Array<{
  focusHost?: boolean
  sectionId: SettingsSectionId
  label: string
  description: string
  keywords: string[]
  provider?: ModelProvider
  service?: ConnectionServiceId
}> = [
  {
    sectionId: 'personal-wechat',
    label: '个人微信',
    description: '管理本机微信连接、组件状态和读取权限。',
    keywords: ['微信', 'wechat', '好友', '群聊', '聊天记录', '收件箱'],
  },
  {
    sectionId: 'owner-defaults',
    label: 'Bot 全局默认',
    description: '算力位顺序、取证通道、保存位置和提醒',
    keywords: ['Bot', '交办', '联网上限', '参考目录'],
  },
  {
    sectionId: 'network',
    label: '网络与代理',
    description: '让内嵌浏览器、Agent、终端和 git 走指定代理或直连。',
    keywords: ['proxy', 'clash', 'network', 'vpn', '代理', '网络', '翻墙', '直连'],
  },
  {
    sectionId: 'compute-slots',
    label: '运行时额度',
    description:
      '查看本机 Codex、agy、Claude Code 与 CodexHost 的账号和额度用了多少；每台电脑上的每个 AI 是一个算力位。',
    keywords: [
      'quota',
      'rate limit',
      'agy',
      'codex',
      'claude',
      '额度',
      '算力',
      '算力位',
      '运行时',
      '订阅',
      '账号',
    ],
  },
  {
    sectionId: 'cclink',
    label: 'CCLink',
    description: '账号连接、生成配对码、允许访问本机、托管 Agent 和登录后自启。',
    keywords: [
      '手机',
      '添加 CCLink 主机',
      '远程设备',
      '配对码',
      '重启',
      '托管',
      '解绑',
      'agent',
      'cclink',
    ],
  },
  {
    sectionId: 'studio-pairing',
    label: '局域网目录共享',
    description: '使用六位数字码配对 Studio，管理共享目录和 AI 访问请求。',
    keywords: ['局域网目录共享', '六位码', '目录共享'],
  },
  {
    sectionId: 'codexhost',
    label: 'CodexHost',
    description:
      '管理 CodexHost 主机，识别本机、查看连接地址、重命名和检查连接。登录链接、允许访问本机和登录后自启。',
    keywords: [
      'codexhost',
      'remote',
      'host',
      'pair',
      '远程主机',
      '添加远程主机',
      '远程电脑',
      '添加电脑',
      '连接电脑',
      '远程连接',
      '接入',
      '一键接入',
      '本机 codexhost',
      '开启远程访问',
      '可信局域网',
      '官方加密中转',
      '复制登录链接',
      '本机',
      '远程',
      '主机',
      '电脑',
      '多机',
      '配对',
      '添加主机',
      '主机管理',
      '重命名主机',
      '主机改名',
      '查看 IP',
      'IP 地址',
      '检查连接',
      '更新连接',
      '移除主机',
      '添加机器',
      '登录链接',
      '远程工作空间',
      '远程访问这台电脑',
    ],
  },
  {
    sectionId: 'model-usage',
    label: '模型用量',
    description: '查看输入、输出、缓存、活跃度与调用明细，回填和导出本地统计。',
    keywords: ['usage', 'token', '用量', '统计', '消耗', '活跃', '费用'],
  },
  {
    sectionId: 'appearance',
    label: '主题、字号与时区',
    description: '调整主题、界面字号、缩放和状态栏时钟时区。',
    keywords: ['theme', 'font', 'zoom', 'timezone', '主题', '字号', '缩放', '时间', '时区'],
  },
  {
    sectionId: 'appearance',
    label: '工作台个性化',
    description: '自定义工作台名称和图标，创建桌面替身。',
    keywords: [
      'name',
      'icon',
      'alias',
      'dock',
      '名称',
      '图标',
      '替身',
      '桌面',
      '快捷方式',
      '启动页',
    ],
  },
  {
    sectionId: 'updates',
    label: '更新通道',
    description: '选择只接收正式版，或同时接收公开测试版。',
    keywords: ['update', 'release', 'beta', '更新', '测试版', '预发布'],
  },
  {
    sectionId: 'components',
    label: '安装 CodexHost',
    description: '在组件管理的外部工具中安装、修复或更新本机 CodexHost。',
    keywords: ['codexhost', '一键安装', '外部工具', '安装 codexhost'],
    focusHost: true,
  },
  {
    sectionId: 'components',
    label: '组件管理',
    description: '查看 Runtime、能力插件和内容包的安装与更新状态。',
    keywords: ['component', 'runtime', 'plugin', 'npm', 'wrangler', '组件', '插件', '版本', '更新'],
  },
  {
    sectionId: 'agent-models',
    label: 'Agent 与模型',
    description: '使用本机 Codex，配置 Claude Code 备选。',
    keywords: ['agent', 'claude', 'codex', 'acp', 'openai', 'model', 'api', '模型'],
  },
  {
    sectionId: 'agent-capabilities',
    label: '下一句建议',
    description: '在空输入框显示 Codex 或 Claude 给出的下一句建议。',
    keywords: ['输入', '预测', '提示', '补全', 'suggestion', 'tab'],
  },
  {
    sectionId: 'agent-capabilities',
    label: 'Agent 工具与 MCP',
    description: '管理内置工具、外部 MCP、运行状态和权限策略。',
    keywords: ['agent', 'tool', 'mcp', 'permission', '工具', '能力', '权限'],
  },
  {
    sectionId: 'connections',
    service: 'meshy',
    label: 'Meshy 3D 生成',
    description: '配置 Meshy API Key。',
    keywords: ['meshy', '3d', 'key', '模型生成'],
  },
  {
    sectionId: 'connections',
    service: 'jimeng',
    label: '即梦图像生成',
    description: '配置火山引擎 AK/SK。',
    keywords: ['jimeng', '即梦', 'image', '图片', '图像生成', '配图'],
  },
  {
    sectionId: 'connections',
    service: 'pexels',
    label: 'Pexels 素材搜索',
    description: '配置图片与视频素材搜索 Key。',
    keywords: ['pexels', '素材', '图片', '视频', 'key'],
  },
  {
    sectionId: 'connections',
    service: 'cloudflare',
    label: 'Cloudflare 云服务',
    description: '配置账户 ID 和 API Token，管理项目可用连接。',
    keywords: ['cloudflare', '云服务', 'worker', 'pages', 'd1'],
  },
  {
    sectionId: 'connections',
    service: 'github',
    label: 'GitHub 账号与 Token',
    description: '保存并验证 GitHub 认证。',
    keywords: ['github', 'token', 'git', '账号'],
  },
  {
    sectionId: 'browser',
    label: '下载保存位置',
    description: '设置浏览器下载与图片保存的文件夹。',
    keywords: [
      'download',
      'save',
      'folder',
      'directory',
      'image',
      '下载',
      '保存',
      '目录',
      '文件夹',
      '图片',
      '另存为',
    ],
  },
  {
    sectionId: 'browser',
    label: 'Agent 接管网页',
    description: '选择按需接管或旧版 CDP，下次启动生效。',
    keywords: ['playwright', 'cdp', '浏览器', '自动化', '按需接管', '旧版'],
  },
  {
    sectionId: 'browser',
    label: '浏览器默认值',
    description: '配置新浏览器 Tab 的缩放和设备模式。',
    keywords: ['browser', 'zoom', 'device', '浏览器'],
  },
  {
    sectionId: 'editor',
    label: '编辑器',
    description: '配置编辑器字体、字号、换行和隐藏文件显示。',
    keywords: ['editor', 'markdown', 'file', '编辑器', '文件'],
  },
  {
    sectionId: 'reminders',
    label: '通知与提醒',
    description: '管理个人和项目提醒计划、Mac 通知偏好。',
    keywords: ['通知', '提醒', 'notification', 'reminder', '作息', '条件'],
  },
  {
    sectionId: 'voice-input',
    label: '语音输入',
    description: '选择麦克风并测试，设置没说话多久自动结束录音。',
    keywords: ['voice', 'mic', 'microphone', 'dictation', '语音', '麦克风', '听写', '录音'],
  },
  {
    sectionId: 'shortcuts',
    label: '快捷键',
    description: '查找命令、修改组合键或恢复默认键位。',
    keywords: ['shortcut', 'keybinding', 'command', '快捷键', '按键', '查找'],
  },
  {
    sectionId: 'cad',
    label: '硬件与 CAD',
    description: '启用 STEP/STP 结构件预览，配置本机 FreeCAD 和 CAD 转换缓存。',
    keywords: ['cad', 'freecad', 'step', 'stp', 'hardware', '结构件', '硬件', '预览'],
  },
  {
    sectionId: 'agent-models',
    service: 'opencode',
    label: '本机 OpenCode',
    description: '安装、更新并选择 OpenAI、Go 订阅或 DeepSeek。',
    keywords: ['opencode', 'openai', 'openai api key', 'acp', '一键安装', '推理强度'],
  },
  {
    sectionId: 'provider-keys',
    label: '服务商与密钥',
    provider: 'deepseek',
    description: 'DeepSeek 密钥可用于内置 Claude Code、本机 OpenCode 和联网搜索。',
    keywords: ['deepseek', '密钥', '服务商', 'key', 'api key 与连接'],
  },
  {
    sectionId: 'provider-keys',
    provider: 'opencode-go',
    label: 'OpenCode Go 订阅',
    description: '连接个人密钥并核对订阅用量。',
    keywords: ['go', '订阅', 'opencode'],
  },
  {
    sectionId: 'provider-keys',
    provider: 'openai',
    label: 'OpenAI 项目密钥',
    description: '管理 OpenCode 使用的项目 API Key。',
    keywords: ['openai', 'gpt', 'key'],
  },
  {
    sectionId: 'search-service',
    label: '联网搜索',
    description: '设置搜索服务、密钥、默认策略和并发上限。',
    keywords: ['搜索', 'deepseek', '网页', 'exa', 'tavily', '豆包', 'you.com', '并发'],
  },
  {
    sectionId: 'connections',
    label: '其他服务连接',
    description: '管理 Agent、Git、数据源和扩展使用的本机凭证文件。',
    keywords: ['credential', 'secret', 'token', 'key', '凭证', '密钥'],
  },
  {
    sectionId: 'git-backup',
    label: 'Git 备份',
    description: '配置 GitHub 账号并手动备份当前项目。',
    keywords: ['git', 'github', 'backup', '备份', '仓库', 'token'],
  },
  {
    sectionId: 'about',
    label: '开源壳边界',
    description: '查看 CCLink Studio 开源壳说明。',
    keywords: ['cclink', 'studio', 'oss', '开源'],
  },
]

function normalizeSection(section?: string): SettingsSectionId {
  if (section?.startsWith('codexhost:')) return 'codexhost'
  if (section?.startsWith('cclink:')) return 'cclink'
  if (section === 'remote-devices') return 'cclink'
  if (section === 'connections:opencode' || section === 'connections:claude' || section === 'agent')
    return 'agent-models'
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
      if (!isConnectionService(service) || service === 'opencode' || service === 'web-search')
        return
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

function isModified<K extends AppSettingKey>(key: K, settings: AppSettings): boolean {
  return settings[key] !== DEFAULT_SETTINGS[key]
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

function SettingsRow({
  settingKey,
  settings,
  onReset,
  children,
}: {
  settingKey: AppSettingKey
  settings: AppSettings
  onReset: (key: AppSettingKey) => void
  children: React.ReactNode
}): React.ReactElement {
  const modified = isModified(settingKey, settings)
  const showContextMenu = useContextMenuStore((state) => state.show)
  const target = {
    kind: 'setting' as const,
    settingKey,
    label: settingKey,
    modified,
  }
  return (
    <div
      className={`settings-row ${modified ? 'modified' : ''}`}
      data-context-target="setting"
      tabIndex={-1}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        showContextMenu({
          target,
          x: event.clientX,
          y: event.clientY,
          focusReturn: event.currentTarget,
        })
      }}
      onKeyDown={(event) => {
        if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
        event.preventDefault()
        event.stopPropagation()
        showContextMenu(buildKeyboardContextMenuInput(target, event.currentTarget))
      }}
    >
      {modified && <span className="settings-modified-dot" />}
      {children}
      {modified && (
        <button
          className="settings-reset-setting"
          type="button"
          onClick={() => onReset(settingKey)}
          title="恢复默认值"
        >
          <IconSettings size={12} />
        </button>
      )}
    </div>
  )
}

interface SettingsPageProps {
  initialSection?: string
  /** 外部再次请求定位分区时递增，即使分区与上次相同也重新定位。 */
  sectionRequest?: number
}

export function SettingsPage({
  initialSection,
  sectionRequest,
}: SettingsPageProps = {}): React.ReactElement {
  const workspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const [location, setLocation] = useState<SettingsLocation>(
    () =>
      (!initialSection && lastLocation()) || {
        section: normalizeSection(initialSection),
        service: connectionServiceFromSection(initialSection),
      },
  )
  const { section: activeSection, service: connectionService, provider: focusProvider } = location
  const [formKey, setFormKey] = useState(0)
  useEffect(() => rememberLocation(location), [location])
  const [connectionBusy, setConnectionBusy] = useState(false)
  const [connectionDirty, setConnectionDirty] = useState(false)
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
      navigateRef.current(
        normalizeSection(initialSection),
        connectionServiceFromSection(initialSection),
      )
    }
  }, [initialSection, sectionRequest])

  useEffect(() => {
    if (activeSection === 'connections') {
      void refreshSecretStatus()
    }
  }, [activeSection, refreshSecretStatus])

  useEffect(() => {
    if (activeSection === 'connections') {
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
    if (activeSection === 'connections') void refreshClaudeRuntimeStatus()
  }, [activeSection, refreshClaudeRuntimeStatus])

  const searchResults = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    if (!query) return []
    // Name and keyword hits come before description-only hits.
    const rank = (item: (typeof SETTINGS_SEARCH_INDEX)[number]): number =>
      item.label.toLowerCase().includes(query) ||
      item.keywords.some((keyword) => keyword.toLowerCase().includes(query))
        ? 0
        : item.description.toLowerCase().includes(query)
          ? 1
          : 2
    return SETTINGS_SEARCH_INDEX.map((item, index) => ({ item, index, rank: rank(item) }))
      .filter((entry) => entry.rank < 2)
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .map((entry) => entry.item)
  }, [searchQuery])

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

  const connectionsBusy = connectionBusy || credentialBusy || secretBusy || claudeRuntimeBusy
  const navigateSettings = (
    section: SettingsSectionId,
    service = connectionService,
    provider?: ModelProvider,
    hostTarget?: SettingsLocation['hostTarget'],
  ): boolean => {
    if (section === 'connections' && service === 'opencode') section = 'agent-models'
    if (section === 'connections' && service === 'web-search') section = 'search-service'
    if (
      section === activeSection &&
      hostTarget === location.hostTarget &&
      provider === focusProvider &&
      (!['connections', 'agent-models'].includes(section) || service === connectionService)
    )
      return true
    if (
      ['connections', 'agent-models', 'provider-keys', 'search-service'].includes(activeSection)
    ) {
      if (connectionsBusy) return false
      if (
        connectionDirty &&
        !window.confirm('放弃尚未保存的输入并切换页面？已保存的配置保持不变。')
      )
        return false
    }
    setConnectionDirty(false)
    if (section === 'agent-models' && service !== 'claude') service = 'opencode'
    setLocation({ section, service, provider, hostTarget })
    // 外部定位或搜索切换时重置表单，页内选择则沿用表单自身的清理与确认流程。
    setFormKey((key) => key + 1)
    return true
  }
  const navigateRef = useRef(navigateSettings)
  navigateRef.current = navigateSettings

  return (
    <div className="settings-page">
      <aside className="settings-sidebar">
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
                disabled={activeSection === 'connections' && connectionsBusy}
                onClick={() => {
                  if (
                    navigateSettings(
                      result.sectionId,
                      result.service ?? 'claude',
                      result.provider,
                      result.focusHost ? 'component' : undefined,
                    )
                  )
                    setSearchQuery('')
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
                    disabled={activeSection === 'connections' && connectionsBusy}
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
      </aside>

      <main className="settings-content" data-section={activeSection}>
        {![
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
            <AgentRolesSidebar />
          </section>
        )}
        {activeSection === 'data-connections' && (
          <section className="settings-section">
            <h2>数据源连接</h2>
            <DataSourcesPanel configuration />
          </section>
        )}
        {(activeSection === 'cclink' ||
          activeSection === 'codexhost' ||
          activeSection === 'studio-pairing') && (
          <RemoteDevicesSection
            key={activeSection}
            service={activeSection}
            initialIncoming={location.hostTarget === 'incoming'}
            onManageHost={() => navigateSettings('components', undefined, undefined, 'component')}
            onOpenQuota={() => navigateSettings('compute-slots')}
          />
        )}
        {activeSection === 'diagnostics' && <DiagnosticsSettings navigate={navigateSettings} />}
        {activeSection === 'appearance' && <PersonalizationSettings />}
        {activeSection === 'appearance' && <LoginStartupRow target="studio" />}
        {activeSection === 'appearance' && (
          <section className="settings-section">
            <h3>界面</h3>
            <div className="settings-group">
              <div className="settings-row">
                <div className="settings-label">
                  <span>主题</span>
                  <span className="settings-description">选择界面主题。</span>
                </div>
                <div className="settings-control">
                  <select
                    className="settings-select"
                    value={theme}
                    onChange={(event) => setTheme(event.target.value as Theme)}
                  >
                    <option value="dark">深色</option>
                    <option value="light">浅色</option>
                    <option value="system">跟随系统</option>
                  </select>
                </div>
              </div>

              <SettingsRow settingKey="clockTimeZone" settings={settings} onReset={resetOne}>
                <div className="settings-label">
                  <label htmlFor="clock-time-zone">时区</label>
                  <span className="settings-description">
                    状态栏的日期时间和编辑器插入的时间戳都按此时区。
                  </span>
                </div>
                <div className="settings-control">
                  <select
                    id="clock-time-zone"
                    className="settings-select"
                    value={settings.clockTimeZone}
                    onChange={(event) => update({ clockTimeZone: event.target.value })}
                  >
                    {CLOCK_TIME_ZONES.map((zone) => (
                      <option key={zone} value={zone}>
                        {zone === 'system'
                          ? '跟随系统'
                          : zone === 'Asia/Shanghai'
                            ? '中国大陆（Asia/Shanghai）'
                            : zone}
                      </option>
                    ))}
                  </select>
                </div>
              </SettingsRow>

              <SettingsRow settingKey="appZoomLevel" settings={settings} onReset={resetOne}>
                <div className="settings-label">
                  <span>应用缩放</span>
                  <span className="settings-description">Electron zoom level。</span>
                </div>
                <div className="settings-control">
                  <input
                    className="settings-input"
                    type="number"
                    min={APP_ZOOM_LEVEL_MIN}
                    max={APP_ZOOM_LEVEL_MAX}
                    step={0.25}
                    value={settings.appZoomLevel}
                    onChange={(event) => update({ appZoomLevel: Number(event.target.value) })}
                  />
                </div>
              </SettingsRow>
            </div>
          </section>
        )}

        {activeSection === 'updates' && (
          <section className="settings-section">
            <div className="settings-group">
              <SettingsRow settingKey="updateTrack" settings={settings} onReset={resetOne}>
                <div className="settings-label">
                  <span>更新通道</span>
                  <span className="settings-description">
                    测试通道会接收公开的 GitHub Pre-release 和正式版；Draft 永远不会下发。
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
            <OwnerSettings />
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
            <WebSearchUsageSection
              onOpenSettings={() => navigateSettings('connections', 'web-search')}
            />
          </>
        )}

        {(activeSection === 'provider-keys' ||
          activeSection === 'agent-models' ||
          activeSection === 'search-service') && (
          <ProviderSettings
            key={formKey}
            section={activeSection}
            selected={focusProvider}
            agent={connectionService === 'claude' ? 'claude' : 'opencode'}
            onSelect={(service, provider) =>
              setLocation({ section: activeSection, service, provider })
            }
            onRefresh={refreshConnections}
            onBusy={setConnectionBusy}
            onDirty={setConnectionDirty}
            navigate={(section, service, provider) => {
              navigateSettings(section, service, provider)
            }}
          />
        )}
        {activeSection === 'connections' && (
          <ApiConnectionsSettings
            service={connectionService}
            busy={connectionsBusy}
            onSelectService={(service) => navigateSettings('connections', service)}
            onBusyChange={setConnectionBusy}
            onDirtyChange={setConnectionDirty}
            settings={settings}
            metadata={credentialMetadata}
            storageStatus={credentialStatus}
            onRefresh={refreshConnections}
            onComponents={() => navigateSettings('components')}
            runtimeSettings={
              <div className="settings-group">
                {' '}
                <SettingsRow
                  settingKey="claudeRuntimeSource"
                  settings={settings}
                  onReset={resetOne}
                >
                  <div className="settings-label">
                    <span>Claude Code 运行时</span>
                    <span className="settings-description">
                      所有运行时均使用 Studio 独立配置和 API Key，不读取或修改本机 Claude 登录。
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
                  <SettingsRow settingKey="claudeCodePath" settings={settings} onReset={resetOne}>
                    <div className="settings-label">
                      <span>自定义可执行文件</span>
                      <span className="settings-description">必须是可执行文件的绝对路径。</span>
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
                  <div className="settings-row settings-secret-row" data-retired-codex-acp-key>
                    <div className="settings-label">
                      <span>旧版 Codex ACP 的 API Key</span>
                      <span className="settings-description">
                        Codex ACP 已停用，这把 Key 不再使用。Codex 现在使用本机登录，不需要它。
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
                      {codexMessage && <span className="settings-description">{codexMessage}</span>}
                    </div>
                  </div>
                )}
              </div>
            }
            storageSettings={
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
                            if (!window.confirm('确认删除检测到的全部旧版加密凭证文件？')) return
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
                          className="settings-secondary-btn"
                          onClick={() =>
                            navigateSettings(
                              credential.id.startsWith('extension:studio-search:')
                                ? 'search-service'
                                : 'provider-keys',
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
                            {credential.kind} · {credential.consumers.join('、') || '暂无消费者'} ·
                            更新于 {credential.updatedAt ?? '未知'}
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
                                  onClick={() => void revealCredentialField(credential.id, field)}
                                >
                                  {revealedCredentialFields[key] === undefined ? '显示' : '隐藏'}{' '}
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
                          从上方选择服务并填写密钥；数据源按连接管理。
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
            }
          />
        )}

        {activeSection === 'agent-capabilities' && (
          <AgentCapabilitiesSettings settings={settings} updateSettings={update} />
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
                        browserSearchEngine: event.target
                          .value as AppSettings['browserSearchEngine'],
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
          <section className="settings-section">
            <div className="settings-group">
              <SettingsRow settingKey="markdownAutoSave" settings={settings} onReset={resetOne}>
                <div className="settings-label">
                  <span>Markdown 自动保存</span>
                  <span className="settings-description">
                    已命名的本地 Markdown 停止输入 1.5
                    秒后保存。冲突或失败时暂停；未命名文档仅保留草稿。
                  </span>
                </div>
                <div className="settings-control">
                  <Toggle
                    checked={settings.markdownAutoSave}
                    onChange={(checked) => update({ markdownAutoSave: checked })}
                  />
                </div>
              </SettingsRow>
              <SettingsRow settingKey="editorFontFamily" settings={settings} onReset={resetOne}>
                <div className="settings-label">
                  <span>编辑器字体</span>
                  <span className="settings-description">Markdown 编辑器字体族。</span>
                </div>
                <div className="settings-control">
                  <input
                    className="settings-input"
                    value={settings.editorFontFamily}
                    onChange={(event) => update({ editorFontFamily: event.target.value })}
                  />
                </div>
              </SettingsRow>

              <SettingsRow settingKey="editorFontSize" settings={settings} onReset={resetOne}>
                <div className="settings-label">
                  <span>编辑器字号</span>
                  <span className="settings-description">{settings.editorFontSize}px</span>
                </div>
                <div className="settings-control">
                  <input
                    className="settings-input"
                    type="number"
                    min={11}
                    max={24}
                    value={settings.editorFontSize}
                    onChange={(event) => update({ editorFontSize: Number(event.target.value) })}
                  />
                </div>
              </SettingsRow>

              <SettingsRow settingKey="editorWordWrap" settings={settings} onReset={resetOne}>
                <div className="settings-label">
                  <span>自动换行</span>
                  <span className="settings-description">长文本在编辑器内自动折行。</span>
                </div>
                <div className="settings-control">
                  <Toggle
                    checked={settings.editorWordWrap}
                    onChange={(checked) => update({ editorWordWrap: checked })}
                  />
                </div>
              </SettingsRow>

              <SettingsRow settingKey="showHiddenFiles" settings={settings} onReset={resetOne}>
                <div className="settings-label">
                  <span>显示隐藏文件</span>
                  <span className="settings-description">文件树显示点号开头的文件。</span>
                </div>
                <div className="settings-control">
                  <Toggle
                    checked={settings.showHiddenFiles}
                    onChange={(checked) => update({ showHiddenFiles: checked })}
                  />
                </div>
              </SettingsRow>
            </div>
            {isMacPlatform(typeof navigator === 'undefined' ? '' : navigator.platform) && (
              <div className="settings-group">
                <div className="settings-row">
                  <div className="settings-label">
                    <span>macOS 打开方式</span>
                    <span className="settings-description">
                      将正式版安装到「应用程序」后，可在 Finder 右键选择「打开方式 → CCLink
                      Studio」，或把文件拖到 Dock 图标。Studio 只登记为候选应用，保留原有默认设置。
                    </span>
                    <span className="settings-description">
                      1. 若要设为默认，在 Finder 选中文件，按 ⌘I 显示简介。
                    </span>
                    <span className="settings-description">
                      2. 在「打开方式」中选择 CCLink Studio，点「全部更改…」并确认。
                    </span>
                  </div>
                </div>
              </div>
            )}
          </section>
        )}

        {activeSection === 'git-backup' && (
          <section className="settings-section">
            <p className="settings-description">
              GitHub 账号与 Token 统一在“其他服务连接”管理。现有仓库绑定和备份配置保留。
            </p>
            <button
              type="button"
              className="settings-secondary-btn"
              onClick={() => {
                navigateSettings('connections', 'github')
              }}
            >
              配置 GitHub 连接
            </button>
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

        {activeSection === 'reminders' && <ReminderPanel />}
        {activeSection === 'voice-input' && (
          <VoiceInputSettings
            settings={settings}
            update={update}
            renderRow={(settingKey, children) => (
              <SettingsRow settingKey={settingKey} settings={settings} onReset={resetOne}>
                {children}
              </SettingsRow>
            )}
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
    </div>
  )
}
