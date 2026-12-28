import { buildTerminalTabDraft } from '../utils/terminal-tab'
import { useWorkspaceStore } from './workspace-store'
import { setWorkspaceStatePath } from '../utils/workspace-state'
import { describe, it, expect, beforeEach } from 'vitest'
import { useTabStore } from './tab-store'
import { useAppPageStore } from './app-page-store'
import { useBrowserStore } from './browser-store'
import { useEditorStore } from './editor-store'
import type { BrowserTabState } from './browser-store'

const browserTab = (overrides: Partial<BrowserTabState> = {}): BrowserTabState => ({
  url: 'https://www.baidu.com',
  urlInput: 'https://www.baidu.com',
  viewMode: 'desktop',
  zoomMode: 'fit',
  zoomFactor: 1,
  ready: true,
  history: ['https://www.baidu.com'],
  historyIndex: 0,
  ...overrides,
})

beforeEach(() => {
  setWorkspaceStatePath(null)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useTabStore.setState({
    tabs: [{ id: 'browser', type: 'browser', title: '浏览器', icon: '🌐' }],
    activeTabId: 'browser',
  })
  useBrowserStore.setState({
    tabs: { browser: browserTab() },
  })
  useEditorStore.setState({ files: {}, markdownViewStates: {}, pendingUpdates: [] })
  useAppPageStore.setState({ page: 'workbench', settingsSection: undefined })
})

