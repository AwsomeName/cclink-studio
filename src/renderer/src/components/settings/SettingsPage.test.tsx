import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import { useSettingsStore } from '../../stores'
import { syncThemeFromSettings, useThemeStore } from '../../stores/theme-store'
import { useCommandStore } from '../../stores/command-store'
import { SettingsPage } from './SettingsPage'
import { SettingsSyncDiagnosticsView } from './SettingsSyncDiagnosticsView'
import { openDeclarativeSettingsFileInWorkbench } from './settings-workspace-navigation'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { resolveSettingsAgentWorkspaceLabel, SettingsAgentBanner } from './SettingsAgentBanner'
import {
  reconcileFixedWorkspacePage,
  registerSettingsWorkspaceDriver,
  revealCurrentWorkspaceWorkbench,
  revealSettingsAgent,
  settingsAgentYields,
  useAppPageStore,
} from '../../stores/app-page-store'
import { isCommandBlockedBySettings } from '../../features/shortcuts/use-shortcut-router'
import { useUIStore } from '../../stores/ui-store'
import { revealProjectChat } from '../../features/agent-conversations/project-conversations'
import { searchSettings, settingRoute, settingTarget } from './settings-search'

beforeEach(() => {
  vi.stubGlobal('React', React)
})

afterEach(() => {
  vi.unstubAllGlobals()
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS } })
  useCommandStore.setState({ commands: [] })
})

describe('Studio 设置位置', () => {
  it('routes both cloud connection labels to Drive without falling back to model keys', () => {
    for (const query of ['Google Drive', '其他服务连接', '素材与云服务', '云盘']) {
      const hit = searchSettings(query)[0]
      expect(hit).toMatchObject({ sectionId: 'connections', service: 'google-drive' })
      expect(renderToStaticMarkup(<SettingsPage initialSection={settingRoute(hit)} />)).toContain(
        '连接 Google Drive',
      )
    }
    expect(
      renderToStaticMarkup(<SettingsPage initialSection="connections:google-drive" />),
    ).toContain('连接 Google Drive')
  })
  it('locates night mode from browser settings and search', () => {
    expect(renderToStaticMarkup(<SettingsPage initialSection="browser" />)).toContain('网页夜览')
    expect(searchSettings('夜间模式')[0]).toMatchObject({
      sectionId: 'browser',
      key: 'browserNightMode',
    })
  })

  it('恢复实际分区，旧版 connections:github 位置平滑迁到 git-backup，明确指定旧入口优先', () => {
    const getItem = vi.fn(() => JSON.stringify({ section: 'connections', service: 'github' }))
    vi.stubGlobal('localStorage', { getItem })
    expect(renderToStaticMarkup(<SettingsPage initialSection="connections" />)).toContain(
      'data-section="provider-keys"',
    )
    expect(getItem).not.toHaveBeenCalled()
    const restored = renderToStaticMarkup(<SettingsPage />)
    expect(restored).toContain('data-section="git-backup"')
    expect(restored).toContain('GitHub 用户名')
  })

  it.each([
    '{',
    JSON.stringify({ section: 'removed' }),
    JSON.stringify({ section: 'connections', service: 'removed' }),
    JSON.stringify({ section: 'agent-models', service: 'claude', provider: 'openai' }),
  ])('损坏或过期的位置 %s 回退到首次打开页', (raw) => {
    vi.stubGlobal('localStorage', { getItem: () => raw })
    expect(renderToStaticMarkup(<SettingsPage />)).toContain('data-section="provider-keys"')
  })
})

describe('外观', () => {
  it('先显示即时生效的界面选项，再显示单独保存的个性化设置', () => {
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loading: false })
    const markup = renderToStaticMarkup(<SettingsPage initialSection="appearance" />)
    const content = markup.slice(markup.indexOf('<main'))
    const items = ['主题', '应用缩放', '时区', '工作台个性化', '桌面替身']
    let previous = -1
    for (const label of items) {
      const position = content.indexOf(label)
      expect(position, label).toBeGreaterThan(previous)
      previous = position
    }
    expect(content).toContain('100%')
    expect(content).not.toMatch(/恢复所有设置|登录系统后自动启动|Electron zoom level/)
  })

  it('能分别定位外观选项，字号仍归编辑器', () => {
    const routes = ['主题', '应用缩放', '时区', '工作台名称', '图标', '桌面替身'].map((query) => {
      const hit = searchSettings(query).find((item) => item.sectionId === 'appearance')
      expect(hit, query).toBeDefined()
      const route = settingRoute(hit!)
      expect(settingTarget(route)).toBe(hit)
      return route
    })
    expect(new Set(routes).size).toBe(routes.length)
    expect(searchSettings('字号').some((item) => item.sectionId === 'appearance')).toBe(false)
    expect(searchSettings('字号')[0].sectionId).toBe('editor')
    expect(settingTarget('search:appearance/主题、字号与时区')?.key).toBe('theme')
    expect(settingTarget('search:appearance/工作台个性化')?.key).toBe('workbenchName')
  })
})

