import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useToastStore } from '../components/common/Toast'
import { isViewingProjectNav, normalizeWorkspaceLayout, UI_DEFAULTS, useUIStore } from './ui-store'

beforeEach(() => {
  // 重置到默认状态
  useUIStore.setState({
    ...UI_DEFAULTS,
    agentDrawerOpen: false,
    activePanel: 'files',
    sidebarVisible: true,
    agentPanelVisible: true,
    sidebarWidth: 250,
    agentPanelWidth: 350,
    agentPanelMode: 'center',
    agentPanelLastVisibleMode: 'center',
    agentPanelModeSource: 'system',
  })
})

describe('useUIStore', () => {
  it.each([
    ['apps', 'frontend-hosting'],
    ['workspace-apps', 'frontend-hosting'],
    ['services', 'backend-hosting'],
    ['workspace-services', 'backend-hosting'],
    ['cloud-services', 'backend-hosting'],
  ])('restores the %s panel and order together', (id, panel) => {
    const restored = normalizeWorkspaceLayout(
      { activePanel: id, capabilities: { order: [id, 'writing'], visible: [id] } },
      'project',
    )
    expect(restored).toMatchObject({
      activePanel: panel,
      capabilities: { order: [panel, 'writing'], visible: [panel] },
    })
    expect(normalizeWorkspaceLayout(restored, 'project')).toEqual(restored)
  })
  it('normalizes retired publishing preferences once, without pinning replacement capabilities', () => {
    const old = 'article-publishing'
    const layout = normalizeWorkspaceLayout(
      {
        activePanel: old,
        capabilities: {
          order: ['writing', old, 'promotion', old],
          visible: ['promotion', old],
          hidden: [old, 'writing'],
        },
      },
      'project',
    )
    expect(layout.activePanel).toBe('promotion-publish')
    expect(layout.capabilities).toEqual({
      legacy: false,
      order: ['writing'],
      visible: [],
      hidden: ['writing'],
    })
    expect(normalizeWorkspaceLayout(layout, 'project')).toEqual(layout)
    const hidden = normalizeWorkspaceLayout({ hiddenWorkModes: [old, old] })
    expect(hidden.capabilities.hidden).toEqual([])
    expect(normalizeWorkspaceLayout(hidden)).toEqual(hidden)
    expect(
      normalizeWorkspaceLayout({ capabilities: { hidden: ['promotion'], visible: [old] } })
        .capabilities.visible,
    ).toEqual([])
  })
  it('migrates retired Bot list snapshots to the project supervisor', () => {
    useUIStore.getState().hydrateFromWorkspaceState({ activePanel: 'bots' })
    expect(useUIStore.getState().activePanel).toBe('project-bot')
  })
  it('restores the shortcut preference per workspace without inheriting missing or invalid heights', () => {
    const ui = useUIStore.getState()
    ui.setShortcutHeight(246.6)
    const saved = normalizeWorkspaceLayout(useUIStore.getState())
    expect(saved.shortcutHeight).toBe(247)
    for (const shortcutHeight of [undefined, null, Infinity, -1, 45, '120']) {
      ui.hydrateFromWorkspaceState({ shortcutHeight })
      expect(useUIStore.getState().shortcutHeight).toBeNull()
    }
    ui.hydrateFromWorkspaceState(saved)
    expect(useUIStore.getState().shortcutHeight).toBe(247)
    ui.setShortcutHeight(null)
    expect(normalizeWorkspaceLayout(useUIStore.getState()).shortcutHeight).toBeNull()
  })

  it('persists the session dock preference per workspace and resets missing legacy fields', () => {
    const ui = useUIStore.getState()
    ui.setLeftSessionsExpanded(false)
    ui.setLeftSessionsHeight(307.6)
    const saved = normalizeWorkspaceLayout(useUIStore.getState())
    expect(saved).toMatchObject({
      leftSessionsExpanded: false,
      leftSessionsHeight: 308,
    })
    ui.hydrateFromWorkspaceState({ leftSessionsExpanded: 'true', leftSessionsHeight: Infinity })
    expect(useUIStore.getState()).toMatchObject({
      leftSessionsExpanded: null,
      leftSessionsHeight: 220,
    })
    ui.setLeftSessionsHeight(40)
    expect(useUIStore.getState().leftSessionsHeight).toBe(120)
    ui.hydrateFromWorkspaceState(saved)
    expect(useUIStore.getState()).toMatchObject(saved)
    ui.hydrateFromWorkspaceState({})
    expect(useUIStore.getState()).toMatchObject({
      leftSessionsExpanded: null,
      leftSessionsHeight: 220,
    })
  })
  it.each([350, 620])('opening the session list keeps the right panel width %i', (width) => {
    useUIStore.setState({ agentPanelMode: 'right', agentPanelWidth: width })
    useUIStore.getState().showAgentSessions()
    // 会话列表回到右栏（ADR 0042）：原位换成列表，外宽不变。
    expect(useUIStore.getState()).toMatchObject({
      agentPanelMode: 'right',
      agentContentMode: 'list',
      agentPanelWidth: width,
    })
    useUIStore.getState().showAgentChat()
    expect(useUIStore.getState()).toMatchObject({
      agentContentMode: 'chat',
      agentPanelWidth: width,
    })
  })
  it('工作空间恢复只恢复偏好，临时抽屉不跨工作空间泄漏', () => {
    const saved = normalizeWorkspaceLayout({
      agentPanelMode: 'right',
      agentPanelWidth: 700,
      agentListWidth: 250,
      agentContentMode: 'split',
    })
    useUIStore.getState().showAgentSessions()
    useUIStore.getState().hydrateFromWorkspaceState(saved)
    expect(useUIStore.getState()).toMatchObject({ ...saved, agentDrawerOpen: false })
    useUIStore.getState().hydrateFromWorkspaceState({})
    expect(useUIStore.getState()).toMatchObject({
      agentContentMode: 'chat',
      agentListWidth: 200,
      agentPanelWidth: 350,
    })
  })

  describe('setActivePanel', () => {
    it('点击同一面板 → 折叠侧栏', () => {
      const { setActivePanel } = useUIStore.getState()
      expect(useUIStore.getState().sidebarVisible).toBe(true)

      setActivePanel('files')
      expect(useUIStore.getState().sidebarVisible).toBe(false)
      expect(useUIStore.getState().activePanel).toBe('files')
    })

    it('再次点击同一面板 → 展开侧栏', () => {
      const { setActivePanel } = useUIStore.getState()
      setActivePanel('files') // 折叠
      setActivePanel('files') // 再点 → 展开
      expect(useUIStore.getState().sidebarVisible).toBe(true)
    })

    it('停用的项目入口会转到文件侧栏', () => {
      useUIStore.getState().setActivePanel('projects')
      expect(useUIStore.getState().activePanel).toBe('files')
    })

    it('左侧不再有“通讯录 / 会话”：旧入口落到项目导航', () => {
      useUIStore.getState().setActivePanel('sessions')
      expect(useUIStore.getState().activePanel).toBe('workspace-home')
      useUIStore.getState().hydrateFromWorkspaceState({ activePanel: 'owner' })
      expect(useUIStore.getState().activePanel).toBe('workspace-home')
    })

    it('右栏显示列表时再点「列表」收起右栏，摘要筛选随之清除', () => {
      useUIStore.setState({ agentPanelMode: 'right', agentPanelVisible: true })
      useUIStore.getState().showAgentSessions('待确认')
      expect(useUIStore.getState()).toMatchObject({
        agentContentMode: 'list',
        sessionActivityFilter: '待确认',
      })
      useUIStore.getState().toggleAgentSessions()
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'hidden',
        agentPanelVisible: false,
        agentPanelLastVisibleMode: 'right',
        sessionActivityFilter: null,
      })
      useUIStore.getState().toggleAgentSessions()
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'right',
        agentContentMode: 'list',
      })
    })

    it('重新打开会话列表回到「全部会话」，不停在上次的「已归档」', () => {
      useUIStore.setState({ agentPanelMode: 'right', agentPanelVisible: true })
      useUIStore.getState().showAgentSessions()
      useUIStore.getState().setAgentArchivedOnly(true)
      useUIStore.getState().toggleAgentChat()
      useUIStore.getState().toggleAgentSessions()
      expect(useUIStore.getState()).toMatchObject({
        agentContentMode: 'list',
        agentArchivedOnly: false,
      })
      useUIStore.getState().setAgentArchivedOnly(true)
      useUIStore.getState().showAgentSessions('运行中')
      expect(useUIStore.getState().agentArchivedOnly).toBe(false)
    })

    it('「当前会话」：显示列表时切回对话，显示对话时收起，收起时展开对话', () => {
      useUIStore.setState({ agentPanelMode: 'right', agentPanelVisible: true })
      useUIStore.getState().showAgentSessions('待确认')
      useUIStore.getState().toggleAgentChat()
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'right',
        agentContentMode: 'chat',
        sessionActivityFilter: null,
      })
      useUIStore.getState().toggleAgentChat()
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'hidden',
        agentPanelVisible: false,
      })
      useUIStore.getState().toggleAgentChat()
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'right',
        agentPanelVisible: true,
        agentContentMode: 'chat',
      })
    })

    it('Agent 在中间但背后有打开的 Tab 时，开关键照样收起、回到工作台', () => {
      useUIStore.setState({ agentPanelMode: 'center', agentPanelVisible: true })
      useUIStore.getState().showAgentChat()
      useUIStore.getState().toggleAgentChat(true)
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'hidden',
        agentPanelVisible: false,
        agentPanelLastVisibleMode: 'center',
      })
      useUIStore.getState().toggleAgentChat(true)
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'right',
        agentContentMode: 'chat',
      })
      useUIStore.setState({ agentPanelMode: 'center', agentPanelVisible: true })
      useUIStore.getState().showAgentSessions()
      useUIStore.getState().toggleAgentSessions(true)
      expect(useUIStore.getState().agentPanelMode).toBe('hidden')
    })

    it('Agent 在中间时，「列表」「当前会话」只换内容、不收成空白工作台', () => {
      useUIStore.setState({ agentPanelMode: 'center', agentPanelVisible: true })
      useUIStore.getState().toggleAgentSessions()
      expect(useUIStore.getState().agentContentMode).toBe('list')
      useUIStore.getState().toggleAgentSessions()
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'center',
        agentContentMode: 'chat',
      })
      useUIStore.getState().toggleAgentChat()
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'center',
        agentContentMode: 'chat',
      })
    })

    it('Agent 在中间时，会话列表在中间原位显示', () => {
      useUIStore.setState({ agentPanelMode: 'center' })
      useUIStore.getState().showAgentSessions()
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'center',
        agentContentMode: 'list',
      })
      useUIStore.getState().showAgentChat()
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'center',
        agentContentMode: 'chat',
      })
    })

    it('右栏收起时打开会话列表会展开右栏', () => {
      useUIStore.setState({ agentPanelMode: 'hidden' })
      useUIStore.getState().toggleAgentSessions()
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'right',
        agentContentMode: 'list',
      })
    })

    it('旧快照里右栏的列表页回到聊天', () => {
      useUIStore.getState().hydrateFromWorkspaceState({ agentContentMode: 'list' })
      expect(useUIStore.getState().agentContentMode).toBe('chat')
    })

    it('restores Bot as the project panel and returns to navigation on request', () => {
      useUIStore.getState().showPanel('project-bot')
      const layout = normalizeWorkspaceLayout(useUIStore.getState())
      useUIStore.getState().hydrateFromWorkspaceState({})
      useUIStore.getState().hydrateFromWorkspaceState(layout)
      expect(useUIStore.getState()).toMatchObject({
        sidebarVisible: true,
        activePanel: 'project-bot',
      })
      useUIStore.getState().toggleProjectNav()
      expect(useUIStore.getState().activePanel).toBe('workspace-home')
    })

    it('uses the same back, collapse and reopen behavior without overwriting the project panel', () => {
      const ui = useUIStore.getState
      ui().showPanel('browser')
      ui().setHubPanel('search')
      expect(isViewingProjectNav(ui(), true)).toBe(false)
      ui().toggleProjectNav(true)
      expect(ui()).toMatchObject({
        sidebarVisible: true,
        hubPanel: 'workspace-home',
        activePanel: 'browser',
      })
      ui().toggleProjectNav(true)
      expect(ui().sidebarVisible).toBe(false)
      ui().toggleProjectNav(true)
      expect(isViewingProjectNav(ui(), true)).toBe(true)
      expect(normalizeWorkspaceLayout(ui())).not.toHaveProperty('hubPanel')
      expect(ui().activePanel).toBe('browser')
    })
    it('顶栏「项目导览」：在导览时收起，在子面板或 Bot 列表时回导览，收着时展开到导览', () => {
      const ui = (): ReturnType<typeof useUIStore.getState> => useUIStore.getState()
      ui().showPanel('workspace-home')
      expect(isViewingProjectNav(ui())).toBe(true)
      ui().toggleProjectNav()
      expect(ui().sidebarVisible).toBe(false)
      ui().toggleProjectNav()
      expect(ui()).toMatchObject({
        sidebarVisible: true,
        activePanel: 'workspace-home',
      })

      ui().showPanel('files')
      ui().toggleProjectNav()
      expect(ui()).toMatchObject({ sidebarVisible: true, activePanel: 'workspace-home' })

      ui().showPanel('project-bot')
      ui().toggleProjectNav()
      expect(ui()).toMatchObject({ sidebarVisible: true, activePanel: 'workspace-home' })

      // 收起前停在子面板，展开时落到导览而不是子面板。
      ui().showPanel('browser')
      ui().hideSidebar()
      ui().toggleProjectNav()
      expect(ui()).toMatchObject({ sidebarVisible: true, activePanel: 'workspace-home' })

      // 公司空间的经营导览也算导览，不被换成项目首页。
      ui().showPanel('company-workspace')
      ui().hideSidebar()
      ui().showProjectNav()
      expect(ui()).toMatchObject({ sidebarVisible: true, activePanel: 'company-workspace' })
      expect(isViewingProjectNav(ui())).toBe(true)
    })

    it('网站与账号是可见 Activity 面板', () => {
      const { setActivePanel } = useUIStore.getState()
      setActivePanel('operations')
      expect(useUIStore.getState().activePanel).toBe('operations')
      expect(useUIStore.getState().sidebarVisible).toBe(true)
    })

    it('事务是可见 Activity 面板', () => {
      useUIStore.getState().setActivePanel('affairs')
      expect(useUIStore.getState().activePanel).toBe('affairs')
      expect(useUIStore.getState().sidebarVisible).toBe(true)
    })

    it('Terminal 是可见 Activity 面板', () => {
      const { setActivePanel } = useUIStore.getState()
      setActivePanel('terminal')
      expect(useUIStore.getState().activePanel).toBe('terminal')
      expect(useUIStore.getState().sidebarVisible).toBe(true)
    })

    it('生产是可见 Activity 面板', () => {
      const { setActivePanel } = useUIStore.getState()
      setActivePanel('production')
      expect(useUIStore.getState().activePanel).toBe('production')
      expect(useUIStore.getState().sidebarVisible).toBe(true)
    })

    it('视频创作是独立可见 Activity 面板', () => {
      const { setActivePanel } = useUIStore.getState()
      setActivePanel('video-creation')
      expect(useUIStore.getState().activePanel).toBe('video-creation')
      expect(useUIStore.getState().sidebarVisible).toBe(true)
    })

    it('侧栏折叠时点击不同面板 → 展开侧栏', () => {
      const { setActivePanel } = useUIStore.getState()
      setActivePanel('files') // 折叠
      expect(useUIStore.getState().sidebarVisible).toBe(false)

      setActivePanel('browser') // 切换面板 → 展开
      expect(useUIStore.getState().sidebarVisible).toBe(true)
      expect(useUIStore.getState().activePanel).toBe('browser')
    })
  })

  describe('工作模式', () => {
    it('restores project visibility by recipe id, without inheriting it in another project', () => {
      const key = 'custom:5fd50d41-1292-46d0-8e50-68092c835926'
      const prior = useUIStore.getState()
      try {
        prior.hydrateFromWorkspaceState({
          hiddenWorkModes: ['writing', key, 'custom:broken', 'files', key],
        })
        const saved = normalizeWorkspaceLayout(useUIStore.getState())
        expect(saved.hiddenWorkModes).toEqual(['writing', key])
        prior.hydrateFromWorkspaceState(undefined)
        expect(useUIStore.getState().hiddenWorkModes).toEqual([])
        prior.hydrateFromWorkspaceState(saved)
        prior.pinCapability('writing', true)
        prior.pinCapability(key, true)
        expect(useUIStore.getState().hiddenWorkModes).toEqual([])
        expect(saved.hiddenWorkModes).toEqual(['writing', key])
      } finally {
        useUIStore.setState(prior, true)
      }
    })

    it('restores an old 历史工作 panel as 写作 and keeps only hideable 做法 in the fold', () => {
      expect(normalizeWorkspaceLayout({ activePanel: 'short-work' }).activePanel).toBe('writing')
      expect(
        normalizeWorkspaceLayout({
          hiddenWorkModes: ['production', 'longterm', 'files', 'production', 'video-creation'],
        }).hiddenWorkModes,
      ).toEqual(['production', 'video-creation'])
      expect(
        normalizeWorkspaceLayout({ pinnedTools: ['video-creation', 'browser'] }),
      ).not.toHaveProperty('pinnedTools')
    })
    it('merges old panel, pin and order while retaining a pin over a hidden alias', () => {
      const old = normalizeWorkspaceLayout({
        activePanel: 'longterm',
        capabilities: {
          order: ['files', 'longterm', 'writing', 'scheduled-tasks'],
          visible: ['longterm', 'scheduled-tasks'],
          hidden: ['scheduled-tasks'],
        },
      })
      expect(old.activePanel).toBe('scheduled-tasks')
      expect(old.capabilities).toMatchObject({
        order: ['files', 'scheduled-tasks', 'writing'],
        visible: ['scheduled-tasks'],
        hidden: [],
      })
      expect(
        normalizeWorkspaceLayout({ capabilities: { hidden: ['longterm', 'scheduled-tasks'] } })
          .capabilities.hidden,
      ).toEqual(['scheduled-tasks'])
    })
    it('folds and restores a 做法 entry', () => {
      useUIStore.getState().pinCapability('production', false)
      useUIStore.getState().pinCapability('scheduled-tasks', false)
      expect(useUIStore.getState().hiddenWorkModes).toEqual(['production'])
      useUIStore.getState().pinCapability('production', true)
      expect(useUIStore.getState().hiddenWorkModes).toEqual([])
    })
  })

  describe('showPanel', () => {
    it('keeps company accounts selectable and restorable instead of falling back to files', () => {
      useUIStore.getState().setActivePanel('company-accounts')
      expect(useUIStore.getState().activePanel).toBe('company-accounts')
      useUIStore.getState().showPanel('company-accounts')
      expect(useUIStore.getState()).toMatchObject({
        activePanel: 'company-accounts',
        sidebarVisible: true,
      })
      expect(normalizeWorkspaceLayout({ activePanel: 'company-accounts' }).activePanel).toBe(
        'company-accounts',
      )
    })
    it('重复展示同一面板不会反向折叠侧栏', () => {
      useUIStore.getState().showPanel('files')
      useUIStore.getState().showPanel('files')

      expect(useUIStore.getState().activePanel).toBe('files')
      expect(useUIStore.getState().sidebarVisible).toBe(true)
    })

    it('会切换并展开目标面板', () => {
      useUIStore.setState({ activePanel: 'browser', sidebarVisible: false })
      useUIStore.getState().showPanel('files')

      expect(useUIStore.getState().activePanel).toBe('files')
      expect(useUIStore.getState().sidebarVisible).toBe(true)
    })
  })

  describe('toggleSidebar', () => {
    it('切换侧栏可见性', () => {
      expect(useUIStore.getState().sidebarVisible).toBe(true)
      useUIStore.getState().toggleSidebar()
      expect(useUIStore.getState().sidebarVisible).toBe(false)
      useUIStore.getState().toggleSidebar()
      expect(useUIStore.getState().sidebarVisible).toBe(true)
    })
  })

  describe('toggleAgentPanel', () => {
    it('切换 Agent 面板可见性', () => {
      expect(useUIStore.getState().agentPanelVisible).toBe(true)
      useUIStore.getState().toggleAgentPanel()
      expect(useUIStore.getState().agentPanelVisible).toBe(false)
      expect(useUIStore.getState().agentPanelMode).toBe('hidden')
      expect(useUIStore.getState().agentPanelModeSource).toBe('user')
    })

    it('隐藏后按当前入口指定的布局恢复，不被旧布局记忆覆盖', () => {
      useUIStore.getState().setAgentPanelMode('center')
      useUIStore.getState().toggleAgentPanel()
      useUIStore.getState().toggleAgentPanel('right')
      expect(useUIStore.getState().agentPanelVisible).toBe(true)
      expect(useUIStore.getState().agentPanelMode).toBe('right')
      expect(useUIStore.getState().agentPanelLastVisibleMode).toBe('right')
    })

    it('隐藏状态可以由明确入口打开居中落地页', () => {
      useUIStore.setState({
        agentPanelMode: 'hidden',
        agentPanelLastVisibleMode: null,
        agentPanelVisible: false,
      })
      useUIStore.getState().toggleAgentPanel('center')
      expect(useUIStore.getState().agentPanelMode).toBe('center')
    })
  })

  describe('宽度设置', () => {
    it('setSidebarWidth 设置侧栏宽度', () => {
      useUIStore.getState().setSidebarWidth(300)
      expect(useUIStore.getState().sidebarWidth).toBe(300)
    })

    it('setAgentPanelWidth 设置 Agent 面板宽度', () => {
      useUIStore.getState().setAgentPanelWidth(400)
      expect(useUIStore.getState().agentPanelWidth).toBe(400)
      expect(useUIStore.getState().agentPanelModeSource).toBe('user')
    })
  })

  describe('Agent 面板双形态布局', () => {
    it('system 模式下 empty 上下文切到居中', () => {
      useUIStore.setState({
        agentPanelMode: 'right',
        agentPanelLastVisibleMode: 'right',
        agentPanelModeSource: 'system',
        agentPanelVisible: true,
      })
      useUIStore.getState().applySystemWorkContext('empty')
      expect(useUIStore.getState().agentPanelMode).toBe('center')
      expect(useUIStore.getState().agentPanelVisible).toBe(true)
    })

    it('用户调整过右侧面板后，empty 上下文不能覆盖用户布局', () => {
      useUIStore.setState({
        agentPanelMode: 'right',
        agentPanelLastVisibleMode: 'right',
        agentPanelModeSource: 'user',
        agentPanelVisible: true,
      })

      useUIStore.getState().applySystemWorkContext('empty')

      expect(useUIStore.getState().agentPanelMode).toBe('right')
      expect(useUIStore.getState().agentPanelModeSource).toBe('user')
      expect(useUIStore.getState().agentPanelVisible).toBe(true)
    })

    it('system 模式下工作上下文切到右侧', () => {
      useUIStore.setState({
        agentPanelMode: 'center',
        agentPanelLastVisibleMode: 'center',
        agentPanelModeSource: 'system',
        agentPanelVisible: true,
      })
      useUIStore.getState().applySystemWorkContext('browser')
      expect(useUIStore.getState().agentPanelMode).toBe('right')
      expect(useUIStore.getState().agentPanelVisible).toBe(true)
    })

    it('user 模式下不响应自动切换', () => {
      useUIStore.setState({
        agentPanelMode: 'hidden',
        agentPanelLastVisibleMode: 'right',
        agentPanelModeSource: 'user',
        agentPanelVisible: false,
      })
      useUIStore.getState().applySystemWorkContext('browser')
      expect(useUIStore.getState().agentPanelMode).toBe('hidden')
      expect(useUIStore.getState().agentPanelVisible).toBe(false)
    })

    it('用户手动隐藏后，empty 上下文不会重新打开 Agent 面板', () => {
      useUIStore.setState({
        agentPanelMode: 'hidden',
        agentPanelLastVisibleMode: 'center',
        agentPanelModeSource: 'user',
        agentPanelVisible: false,
      })
      useUIStore.getState().applySystemWorkContext('empty')
      expect(useUIStore.getState().agentPanelMode).toBe('hidden')
      expect(useUIStore.getState().agentPanelModeSource).toBe('user')
      expect(useUIStore.getState().agentPanelVisible).toBe(false)
    })

    it('resetAgentLayout 恢复系统自动布局', () => {
      useUIStore.setState({
        agentPanelMode: 'hidden',
        agentPanelLastVisibleMode: 'right',
        agentPanelModeSource: 'user',
        agentPanelVisible: false,
        agentPanelWidth: 420,
      })
      useUIStore.getState().resetAgentLayout()
      expect(useUIStore.getState().agentPanelMode).toBe('center')
      expect(useUIStore.getState().agentPanelModeSource).toBe('system')
      expect(useUIStore.getState().agentPanelVisible).toBe(true)
      expect(useUIStore.getState().agentPanelWidth).toBe(350)
    })
  })

  describe('hydrateFromWorkspaceState', () => {
    it.each([undefined, null, [], 'invalid'])('缺失或非法整体布局完整恢复默认值：%s', (value) => {
      useUIStore.setState({
        sidebarVisible: false,
        sidebarWidth: 450,
        agentPanelMode: 'hidden',
        agentPanelModeSource: 'user',
      })
      useUIStore.getState().hydrateFromWorkspaceState(value)
      expect(useUIStore.getState()).toMatchObject(UI_DEFAULTS)
    })

    it.each([NaN, Infinity, -Infinity, '320', 0, 501])('非法目标宽度逐字段回退：%s', (width) => {
      expect(
        normalizeWorkspaceLayout({
          sidebarWidth: width,
          agentPanelWidth: 600,
          sidebarVisible: false,
        }),
      ).toMatchObject({ sidebarWidth: 250, agentPanelWidth: 600, sidebarVisible: false })
    })

    it('非法 mode/source 回默认，合法 mode 决定兼容可见性', () => {
      expect(
        normalizeWorkspaceLayout({
          agentPanelMode: 'invalid',
          agentPanelModeSource: 'invalid',
          agentPanelVisible: false,
        }),
      ).toMatchObject({
        agentPanelMode: 'center',
        agentPanelModeSource: 'system',
        agentPanelVisible: true,
      })
      expect(
        normalizeWorkspaceLayout({
          agentPanelMode: 'hidden',
          agentPanelVisible: true,
          agentPanelModeSource: 'user',
        }),
      ).toMatchObject({
        agentPanelMode: 'hidden',
        agentPanelVisible: false,
        agentPanelModeSource: 'user',
      })
    })

    it('从工作台快照恢复布局状态，并把未知 Activity 入口迁移到项目导航', () => {
      useUIStore.getState().hydrateFromWorkspaceState({
        activePanel: 'android',
        sidebarVisible: false,
        agentPanelVisible: false,
        sidebarWidth: 320,
        agentPanelWidth: 420,
        agentPanelMode: 'right',
        agentPanelLastVisibleMode: 'right',
        agentPanelModeSource: 'user',
      })

      const state = useUIStore.getState()
      expect(state.activePanel).toBe('workspace-home')
      expect(state.sidebarVisible).toBe(false)
      expect(state.agentPanelVisible).toBe(true)
      expect(state.sidebarWidth).toBe(320)
      expect(state.agentPanelWidth).toBe(420)
      expect(state.agentPanelMode).toBe('right')
      expect(state.agentPanelLastVisibleMode).toBe('right')
      expect(state.agentPanelModeSource).toBe('user')
    })

    it('非法面板回退到项目导航，避免恢复到不存在的 Activity', () => {
      useUIStore.getState().hydrateFromWorkspaceState({ activePanel: 'missing' })
      expect(useUIStore.getState().activePanel).toBe('workspace-home')
    })

    it('旧项目面板快照迁移到文件侧栏', () => {
      useUIStore.getState().hydrateFromWorkspaceState({ activePanel: 'projects' })
      expect(useUIStore.getState().activePanel).toBe('files')
    })

    it('隐藏快照不覆盖当前入口指定的右侧布局', () => {
      useUIStore.getState().hydrateFromWorkspaceState({
        agentPanelMode: 'hidden',
        agentPanelVisible: false,
        agentPanelLastVisibleMode: 'right',
        agentPanelModeSource: 'user',
      })

      useUIStore.getState().toggleAgentPanel('right')

      expect(useUIStore.getState().agentPanelMode).toBe('right')
      expect(useUIStore.getState().agentPanelVisible).toBe(true)
    })

    it('从工作台快照恢复 Terminal Activity', () => {
      useUIStore.getState().hydrateFromWorkspaceState({ activePanel: 'terminal' })
      expect(useUIStore.getState().activePanel).toBe('terminal')
    })

    it('从工作台快照恢复生产 Activity', () => {
      useUIStore.getState().hydrateFromWorkspaceState({ activePanel: 'production' })
      expect(useUIStore.getState().activePanel).toBe('production')
    })

    it('分别恢复视频创作与旧硬件生产 Activity', () => {
      useUIStore.getState().hydrateFromWorkspaceState({ activePanel: 'video-creation' })
      expect(useUIStore.getState().activePanel).toBe('video-creation')

      useUIStore.getState().hydrateFromWorkspaceState({ activePanel: 'production' })
      expect(useUIStore.getState().activePanel).toBe('production')
    })
  })
})