describe('useTabStore', () => {
  it.each(['codexhost', 'cclink'] as const)(
    '接收 %s 终端进度并拒绝同路径其他机器的状态',
    (transport) => {
      const workspaceRef = {
        kind: 'remote' as const,
        transport,
        endpointId: 'a',
        path: '/work',
        workspaceId: '/work',
      }
      const tab = { ...buildTerminalTabDraft(workspaceRef), workspaceRef, id: 'one' }
      useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
      const { updateTabTerminal, getActiveTab } = useTabStore.getState()
      updateTabTerminal(tab.id, { ...tab.terminal, status: 'running' })
      expect(getActiveTab()?.terminal?.status).toBe('running')
      const foreign = buildTerminalTabDraft({ ...workspaceRef, endpointId: 'b' })
      updateTabTerminal(tab.id, { ...foreign.terminal, status: 'error' })
      expect(getActiveTab()?.terminal?.status).toBe('running')
    },
  )

  it('远程文件或目录重命名后同步已打开 Tab，删除后关闭关联 Tab', () => {
    useTabStore.setState({
      tabs: [
        { id: 'browser', type: 'browser', title: '浏览器', icon: '🌐' },
        {
          id: 'remote-file-1',
          type: 'remote-file',
          title: 'README.md',
          icon: '📄',
          remoteFile: {
            serverId: 'agent-1',
            workspaceId: 'workspace-1',
            workspacePath: 'C:\\project',
            path: 'C:\\project\\docs\\README.md',
          },
        },
      ],
      activeTabId: 'remote-file-1',
    })

    const original = useTabStore.getState().tabs[1]
    const ref = {
      kind: 'remote',
      transport: 'cclink',
      endpointId: 'agent-1',
      workspaceId: 'workspace-1',
      path: 'C:\\project',
    } as const
    useTabStore.setState({
      tabs: [
        ...useTabStore.getState().tabs,
        { ...original, id: 'other-provider', workspaceRef: { ...ref, transport: 'codexhost' } },
        {
          ...original,
          id: 'other-root',
          workspaceRef: { ...ref, path: 'C:\\' },
          remoteFile: { ...original.remoteFile!, workspacePath: 'C:\\' },
        },
      ],
    })
    useTabStore.getState().rebaseRemoteFilePaths(ref, 'C:\\project\\docs', 'C:\\project\\guide')
    expect(useTabStore.getState().tabs[1].remoteFile?.path).toBe('C:\\project\\guide\\README.md')
    expect(
      useTabStore
        .getState()
        .tabs.slice(2)
        .map((t) => t.remoteFile?.path),
    ).toEqual([original.remoteFile?.path, original.remoteFile?.path])

    useTabStore.getState().closeRemoteFilePaths(ref, 'C:\\project\\guide')
    useTabStore.getState().closeRemoteFilePaths(ref, 'C:\\project\\docs')
    expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([
      'browser',
      'other-provider',
      'other-root',
    ])
    expect(useTabStore.getState().activeTabId).toBe('browser')
  })

  it('目录移动后同步所有关联 Tab 路径', () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'note',
          type: 'editor',
          title: 'note.md',
          icon: '📝',
          filePath: '/project/docs/note.md',
        },
        {
          id: 'other',
          type: 'editor',
          title: 'other.md',
          icon: '📝',
          filePath: '/project/other.md',
        },
      ],
      activeTabId: 'note',
    })

    useTabStore.getState().rebaseFilePaths('/project/docs', '/project/archive/docs')

    expect(useTabStore.getState().tabs).toEqual([
      expect.objectContaining({ filePath: '/project/archive/docs/note.md' }),
      expect.objectContaining({ filePath: '/project/other.md' }),
    ])
  })

  describe('openTab', () => {
    it('添加新 Tab 并自动激活', () => {
      useTabStore.getState().openTab({ type: 'editor', title: 'README.md', icon: '📄' })

      const state = useTabStore.getState()
      expect(state.tabs).toHaveLength(2)
      expect(state.tabs[1].type).toBe('editor')
      expect(state.activeTabId).toBe(state.tabs[1].id)
    })

    it('相同 filePath 的 Tab 不重复创建，而是激活已有的', () => {
      useTabStore.getState().openTab({
        type: 'editor',
        title: 'README.md',
        icon: '📄',
        filePath: '/Users/test/README.md',
      })
      const firstId = useTabStore.getState().activeTabId
      useTabStore.getState().updateTabDirty(firstId!, true)

      useTabStore.getState().openTab({
        type: 'editor',
        title: 'README.md',
        icon: '📄',
        filePath: '/Users/test/README.md',
      })

      const state = useTabStore.getState()
      expect(state.tabs).toHaveLength(2) // browser + 1 editor
      expect(state.tabs.find((t) => t.id === firstId)?.dirty).toBe(true)
      expect(state.activeTabId).toBe(firstId)
    })

    it('远程文件按 endpoint、workspace 和路径去重', () => {
      const openRemoteFile = (endpointId: string, workspaceId: string) => {
        useWorkspaceStore.getState().commitActiveWorkspace({
          kind: 'remote',
          transport: 'cclink',
          endpointId,
          workspaceId,
          path: '/workspace',
        })
        useTabStore.getState().openTab({
          type: 'remote-file',
          title: 'README.md',
          icon: '📄',
          filePath: '/workspace/README.md',
          workspaceRef: {
            kind: 'remote',
            transport: 'cclink',
            endpointId,
            workspaceId,
            path: '/workspace',
          },
          remoteFile: {
            serverId: endpointId,
            workspaceId,
            workspacePath: '/workspace',
            path: '/workspace/README.md',
          },
        })
      }
      openRemoteFile('agent-1', 'workspace-1')
      const firstId = useTabStore.getState().activeTabId
      useTabStore.getState().updateTabDirty(firstId!, true)
      openRemoteFile('agent-1', 'workspace-1')
      expect(useTabStore.getState().tabs).toHaveLength(2)
      expect(useTabStore.getState().activeTabId).toBe(firstId)
      expect(useTabStore.getState().tabs.at(-1)?.dirty).toBe(true)

      openRemoteFile('agent-2', 'workspace-2')
      expect(useTabStore.getState().tabs).toHaveLength(3)
      expect(useTabStore.getState().tabs.at(-1)?.remoteFile?.serverId).toBe('agent-2')
    })

    it('HTML 允许浏览器和文本两种打开方式并存', () => {
      useTabStore.getState().openTab({
        type: 'browser',
        title: 'index.html',
        icon: '🌐',
        filePath: '/project/index.html',
        initialUrl: 'file:///project/index.html',
      })
      const browserId = useTabStore.getState().activeTabId

      useTabStore.getState().openTab({
        type: 'editor',
        title: 'index.html',
        icon: '</>',
        filePath: '/project/index.html',
      })
      const editorId = useTabStore.getState().activeTabId

      useTabStore.getState().openTab({
        type: 'browser',
        title: 'index.html',
        icon: '🌐',
        filePath: '/project/index.html',
        initialUrl: 'file:///project/index.html',
      })

      const htmlTabs = useTabStore
        .getState()
        .tabs.filter((tab) => tab.filePath === '/project/index.html')
      expect(htmlTabs).toHaveLength(2)
      expect(editorId).not.toBe(browserId)
      expect(useTabStore.getState().activeTabId).toBe(browserId)
    })

    it('browser Tab 不去重（无 forceNew 也能开多个）', () => {
      const len0 = useTabStore.getState().tabs.length
      useTabStore.getState().openTab({ type: 'browser', title: '浏览器', icon: '🌐' })
      useTabStore.getState().openTab({ type: 'browser', title: '浏览器', icon: '🌐' })
      expect(useTabStore.getState().tabs.length).toBe(len0 + 2)
    })

    it('本地 Browser Tab 允许普通模式并拒绝 Profile-only', () => {
      setWorkspaceStatePath('/workspace')
      expect(() =>
        useTabStore.getState().openTab({
          type: 'browser',
          title: 'Profile-only',
          icon: '🌐',
          initialUrl: 'https://example.com/',
          browserProfile: 'profile-only',
          workspaceRef: { kind: 'local', path: '/workspace' },
        }),
      ).toThrow('Profile 与账号归属不一致')

      expect(() =>
        useTabStore.getState().openTab({
          type: 'browser',
          title: '普通浏览',
          icon: '🌐',
          initialUrl: 'https://example.com/',
          workspaceRef: { kind: 'local', path: '/workspace' },
        }),
      ).not.toThrow()
    })

    it('两个未命名编辑器可共存', () => {
      useTabStore.getState().openTab({ type: 'editor', title: '未命名.md', icon: '📄' })
      useTabStore.getState().openTab({ type: 'editor', title: '未命名.md', icon: '📄' })
      expect(useTabStore.getState().tabs.filter((t) => t.type === 'editor')).toHaveLength(2)
    })

    it('同一工作空间的宣发视频工程只打开一个 Tab', () => {
      setWorkspaceStatePath('/project')
      const draft = {
        type: 'media-production' as const,
        title: '产品发布',
        icon: '🎬',
        workspaceRef: { kind: 'local' as const, path: '/project' },
        mediaProject: { projectId: '12345678-1234-1234-1234-123456789abc' },
      }
      useTabStore.getState().openTab(draft)
      const firstId = useTabStore.getState().activeTabId
      useTabStore.getState().openTab(draft)

      const tabs = useTabStore.getState().tabs.filter((tab) => tab.type === 'media-production')
      expect(tabs).toHaveLength(1)
      expect(useTabStore.getState().activeTabId).toBe(firstId)
    })

    it('Studio 设置打开独立页面而不是 Tab，并定位目标设置分组', () => {
      const before = useTabStore.getState().tabs.length
      useTabStore.getState().openTab({
        type: 'settings',
        title: '远程连接',
        icon: '⚙️',
        settingsSection: 'remote-connections',
      })

      expect(useTabStore.getState().tabs).toHaveLength(before)
      expect(useAppPageStore.getState().page).toBe('settings')
      expect(useAppPageStore.getState().settingsSection).toBe('remote-connections')

      // 与原设置 Tab 一致：从设置页打开其它 Tab 时回到工作台。
      useTabStore.getState().openTab({ type: 'editor', title: '笔记', icon: '📝' })
      expect(useAppPageStore.getState().page).toBe('workbench')
    })

    it('普通打开不重放之前的定向请求，显式请求仍可再次定位', () => {
      const { openSettings, showWorkbench } = useAppPageStore.getState()
      openSettings('shortcuts')
      const request = useAppPageStore.getState().settingsRequest
      openSettings()
      expect(useAppPageStore.getState().settingsRequest).toBe(request)
      openSettings('shortcuts')
      expect(useAppPageStore.getState().settingsRequest).toBe(request + 1)
      showWorkbench()
      openSettings()
      expect(useAppPageStore.getState().settingsSection).toBeUndefined()
    })

    it('项目设置仍是项目 Tab', () => {
      useTabStore.getState().openTab({
        type: 'settings',
        title: '项目设置',
        icon: '⚙️',
        settingsSection: 'workspace',
      })
      expect(useTabStore.getState().tabs.filter((tab) => tab.type === 'settings')).toHaveLength(1)
      expect(useAppPageStore.getState().page).toBe('workbench')
    })

    it('不同角色复用工作空间内的同一个配置 Tab，并只切换查看目标', () => {
      const firstDraft = {
        type: 'agent-role' as const,
        title: '角色配置',
        icon: '◇',
        agentRole: { roleId: 'fact-checker', version: 1 },
      }

      useTabStore.getState().openTab(firstDraft)
      const firstId = useTabStore.getState().activeTabId
      useTabStore.getState().openTab({
        type: 'agent-role',
        title: '角色配置',
        icon: '◇',
        agentRole: { roleId: 'public-governance', version: 1 },
        forceNew: true,
      })

      const roleTabs = useTabStore.getState().tabs.filter((tab) => tab.type === 'agent-role')
      expect(roleTabs).toHaveLength(1)
      expect(roleTabs[0].id).toBe(firstId)
      expect(roleTabs[0].title).toBe('角色配置')
      expect(roleTabs[0].agentRole).toEqual({ roleId: 'public-governance', version: 1 })
      expect(roleTabs[0].workspaceRef).toEqual({ kind: 'global' })
      expect(useTabStore.getState().activeTabId).toBe(firstId)
    })

    it('底层 openTab 不能覆盖带未保存草稿的角色配置目标', () => {
      useTabStore.getState().openTab({
        type: 'agent-role',
        title: '角色配置',
        icon: '◇',
        agentRole: { roleId: 'local-role', version: 1 },
      })
      const roleTabId = useTabStore.getState().activeTabId!
      useTabStore.getState().updateTabDirty(roleTabId, true)

      useTabStore.getState().openTab({
        type: 'agent-role',
        title: '角色配置',
        icon: '◇',
        agentRole: { roleId: 'public-governance', version: 1 },
      })

      expect(useTabStore.getState().tabs.find((tab) => tab.id === roleTabId)).toMatchObject({
        dirty: true,
        agentRole: { roleId: 'local-role', version: 1 },
      })
      expect(useTabStore.getState().activeTabId).toBe(roleTabId)
    })

    it('切换角色时收敛运行中遗留的重复配置 Tab', () => {
      useTabStore.setState({
        tabs: [
          { id: 'browser', type: 'browser', title: '浏览器', icon: '🌐' },
          {
            id: 'role-a',
            type: 'agent-role',
            title: '事实核查员',
            icon: '✓',
            agentRole: { roleId: 'fact-checker', version: 1 },
          },
          {
            id: 'role-b',
            type: 'agent-role',
            title: '反方挑战者',
            icon: '◇',
            agentRole: { roleId: 'critical-challenger', version: 1 },
          },
        ],
        activeTabId: 'role-b',
      })

      useTabStore.getState().openTab({
        type: 'agent-role',
        title: '角色配置',
        icon: '◇',
        agentRole: { roleId: 'product-owner', version: 1 },
      })

      const state = useTabStore.getState()
      const roleTabs = state.tabs.filter((tab) => tab.type === 'agent-role')
      expect(roleTabs).toHaveLength(1)
      expect(roleTabs[0]).toEqual(
        expect.objectContaining({
          id: 'role-b',
          title: '角色配置',
          agentRole: { roleId: 'product-owner', version: 1 },
        }),
      )
      expect(state.activeTabId).toBe('role-b')
    })

    it('forceNew 绕过 filePath 去重', () => {
      useTabStore.getState().openTab({ type: 'editor', title: 'A', icon: '📄', filePath: '/x.md' })
      const len1 = useTabStore.getState().tabs.length
      useTabStore
        .getState()
        .openTab({ type: 'editor', title: 'A', icon: '📄', filePath: '/x.md', forceNew: true })
      expect(useTabStore.getState().tabs.length).toBe(len1 + 1)
    })

    it('相同 filePath 可从文本 Tab 切换为 Gerber 预览 Tab', () => {
      useTabStore.getState().openTab({
        type: 'editor',
        title: 'board.GKO',
        icon: '📄',
        filePath: '/project/board.GKO',
      })
      const firstId = useTabStore.getState().activeTabId

      useTabStore.getState().openTab({
        type: 'hardware-gerber',
        title: 'board.GKO',
        icon: '🧩',
        filePath: '/project/board.GKO',
        hardwareGerber: {
          workspacePath: '/project',
          packagePath: '/project/board.GKO',
          entry: 'board.GKO',
        },
      })

      const state = useTabStore.getState()
      expect(state.tabs).toHaveLength(2)
      expect(state.activeTabId).toBe(firstId)
      const tab = state.tabs.find((item) => item.id === firstId)!
      expect(tab.type).toBe('hardware-gerber')
      expect(tab.hardwareGerber).toEqual({
        workspacePath: '/project',
        packagePath: '/project/board.GKO',
        entry: 'board.GKO',
      })
    })

    it('本地工作会话 Tab 按 local runtime 和会话 ID 去重', () => {
      const conversation = {
        surface: 'workbench-tab' as const,
        runtime: {
          location: 'local' as const,
          transport: 'local' as const,
          backend: 'cclink-studio-agent' as const,
        },
        sessionId: 'agent-work-1',
      }

      useTabStore.getState().openTab({
        type: 'conversation',
        title: '工作会话',
        icon: '🤖',
        conversation,
      })
      const firstId = useTabStore.getState().activeTabId
      useTabStore.getState().openTab({
        type: 'conversation',
        title: '工作会话',
        icon: '🤖',
        conversation,
      })

      expect(useTabStore.getState().tabs).toHaveLength(2)
      expect(useTabStore.getState().activeTabId).toBe(firstId)
    })

    it('数据源查询按 source、collection、Saved Query 区分去重', () => {
      useTabStore.getState().openTab({
        type: 'data-source-query',
        title: '查询 articles-*',
        icon: '🗄️',
        dataSourceQuery: { sourceId: 'source-1', collection: 'articles-*' },
      })
      const adHocId = useTabStore.getState().activeTabId

      useTabStore.getState().openTab({
        type: 'data-source-query',
        title: '查询 articles-*',
        icon: '🗄️',
        dataSourceQuery: { sourceId: 'source-1', collection: 'articles-*' },
      })
      useTabStore.getState().openTab({
        type: 'data-source-query',
        title: '最近文章',
        icon: '🗄️',
        dataSourceQuery: {
          sourceId: 'source-1',
          collection: 'articles-*',
          savedQueryId: 'saved-1',
        },
      })
      useTabStore.getState().openTab({
        type: 'data-source-query',
        title: '热门文章',
        icon: '🗄️',
        dataSourceQuery: {
          sourceId: 'source-1',
          collection: 'articles-*',
          savedQueryId: 'saved-2',
        },
      })

      const dataSourceTabs = useTabStore
        .getState()
        .tabs.filter((tab) => tab.type === 'data-source-query')
      expect(dataSourceTabs).toHaveLength(3)
      expect(dataSourceTabs[0].id).toBe(adHocId)
    })

    it('网站账号资源详情按 accountId 去重', () => {
      useTabStore.getState().openTab({
        type: 'web-resource',
        title: 'App Store Connect · Release',
        icon: '🌐',
        webResource: { accountId: 'account-1' },
      })
      const firstId = useTabStore.getState().activeTabId

      useTabStore.getState().openTab({
        type: 'web-resource',
        title: 'App Store Connect · Release',
        icon: '🌐',
        webResource: { accountId: 'account-1' },
      })
      useTabStore.getState().openTab({
        type: 'web-resource',
        title: '阿里云 · 备案账号',
        icon: '🌐',
        webResource: { accountId: 'account-2' },
      })

      const resourceTabs = useTabStore.getState().tabs.filter((tab) => tab.type === 'web-resource')
      expect(resourceTabs).toHaveLength(2)
      expect(resourceTabs[0].id).toBe(firstId)
      expect(resourceTabs[0].webResource).toEqual({ accountId: 'account-1' })
    })

    it('网站账号浏览器 Tab 在各工作空间按全局 accountId 聚焦复用', () => {
      setWorkspaceStatePath('/tmp/project-a')
      const workspaceRef = { kind: 'local' as const, path: '/tmp/project-a' }
      useTabStore.getState().openTab({
        type: 'browser',
        title: 'App Store Connect · Example Ltd.',
        icon: '🌐',
        initialUrl: 'https://appstoreconnect.apple.com/apps',
        browserProfile: 'profile-a',
        webResourceRef: { accountId: 'account-1' },
        workspaceRef,
      })
      const firstId = useTabStore.getState().activeTabId

      useTabStore.getState().openTab({
        type: 'browser',
        title: 'Changed display title',
        icon: '🌐',
        initialUrl: 'https://appstoreconnect.apple.com/apps/changed',
        browserProfile: 'profile-a',
        webResourceRef: { accountId: 'account-1' },
        workspaceRef,
      })
      expect(useTabStore.getState().activeTabId).toBe(firstId)

      setWorkspaceStatePath('/tmp/project-b')
      useTabStore.getState().openTab({
        type: 'browser',
        title: 'Same account id in another project',
        icon: '🌐',
        initialUrl: 'https://appstoreconnect.apple.com/apps',
        browserProfile: 'profile-b',
        webResourceRef: { accountId: 'account-1' },
        workspaceRef: { kind: 'local', path: '/tmp/project-b' },
      })

      const resourceBrowserTabs = useTabStore
        .getState()
        .tabs.filter((tab) => tab.type === 'browser' && tab.webResourceRef)
      expect(resourceBrowserTabs).toHaveLength(2)
    })

    it('网站账号草稿在原 Browser Tab 原地绑定正式资源', () => {
      setWorkspaceStatePath('/tmp/project-a')
      useTabStore.getState().openTab({
        type: 'browser',
        title: '未保存的网站账号',
        icon: '🌐',
        browserProfile: 'web-draft-profile',
        webResourceDraftRef: { draftId: 'draft-1' },
        workspaceRef: { kind: 'local', path: '/tmp/project-a' },
        forceNew: true,
      })
      const tabId = useTabStore.getState().activeTabId!

      useTabStore.getState().bindWebResourceDraft(tabId, {
        title: 'App Store Connect',
        initialUrl: 'https://appstoreconnect.apple.com/apps',
        browserProfile: 'web-draft-profile',
        webResourceRef: { accountId: 'account-1' },
      })

      expect(useTabStore.getState().tabs.find((tab) => tab.id === tabId)).toMatchObject({
        title: 'App Store Connect',
        initialUrl: 'https://appstoreconnect.apple.com/apps',
        browserProfile: 'web-draft-profile',
        webResourceRef: { accountId: 'account-1' },
      })
      expect(
        useTabStore.getState().tabs.find((tab) => tab.id === tabId)?.webResourceDraftRef,
      ).toBeUndefined()
    })

    it('同一登录环境的来源页和 popup 一起转为正式账号', () => {
      useTabStore.setState({
        tabs: [
          {
            id: 'source',
            type: 'browser',
            title: '博客园',
            icon: '🌐',
            browserProfile: 'web-draft-cnblogs',
            webResourceDraftRef: { draftId: 'draft-cnblogs' },
          },
          {
            id: 'popup',
            type: 'browser',
            title: '博客园登录',
            icon: '🌐',
            browserProfile: 'web-draft-cnblogs',
            webResourceDraftRef: { draftId: 'draft-cnblogs' },
          },
        ],
        activeTabId: 'popup',
      })

      useTabStore.getState().bindWebResourceDraft('popup', {
        title: '博客园',
        initialUrl: 'https://www.cnblogs.com/',
        browserProfile: 'web-draft-cnblogs',
        webResourceRef: { accountId: 'account-cnblogs' },
      })

      expect(useTabStore.getState().tabs).toEqual([
        expect.objectContaining({
          id: 'source',
          webResourceRef: { accountId: 'account-cnblogs' },
          webResourceDraftRef: undefined,
        }),
        expect.objectContaining({
          id: 'popup',
          webResourceRef: { accountId: 'account-cnblogs' },
          webResourceDraftRef: undefined,
        }),
      ])
    })

    it('网页事务 Tab 按 affairId 去重', () => {
      useTabStore.getState().openTab({
        type: 'web-affair',
        title: 'App 上架',
        icon: '📋',
        webAffair: { affairId: 'affair-1' },
      })
      const firstId = useTabStore.getState().activeTabId
      useTabStore.getState().openTab({
        type: 'web-affair',
        title: 'App 上架',
        icon: '📋',
        webAffair: { affairId: 'affair-1' },
      })
      useTabStore.getState().openTab({
        type: 'web-affair',
        title: '工商年报',
        icon: '📋',
        webAffair: { affairId: 'affair-2' },
      })

      const affairTabs = useTabStore.getState().tabs.filter((tab) => tab.type === 'web-affair')
      expect(affairTabs).toHaveLength(2)
      expect(affairTabs[0].id).toBe(firstId)
      expect(affairTabs[0].webAffair).toEqual({ affairId: 'affair-1' })
    })

    it('同一工作空间只保留一个新事务草稿，并可原地绑定持久事务', () => {
      setWorkspaceStatePath('/tmp/project-a')
      const workspaceRef = { kind: 'local' as const, path: '/tmp/project-a' }
      useTabStore.getState().openTab({
        type: 'web-affair',
        title: '新建事务',
        icon: '📋',
        workspaceRef,
        webAffair: { affairId: null, draftKey: 'draft-1' },
      })
      const draftTabId = useTabStore.getState().activeTabId!

      useTabStore.getState().openTab({
        type: 'web-affair',
        title: '新建事务',
        icon: '📋',
        workspaceRef,
        webAffair: { affairId: null, draftKey: 'draft-2' },
      })

      expect(useTabStore.getState().tabs.filter((tab) => tab.type === 'web-affair')).toHaveLength(1)
      expect(useTabStore.getState().activeTabId).toBe(draftTabId)

      useTabStore
        .getState()
        .updateTabWebAffair(draftTabId, { affairId: 'affair-created', draftKey: 'affair-created' })
      useTabStore.getState().updateTabTitle(draftTabId, 'Apple 版本审核')

      expect(useTabStore.getState().tabs.find((tab) => tab.id === draftTabId)).toEqual(
        expect.objectContaining({
          title: 'Apple 版本审核',
          webAffair: { affairId: 'affair-created', draftKey: 'affair-created' },
        }),
      )
    })

    it('普通新建插在当前标签右侧；当前是首页或固定标签时插到普通标签最前', () => {
      useTabStore.setState({
        tabs: [
          { id: 'home', type: 'workspace-home', title: '项目首页', icon: '⌂', pinned: true },
          { id: 'pin-1', type: 'editor', title: '固定.md', icon: '📄', pinned: true },
          { id: 'ord-1', type: 'editor', title: '一.md', icon: '📄' },
          { id: 'ord-2', type: 'editor', title: '二.md', icon: '📄' },
        ],
        activeTabId: 'ord-1',
      })

      useTabStore
        .getState()
        .openTab({ type: 'editor', title: '插在中间.md', icon: '📄', forceNew: true })
      const insertedAfterOrd1 = useTabStore.getState().activeTabId!
      expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([
        'home',
        'pin-1',
        'ord-1',
        insertedAfterOrd1,
        'ord-2',
      ])

      useTabStore.getState().activateTab('home')
      useTabStore
        .getState()
        .openTab({ type: 'editor', title: '从首页新建.md', icon: '📄', forceNew: true })
      const insertedFromHome = useTabStore.getState().activeTabId!
      expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([
        'home',
        'pin-1',
        insertedFromHome,
        'ord-1',
        insertedAfterOrd1,
        'ord-2',
      ])

      useTabStore.getState().activateTab('pin-1')
      useTabStore
        .getState()
        .openTab({ type: 'editor', title: '从固定新建.md', icon: '📄', forceNew: true })
      const insertedFromPin = useTabStore.getState().activeTabId!
      expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([
        'home',
        'pin-1',
        insertedFromPin,
        insertedFromHome,
        'ord-1',
        insertedAfterOrd1,
        'ord-2',
      ])
    })

    it('restore 打开时不改变顺序，依次追加到末尾', () => {
      useTabStore.setState({
        tabs: [
          { id: 'ord-1', type: 'editor', title: '一.md', icon: '📄' },
          { id: 'ord-2', type: 'editor', title: '二.md', icon: '📄' },
        ],
        activeTabId: 'ord-1',
      })
      useTabStore.getState().openTab({
        type: 'browser',
        title: '恢复页',
        icon: '🌐',
        forceNew: true,
        restore: { viewMode: 'desktop', zoomMode: 'fit', manualZoom: 1 },
      })
      expect(useTabStore.getState().tabs.map((tab) => tab.title)).toEqual([
        '一.md',
        '二.md',
        '恢复页',
      ])
    })
  })

  describe('closeTab', () => {
    it('关闭当前活跃 Tab → 优先激活右邻，无右邻则激活左邻', () => {
      useTabStore.setState({
        tabs: [
          { id: 'a', type: 'editor', title: 'A', icon: '📄' },
          { id: 'b', type: 'editor', title: 'B', icon: '📄' },
          { id: 'c', type: 'editor', title: 'C', icon: '📄' },
        ],
        activeTabId: 'b',
      })

      useTabStore.getState().closeTab('b')
      expect(useTabStore.getState().activeTabId).toBe('c')
      expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual(['a', 'c'])

      useTabStore.getState().closeTab('c')
      expect(useTabStore.getState().activeTabId).toBe('a')
      expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual(['a'])
    })

    it('关闭非活跃 Tab → 活跃 Tab 不变', () => {
      useTabStore.getState().openTab({ type: 'editor', title: '文件', icon: '📄' })
      useTabStore.getState().activateTab('browser')

      const editorTab = useTabStore.getState().tabs.find((t) => t.type === 'editor')!
      useTabStore.getState().closeTab(editorTab.id)

      expect(useTabStore.getState().activeTabId).toBe('browser')
      expect(useTabStore.getState().tabs).toHaveLength(1)
    })

    it('关闭最后一个 Tab → 进入空工作台', () => {
      useTabStore.getState().closeTab('browser')
      expect(useTabStore.getState().tabs).toHaveLength(0)
      expect(useTabStore.getState().activeTabId).toBeNull()
    })
  })

  describe('activateTab', () => {
    it('切换活跃 Tab', () => {
      useTabStore
        .getState()
        .openTab({ type: 'settings', title: '项目设置', icon: '⚙️', settingsSection: 'workspace' })
      const settingsTab = useTabStore.getState().tabs.find((t) => t.type === 'settings')!

      useTabStore.getState().activateTab('browser')
      expect(useTabStore.getState().activeTabId).toBe('browser')

      useTabStore.getState().activateTab(settingsTab.id)
      expect(useTabStore.getState().activeTabId).toBe(settingsTab.id)
    })
  })

  describe('updateTabTitle', () => {
    it('更新 Tab 标题', () => {
      useTabStore.getState().openTab({ type: 'editor', title: 'untitled', icon: '📄' })
      const editorTab = useTabStore.getState().tabs.find((t) => t.type === 'editor')!

      useTabStore.getState().updateTabTitle(editorTab.id, '新标题')
      expect(useTabStore.getState().tabs.find((t) => t.id === editorTab.id)!.title).toBe('新标题')
    })
  })

  describe('updateTabFilePath', () => {
    it('Save-As 后回填文件路径', () => {
      useTabStore.getState().openTab({ type: 'editor', title: '未命名.md', icon: '📄' })
      const editorTab = useTabStore.getState().tabs.find((t) => t.type === 'editor')!

      useTabStore
        .getState()
        .updateTabFilePath(editorTab.id, '/docs/saved.md', { localExternal: true })
      expect(useTabStore.getState().tabs.find((t) => t.id === editorTab.id)!.filePath).toBe(
        '/docs/saved.md',
      )
    })
  })

  describe('reorderTabs', () => {
    it('把末尾 Tab 移到开头', () => {
      useTabStore.getState().openTab({ type: 'editor', title: 'A', icon: '📄', forceNew: true })
      useTabStore.getState().openTab({ type: 'editor', title: 'B', icon: '📄', forceNew: true })
      const tabs = useTabStore.getState().tabs
      const lastId = tabs[tabs.length - 1].id
      const firstId = tabs[0].id

      useTabStore.getState().reorderTabs(lastId, firstId)
      expect(useTabStore.getState().tabs[0].id).toBe(lastId)
    })

    it('fromId === toId → 无变化', () => {
      useTabStore.getState().openTab({ type: 'editor', title: 'A', icon: '📄', forceNew: true })
      const before = useTabStore.getState().tabs.map((t) => t.id)
      const id = before[0]

      useTabStore.getState().reorderTabs(id, id)
      expect(useTabStore.getState().tabs.map((t) => t.id)).toEqual(before)
    })

    it('非法 id → 无变化', () => {
      const before = useTabStore.getState().tabs.map((t) => t.id)
      useTabStore.getState().reorderTabs('nope', 'browser')
      expect(useTabStore.getState().tabs.map((t) => t.id)).toEqual(before)
    })
  })

  describe('duplicateTab', () => {
    it('浏览器 → 克隆当前 URL，并继承同一个账号草稿和登录环境', () => {
      setWorkspaceStatePath('/workspace')
      useTabStore.setState({
        tabs: [
          {
            id: 'browser',
            type: 'browser',
            title: '浏览器',
            icon: '🌐',
            browserProfile: 'draft-profile',
            webResourceDraftRef: { draftId: 'draft-1' },
            workspaceRef: { kind: 'local', path: '/workspace' },
          },
        ],
        activeTabId: 'browser',
      })
      useBrowserStore.setState({
        tabs: {
          browser: browserTab({
            url: 'https://github.com',
            urlInput: 'https://github.com',
            history: ['https://github.com'],
          }),
        },
      })
      const before = useTabStore.getState().tabs.length

      useTabStore.getState().duplicateTab('browser')
      const tabs = useTabStore.getState().tabs
      expect(tabs).toHaveLength(before + 1)

      const clone = tabs[tabs.length - 1]
      expect(clone.type).toBe('browser')
      expect(clone.initialUrl).toBe('https://github.com')
      expect(clone.browserProfile).toBe('draft-profile')
      expect(clone.webResourceDraftRef).toEqual({ draftId: 'draft-1' })
    })

    it('编辑器 → 克隆当前内容为未命名副本', () => {
      useTabStore.getState().openTab({ type: 'editor', title: '笔记.md', icon: '📄' })
      const editorTab = useTabStore.getState().tabs.find((t) => t.type === 'editor')!
      useEditorStore.setState({
        files: {
          [`virtual:${editorTab.id}`]: {
            savedContent: '',
            currentContent: '# 标题',
            dirty: true,
            loading: false,
          },
        },
      })
      const before = useTabStore.getState().tabs.length

      useTabStore.getState().duplicateTab(editorTab.id)
      const tabs = useTabStore.getState().tabs
      expect(tabs).toHaveLength(before + 1)

      const clone = tabs[tabs.length - 1]
      expect(clone.title).toBe('副本: 笔记.md')
      expect(clone.initialContent).toBe('# 标题')
      expect(clone.filePath).toBeUndefined()
    })

    it('settings/preview/android → 无操作', () => {
      useTabStore
        .getState()
        .openTab({ type: 'settings', title: '项目设置', icon: '⚙️', settingsSection: 'workspace' })
      const settingsTab = useTabStore.getState().tabs.find((t) => t.type === 'settings')!
      const before = useTabStore.getState().tabs.length

      useTabStore.getState().duplicateTab(settingsTab.id)
      expect(useTabStore.getState().tabs.length).toBe(before)
    })
  })

  describe('hydrateFromWorkspaceState', () => {
    it('restores a legacy remote settings tab as project information with the same selected id', () => {
      const workspaceRef = {
        kind: 'remote',
        transport: 'codexhost',
        path: '/repo',
        endpointId: 'host',
        workspaceId: 'repo',
      } as const
      useTabStore.getState().hydrateFromWorkspaceState(
        {
          tabs: [
            {
              workspaceRef,
              id: 'info',
              title: '项目设置',
              type: 'settings',
              settingsSection: 'workspace',
              icon: '⚙',
            },
          ],
          activeTabId: 'info',
        },
        { workspaceRef },
      )
      expect(useTabStore.getState().getActiveTab()).toMatchObject({
        id: 'info',
        title: '项目信息',
        settingsSection: 'workspace',
      })
    })
    it('keeps remote Altium/PDF tabs on the remote viewer and heals tabs rewritten to file-preview', () => {
      const workspaceRef = {
        kind: 'remote',
        transport: 'codexhost',
        endpointId: 'host-1',
        workspaceId: '/srv/proj',
        path: '/srv/proj',
      } as const
      const remoteFile = (path: string) => ({
        serverId: 'host-1',
        workspaceId: '/srv/proj',
        workspacePath: '/srv/proj',
        path,
      })
      useTabStore.getState().hydrateFromWorkspaceState({
        tabs: [
          {
            id: 'sch',
            type: 'remote-file',
            title: 'MCU.SchDoc',
            icon: '📄',
            filePath: '/srv/proj/MCU.SchDoc',
            workspaceRef,
            remoteFile: remoteFile('/srv/proj/MCU.SchDoc'),
          },
          {
            id: 'pcb',
            type: 'file-preview',
            title: 'LCD.PcbDoc',
            icon: '📄',
            filePath: '/srv/proj/LCD.PcbDoc',
            workspaceRef,
            remoteFile: remoteFile('/srv/proj/LCD.PcbDoc'),
          },
          { id: 'local', type: 'editor', title: 'a.pdf', icon: '📄', filePath: '/docs/a.pdf' },
        ],
        activeTabId: 'sch',
      } as never)
      const types = Object.fromEntries(useTabStore.getState().tabs.map((tab) => [tab.id, tab.type]))
      expect(types).toMatchObject({ sch: 'remote-file', pcb: 'remote-file', local: 'file-preview' })
    })

    it('keeps settings independent and clears legacy settings on the pinned home', () => {
      useTabStore.getState().hydrateFromWorkspaceState({
        tabs: [
          {
            id: 'home',
            type: 'workspace-home',
            title: '工作台',
            icon: '⌂',
            settingsSection: 'workspace',
          },
          {
            id: 'duplicate-home',
            type: 'workspace-home',
            title: '工作台',
            icon: '⌂',
          },
          {
            id: 'settings',
            type: 'settings',
            title: '项目设置',
            icon: '⚙',
            settingsSection: 'workspace',
          },
          { id: 'studio', type: 'settings', title: 'Studio 设置', icon: '⚙' },
        ],
        activeTabId: 'settings',
      })
      const state = useTabStore.getState()
      expect(state.tabs.map((tab) => tab.id)).toEqual(['home', 'settings', 'studio'])
      expect(state.tabs[0].settingsSection).toBeUndefined()
      expect(state.getActiveTab()).toMatchObject({
        id: 'settings',
        type: 'settings',
        settingsSection: 'workspace',
      })
    })

    it('从工作台快照恢复 Tab 顺序和活跃 Tab', () => {
      useTabStore.getState().hydrateFromWorkspaceState({
        tabs: [
          {
            id: 'browser',
            type: 'browser',
            title: '浏览器',
            icon: '🌐',
            browserProfile: 'saved-profile',
            webResourceRef: { accountId: 'account-1' },
          },
          { id: 'doc-1', type: 'editor', title: '计划.md', icon: '📄', filePath: '/docs/plan.md' },
          {
            id: 'conversation-1',
            type: 'conversation',
            title: '工作会话',
            icon: '🤖',
            conversation: {
              surface: 'workbench-tab',
              runtime: {
                location: 'local',
                transport: 'local',
                backend: 'cclink-studio-agent',
              },
              sessionId: 'session-1',
            },
          },
        ],
        activeTabId: 'doc-1',
      })

      const state = useTabStore.getState()
      expect(state.tabs.map((tab) => tab.id)).toEqual(['browser', 'doc-1', 'conversation-1'])
      expect(state.activeTabId).toBe('doc-1')
      expect(state.tabs[1].filePath).toBe('/docs/plan.md')
      expect(state.tabs[2].conversation).toEqual({
        surface: 'workbench-tab',
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
        },
        sessionId: 'session-1',
      })
    })

    it('切换项目时保留独立窗口持有的账号草稿，但不把它设为新项目活跃 Tab', () => {
      const workspaceA = { kind: 'local' as const, path: '/workspace/a' }
      const workspaceB = { kind: 'local' as const, path: '/workspace/b' }
      useTabStore.setState({
        tabs: [
          {
            id: 'detached-draft-a',
            type: 'browser',
            title: '项目 A 草稿',
            icon: '🌐',
            workspaceRef: workspaceA,
            browserProfile: 'draft-profile-a',
            webResourceDraftRef: { draftId: 'draft-a' },
          },
        ],
        activeTabId: null,
      })

      useTabStore.getState().hydrateFromWorkspaceState(
        {
          tabs: [
            {
              id: 'file-b',
              type: 'editor',
              title: '项目 B',
              icon: '📄',
              filePath: '/workspace/b/README.md',
              workspaceRef: workspaceB,
            },
          ],
          activeTabId: 'file-b',
        },
        { preserveTabIds: ['detached-draft-a'] },
      )

      expect(useTabStore.getState()).toMatchObject({
        activeTabId: 'file-b',
        tabs: [
          {
            id: 'detached-draft-a',
            workspaceRef: workspaceA,
            browserProfile: 'draft-profile-a',
            webResourceDraftRef: { draftId: 'draft-a' },
          },
          { id: 'file-b', workspaceRef: workspaceB },
        ],
      })
    })

    it('恢复普通浏览和已保存账号，但丢弃 Profile-only 本地网页 Tab', () => {
      useTabStore.getState().hydrateFromWorkspaceState({
        tabs: [
          {
            id: 'legacy-browser',
            type: 'browser',
            title: '旧普通浏览器',
            icon: '🌐',
            initialUrl: 'https://example.com/',
            workspaceRef: { kind: 'local', path: '/workspace' },
          },
          {
            id: 'profile-only-browser',
            type: 'browser',
            title: 'Profile-only',
            icon: '🌐',
            initialUrl: 'https://example.com/profile-only',
            browserProfile: 'profile-only',
            workspaceRef: { kind: 'local', path: '/workspace' },
          },
          {
            id: 'saved-browser',
            type: 'browser',
            title: '已保存账号',
            icon: '🌐',
            initialUrl: 'https://example.com/account',
            browserProfile: 'saved-profile',
            webResourceRef: { accountId: 'account-saved' },
            workspaceRef: { kind: 'local', path: '/workspace' },
          },
          {
            id: 'local-html',
            type: 'browser',
            title: '本地预览',
            icon: '🌐',
            initialUrl: 'file:///workspace/report.html',
            filePath: '/workspace/report.html',
            workspaceRef: { kind: 'local', path: '/workspace' },
          },
        ],
        activeTabId: 'legacy-browser',
      })

      expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([
        'legacy-browser',
        'saved-browser',
        'local-html',
      ])
      expect(useTabStore.getState().activeTabId).toBe('legacy-browser')
    })

    it('Terminal Tab 快照保留权限、审计和关闭语义', () => {
      useTabStore.getState().hydrateFromWorkspaceState({
        tabs: [
          {
            id: 'terminal-1',
            type: 'terminal',
            title: 'Terminal',
            icon: '⌨️',
            terminal: {
              runtime: {
                location: 'local',
                transport: 'local',
                backend: 'local-shell',
                workspaceRef: {
                  path: '/workspace',
                  kind: 'local',
                },
                cwd: '/workspace',
              },
              permissionPolicy: {
                mode: 'ask-risky-command',
                requireConfirmationFor: ['write', 'destructive', 'privileged'],
              },
              status: 'idle',
              closePolicy: 'terminate-process',
              auditLogId: 'audit-1',
            },
          },
        ],
        activeTabId: 'terminal-1',
      })

      const terminal = useTabStore.getState().tabs[0].terminal
      expect(useTabStore.getState().activeTabId).toBe('terminal-1')
      expect(terminal?.runtime.location).toBe('local')
      expect(terminal?.permissionPolicy.mode).toBe('ask-risky-command')
      expect(terminal?.closePolicy).toBe('terminate-process')
    })

    it('快照 activeTabId 无效时回退到第一个 Tab', () => {
      useTabStore.getState().hydrateFromWorkspaceState({
        tabs: [
          {
            id: 'browser',
            type: 'browser',
            title: '浏览器',
            icon: '🌐',
            browserProfile: 'saved-profile',
            webResourceRef: { accountId: 'account-1' },
          },
          { id: 'doc-1', type: 'editor', title: '计划.md', icon: '📄' },
        ],
        activeTabId: 'missing',
      })

      expect(useTabStore.getState().activeTabId).toBe('browser')
    })

    it('空 Tab 快照恢复为空工作台，用于中间 Codex 会话模式', () => {
      useTabStore.getState().hydrateFromWorkspaceState({
        tabs: [],
        activeTabId: null,
      })

      expect(useTabStore.getState().tabs).toEqual([])
      expect(useTabStore.getState().activeTabId).toBeNull()
    })

    it('同一文章发布事务只打开一个控制 Tab', () => {
      setWorkspaceStatePath('/workspace')
      const options = {
        type: 'article-publishing' as const,
        title: '发布 · Article',
        icon: '📰',
        workspaceRef: { kind: 'local' as const, path: '/workspace' },
        articlePublishing: { affairId: 'affair-1' },
      }

      useTabStore.getState().openTab(options)
      const firstId = useTabStore.getState().activeTabId
      useTabStore.getState().openTab(options)

      expect(
        useTabStore.getState().tabs.filter((tab) => tab.type === 'article-publishing'),
      ).toHaveLength(1)
      expect(useTabStore.getState().activeTabId).toBe(firstId)
    })

    it('恢复时丢弃空白文章发布页并保留已绑定事务', () => {
      useTabStore.getState().hydrateFromWorkspaceState({
        tabs: [
          {
            id: 'article-draft',
            type: 'article-publishing',
            title: '新建文章发布',
            icon: '📰',
            articlePublishing: { affairId: null, draftKey: 'draft-1' },
          },
          {
            id: 'article-task',
            type: 'article-publishing',
            title: '发布 · Article',
            icon: '📰',
            articlePublishing: { affairId: 'affair-1' },
          },
        ],
        activeTabId: 'article-draft',
      })

      expect(useTabStore.getState().tabs).toEqual([expect.objectContaining({ id: 'article-task' })])
      expect(useTabStore.getState().activeTabId).toBe('article-task')
    })

    it('restores asset-backed message image tabs without persisted dataUrl and skips ephemeral or invalid ones', () => {
      useTabStore.getState().hydrateFromWorkspaceState({
        tabs: [
          {
            id: 'home',
            type: 'workspace-home',
            title: '项目首页',
            icon: '⌂',
          },
          {
            id: 'ephemeral-img',
            type: 'file-preview',
            title: '临时图',
            icon: '🖼️',
            messageImage: {
              conversationId: 'conv-1',
              imageKey: 'conv-1:r1',
              dataUrl: 'data:image/png;base64,AQID',
              name: '临时图',
            },
          },
          {
            id: 'unsafe-url-img',
            type: 'file-preview',
            title: '非法链接',
            icon: '🖼️',
            messageImage: {
              conversationId: 'conv-1',
              imageKey: 'conv-1:r2',
              sourceUrl: 'javascript:alert(1)',
              name: '非法链接',
            },
          },
          {
            id: 'asset-img',
            type: 'file-preview',
            title: '图片 1',
            icon: '🖼️',
            messageImage: {
              conversationId: 'conv-1',
              imageKey: 'conv-1:asset-1',
              assetId: 'asset-1',
              dataUrl: 'data:image/png;base64,AQID',
              name: '图片 1',
            },
          },
        ],
        activeTabId: 'ephemeral-img',
      })

      const restored = useTabStore.getState().tabs
      expect(restored.map((tab) => tab.id)).toEqual(['home', 'asset-img'])
      expect('messageImage' in restored[0]).toBe(false)
      expect(restored[1]).toMatchObject({
        id: 'asset-img',
        type: 'file-preview',
        messageImage: {
          conversationId: 'conv-1',
          imageKey: 'conv-1:asset-1',
          assetId: 'asset-1',
          name: '图片 1',
        },
      })
      expect(useTabStore.getState().activeTabId).toBe('home')
    })
  })
})