describe('编辑器', () => {
  it('按排版、保存、文件树分组，不含全局恢复和静态说明', () => {
    const markup = renderToStaticMarkup(<SettingsPage initialSection="editor" />)
    const content = markup.slice(markup.indexOf('<main'))
    let previous = -1
    for (const label of [
      '排版与显示',
      '>字体<',
      '>字号<',
      '自动换行',
      '实时预览',
      '>保存<',
      'Markdown 自动保存',
      '>文件树<',
      '显示隐藏文件',
    ]) {
      const position = content.indexOf(label)
      expect(position, label).toBeGreaterThan(previous)
      previous = position
    }
    expect(content).toContain('系统默认 · 14px · 自动换行')
    expect(content).not.toMatch(/恢复所有设置|打开方式/)
  })

  it('搜索能定位到每个选项并标明分组', () => {
    const groups = {
      editorFontFamily: '排版与显示',
      editorFontSize: '排版与显示',
      editorWordWrap: '排版与显示',
      markdownAutoSave: '保存',
      showHiddenFiles: '文件树',
    }
    const markup = renderToStaticMarkup(<SettingsPage initialSection="editor" />)
    for (const [key, group] of Object.entries(groups)) {
      const hit = searchSettings(key)[0]
      expect(hit).toMatchObject({ key, description: '通用 › 编辑器 › ' + group })
      expect(settingTarget(settingRoute(hit))).toBe(hit)
      expect(markup).toContain(`data-setting-key="${key}"`)
    }
    expect(searchSettings('自动保存').some((hit) => hit.label === '编辑器')).toBe(true)
  })
})