it.each([
  ['affairs', 'workspace-home'],
  ['browser', 'browser'],
])('restores legacy panel %s as %s', (activePanel, expected) => {
  const layout = normalizeWorkspaceLayout({
    activePanel,
    pinnedTools: ['browser'],
    openPagesExpanded: false,
  })
  expect(layout.activePanel).toBe(expected)
  expect(layout).not.toHaveProperty('pinnedTools')
  expect(layout).not.toHaveProperty('openPagesExpanded')
})

describe('promotion layout migration', () => {
  it.each([
    ['assets', 'promotion-assets'],
    ['topics', 'promotion-topics'],
    ['drafts', 'promotion-writing'],
    ['publish', 'promotion-publish'],
    [undefined, 'promotion-assets'],
    ['constructor', 'promotion-assets'],
  ])('normalizes stage %s once and ignores old pins', (promotionStage, expected) => {
    const raw = {
      activePanel: 'promotion',
      promotionStage,
      capabilities: {
        legacy: true,
        visible: ['promotion', 'article-publishing', 'promotion-writing', 'future'],
        hidden: ['promotion', 'article-publishing'],
        order: ['promotion', 'future'],
      },
    }
    const layout = normalizeWorkspaceLayout(raw, 'project')
    expect(layout.activePanel).toBe(expected)
    expect(layout).not.toHaveProperty('promotionStage')
    expect(layout.capabilities).toEqual({
      legacy: true,
      visible: ['promotion-writing', 'future'],
      hidden: [],
      order: ['future'],
    })
    expect(normalizeWorkspaceLayout(layout, 'project')).toEqual(layout)
    for (const scope of ['company', 'other'] as const) {
      expect(normalizeWorkspaceLayout(raw, scope).activePanel).toBe('workspace-home')
      expect(normalizeWorkspaceLayout(layout, scope).activePanel).toBe('workspace-home')
    }
  })
  it.each(['project', 'company', 'other'] as const)(
    'restores the historical publishing panel in %s',
    (scope) => {
      const result = normalizeWorkspaceLayout({ activePanel: 'article-publishing' }, scope)
      expect(result.activePanel).toBe(scope === 'project' ? 'promotion-publish' : 'files')
      expect(normalizeWorkspaceLayout(result, scope)).toEqual(result)
    },
  )
})