describe('pinned tab restore', () => {
  it('restores ordinary draft-backed browsing with its Profile, URL and pin', () => {
    const tab = {
      id: 'draft-browser',
      type: 'browser' as const,
      title: '实验室',
      icon: '🌐',
      workspaceRef: { kind: 'local' as const, path: '/project' },
      browserProfile: 'draft-profile',
      webResourceDraftRef: { draftId: 'draft-1' },
      initialUrl: 'https://example.com/lab',
      pinned: true,
    }
    useTabStore.getState().hydrateFromWorkspaceState({ tabs: [], activeTabId: null })
    useTabStore.getState().hydrateFromWorkspaceState({ tabs: [tab], activeTabId: tab.id })
    expect(useTabStore.getState().tabs).toEqual([tab])
    expect(useTabStore.getState().activeTabId).toBe(tab.id)
  })

  it('pins any tab without changing activation and prevents dragging across the pinned boundary', () => {
    useTabStore.getState().openTab({ type: 'editor', title: '笔记', icon: '📄' })
    const active = useTabStore.getState().activeTabId!
    useTabStore.getState().setTabPinned(active, true)
    expect(useTabStore.getState().tabs[0]).toMatchObject({ id: active, pinned: true })
    expect(useTabStore.getState().activeTabId).toBe(active)
    useTabStore.getState().reorderTabs(active, 'browser')
    expect(useTabStore.getState().tabs[0].id).toBe(active)
    useTabStore.getState().setTabPinned(active, false)
    useTabStore.getState().reorderTabs(active, 'browser')
    expect(useTabStore.getState().tabs[1]).toMatchObject({ id: active, pinned: false })
  })
})