describe('SettingsPage secrets', () => {
  it('never renders an API key from the public settings snapshot', () => {
    useSettingsStore.setState({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'renderer-must-not-render-this' },
      loading: false,
    })

    const entry = renderToStaticMarkup(<SettingsPage initialSection="agent" />)
    expect(entry).toContain('Agent 与模型')
    expect(entry).toContain('管理密钥')
    expect(entry).not.toContain('renderer-must-not-render-this')
    const providers = renderToStaticMarkup(<SettingsPage initialSection="connections" />)
    expect(providers).toContain('服务商与密钥')
    expect(providers).not.toContain('renderer-must-not-render-this')
    const markup = renderToStaticMarkup(
      <SettingsPage initialSection="connections:claude-advanced" />,
    )

    expect(markup).not.toContain('renderer-must-not-render-this')
    expect(markup).toContain('type="password"')
    expect(markup).toContain('value=""')
    expect(markup).toContain('保存并验证')
    expect(markup).toContain('Studio 管理版本')
    expect(markup).not.toContain('内置固定版本')
    expect(markup).toContain('当前 Claude Code 仅支持 Anthropic 兼容接口')
    expect(markup).not.toContain('value="openai"')
    expect(markup).not.toContain('OpenAI Compatible</option>')
  })

  it('routes legacy image settings into slimmed media-cloud page with only 4 services and redirects migrated entries', () => {
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loading: false })
    const markup = renderToStaticMarkup(<SettingsPage initialSection="image-generation" />)
    expect(markup).toContain('素材与云服务')
    expect(markup).toContain('Meshy')
    expect(markup).toContain('即梦')
    expect(markup).toContain('Pexels')
    expect(markup).toContain('Cloudflare')
    expect(markup).toContain('当前无独立连接测试')
    expect(markup).not.toContain('保存并验证')
    expect(markup).not.toContain('检查登录')
    expect(markup).not.toContain('Claude Code 专用配置')
    const jimeng = renderToStaticMarkup(<SettingsPage initialSection="connections:jimeng" />)
    expect(jimeng).toContain('Access Key ID')
    expect(jimeng).toContain('Secret Access Key')

    const github = renderToStaticMarkup(<SettingsPage initialSection="connections:github" />)
    expect(github).toContain('data-section="git-backup"')
    expect(github).toContain('GitHub 用户名')

    const datasource = renderToStaticMarkup(
      <SettingsPage initialSection="connections:datasource" />,
    )
    expect(datasource).toContain('data-section="data-connections"')
  })

  it('renders the component inventory with installation and update columns', () => {
    useSettingsStore.setState({
      settings: { ...DEFAULT_SETTINGS, componentSetupPageSeenVersion: 1 },
      loading: false,
    })

    const markup = renderToStaticMarkup(<SettingsPage initialSection="components" />)

    expect(markup).toContain('组件管理')
    expect(markup).toContain('Claude Code Runtime')
    expect(markup).toContain('安装状态')
    expect(markup).toContain('版本 2.3.1')
    expect(markup).toContain('限定版本')
    expect(markup).toContain('仅 2.1.211')
    expect(markup).toContain('可用版本')
    expect(markup).toContain('操作')
    expect(markup).toContain('随 App 更新</button>')
    expect(markup).toContain('未接入更新源')
    expect(markup).not.toContain('清单项目')
    expect(markup).not.toContain('恢复默认')
  })

  it('renders the configurable shortcut controls instead of the old hard-coded list', () => {
    const markup = renderToStaticMarkup(<SettingsPage initialSection="shortcuts" />)
    const content = markup.slice(markup.indexOf('<main'))

    expect(content).toContain('搜索快捷键')
    expect(content).toContain('全部恢复默认')
    expect(content).not.toContain('恢复所有设置')
    expect(content).not.toContain('新建 Tab')
  })

  it('renders reminders section with grouped preferences and without global reset-all', () => {
    const markup = renderToStaticMarkup(<SettingsPage initialSection="reminders" />)
    const content = markup.slice(markup.indexOf('<main'))

    expect(content).toContain('通知与提醒')
    expect(content).toContain('通知偏好')
    expect(content).toContain('提醒计划触发')
    expect(content).toContain('Agent 与 Bot 通知')
    expect(content).toContain('显示通知正文')
    expect(content).toContain('提醒计划')
    expect(content).not.toContain('恢复所有设置')
  })

  it('renders voice-input section with readiness card and without global reset-all', () => {
    const markup = renderToStaticMarkup(<SettingsPage initialSection="voice-input" />)
    const content = markup.slice(markup.indexOf('<main'))

    expect(content).toContain('语音输入')
    expect(content).toContain('就绪状态')
    expect(content).toContain('麦克风与录音行为')
    expect(content).toContain('修改快捷键')
    expect(content).toContain('voice-input-device')
    expect(content).toContain('voice-input-silence')
    expect(content).not.toContain('恢复所有设置')
  })
})

describe('download location settings', () => {
  it.each(['system', 'custom', 'missing', 'ask'] as const)(
    'renders %s with the matching selection and recovery controls',
    async (scenario) => {
      const { DownloadLocationControls } = await import('./DownloadLocationSettings')
      const mode = scenario === 'missing' ? 'custom' : scenario
      const issue =
        scenario === 'missing' ? { code: 'missing' as const, message: '目录不存在' } : undefined
      const html = renderToStaticMarkup(
        <DownloadLocationControls
          mode={mode}
          status={{
            mode,
            issue,
            systemDownloadsLabel: '~/Downloads',
            customDirectoryLabel: '~/素材',
          }}
          error=""
          busy={false}
          select={vi.fn()}
          choose={vi.fn()}
          reveal={vi.fn()}
        />,
      )
      const selected = html.match(/class="selected">([\s\S]*?)<\/label>/)?.[1]
      expect(selected).toContain(
        { system: '系统下载文件夹', custom: '自定义文件夹', ask: '每次下载前询问' }[mode],
      )
      expect(html.includes('更改文件夹…')).toBe(scenario === 'custom')
      expect(html.includes('重新选择文件夹…')).toBe(scenario === 'missing')
      expect(html.includes('role="alert"')).toBe(scenario === 'missing')
      if (mode === 'custom') expect(html).toContain('~/素材')
    },
  )
})