it('round-trips a single atomic change across segments, layout resets and project switches', () => {
  const ui = useUIStore.getState()
  const keys = ['["a",null,"old"]', '["a",null,"new"]']
  const changed = vi.fn()
  const unsubscribe = useUIStore.subscribe(changed)
  ui.setIndependentSessions(keys, 25)
  ui.setIndependentSessions(keys, 25)
  unsubscribe()
  expect(changed).toHaveBeenCalledTimes(1)
  ui.resetAgentLayout()
  const saved = JSON.parse(JSON.stringify(normalizeWorkspaceLayout(useUIStore.getState())))
  expect(saved.independentSessions).toEqual({ [keys[0]]: 25, [keys[1]]: 25 })
  for (const independentSessions of [
    undefined,
    [],
    null,
    { bad: 1, '[invalid': 3, '[]': 4, '[null,null,0]': 5, [keys[0]]: -1, [keys[1]]: '25' },
  ]) {
    ui.hydrateFromWorkspaceState({ independentSessions })
    expect(useUIStore.getState().independentSessions).toEqual({})
  }
  ui.hydrateFromWorkspaceState(saved)
  expect(useUIStore.getState().independentSessions).toEqual(saved.independentSessions)
  ui.setIndependentSessions(keys, null)
  expect(useUIStore.getState().independentSessions).toEqual({})
})

it('retains the changed hierarchy on save failure and retries the latest layout', async () => {
  const setSection = vi
    .fn()
    .mockRejectedValueOnce(new Error('disk'))
    .mockResolvedValue({ ok: true })
  vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
  try {
    const key = '["a",null,"task"]'
    useUIStore.getState().setIndependentSessions([key], 42)
    await vi.waitFor(() =>
      expect(useToastStore.getState().message).toBe('会话层级未保存，当前窗口仍保留'),
    )
    expect(useToastStore.getState().action?.label).toBe('重试')
    useToastStore.getState().action!.run()
    await vi.waitFor(() => expect(setSection).toHaveBeenCalledTimes(2))
    expect(setSection.mock.calls[1][2].independentSessions).toEqual({ [key]: 42 })
  } finally {
    useToastStore.getState().dismiss()
    vi.unstubAllGlobals()
  }
})