describe('media-production multi-version tabs', () => {
  it('opens distinct tabs per versionId of the same video project and focuses existing ones', () => {
    setWorkspaceStatePath('/workspace/video-demo')
    const workspaceRef = { kind: 'local' as const, path: '/workspace/video-demo' }
    useTabStore.getState().hydrateFromWorkspaceState({ tabs: [], activeTabId: null })

    useTabStore.getState().openTab({
      type: 'media-production',
      title: 'v1 · B站横屏',
      icon: '🎬',
      workspaceRef,
      mediaProject: { projectId: 'proj-1', versionId: 'current' },
    })
    const tab1Id = useTabStore.getState().activeTabId

    useTabStore.getState().openTab({
      type: 'media-production',
      title: 'v2 · 抖音竖屏',
      icon: '🎬',
      workspaceRef,
      mediaProject: { projectId: 'proj-1', versionId: 'ver-douyin' },
    })
    const tab2Id = useTabStore.getState().activeTabId

    expect(tab2Id).not.toBe(tab1Id)
    expect(useTabStore.getState().tabs).toHaveLength(2)

    useTabStore.getState().openTab({
      type: 'media-production',
      title: 'v1 · B站横屏',
      icon: '🎬',
      workspaceRef,
      mediaProject: { projectId: 'proj-1', versionId: 'current' },
    })
    expect(useTabStore.getState().tabs).toHaveLength(2)
    expect(useTabStore.getState().activeTabId).toBe(tab1Id)
  })
})