it.each(['system', 'ask'] as const)(
  'keeps the %s mode actionable after the remembered folder fails validation',
  async (mode) => {
    const { DownloadLocationControls } = await import('./DownloadLocationSettings')
    const html = renderToStaticMarkup(
      <DownloadLocationControls
        mode={mode}
        busy={false}
        error="目录不存在"
        select={vi.fn()}
        choose={vi.fn()}
        reveal={vi.fn()}
      />,
    )
    expect(html).toContain('选择自定义文件夹…')
    expect(html).toContain('role="alert"')
    expect(html).toContain('目录不存在')
  },
)

describe('统一三栏壳层模式', () => {
  afterEach(() => {
    useAppPageStore.setState({
      page: 'workbench',
      settingsSection: undefined,
      settingsActiveSection: undefined,
    })
  })

  it('以统一左栏壳层 + 中栏面包屑头部 + .studio-settings-panel-body 渲染设置页', () => {
    const markup = renderToStaticMarkup(
      <SettingsPage
        initialSection="editor"
        shell={{
          sidebarVisible: true,
          sidebarWidth: 250,
          onClose: vi.fn(),
        }}
      />,
    )
    expect(markup).toContain('id="workspace-sidebar"')
    expect(markup).toContain('workspace-sidebar-shell settings-sidebar studio-settings-sidebar')
    expect(markup).toContain('width:250px')
    expect(markup).toContain('studio-settings-center-header')
    expect(markup).toContain('通用')
    expect(markup).toContain('<strong>编辑器</strong>')
    expect(markup).toContain('返回工作台</button>')
    expect(markup).toContain('class="studio-settings-panel-body"')
    expect(markup).toContain('data-section="editor"')
  })

  it('右侧 SettingsAgentBanner 展示当前工作区与正在查看的设置分区', () => {
    const section = { id: 'editor', group: '通用', label: '编辑器' }
    useAppPageStore.getState().setSettingsActiveSection(section)
    expect(useAppPageStore.getState().settingsActiveSection).toEqual(section)
    const markup = renderToStaticMarkup(<SettingsAgentBanner section={section} />)
    expect(markup).toContain('当前对话所属：')
    expect(markup).toContain('Studio 全局设置 › 通用 › 编辑器')
  })

  it('在全局设置页内新建或展开对话时留在设置页，并收起联网搜索抽屉', () => {
    useAppPageStore.setState({ page: 'settings', searchAgentOpen: true })
    useUIStore.setState({ agentPanelMode: 'hidden' })
    revealProjectChat()
    expect(useAppPageStore.getState().page).toBe('settings')
    expect(useAppPageStore.getState().searchAgentOpen).toBe(false)
    expect(useUIStore.getState().agentPanelMode).toBe('right')
  })

  it('设置页只放行左右栏与对话快捷键，不操作被隐藏的工作台 Tab', () => {
    expect(isCommandBlockedBySettings('workbench.closeTab')).toBe(false)
    useAppPageStore.setState({ page: 'settings' })
    for (const id of ['workbench.closeTab', 'workbench.save', 'tab.nextTab', 'editor.selectAll'])
      expect(isCommandBlockedBySettings(id)).toBe(true)
    for (const id of [
      'workbench.toggleSidebar',
      'workbench.toggleAgentPanel',
      'agent.newConversation',
    ])
      expect(isCommandBlockedBySettings(id)).toBe(false)
    expect(isCommandBlockedBySettings('agent.supplement', 'agent')).toBe(false)
  })

  it('窄窗口打开设置时右栏先让位，用户打开后保留到离开设置', () => {
    vi.stubGlobal('window', { innerWidth: 640 })
    try {
      useAppPageStore.getState().openSettings()
      expect(settingsAgentYields(useAppPageStore.getState(), 640)).toBe(true)
      expect(settingsAgentYields(useAppPageStore.getState(), 1280)).toBe(false)
      expect(revealSettingsAgent()).toBe(true)
      expect(revealSettingsAgent()).toBe(false)
      useAppPageStore.getState().openSettings('editor')
      expect(settingsAgentYields(useAppPageStore.getState(), 640)).toBe(false)
      useAppPageStore.getState().showWorkbench()
      useAppPageStore.getState().openSettings()
      expect(settingsAgentYields(useAppPageStore.getState(), 640)).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('横幅用固定空间名称，未打开项目时与状态栏一致', () => {
    expect(renderToStaticMarkup(<SettingsAgentBanner />)).toContain('当前对话所属：未归档')
    expect(
      resolveSettingsAgentWorkspaceLabel(
        { kind: 'local', path: '/Users/me/CCLink Studio/设置' },
        {
          version: 1,
          personal: null,
          company: null,
          legacyDefaultPath: '',
          settings: { workspacePath: '/Users/me/CCLink Studio/设置', projectId: 'settings-id' },
        },
      ),
    ).toBe('Studio 设置')
    const markup = renderToStaticMarkup(
      <SettingsAgentBanner
        section={{ id: 'search-service', group: '模型与服务', label: '联网搜索' }}
      />,
    )
    expect(markup).toContain('专属设置空间，修改声明式配置实时生效')
  })

  it('themeSource 无损吸收旧版 localStorage 主题并支持主进程热同步刷新', () => {
    const storage = new Map<string, string>([['cclink-studio-theme', 'light']])
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
    })
    useThemeStore.setState({ theme: 'dark', resolvedTheme: 'dark' })
    expect(syncThemeFromSettings('dark', { fromInitialLoad: true })).toBe('light')
    expect(useThemeStore.getState().theme).toBe('light')
    expect(storage.get('cclink-studio-theme-migrated-v1')).toBe('1')

    // Subsequent file hot-sync from main process updates themeStore and localStorage cache
    expect(syncThemeFromSettings('dark')).toBeNull()
    expect(useThemeStore.getState().theme).toBe('dark')
    expect(storage.get('cclink-studio-theme')).toBe('dark')
  })

  it('按文件粒度递增 fileSyncCounters，无关文件或阻断诊断不重建其他领域面板', () => {
    useSettingsStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      syncDiagnostics: null,
      fileSyncRevision: 0,
      fileSyncCounters: {},
      fileSyncedDigests: {},
    })
    const baseSettings = { ...DEFAULT_SETTINGS }
    // 首次同步建立基线 digest，不误触发额外 remount
    useSettingsStore.getState().applyChangedEvent({
      settings: baseSettings,
      diagnostics: {
        workspacePath: '/home/test/CCLink Studio/设置',
        bound: true,
        watching: true,
        files: [
          { file: 'general.json', status: 'synced', revision: 'gen-1', updatedAt: null },
          { file: 'keybindings.json', status: 'synced', revision: 'keys-1', updatedAt: null },
        ],
        issues: [],
      },
      source: 'file-sync',
    })
    expect(useSettingsStore.getState().fileSyncCounters).toEqual({})

    // general.json 触发 blocked 诊断时，不应递增 keybindings.json 或全局 fileSyncRevision
    useSettingsStore.getState().applyChangedEvent({
      settings: baseSettings,
      diagnostics: {
        workspacePath: '/home/test/CCLink Studio/设置',
        bound: true,
        watching: true,
        files: [
          { file: 'general.json', status: 'blocked', revision: 'gen-bad', updatedAt: null },
          { file: 'keybindings.json', status: 'synced', revision: 'keys-1', updatedAt: null },
        ],
        issues: [
          {
            file: 'general.json',
            fieldPath: 'agent.permissionMode',
            code: 'PRIVILEGE_ESCALATION_BLOCKED',
            message: 'blocked',
            detectedAt: '2026-12-26T00:00:00Z',
          },
        ],
      },
      source: 'file-sync',
    })
    expect(useSettingsStore.getState().fileSyncCounters['keybindings.json']).toBeUndefined()
    expect(useSettingsStore.getState().fileSyncRevision).toBe(0)

    // 仅当 keybindings.json 实际同步到新 revision 时，才递增 keybindings.json 计数
    useSettingsStore.getState().applyChangedEvent({
      settings: baseSettings,
      diagnostics: {
        workspacePath: '/home/test/CCLink Studio/设置',
        bound: true,
        watching: true,
        files: [
          { file: 'general.json', status: 'blocked', revision: 'gen-bad', updatedAt: null },
          { file: 'keybindings.json', status: 'synced', revision: 'keys-2', updatedAt: null },
        ],
        issues: [],
      },
      source: 'file-sync',
    })
    expect(useSettingsStore.getState().fileSyncCounters['keybindings.json']).toBe(1)
    expect(useSettingsStore.getState().fileSyncCounters['remote-and-hosts.json']).toBeUndefined()
    expect(useSettingsStore.getState().fileSyncRevision).toBe(1)
  })

  it('热同步诊断视图展示打开文件修正、恢复为当前生效配置与 7 个受管声明文件状态表，且打开文件保留 settingsReturnTarget', async () => {
    const sampleDiagnostics = {
      workspacePath: '/Users/me/CCLink Studio/设置',
      bound: true,
      watching: true,
      files: [
        {
          file: 'general.json',
          status: 'blocked' as const,
          revision: 'abcdef123456',
          updatedAt: '2026-12-26T01:02:03.000Z',
        },
        {
          file: 'keybindings.json',
          status: 'synced' as const,
          revision: '9876543210ab',
          updatedAt: '2026-12-26T01:02:03.000Z',
        },
      ],
      issues: [
        {
          file: 'general.json',
          fieldPath: 'agent.permissionMode',
          code: 'PRIVILEGE_ESCALATION_BLOCKED' as const,
          message: '不能通过修改配置文件提高权限档位',
          detectedAt: '2026-12-26T01:02:03.000Z',
        },
      ],
    }

    const bannerHtml = renderToStaticMarkup(
      <SettingsSyncDiagnosticsView diagnostics={sampleDiagnostics} variant="banner" />,
    )
    expect(bannerHtml).toContain('class="settings-error diagnostics-sync-banner"')
    expect(bannerHtml).toContain('data-settings-sync-issues="true"')
    expect(bannerHtml).toContain('data-open-declarative-file="general.json"')
    expect(bannerHtml).toContain('data-restore-declarative-file="general.json"')
    expect(bannerHtml).toContain('打开文件修正')
    expect(bannerHtml).toContain('恢复为当前生效配置')
    expect(bannerHtml).toContain('重新检查')

    const tableHtml = renderToStaticMarkup(
      <SettingsSyncDiagnosticsView diagnostics={sampleDiagnostics} variant="table" />,
    )
    expect(tableHtml).toContain('设置空间声明文件（7 项）')
    expect(tableHtml).toContain('abcdef12')
    expect(tableHtml).toContain('安全拦截')
    for (const fileName of [
      'general.json',
      'keybindings.json',
      'models-and-providers.json',
      'web-search.json',
      'mcp-servers.json',
      'remote-and-hosts.json',
      'data-and-cloud.json',
    ]) {
      expect(tableHtml).toContain(`data-declarative-file-row="${fileName}"`)
    }

    // Verify openDeclarativeSettingsFileInWorkbench opens target JSON tab in settings workspace while preserving settingsReturnTarget
    const settingsPath = '/Users/me/CCLink Studio/设置'
    const originTarget = { kind: 'local' as const, path: '/Users/me/projects/business-app' }
    useFixedSpacesStore.setState({
      spaces: {
        version: 1,
        personal: null,
        company: null,
        legacyDefaultPath: '',
        settings: { workspacePath: settingsPath, projectId: 'settings-fixed-id' },
      },
    })
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: settingsPath } })
    useSettingsStore.setState({ syncDiagnostics: sampleDiagnostics })
    useTabStore.setState({ tabs: [], activeTabId: null })
    useAppPageStore.setState({
      page: 'settings',
      settingsIntent: 'settings',
      settingsReturnTarget: originTarget,
    })

    const opened = await openDeclarativeSettingsFileInWorkbench('general.json')
    expect(opened).toBe(true)
    expect(useAppPageStore.getState().page).toBe('workbench')
    expect(useAppPageStore.getState().settingsReturnTarget).toEqual(originTarget)
    expect(useTabStore.getState().tabs).toContainEqual(
      expect.objectContaining({
        filePath: `${settingsPath}/general.json`,
      }),
    )
  })

  it('在设置固定空间切换项目时绝不反跳回设置页，且工作空间切离设置时强制退出设置页防串台', () => {
    useAppPageStore.setState({
      page: 'workbench',
      settingsIntent: 'workbench',
      editingSettingsWorkspaceFile: false,
      settingsReturnTarget: undefined,
    })

    // 1. 冷启动直接落在设置固定空间（false -> true）：自动进入设置页
    reconcileFixedWorkspacePage('settings', 'workbench')
    expect(useAppPageStore.getState().page).toBe('settings')

    // 2. 在设置页点击顶栏项目：捕获阶段先切 page='workbench'，此时 activeWorkspaceRef 仍在设置空间（true -> true）
    //    reconcile 不得把 page 反弹回 'settings'
    useAppPageStore.getState().showWorkbench({ restoreWorkspace: false })
    expect(useAppPageStore.getState().page).toBe('workbench')
    reconcileFixedWorkspacePage('settings', 'settings')
    expect(useAppPageStore.getState().page).toBe('workbench')

    // 3. 从弹窗/全局搜索等非顶栏入口直接切走工作空间（true -> false）时，即便 page 仍为 'settings' 也必须强制退出防串台
    useAppPageStore.setState({ page: 'settings', settingsIntent: 'settings' })
    reconcileFixedWorkspacePage('workbench', 'settings')
    expect(useAppPageStore.getState().page).toBe('workbench')
    expect(useAppPageStore.getState().settingsIntent).toBe('workbench')
  })

  it('从微信/项目管理退回工作台同步完成不走设置恢复队列，在设置空间打开本空间文件/终端不把人踢回原项目', () => {
    const restoreReturnWorkspace = vi.fn(async () => true)
    registerSettingsWorkspaceDriver({
      canDriveWorkspace: () => true,
      captureReturnTarget: (existing) => existing,
      openFixedWorkspace: async () => true,
      restoreReturnWorkspace,
    })
    try {
      // 1. 微信 / 项目管理调用 showWorkbench() 应同步切回 workbench，绝不触发设置空间恢复
      useAppPageStore.setState({ page: 'wechat', settingsIntent: 'workbench' })
      useAppPageStore.getState().showWorkbench()
      expect(useAppPageStore.getState().page).toBe('workbench')
      expect(restoreReturnWorkspace).not.toHaveBeenCalled()

      useAppPageStore.setState({ page: 'project-hub', settingsIntent: 'workbench' })
      useAppPageStore.getState().showWorkbench()
      expect(useAppPageStore.getState().page).toBe('workbench')
      expect(restoreReturnWorkspace).not.toHaveBeenCalled()

      // 2. 设置空间内打开文件/终端：留在设置空间展示工作台，同时保留 settingsReturnTarget
      const origin = { kind: 'local' as const, path: '/Users/me/projects/app' }
      useAppPageStore.setState({
        page: 'settings',
        settingsIntent: 'settings',
        settingsReturnTarget: origin,
        editingSettingsWorkspaceFile: false,
      })
      revealCurrentWorkspaceWorkbench(true)
      expect(useAppPageStore.getState().page).toBe('workbench')
      expect(useAppPageStore.getState().editingSettingsWorkspaceFile).toBe(true)
      expect(useAppPageStore.getState().settingsReturnTarget).toEqual(origin)
      expect(restoreReturnWorkspace).not.toHaveBeenCalled()
    } finally {
      registerSettingsWorkspaceDriver(null)
    }
  })
})

describe('设置子页入口与搜索', () => {
  it.each(['browser', 'cad', 'network', 'agent-capabilities', 'updates', 'about'])(
    '%s 不显示全局重置，设置字段均能定位',
    (section) => {
      useSettingsStore.setState({
        settings: { ...DEFAULT_SETTINGS },
        loading: false,
      })
      const html = renderToStaticMarkup(<SettingsPage initialSection={section} />)
      expect(html).not.toContain('恢复所有设置')
      for (const hit of searchSettings('').filter((item) => item.sectionId === section))
        expect(html).toContain('data-setting-key="' + hit.key + '"')
      if (section === 'updates') {
        expect(html.match(/<select\b/g)).toHaveLength(1)
      }
      if (section === 'about') expect(html).toContain('GPL-3.0-only')
    },
  )
  it('保留旧关于路由，补齐网站和数据源检索', () => {
    expect(settingTarget('search:about/开源壳边界')?.sectionId).toBe('about')
    for (const [term, section] of [
      ['网站与账号', 'web-accounts'],
      ['数据源连接', 'data-connections'],
    ])
      expect(searchSettings(term).some((item) => item.sectionId === section)).toBe(true)
  })
})
