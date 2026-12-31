import { useDashboardPage } from './features/company-workspace/DashboardPage'
import { closeFrontendLanding, projectAppTab } from './features/personal-app/hosting-navigation'
import { frontendTab } from './features/hosting/frontend-tab'
import { useHostingAgent } from './features/hosting/hosting-agent'
import { isWorkspaceStateRestoring } from './utils/workspace-state'
import { promotionPanel, promotionPage, panelForStage } from './features/promotion/promotion-stages'
import { useCapabilityWorkspace } from './features/custom-capability/custom-capability-store'
import { CapabilityAgentHeader } from './features/custom-capability/CapabilityAgentHeader'
import { CapabilityDialog } from './features/custom-capability/CapabilityMain'
import { useWorkspaceMemory } from './features/workspace-open/use-workspace-memory'
import { ProjectSessionsDock } from './features/agent-conversations/project-sessions-dock'
import {
  revealAgentChatAndFocus,
  revealChatLayout,
  runNewConversationCommand,
} from './features/agent-conversations/project-conversations'
import { useStore } from 'zustand'
import { Activity, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { workspaceRefKey, sameWorkspaceIdentity } from '../../shared/workspace-ref'
import { useCommandStore, useFsStore, useTabStore, useUIStore, useWorkspaceStore } from './stores'
import { useThemeStore } from './stores/theme-store'
import { openWorkspaceSettings } from './features/workspace-open/WorkspaceSettingsForm'
import {
  ProductSidebar,
  ProductHeader,
  useProductSession,
} from './features/app-development/product-workspace'
import { currentSidebarPanel, isProjectNavPanel } from './stores/ui-store'
import { ActivityBar, useDiarySidebarLayout } from './components/activity-bar/ActivityBar'
import { Sidebar } from './components/sidebar/Sidebar'
import { PublishingHistoryProvider } from './features/article-publishing/publishing-history'
import { useProjectNavigationScope } from './features/workspace-open/use-project-navigation-scope'
import { Workbench } from './components/workbench/Workbench'
import { SpaceAgentPanel, useSpacePanel } from './features/personal-app/SpaceAgentPanel'
import { AgentWorkspace } from './components/agent-panel/agent-workspace'
import { StatusBar } from './components/status-bar/StatusBar'
import { ResizeHandle, type PanelResizeEnd } from './components/common/ResizeHandle'
import {
  IconBookmark,
  IconClose,
  IconConversation,
  IconList,
  IconPlus,
  IconSettings,
  IconStudioSettings,
  IconPanelLeft,
  IconPanelLeftBack,
} from './components/common/Icons'
import { ErrorBoundary } from './components/common/ErrorBoundary'
import { PanelErrorFallback } from './components/common/ErrorFallback'
import { GlobalSearch, SearchEntry } from './features/global-search/GlobalSearch'
import { CommandPalette } from './components/command-palette/CommandPalette'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from './features/context-actions/context-menu-trigger'
import { ContextMenuHost } from './features/context-actions/ContextMenuHost'
import { useContextMenuStore } from './features/context-actions/context-menu-store'
import { useRegisterContextActions } from './features/context-actions/use-register-context-actions'
import { useConversationSelectionMenu } from './features/context-actions/use-conversation-selection-menu'
import { usePersonalizationStore } from './features/personalization/personalization-store'
import { WorkbenchBrand } from './features/personalization/WorkbenchBrand'
import LoadingScreen from './components/loading/LoadingScreen'
import { useAgentWorkContext } from './bootstrap/use-agent-work-context'
import { useAgentStreamEvents } from './bootstrap/use-agent-stream-events'
import { useAgentConversationRestore } from './bootstrap/use-agent-conversation-restore'
import { useRemoteConversationRestore } from './bootstrap/use-remote-conversation-restore'
import { useAppSession } from './bootstrap/use-app-session'
import { useShortcutRouter } from './features/shortcuts/use-shortcut-router'
import { ShortcutHelp } from './features/shortcuts/ShortcutHelp'
import { useMainProcessEvents } from './bootstrap/use-main-process-events'
import { useEditorAgentRequests } from './bootstrap/use-editor-agent-requests'
import { useRegisterCommands } from './bootstrap/use-register-commands'
import { useTerminalEvents } from './bootstrap/use-terminal-events'
import { useWorkspaceBootstrap } from './bootstrap/use-workspace-bootstrap'
import { useWorkspaceStateFlush } from './bootstrap/use-workspace-state-flush'
import { useBrowserEvents } from './components/workbench/use-browser-events'
import { useBrowserViewLifecycle } from './components/workbench/use-browser-view-lifecycle'
import { useBrowserOpenRequests } from './bootstrap/use-browser-open-requests'
import { useAgentWebResourceLaunchRequests } from './bootstrap/use-agent-web-resource-launch-requests'
import { useComponentSetupOnboarding } from './bootstrap/use-component-setup-onboarding'
import { CclinkAccountEntry } from './features/cclink-remote/CclinkAccountEntry'
import {
  PersonalMemoryPanel,
  usePersonalMemoryPendingBadge,
} from './features/personal-memory/PersonalMemoryPanel'
import { isFixedSpacePath } from '@shared/fixed-spaces'
import { VoiceBarHost } from './features/voice-bar/VoiceBarHost'
import { VoiceBarTopbarEntry } from './features/voice-bar/VoiceBarTopbarEntry'
import { ProjectBotTopbarEntry } from './features/bot-supervisor/ProjectBotTopbarEntry'
import { BotSupervisionTaskView } from './features/bot-supervisor/BotSupervisionTaskView'
import { BotContext, useBotSupervisor } from './features/bot-supervisor/use-bot-supervisor'
import { useOtherConversationsWaiting } from './features/agent-conversations/local-session-sidebar'
import { HubAgent } from './features/project-hub/HubAgent'
import {
  PlanSidebarProvider,
  useHasPlanSidebar,
  usePlanSidebarTarget,
} from './features/space-host/plan-sidebar'
import { HostsRuntime, useInHosts } from './features/hosts/HostsRuntime'
import { HostsSidebar } from './features/hosts/HostsSidebar'
import { HostAgentBanner } from './features/hosts/HostAgentBanner'
import { HubProvider, useHub } from './features/project-hub/hub-context'
import { HubTools, HubSidebarContent } from './features/project-hub/ProjectHub'
import {
  useWechatConnection,
  WechatConnectionContext,
} from './features/wechat-inbox/wechat-connection'
import { WechatInbox, WechatEntry } from './features/wechat-inbox/WechatInbox'
import { StudioSettingsPanel } from './components/settings/StudioSettingsPanel'
import { SettingsAgentBanner } from './components/settings/SettingsAgentBanner'
import './components/settings/settings-workspace-navigation'
import {
  leaveBlocked,
  reconcileFixedWorkspacePage,
  revealSettingsAgent,
  SETTINGS_CENTER_WIDTH,
  settingsAgentYields,
  useAppPageStore,
} from './stores/app-page-store'
import { CompanySpaceDialog } from './features/workspace-open/CompanySpaceDialog'
import { PersonalFirstUseOverlay } from './features/workspace-open/PersonalFirstUseOverlay'
import {
  workspacePage,
  isMemoryWorkspace,
  useFixedSpacesStore,
} from './features/workspace-open/fixed-spaces-store'
import { isStandardProject, workspaceSettingsTitle } from './stores/workspace-store'
import { ProjectStrip } from './components/project-strip/ProjectStrip'
import { useAnyFloatingSurfaceOpen } from './components/common/floating-surface-registry'
import { clampPanelWidth } from './utils/panel-layout'
import { usePanelLayout } from './utils/use-panel-layout'
import { cancelActivePanelResize } from './utils/panel-layout-drag-lifecycle'
import { useBrowserFindBridge } from './features/browser/use-browser-find-bridge'
import { WorkspaceOpenSurface } from './features/workspace-open/WorkspaceOpenSurface'
import { useWorkspaceOpenStore } from './features/workspace-open/workspace-open-store'
import { useWorkbenchWindowEvents } from './bootstrap/use-workbench-window-events'
import { AuxiliaryBrowserLayout } from './components/workbench/AuxiliaryBrowserLayout'
import { startMarkdownAutosave } from './features/markdown/markdown-autosave'
import './features/workspace-open/diary-files.css'
import { EditorDraftFailureBanner } from './features/markdown/EditorPersistenceStatus'
import { useReminderNavigation } from './features/reminders/reminder-navigation'

function WorkspaceSidebar({
  inHub,
  inHosts,
  projectSettingsActive,
  settingsDisabled,
}: {
  inHub: boolean
  inHosts: boolean
  projectSettingsActive: boolean
  settingsDisabled: boolean
}) {
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const diary = useWorkspaceStore((s) => s.settingsSnapshot?.settings.type === 'diary')
  const visible = useUIStore((s) => s.sidebarVisible)
  const panel = useUIStore((s) => currentSidebarPanel(s, inHub))
  const promotionWorkspace = useProjectNavigationScope().projectRef
  const { source, sourcesPath, path } = useHub()
  const hubSource = inHub ? source : undefined
  const subPanel = !isProjectNavPanel(panel)
  const productTab = useTabStore((s) =>
    s.tabs.find((t) => t.id === s.activeTabId && t.type === 'app-development'),
  )
  const productTree =
    !inHub &&
    panel === 'workspace-home' &&
    workspace.kind === 'local' &&
    productTab?.workspaceRef?.kind === 'local' &&
    productTab.workspaceRef.path === workspace.path
  const hasPanel = inHub || subPanel || productTree
  // Plan navigation shares the sidebar height from inside the activity bar.
  const hasPlanSidebar = useHasPlanSidebar(workspace.kind === 'local' ? workspace.path : undefined)
  const { showCalendar } = useDiarySidebarLayout()
  const hasDiaryContent = showCalendar || hasPlanSidebar
  const settingsActive = inHub ? sourcesPath === path : projectSettingsActive
  // A tool panel opened by a command still replaces the host list until it is closed.
  if (inHosts && !subPanel)
    return (
      <>
        {visible && <HostsSidebar />}
        <ProjectSessionsDock
          key={workspaceRefKey(workspace)}
          workspace={workspace}
          hasPanel
          autoCollapse
          defaultExpanded={false}
          revealChatLayout={revealChatLayout}
        />
      </>
    )
  return (
    <PublishingHistoryProvider workspaceRef={inHub ? null : promotionWorkspace}>
      {visible && (
        <ActivityBar
          id="workspace-shortcuts"
          className={inHub ? 'hub-tools' : undefined}
          role={inHub ? 'navigation' : undefined}
          aria-label={inHub ? '项目管理工具' : undefined}
        >
          {inHub ? <HubTools /> : null}
        </ActivityBar>
      )}
      {hasPanel && (
        <section
          className={inHub ? 'activity-panel hub-sidebar-content' : 'activity-panel'}
          data-panel={panel}
          aria-label={inHub ? '研发导览' : '当前子面板'}
        >
          {subPanel && (
            <button
              type="button"
              className="activity-panel-close"
              aria-label="关闭面板"
              title="关闭面板"
              onClick={() => useUIStore.getState().showProjectNav(inHub)}
            >
              <IconClose size={14} />
            </button>
          )}
          {inHub ? <HubSidebarContent /> : productTree ? <ProductSidebar /> : <Sidebar />}
        </section>
      )}
      {panel !== 'project-bot' && (
        <ProjectSessionsDock
          key={JSON.stringify([workspaceRefKey(workspace), hubSource])}
          workspace={workspace}
          hubSource={hubSource}
          hasPanel={hasPanel || hasDiaryContent}
          // The calendar home is resizable but keeps the persisted open state in short windows.
          autoCollapse={hasPanel || hasPlanSidebar}
          defaultExpanded={!promotionPanel(panel) && (!diary || hasPanel)}
          revealChatLayout={revealChatLayout}
        />
      )}
      {!inHosts && (inHub || workspace.kind !== 'global') && (
        <footer className="project-sidebar-footer">
          <button
            type="button"
            className={`activity-bar-icon ${settingsActive ? 'active' : ''}`}
            aria-current={settingsActive ? 'page' : undefined}
            disabled={!inHub && settingsDisabled}
            title={hubSource}
            onClick={openWorkspaceSettings}
          >
            <IconSettings size={18} />
            {workspaceSettingsTitle(workspace)}
            {hubSource && <small className="hub-nav-count">{hubSource.split('/').at(-1)}</small>}
          </button>
        </footer>
      )}
    </PublishingHistoryProvider>
  )
}

/** 主布局。 */
function MainLayout(): React.ReactElement {
  const planTarget = usePlanSidebarTarget()
  const standardProject = useWorkspaceStore(isStandardProject)
  useReminderNavigation()
  const appPage = useAppPageStore((s) => s.page)
  const settingsIntent = useAppPageStore((s) => s.settingsIntent)
  const activeWorkspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const fixedPage = useFixedSpacesStore((s) => workspacePage(activeWorkspaceRef, s.spaces))
  const hubWorkspace = fixedPage === 'project-hub'
  const inHub = hubWorkspace && appPage === 'project-hub'
  const inHosts = useInHosts()
  const inSettings = fixedPage === 'settings' && appPage === 'settings'
  const inMemory = fixedPage === 'memory' && appPage === 'memory'
  const settingsButtonActive = settingsIntent === 'settings'
  const settingsReturnTarget = useAppPageStore((s) => s.settingsReturnTarget)
  const preserveMemory = useFixedSpacesStore(
    (s) => !!settingsReturnTarget && isMemoryWorkspace(settingsReturnTarget, s.spaces),
  )
  // These pages show their own center view, so the chat stays on the right.
  const ownCenter = inHub || inHosts || inSettings || inMemory
  const activeWorkspaceKey = workspaceRefKey(activeWorkspaceRef)
  const previousPage = useRef<typeof fixedPage>('workbench')
  useLayoutEffect(() => {
    reconcileFixedWorkspacePage(fixedPage, previousPage.current)
    previousPage.current = fixedPage
  }, [fixedPage])
  const wechatEntry = useRef<HTMLButtonElement>(null)
  const workspaceReady = useWorkspaceBootstrap()
  const memoryPendingCount = usePersonalMemoryPendingBadge(workspaceReady && !inMemory)
  const memoryPendingLabel = memoryPendingCount
    ? `${memoryPendingCount} 项待同步、撤回或清理原仓分支`
    : undefined
  useComponentSetupOnboarding(workspaceReady)
  useWorkspaceStateFlush()
  const activePanel = useUIStore((s) => currentSidebarPanel(s, inHub))
  const sidebarVisible = useUIStore((s) => s.sidebarVisible)
  const agentPanelMode = useUIStore((s) => s.agentPanelMode)
  const sidebarWidth = useUIStore((s) => s.sidebarWidth)
  const agentPanelWidth = useUIStore((s) => s.agentPanelWidth)
  const agentContentMode = useUIStore((s) => s.agentContentMode)
  const agentListWidth = useUIStore((s) => s.agentListWidth)
  const setSidebarWidth = useUIStore((s) => s.setSidebarWidth)
  const setAgentPanelWidth = useUIStore((s) => s.setAgentPanelWidth)
  const workspaceLoading = useFsStore((s) => s.loading)
  const workspacePicking = useFsStore((s) => s.picking)
  const workspaceSwitching = useFsStore((s) => s.switchingPath !== null)
  const workspaceError = useFsStore((s) => s.error)
  // The relocation dialog explains a moved personal folder; skip the raw path error behind it.
  const executeCommand = useCommandStore((s) => s.executeCommand)
  const workspaceOpen = useWorkspaceOpenStore((s) => s.open)
  const closeWorkspaceOpen = useWorkspaceOpenStore((s) => s.close)
  const wechat = useWechatConnection()
  const wechatStatus = useStore(wechat, (s) => s.status)
  const inWechat = appPage === 'wechat'
  const sidebarContentVisible = sidebarVisible
  const diaryWorkspaceType = useWorkspaceStore((s) => s.settingsSnapshot?.settings.type)
  const showNavigation = isProjectNavPanel(activePanel)
  // 顶栏「项目导览」三态：设置/记忆页内收起/展开导航；工作台与项目管理按导览/子面板切换。
  const projectNavLabel = inSettings
    ? sidebarVisible
      ? '收起设置导航'
      : '展开设置导航'
    : inMemory
      ? sidebarVisible
        ? '收起记忆导航'
        : '展开记忆导航'
      : sidebarVisible && (inHub || appPage === 'workbench') && showNavigation
        ? '收起项目导览'
        : (inHub || appPage === 'workbench') && sidebarVisible
          ? '返回项目导览'
          : '展开项目导览'
  useEffect(() => {
    if (workspaceReady) return startMarkdownAutosave()
  }, [workspaceReady, activeWorkspaceRef])
  const contextMenuOpen = useContextMenuStore((s) => s.open)
  const [panelResizing, setPanelResizing] = useState(false)
  const [resizePreview, setResizePreview] = useState<{
    area: 'sidebar' | 'agent'
    target: number
    effectiveWidth: number
  } | null>(null)
  const resizeStartRef = useRef<{
    area: 'sidebar' | 'agent'
    effective: number
    saved: number
    bounds: { min: number; max: number }
    viewport: { width: number; height: number; dpr: number }
    budget: Pick<
      ReturnType<typeof useUIStore.getState>,
      | 'sidebarVisible'
      | 'agentPanelMode'
      | 'sidebarWidth'
      | 'agentPanelWidth'
      | 'agentContentMode'
      | 'agentListWidth'
    >
  } | null>(null)
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const floatingSurfaceOpen = useAnyFloatingSurfaceOpen()
  const workspaceOpenButtonRef = useRef<HTMLButtonElement>(null)
  const tabs = useTabStore((s) => s.tabs)
  const activeTabId = useTabStore((s) => s.activeTabId)
  const searchAgentOpen = useAppPageStore((s) => s.page === 'settings' && s.searchAgentOpen)
  const agentInCenter = !ownCenter && agentPanelMode === 'center'
  // 设置与记忆页把中间的 Agent 移到右栏时，隐藏的工作台保持空着，不额外挂载 Tab 内容。
  const centerAgentAside =
    (inSettings || inMemory) && agentPanelMode === 'center' && !hubWorkspace && !inHosts
  const agentYields = useAppPageStore((s) => settingsAgentYields(s, viewportWidth))
  const fixedBotSpace = useFixedSpacesStore(
    (s) =>
      activeWorkspaceRef.kind === 'local' && isFixedSpacePath(s.spaces, activeWorkspaceRef.path),
  )
  const botWorkspace = !fixedBotSpace && standardProject ? activeWorkspaceRef : null
  // Older layouts can restore the supervisor in an unsupported workspace.
  useLayoutEffect(() => {
    if (
      workspaceReady &&
      !workspaceSwitching &&
      !workspaceLoading &&
      activePanel === 'project-bot' &&
      !botWorkspace
    )
      useUIStore.getState().showProjectNav()
  }, [workspaceReady, workspaceSwitching, workspaceLoading, activePanel, botWorkspace])
  const supervising =
    !!botWorkspace &&
    activePanel === 'project-bot' &&
    sidebarVisible &&
    appPage === 'workbench' &&
    !ownCenter
  const supervisor = useBotSupervisor('project', botWorkspace)
  const agentCovered = supervising || searchAgentOpen || agentYields
  const agentInRight =
    !agentCovered && (agentPanelMode === 'right' || (ownCenter && agentPanelMode === 'center'))
  // Unbound spaces cover the whole project until their normal workspace transition commits.
  const fixedSetup = useFixedSpacesStore((s) => {
    if (inWechat) return
    if (s.setup) return 'company'
    if (s.firstUse && !inSettings && !inMemory) return 'personal'
  })
  const firstUseBusy = useFixedSpacesStore((s) => s.firstUseBusy)
  const workbenchCovered = inWechat || !!fixedSetup
  const agentPanelVisible = !workbenchCovered && !agentCovered && agentPanelMode !== 'hidden'
  const listVisible = agentPanelVisible && agentContentMode === 'list'
  const chatVisible = agentPanelVisible && agentContentMode === 'chat'
  // 中间入口背后有打开的 Tab（如「专注 Agent 对话」）时，开关键照样能收起、回到工作台。
  const agentCollapsible = !agentInCenter || tabs.some((tab) => tab.tabScope === undefined)
  const otherConversationsWaiting = useOtherConversationsWaiting()
  /** 顶栏开关键收起右栏后，当前 Tab 记为专注布局，切回该 Tab 时不被 TabBar 重新展开。 */
  function syncCollapsedTabLayout(): void {
    const { activeTabId, setTabLayout } = useTabStore.getState()
    if (activeTabId && useUIStore.getState().agentPanelMode === 'hidden')
      setTabLayout(activeTabId, 'focus')
  }
  function collapseChatPanel(): void {
    useUIStore.getState().toggleAgentChat(agentCollapsible)
    syncCollapsedTabLayout()
  }
  const activeTab = tabs.find((tab) => tab.id === activeTabId)
  useCapabilityWorkspace(activeTab, tabs)
  const productActive =
    !inHub &&
    !inSettings &&
    !inMemory &&
    !workbenchCovered &&
    activeTab?.type === 'app-development' &&
    activeWorkspaceRef.kind === 'local' &&
    activeTab.workspaceRef?.kind === 'local' &&
    activeTab.workspaceRef.path === activeWorkspaceRef.path
  useProductSession(productActive ? activeTab.id : null)
  useHostingAgent(activeTab, activePanel, !fixedBotSpace && !inHub && !inSettings && !inMemory)
  const promotionProject = useProjectNavigationScope().projectRef
  const committingWorkspace = useWorkspaceStore((s) => s.committing)
  // A restored legacy tab may already be active before subscriptions are installed.
  // Only explicit hosting tabs select a panel. HTML opened from Files stays in Files.
  const hostingPanel =
    activeTab?.type === 'backend-hosting'
      ? 'backend-hosting'
      : activeTab?.type === 'frontend-hosting'
        ? 'frontend-hosting'
        : undefined
  useLayoutEffect(() => {
    if (
      committingWorkspace ||
      promotionProject?.kind !== 'local' ||
      !activeTab?.workspaceRef ||
      !sameWorkspaceIdentity(activeTab.workspaceRef, promotionProject)
    )
      return
    const ui = useUIStore.getState()
    if (hostingPanel && ui.activePanel !== hostingPanel) ui.showPanel(hostingPanel)
    else if (projectAppTab(activeTab) && ui.activePanel === 'frontend-hosting')
      ui.showPanel('workspace-home')
    // Files and conversation links can open a page while the sidebar is unmounted.
    if (!hostingPanel && frontendTab(activeTab, promotionProject.path))
      closeFrontendLanding(promotionProject.path)
  }, [activeTabId, activeWorkspaceKey, committingWorkspace, promotionProject, hostingPanel])
  useLayoutEffect(
    () =>
      useTabStore.subscribe((state, previous) => {
        if (
          !promotionProject ||
          state.activeTabId === previous.activeTabId ||
          isWorkspaceStateRestoring() ||
          useWorkspaceStore.getState().committing
        )
          return
        const tab = state.tabs.find((t) => t.id === state.activeTabId)
        if (!tab?.workspaceRef || !sameWorkspaceIdentity(tab.workspaceRef, promotionProject)) return
        const panel =
          tab.type === 'promotion'
            ? promotionPage(tab.promotionStage)?.panelId
            : tab?.type === 'article-publishing' &&
                (tab.articlePublishing?.submission || tab.articlePublishing?.fromPromotion)
              ? panelForStage('publish')
              : undefined
        if (panel) useUIStore.getState().showPanel(panel)
      }),
    [promotionProject],
  )
  const spacePanel = useSpacePanel((s) => s.panel)
  const projectSettingsActive =
    !agentInCenter &&
    activeTab?.type === 'settings' &&
    activeTab.settingsSection === 'workspace' &&
    (!activeTab.workspaceRef || workspaceRefKey(activeTab.workspaceRef) === activeWorkspaceKey)
  const panelLayout = usePanelLayout(
    workspaceRefKey(activeWorkspaceRef),
    {
      viewportWidth,
      sidebarVisible,
      sidebarContentVisible,
      sidebarWidth,
      agentPanelWidth,
      agentInRight,
      minCenterWidth: inSettings ? SETTINGS_CENTER_WIDTH : undefined,
    },
    resizePreview,
  )

  // 订阅主题变化，触发 theme-store 初始化并应用 data-theme。
  useThemeStore((s) => s.resolvedTheme)

  useEffect(() => {
    const handleResize = (): void => {
      cancelActivePanelResize()
      setViewportWidth(window.innerWidth)
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  useEffect(
    () =>
      useUIStore.subscribe((state, previous) => {
        // 同步取消，避免 React 重绘前或预算切回原值后继续提交旧手势。
        if (
          resizeStartRef.current &&
          (state.sidebarVisible !== previous.sidebarVisible ||
            state.activePanel !== previous.activePanel ||
            state.hubPanel !== previous.hubPanel ||
            state.agentPanelMode !== previous.agentPanelMode ||
            state.sidebarWidth !== previous.sidebarWidth ||
            state.agentPanelWidth !== previous.agentPanelWidth ||
            state.agentContentMode !== previous.agentContentMode ||
            state.agentListWidth !== previous.agentListWidth)
        ) {
          cancelActivePanelResize()
        }
      }),
    [],
  )

  useRegisterCommands()
  const workbenchWindowReady = useWorkbenchWindowEvents()
  useRegisterContextActions()
  useConversationSelectionMenu()
  const shortcutHelp = useShortcutRouter()
  const inlineShortcutHelp = activeTab?.type === 'browser' && !agentInCenter
  useBrowserFindBridge()
  useMainProcessEvents()
  useEditorAgentRequests()
  useAgentStreamEvents()
  useWorkspaceMemory(
    workspaceReady &&
      fixedPage !== 'memory' &&
      activeWorkspaceRef.kind === 'local' &&
      diaryWorkspaceType !== 'diary' &&
      diaryWorkspaceType !== 'company'
      ? activeWorkspaceRef.path
      : '',
  )
  useAgentConversationRestore(workspaceReady)
  useRemoteConversationRestore(workspaceReady)
  useTerminalEvents()
  useAgentWorkContext(workspaceReady)
  useBrowserOpenRequests(workspaceReady)
  useAgentWebResourceLaunchRequests(workspaceReady)
  useBrowserEvents()
  const dashboardPage = useDashboardPage(activeTab)
  useBrowserViewLifecycle(
    dashboardPage?.blocked ||
      workbenchCovered ||
      inSettings ||
      inMemory ||
      ownCenter !== (activeTab?.tabScope !== undefined) ||
      agentInCenter ||
      floatingSurfaceOpen ||
      panelResizing ||
      contextMenuOpen
      ? undefined
      : activeTab,
    tabs,
    activeWorkspaceRef,
    workspaceReady && workbenchWindowReady,
  )

  const beginPanelResize = (area: 'sidebar' | 'agent'): void => {
    resizeStartRef.current = {
      area,
      effective: area === 'sidebar' ? panelLayout.sidebarWidth : panelLayout.agentPanelWidth,
      saved: area === 'sidebar' ? sidebarWidth : agentPanelWidth,
      bounds: area === 'sidebar' ? panelLayout.sidebarBounds : panelLayout.agentBounds,
      viewport: { width: viewportWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
      budget: {
        sidebarVisible,
        agentPanelMode,
        sidebarWidth,
        agentPanelWidth,
        agentContentMode,
        agentListWidth,
      },
    }
    setPanelResizing(true)
  }
  const previewPanelResize = useCallback((delta: number): void => {
    const start = resizeStartRef.current
    if (!start) return
    const candidate = clampPanelWidth(start.effective + delta, start.bounds)
    setResizePreview({
      area: start.area,
      target: candidate === start.effective ? start.saved : candidate,
      effectiveWidth: candidate,
    })
  }, [])
  const finishPanelResize = useCallback(
    ({ reason, delta }: PanelResizeEnd): void => {
      const start = resizeStartRef.current
      resizeStartRef.current = null
      setResizePreview(null)
      setPanelResizing(false)
      const current = useUIStore.getState()
      if (
        !start ||
        reason !== 'commit' ||
        start.viewport.width !== window.innerWidth ||
        start.viewport.height !== window.innerHeight ||
        start.viewport.dpr !== window.devicePixelRatio ||
        start.budget.sidebarVisible !== current.sidebarVisible ||
        start.budget.agentPanelMode !== current.agentPanelMode ||
        start.budget.sidebarWidth !== current.sidebarWidth ||
        start.budget.agentPanelWidth !== current.agentPanelWidth ||
        start.budget.agentContentMode !== current.agentContentMode ||
        start.budget.agentListWidth !== current.agentListWidth
      )
        return
      const candidate = clampPanelWidth(start.effective + delta, start.bounds)
      if (candidate === start.effective) return
      if (start.area === 'sidebar') setSidebarWidth(candidate)
      else setAgentPanelWidth(candidate)
    },
    [setSidebarWidth, setAgentPanelWidth],
  )

  if (!workspaceReady || !workbenchWindowReady) {
    return <LoadingScreen />
  }

  return (
    <div className="main-window" data-fixed-setup={fixedSetup} inert={fixedSetup === 'company'}>
      <div
        className="app-topbar"
        inert={fixedSetup === 'personal' && firstUseBusy}
        onClickCapture={(e) => {
          const leavingSettings = inSettings || settingsIntent === 'settings'
          if (
            (appPage === 'workbench' && settingsIntent === 'workbench') ||
            !(e.target instanceof Element)
          )
            return
          const button = e.target.closest('button')
          if (
            inHub &&
            button?.closest('.app-topbar-agent-actions,[data-project-nav-button],.project-strip')
          )
            return
          if (
            (leavingSettings || inMemory) &&
            button?.closest(
              '.app-topbar-agent-actions,[data-project-nav-button],.project-strip-add,.project-strip-history-button',
            )
          )
            return
          if (
            !button ||
            button.closest(
              '[aria-controls="studio-settings-page"], [aria-controls="studio-memory-page"], [aria-controls="studio-wechat-page"], .cclink-account-trigger, .cclink-account-dialog, .app-topbar-voice',
            )
          )
            return
          // 有草稿被拦下时终止原点击，确认后再对仍连接的按钮重放一次。
          if (leaveBlocked(() => button.isConnected && button.click())) {
            e.preventDefault()
            e.stopPropagation()
            return
          }
          // Project buttons own their transition. Reconcile only after it commits,
          // so a cancelled open keeps the current page and its return chain.
          if (
            (leavingSettings || inMemory || (inWechat && fixedPage !== 'workbench')) &&
            button.closest('.project-strip-item,.project-history-item')
          )
            return
          useAppPageStore.getState().showWorkbench()
          // 切回工作台时原面板已经恢复。只拦截同一入口，换面板仍交给按钮处理。
          if (
            workbenchCovered &&
            agentPanelMode !== 'hidden' &&
            button.matches(
              agentContentMode === 'list'
                ? '.app-topbar-conversation-list'
                : '.app-topbar-conversation-current',
            )
          ) {
            e.stopPropagation()
            return
          }
          // 从 Studio 设置回来时只显示对应的左栏视图，不收起（ADR 0042 §3）。必须在捕获阶段处理：
          // 冒泡阶段的 onClick 已经看到切回后的工作台，会把这次点击当成「收起」。
          if (button.closest('[data-project-nav-button]')) {
            e.stopPropagation()
            useUIStore.getState().showProjectNav()
          }
        }}
      >
        <div className="app-topbar-left">
          <button
            type="button"
            data-project-nav-button
            className={`app-topbar-icon ${(inSettings || inMemory ? sidebarVisible : projectNavLabel === '收起项目导览') ? 'active' : ''}`}
            onClick={() => {
              if (inSettings || inMemory) useUIStore.getState().toggleSidebar()
              else useUIStore.getState().toggleProjectNav(inHub)
            }}
            title={projectNavLabel}
            aria-label={projectNavLabel}
            aria-pressed={
              inSettings || inMemory ? sidebarVisible : projectNavLabel === '收起项目导览'
            }
            aria-controls="workspace-sidebar"
          >
            {!inSettings && !inMemory && projectNavLabel === '返回项目导览' ? (
              <IconPanelLeftBack size={15} />
            ) : (
              <IconPanelLeft size={15} />
            )}
          </button>
          <WorkbenchBrand />
        </div>
        <ProjectStrip
          fixedSetup={fixedSetup}
          openButton={
            <button
              ref={workspaceOpenButtonRef}
              className="app-topbar-open-project project-strip-add"
              type="button"
              onClick={() => {
                if (workspaceOpen) {
                  closeWorkspaceOpen()
                  return
                }
                void executeCommand('workspace.open', { source: 'toolbar' })
              }}
              disabled={workspaceLoading || workspacePicking}
              title="新建或打开项目"
              aria-label="新建或打开项目"
              aria-expanded={workspaceOpen}
            >
              <IconPlus size={15} />
            </button>
          }
        />
        <SearchEntry />
        <div className="app-topbar-right">
          <WechatEntry entryRef={wechatEntry} status={wechatStatus} />
          <div className="app-topbar-global-group" role="group" aria-label="记忆、设置与账号">
            <button
              type="button"
              className={`app-topbar-memory ${inMemory ? 'active' : ''}`}
              title={memoryPendingLabel ? '个人记忆 · ' + memoryPendingLabel : '个人记忆'}
              aria-label="个人记忆"
              aria-description={memoryPendingLabel}
              aria-expanded={inMemory}
              aria-controls="studio-memory-page"
              onClick={() => {
                if (settingsIntent === 'memory') useAppPageStore.getState().showWorkbench()
                else useAppPageStore.getState().openMemory()
              }}
            >
              <IconBookmark size={14} />
              <span className="app-topbar-memory-label">记忆</span>
              {memoryPendingCount > 0 && (
                <span className="app-topbar-memory-badge" aria-hidden="true">
                  {memoryPendingCount > 99 ? '99+' : memoryPendingCount}
                </span>
              )}
            </button>
            <span className="app-topbar-global-sep" aria-hidden="true" />
            <button
              type="button"
              className={`app-topbar-settings ${settingsButtonActive ? 'active' : ''}`}
              title="Studio 设置"
              aria-label="Studio 设置"
              aria-expanded={settingsButtonActive}
              aria-controls="studio-settings-page"
              onContextMenu={(event) => {
                event.preventDefault()
                useContextMenuStore.getState().show({
                  target: { kind: 'activity', activityId: 'settings' },
                  x: event.clientX,
                  y: event.clientY,
                  focusReturn: event.currentTarget,
                })
              }}
              onKeyDown={(event) => {
                if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
                event.preventDefault()
                useContextMenuStore
                  .getState()
                  .show(
                    buildKeyboardContextMenuInput(
                      { kind: 'activity', activityId: 'settings' },
                      event.currentTarget,
                    ),
                  )
              }}
              onClick={() => {
                if (settingsButtonActive) useAppPageStore.getState().showWorkbench()
                else void executeCommand('settings.open', { source: 'toolbar' })
              }}
            >
              <IconStudioSettings size={14} />
              <span className="app-topbar-settings-label">设置</span>
            </button>
            <span className="app-topbar-global-sep" aria-hidden="true" />
            <CclinkAccountEntry />
          </div>
          <ProjectBotTopbarEntry
            supervisor={supervisor}
            active={supervising}
            disabled={workspaceLoading || workspaceSwitching || workspacePicking || !!fixedSetup}
          />
          <VoiceBarTopbarEntry />
          <div
            onClickCapture={() => {
              if (supervising) useUIStore.getState().showProjectNav()
            }}
            className="app-topbar-agent-actions"
            role="group"
            aria-label="会话操作"
          >
            <button
              type="button"
              className="app-topbar-icon app-topbar-conversation-list"
              aria-pressed={listVisible}
              title={
                listVisible ? (agentCollapsible ? '收起项目会话列表' : '返回会话') : '项目会话列表'
              }
              onClick={() => {
                const covered = revealSettingsAgent()
                revealChatLayout()
                if (covered) useUIStore.getState().showAgentSessions()
                else useUIStore.getState().toggleAgentSessions(agentCollapsible)
                syncCollapsedTabLayout()
              }}
            >
              <IconList size={14} />
              {!agentPanelVisible && otherConversationsWaiting && (
                <span className="app-topbar-list-dot" aria-label="有会话在等确认或在运行" />
              )}
            </button>
            <button
              type="button"
              className="app-topbar-icon app-topbar-panel app-topbar-conversation-current"
              aria-pressed={chatVisible}
              title={chatVisible && agentCollapsible ? '收起对话面板' : '当前对话'}
              aria-label={chatVisible && agentCollapsible ? '收起对话面板' : '当前对话'}
              onClick={() => {
                if (chatVisible) return collapseChatPanel()
                revealSettingsAgent()
                revealAgentChatAndFocus()
              }}
            >
              <IconConversation size={14} />
              <span className="app-topbar-panel-label">对话</span>
            </button>
            <button
              type="button"
              className="app-topbar-icon app-topbar-new"
              title="新建项目会话"
              aria-label="新建项目会话"
              onClick={() => void runNewConversationCommand(activeWorkspaceRef)}
            >
              <IconPlus size={14} />
            </button>
          </div>
        </div>
      </div>

      <EditorDraftFailureBanner />
      {workspaceError && activeWorkspaceRef.kind === 'global' && (
        <div className="workspace-recovery-notice" role="alert">
          <span>{workspaceError}</span>
          <button
            type="button"
            onClick={() => void executeCommand('workspace.open', { source: 'toolbar' })}
          >
            定位或选择工作空间
          </button>
          <button type="button" onClick={() => useFsStore.setState({ error: null })}>
            关闭提示
          </button>
        </div>
      )}
      <VoiceBarHost />
      <HostsRuntime />
      <WechatConnectionContext.Provider value={wechat}>
        <WechatInbox visible={inWechat} entryRef={wechatEntry} connection={wechat} />
        <CompanySpaceDialog suspended={inWechat} />
        <CapabilityDialog />
        <PersonalFirstUseOverlay visible={fixedSetup === 'personal'} />
        <HubProvider active={hubWorkspace}>
          <div className="main-area" style={workbenchCovered ? { display: 'none' } : undefined}>
            {inSettings ? (
              <StudioSettingsPanel
                sidebarVisible={sidebarContentVisible}
                sidebarWidth={panelLayout.sidebarWidth}
                resizeHandle={
                  <ResizeHandle
                    area="sidebar"
                    onReset={() => void executeCommand('sidebar.resetWidth', { source: 'toolbar' })}
                    side="left"
                    onResize={previewPanelResize}
                    onResizeStart={() => beginPanelResize('sidebar')}
                    onResizeEnd={finishPanelResize}
                  />
                }
              />
            ) : null}
            {inMemory || preserveMemory ? (
              <Activity mode={inMemory ? 'visible' : 'hidden'}>
                <PersonalMemoryPanel
                  suspended={!inMemory}
                  sidebarVisible={sidebarContentVisible}
                  sidebarWidth={panelLayout.sidebarWidth}
                  resizeHandle={
                    <ResizeHandle
                      area="sidebar"
                      onReset={() =>
                        void executeCommand('sidebar.resetWidth', { source: 'toolbar' })
                      }
                      side="left"
                      onResize={previewPanelResize}
                      onResizeStart={() => beginPanelResize('sidebar')}
                      onResizeEnd={finishPanelResize}
                    />
                  }
                />
              </Activity>
            ) : null}
            {/* 设置与记忆页只隐藏工作台，不能卸载：编辑、终端和未保存的表单要在返回后原样保留。 */}
            <BotContext.Provider value={supervisor}>
              <div style={{ display: inSettings || inMemory ? 'none' : 'contents' }}>
                <div
                  id={inSettings || inMemory ? undefined : 'workspace-sidebar'}
                  className={`workspace-sidebar-shell ${inHub ? 'hub-sidebar' : ''} ${sidebarContentVisible ? '' : 'collapsed'}`}
                  inert={!sidebarContentVisible}
                  style={{
                    display: 'flex',
                    overflow: 'hidden',
                    transition: 'width 200ms ease-out, opacity 200ms ease-out',
                    width: panelLayout.sidebarWidth,
                    minWidth: panelLayout.sidebarWidth,
                    opacity: sidebarContentVisible ? 1 : 0,
                  }}
                >
                  <ErrorBoundary
                    fallback={(e, retry) => (
                      <PanelErrorFallback error={e} retry={retry} title="侧栏" />
                    )}
                  >
                    <WorkspaceSidebar
                      inHub={inHub}
                      inHosts={inHosts}
                      projectSettingsActive={projectSettingsActive}
                      settingsDisabled={workspaceLoading || workspacePicking || workspaceSwitching}
                    />
                  </ErrorBoundary>
                </div>

                {sidebarContentVisible && (
                  <ResizeHandle
                    area="sidebar"
                    onReset={() => {
                      if ((!inHub && standardProject) || planTarget?.node.childElementCount)
                        void executeCommand('sidebar.resetWidth', { source: 'toolbar' })
                    }}
                    side="left"
                    onResize={previewPanelResize}
                    onResizeStart={() => beginPanelResize('sidebar')}
                    onResizeEnd={finishPanelResize}
                  />
                )}

                {supervising ? (
                  <BotSupervisionTaskView key={activeWorkspaceKey} />
                ) : agentInCenter ? (
                  searchAgentOpen ? null : (
                    <div className="agent-panel-center-shell">
                      <ErrorBoundary
                        fallback={(e, retry) => (
                          <PanelErrorFallback error={e} retry={retry} title="Agent 面板" />
                        )}
                      >
                        <AgentWorkspace variant="center" />
                      </ErrorBoundary>
                    </div>
                  )
                ) : centerAgentAside ? null : (
                  <ErrorBoundary
                    fallback={(e, retry) => (
                      <PanelErrorFallback error={e} retry={retry} title="主区域" />
                    )}
                  >
                    <Workbench
                      dashboardPage={dashboardPage}
                      shortcutHelp={inlineShortcutHelp ? shortcutHelp : null}
                    />
                  </ErrorBoundary>
                )}
              </div>
            </BotContext.Provider>

            {agentInRight && (
              <ResizeHandle
                area="agent"
                side="right"
                onResize={previewPanelResize}
                onResizeStart={() => beginPanelResize('agent')}
                onResizeEnd={finishPanelResize}
              />
            )}

            <div
              className={`agent-side-shell ${agentInRight ? '' : 'collapsed'}`}
              inert={!agentInRight}
              style={{
                display: 'flex',
                overflow: 'hidden',
                transition: 'opacity 200ms ease-out',
                width: panelLayout.agentPanelWidth,
                minWidth: panelLayout.agentPanelWidth,
                opacity: agentInRight ? 1 : 0,
              }}
            >
              {agentInRight && (
                <ErrorBoundary
                  fallback={(e, retry) => (
                    <PanelErrorFallback error={e} retry={retry} title="Agent 面板" />
                  )}
                >
                  {!inSettings &&
                  !inMemory &&
                  !inHub &&
                  spacePanel &&
                  (spacePanel.custom || activeTab?.settingsSection === 'personalization') &&
                  activeWorkspaceRef.kind === 'local' &&
                  activeWorkspaceRef.path === spacePanel.workspacePath ? (
                    <SpaceAgentPanel panel={spacePanel} />
                  ) : (
                    <HubAgent active={inHub}>
                      {(header) => (
                        <AgentWorkspace
                          chatHeader={
                            activeTab?.type === 'custom-capability' &&
                            activeTab.capabilityId &&
                            activeWorkspaceRef.kind !== 'global' ? (
                              <CapabilityAgentHeader id={activeTab.capabilityId} />
                            ) : inSettings ? (
                              <SettingsAgentBanner />
                            ) : inMemory ? (
                              <div className="settings-agent-banner" role="note">
                                <strong>调整记忆</strong>
                                <span>可管理私人和停用条目，查阅的内容会发送给当前模型。</span>
                              </div>
                            ) : inHosts ? (
                              <HostAgentBanner />
                            ) : productActive ? (
                              <ProductHeader />
                            ) : (
                              header
                            )
                          }
                        />
                      )}
                    </HubAgent>
                  )}
                </ErrorBoundary>
              )}
            </div>
          </div>
        </HubProvider>
      </WechatConnectionContext.Provider>
      <StatusBar />
      <CommandPalette />
      <GlobalSearch />
      <ShortcutHelp context={inlineShortcutHelp ? null : shortcutHelp} />
      <ContextMenuHost />
      <WorkspaceOpenSurface anchorRef={workspaceOpenButtonRef} />
    </div>
  )
}

/** 根组件：开源壳只要求桌面 preload 可用，不要求 CCLink 登录态。 */
import { useBackendNotices } from './features/local-backends/local-backend-store'
function MainApp(): React.ReactElement {
  useBackendNotices()
  const cclinkStudioApiAvailable =
    typeof window !== 'undefined' &&
    Boolean(window.cclinkStudio?.identity && window.cclinkStudio?.settings)

  const appSessionReady = useAppSession(cclinkStudioApiAvailable)
  useEffect(() => {
    if (cclinkStudioApiAvailable) void usePersonalizationStore.getState().load()
  }, [cclinkStudioApiAvailable])

  if (!cclinkStudioApiAvailable) {
    return (
      <div className="runtime-unavailable">
        <div className="runtime-unavailable-card">
          <h1>CCLink Studio 需要在桌面运行时中打开</h1>
          <p>
            当前页面缺少 Electron preload API。请通过 CCLink Studio 桌面应用或 `pnpm dev` 启动的
            Electron 窗口访问。
          </p>
        </div>
      </div>
    )
  }

  if (!appSessionReady) {
    return <LoadingScreen />
  }

  return (
    <PlanSidebarProvider>
      <MainLayout />
    </PlanSidebarProvider>
  )
}

function App(): React.ReactElement {
  if (typeof window !== 'undefined' && window.cclinkAuxiliary) {
    return <AuxiliaryBrowserLayout api={window.cclinkAuxiliary} />
  }
  return <MainApp />
}

export default App