it.each([true, false])(
  'merges linked host scopes with one home, preserving desktop selection (active=%s)',
  (active) => {
    const host = { id: 's', name: 'Mac', links: { codexhost: 'a', cclink: 'b' } }
    const scope = 'host:codexhost:a'
    const home = {
      id: 'home',
      type: 'workspace-home' as const,
      icon: '',
      title: 'Mac',
      tabScope: scope,
    }
    const desk = {
      ...home,
      id: 'desk',
      type: 'remote-desktop' as const,
      desktopTarget: { hostKey: 'codexhost:a', deviceId: 'd' },
    }
    const prev = useTabStore.getState()
    try {
      useTabStore.setState({
        tabs: [
          home,
          desk,
          { ...home, id: 'other', tabScope: 'host:cclink:b' },
          { ...home, id: 'final', tabScope: 'host:s' },
        ],
        tabScope: active ? scope : undefined,
        activeTabId: active ? 'desk' : null,
        selections: new Map([
          [scope, 'desk'],
          ['host:cclink:b', 'other'],
        ]),
      })
      prev.mergeHostScopes(host)
      const next = useTabStore.getState()
      expect(next.tabs.map((t) => t.id)).toEqual(['desk', 'final'])
      expect(next.tabs[0]).toMatchObject({
        tabScope: 'host:s',
        desktopTarget: { deviceId: 'd', hostKey: 'ssh:s', hostName: 'Mac' },
      })
      expect(next.tabScope).toBe(active ? 'host:s' : undefined)
      expect(next.selections).toEqual(active ? new Map() : new Map([['host:s', 'desk']]))
      if (active) expect(next.activeTabId).toBe('desk')
      next.setDesktopTarget('desk', 'Other', { hostKey: 'ssh:s', deviceId: 'new' })
      expect(useTabStore.getState().tabs[0].desktopTarget?.hostName).toBe('Mac')
    } finally {
      useTabStore.setState(prev, true)
    }
  },
)
