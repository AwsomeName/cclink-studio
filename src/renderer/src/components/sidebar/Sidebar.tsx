import {
  useUIStore,
  useTabStore,
  useFsStore,
  useBrowserStore,
  useAgentStore,
  useCommandStore,
  useWorkspaceStore,
  useCclinkStore,
} from '../../stores'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'
import type { TerminalStatus } from '@shared/terminal'
import type { TerminalSessionSnapshot } from '@shared/ipc/terminal'
import type { BrowserHistoryEntry } from '@shared/ipc/browser'
import type { WorkspaceRef } from '../../../../shared/workspace-ref'
import {
  localWorkspaceRef,
  workspaceRefKey,
  workspaceRefLabel,
} from '../../../../shared/workspace-ref'
import {
  conversationsByActivity,
  getWorkspaceConversationGroups,
  LocalSessionsList,
} from '../../features/agent-conversations/local-session-sidebar'
import {
  IconFitWidth,
  IconBookmark,
  IconMobile,
  IconMonitor,
  IconProjects,
  IconRefresh,
  IconLink,
  IconPlus,
  IconTerminal,
} from '../common/Icons'
import { BrowserFavicon } from '../common/BrowserFavicon'
import type { ActivityPanel } from '../../types'
import { FileTree } from './FileTree'
import { WebResourcesSidebar } from '../../features/web-resources/WebResourcesSidebar'
import { WebAffairsSidebar } from '../../features/web-affairs/WebAffairsSidebar'
import { ArticlePublishingSidebar } from '../../features/article-publishing/ArticlePublishingSidebar'
import { createArticlePublishingDraftTab } from '../../features/article-publishing/article-publishing-tab'
import { HardwareProductionSection } from './HardwareProductionSection'
import { DataSourcesPanel } from '../data-sources/DataSourcesPanel'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  buildTerminalRecordTabDraft,
  buildTerminalTabDraft,
  buildTerminalTabDraftFromSession,
} from '../../utils/terminal-tab'
import { recordTerminalLifecycleEvent } from '../../utils/terminal-lifecycle'
import {
  findOrdinaryBrowserTabByUrl,
  getBrowserDisplayTitle,
  getBrowserTabsForWorkspace,
  getBrowserUrlLabel,
} from './browser-sidebar-view-model'
import { ScheduledTasksSidebar } from '../../features/scheduled-tasks/ScheduledTasksSidebar'
import { ShortWorkSidebar } from '../../features/work-task/ShortWorkSidebar'
import { LongtermSidebar } from '../../features/work-task/Longterm'
import { OwnerTreeSection } from '../../features/owner/owner-tree'
import { OwnerContactsSection } from '../../features/owner/owner-contacts'
import { isOwnerConversationId } from '@shared/owner/profile'
import { workModeForPanel, type WorkModeEntry } from '../../features/work-task/work-modes'
import { BrowserHistorySection } from './browser-history-section'
import { notifyBrowserHistoryChanged } from '../../features/browser/browser-history-events'
import { createScheduledTaskTab } from '../../features/scheduled-tasks/scheduled-task-view-model'
import { AgentRolesSidebar } from '../../features/agent-roles/AgentRolesSidebar'
import { useToastStore } from '../common/Toast'
import { openDefaultBrowserTab } from '../../features/web-resources/open-default-browser-tab'
import { CclinkPanel } from '../../features/cclink-remote/CclinkPanel'
import { RemoteFileTree } from '../../features/cclink-remote/RemoteFileTree'
import { RemoteSessionsSidebar } from '../../features/cclink-remote/RemoteSessionsSidebar'
import { PromotionalVideoSidebar } from '../../features/media-production/PromotionalVideoSidebar'
import { DiaryFileShortcuts } from '../../features/workspace-open/DiaryFileShortcuts'
import { openWorkspaceRef } from '../../features/workspace-open/workspace-open-controller'

function getProjectName(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path
}

function getWorkspaceTitle(workspaceRef: WorkspaceRef, workspacePath: string | null): string {
  if (workspaceRef.kind === 'global') return '未归档'
  if (workspaceRef.kind === 'local') return getProjectName(workspacePath ?? workspaceRef.path)
  return workspaceRefLabel(workspaceRef)
}

function getSidebarTitle(
  activePanel: ActivityPanel,
  workspaceRef: WorkspaceRef,
  workspacePath: string | null,
): string {
  switch (activePanel) {
    case 'workspace-home':
      return '工作台'
    case 'projects':
      return '项目'
    case 'browser':
      return '浏览器'
    case 'data-sources':
      return '数据源'
    case 'company-workspace':
      return '公司经营'
    case 'company-accounts':
      return '公司账目'
    case 'video-creation':
      return '视频创作'
    case 'production':
      return '硬件生产'
    case 'terminal':
      return 'Terminal'
    case 'operations':
      return '网站与账号'
    case 'affairs':
      return '网页事务'
    case 'article-publishing':
      return '文章发布'
    case 'sessions':
      return '通讯录'
    case 'handoffs':
      return '交办'
    case 'agent-roles':
      return '角色'
    case 'scheduled-tasks':
      return '定时调度'
    case 'short-work':
    case 'writing':
      return '写作'
    case 'product-shape':
      return '产品造型'
    case 'longterm':
      return '周期值守'
    case 'owner':
      return 'Owner 事务'
    case 'files':
      return getWorkspaceTitle(workspaceRef, workspacePath)
    case 'cclink':
      return 'CCLink 远程'
  }
}

export function Sidebar(): React.ReactElement {
  const activePanel = useUIStore((s) => s.activePanel)
  const sidebarWidth = useUIStore((s) => s.sidebarWidth)
  const workspacePath = useFsStore((s) => s.workspacePath)
  const activeWorkspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const openTab = useTabStore((s) => s.openTab)
  const executeCommand = useCommandStore((s) => s.executeCommand)
  const showToast = useToastStore((s) => s.show)
  const cclinkRealtimeState = useCclinkStore((s) => s.realtime.state)
  const sidebarTitle = getSidebarTitle(activePanel, activeWorkspaceRef, workspacePath)
  const showContextMenu = useContextMenuStore((s) => s.show)
  const sidebarTarget = {
    kind: 'sidebar' as const,
    workspaceKey: workspaceRefKey(activeWorkspaceRef),
    panelId: activePanel,
  }
  const [remoteTerminalAvailable, setRemoteTerminalAvailable] = useState<boolean | null>(null)

  useEffect(() => {
    if (activeWorkspaceRef.kind !== 'remote') {
      setRemoteTerminalAvailable(true)
      return
    }
    let cancelled = false
    setRemoteTerminalAvailable(null)
    void window.cclinkStudio.remote
      .getStatus(activeWorkspaceRef)
      .then((status) => {
        if (!cancelled)
          setRemoteTerminalAvailable(status.state === 'online' && status.capabilities.shell.pty)
      })
      .catch(() => {
        if (!cancelled) setRemoteTerminalAvailable(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeWorkspaceRef, cclinkRealtimeState])

  const openNewTerminal = useCallback((): void => {
    if (activeWorkspaceRef.kind === 'remote' && remoteTerminalAvailable !== true) {
      showToast('当前 Agent 未声明远程 Workspace PTY 能力', 'error')
      return
    }
    const draft = buildTerminalTabDraft(activeWorkspaceRef)
    openTab(draft)
    void recordTerminalLifecycleEvent(draft.terminal, 'created', 'Terminal Tab 已创建')
  }, [activeWorkspaceRef, openTab, remoteTerminalAvailable, showToast])

  const openNewConversation = useCallback(async (): Promise<void> => {
    const result = await executeCommand('agent.newConversation', {
      source: 'toolbar',
      target: {
        kind: 'layout',
        workspaceKey: workspaceRefKey(activeWorkspaceRef),
        area: 'agent',
      },
    })
    if (!result.ok) showToast(result.message ?? '新建会话失败', 'error')
  }, [activeWorkspaceRef, executeCommand, showToast])

  const openNewScheduledTask = useCallback((): void => {
    if (!workspacePath || activeWorkspaceRef.kind !== 'local') return
    openTab(createScheduledTaskTab(workspacePath))
  }, [activeWorkspaceRef.kind, openTab, workspacePath])

  const openNewArticlePublishing = useCallback((): void => {
    if (activeWorkspaceRef.kind !== 'local') return
    openTab(createArticlePublishingDraftTab(activeWorkspaceRef))
  }, [activeWorkspaceRef, openTab])

  if (activePanel === 'workspace-home') return <></>
  // 短工作面板自带标题栏和按钮（新建、刷新、折叠、筛选）。
  // 工作模式 entries (docs/design/work-entry-2026-12-03/agy-plan.md): this 做法's work on top, the
  // library its existing service owns below. Remote projects keep the plain tool view.
  const workMode = activeWorkspaceRef.kind === 'local' ? workModeForPanel(activePanel) : null
  if (workMode)
    return (
      <div
        className="sidebar work-mode-sidebar"
        style={{ width: sidebarWidth, minWidth: sidebarWidth }}
      >
        <div className="work-mode-current">
          <ShortWorkSidebar
            workspaceRef={activeWorkspaceRef}
            mode={workMode.mode}
            label={workMode.label}
          />
        </div>
        {workMode.library && (
          <section className="work-mode-library" aria-label={workMode.library}>
            <div className="sidebar-header">
              <span className="sidebar-header-title">{workMode.library}</span>
              {workMode.panel === 'article-publishing' && (
                <button
                  className="sidebar-header-action"
                  type="button"
                  onClick={openNewArticlePublishing}
                  title="不建工作，直接发一篇文章"
                  aria-label="直接发布文章"
                >
                  <IconPlus size={14} />
                </button>
              )}
            </div>
            <div className="sidebar-content">
              <WorkModeLibrary entry={workMode} workspacePath={workspacePath} />
            </div>
          </section>
        )}
      </div>
    )
  if (activePanel === 'longterm')
    return (
      <div className="sidebar" style={{ width: sidebarWidth, minWidth: sidebarWidth }}>
        <LongtermSidebar workspaceRef={activeWorkspaceRef} />
      </div>
    )
  return (
    <div
      className="sidebar"
      style={{ width: sidebarWidth, minWidth: sidebarWidth }}
      tabIndex={0}
      aria-label={`${sidebarTitle}侧栏`}
      onContextMenu={(event) => {
        if (event.defaultPrevented) return
        event.preventDefault()
        showContextMenu({
          target: sidebarTarget,
          x: event.clientX,
          y: event.clientY,
          focusReturn: event.currentTarget,
        })
      }}
      onKeyDown={(event) => {
        if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
        event.preventDefault()
        showContextMenu(buildKeyboardContextMenuInput(sidebarTarget, event.currentTarget))
      }}
    >
      {activePanel !== 'projects' && activePanel !== 'files' && activePanel !== 'sessions' && (
        <div className="sidebar-header">
          <span className="sidebar-header-title" title={workspacePath ?? sidebarTitle}>
            {sidebarTitle}
          </span>
          {activePanel === 'terminal' && (
            <button
              className="sidebar-header-action"
              type="button"
              onClick={openNewTerminal}
              disabled={activeWorkspaceRef.kind === 'remote' && remoteTerminalAvailable !== true}
              title={
                activeWorkspaceRef.kind === 'remote' && remoteTerminalAvailable !== true
                  ? '当前 Agent 未提供远程 Workspace PTY'
                  : '新建 Terminal'
              }
              aria-label="新建 Terminal"
            >
              <IconPlus size={14} />
            </button>
          )}
          {activePanel === 'scheduled-tasks' && (
            <button
              className="sidebar-header-action"
              type="button"
              onClick={openNewScheduledTask}
              disabled={!workspacePath || activeWorkspaceRef.kind !== 'local'}
              title="新建定时任务"
              aria-label="新建定时任务"
            >
              <IconPlus size={14} />
            </button>
          )}
          {activePanel === 'article-publishing' && (
            <button
              className="sidebar-header-action"
              type="button"
              onClick={openNewArticlePublishing}
              disabled={activeWorkspaceRef.kind !== 'local'}
              title="新建文章发布"
              aria-label="新建文章发布"
            >
              <IconPlus size={14} />
            </button>
          )}
        </div>
      )}

      {activePanel === 'sessions' && (
        <div className="sidebar-header">
          <span className="sidebar-header-title">{sidebarTitle}</span>
          <button
            className="sidebar-header-action"
            type="button"
            onClick={() => void openNewConversation()}
            title="随手问：新建一段临时对话"
            aria-label="新建临时对话"
          >
            <IconPlus size={14} />
          </button>
        </div>
      )}

      <div className="sidebar-content">
        <ProjectSidebarContent activePanel={activePanel} />
      </div>
    </div>
  )
}

function ProjectSidebarContent({
  activePanel,
}: {
  activePanel: ActivityPanel
}): React.ReactElement {
  const workspacePath = useFsStore((s) => s.workspacePath)
  const closeWorkspace = useFsStore((s) => s.closeWorkspace)
  const recentWorkspacePaths = useFsStore((s) => s.recentWorkspacePaths)
  const loading = useFsStore((s) => s.loading)
  const picking = useFsStore((s) => s.picking)
  const switchingPath = useFsStore((s) => s.switchingPath)
  const tabs = useTabStore((s) => s.tabs)
  const closeTab = useTabStore((s) => s.closeTab)
  const conversationOrder = useAgentStore((s) => s.conversationOrder)
  const conversations = useAgentStore((s) => s.conversations)
  const activeConversationId = useAgentStore((s) => s.activeConversationId)
  const switchConversation = useAgentStore((s) => s.switchConversation)
  const archiveConversation = useAgentStore((s) => s.archiveConversation)
  const restoreArchivedConversation = useAgentStore((s) => s.restoreArchivedConversation)
  const deleteConversation = useAgentStore((s) => s.deleteConversation)
  const renameConversation = useAgentStore((s) => s.renameConversation)
  const setAgentPanelMode = useUIStore((s) => s.setAgentPanelMode)
  const activeWorkspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const executeCommand = useCommandStore((s) => s.executeCommand)
  const showToast = useToastStore((s) => s.show)
  const showWorkspaceOpen = (): void => {
    void executeCommand('workspace.open', { source: 'toolbar' })
  }
  const openLocalWorkspace = async (path: string): Promise<boolean> => {
    try {
      await openWorkspaceRef(localWorkspaceRef(path))
      return true
    } catch (error) {
      showToast(error instanceof Error ? error.message : '工作空间切换失败', 'error')
      return false
    }
  }
  const projectTabs = tabs.filter(
    (tab) =>
      (tab.type !== 'settings' || tab.settingsSection === 'workspace') && tab.type !== 'agent-role',
  )
  const sessionGroups = getWorkspaceConversationGroups(
    conversationOrder,
    conversations,
    activeWorkspaceRef,
  )
  return (
    <>
      {activePanel === 'projects' && (
        <ProjectsSidebarView
          workspacePath={workspacePath}
          recentWorkspacePaths={recentWorkspacePaths}
          loading={loading}
          picking={picking}
          switching={switchingPath !== null}
          projectTabsCount={projectTabs.length}
          activeWorkspaceKey={workspaceRefKey(activeWorkspaceRef)}
          activeWorkspaceKind={activeWorkspaceRef.kind}
          showWorkspaceOpen={showWorkspaceOpen}
          openLocalWorkspace={openLocalWorkspace}
          closeWorkspace={closeWorkspace}
        />
      )}

      {activePanel === 'browser' && <BrowserManagementView />}

      {activePanel === 'data-sources' && <DataSourcesPanel />}

      {activePanel === 'company-accounts' && <CompanyAccountsSidebarView />}

      {activePanel === 'cclink' && <CclinkPanel />}

      {activePanel === 'files' && (
        <FilesSidebarView workspaceRef={activeWorkspaceRef} workspacePath={workspacePath} />
      )}

      {activePanel === 'video-creation' && (
        <VideoCreationSidebarView workspaceRef={activeWorkspaceRef} workspacePath={workspacePath} />
      )}

      {activePanel === 'production' && (
        <ProductionSidebarView workspaceRef={activeWorkspaceRef} workspacePath={workspacePath} />
      )}

      {activePanel === 'terminal' && <TerminalSidebarView workspaceRef={activeWorkspaceRef} />}

      {activePanel === 'operations' && (
        <OperationsSidebarView workspaceRef={activeWorkspaceRef} workspacePath={workspacePath} />
      )}

      {activePanel === 'scheduled-tasks' && <ScheduledTasksSidebar workspacePath={workspacePath} />}
      {activePanel === 'affairs' && <WebAffairsSidebar workspaceRef={activeWorkspaceRef} />}
      {activePanel === 'article-publishing' && (
        <ArticlePublishingSidebar workspaceRef={activeWorkspaceRef} />
      )}

      {activePanel === 'sessions' && <OwnerContactsSection />}
      {activePanel === 'sessions' && (
        <nav className="sidebar-sessions" aria-label="临时对话">
          <div className="own-contacts-temp-head">临时对话</div>
          <SessionsSidebarView
            workspaceRef={activeWorkspaceRef}
            sessionGroups={{
              current: sessionGroups.current.filter((c) => !isOwnerConversationId(c.id)),
              closed: sessionGroups.closed.filter((c) => !isOwnerConversationId(c.id)),
            }}
            activeConversationId={activeConversationId}
            switchConversation={switchConversation}
            archiveConversation={archiveConversation}
            restoreArchivedConversation={restoreArchivedConversation}
            deleteConversation={deleteConversation}
            renameConversation={renameConversation}
            tabs={tabs}
            closeTab={closeTab}
            revealConversation={() => setAgentPanelMode('right', 'user')}
          />
        </nav>
      )}
      {activePanel === 'handoffs' && <OwnerTreeSection />}
      {activePanel === 'agent-roles' && <AgentRolesSidebar />}
    </>
  )
}

function CompanyAccountsSidebarView(): React.ReactElement {
  const workspacePath = useFsStore((state) => state.workspacePath)
  const openTab = useTabStore((state) => state.openTab)
  return (
    <div className="company-accounts-sidebar">
      <p>{workspacePath ? '账目保存在当前工作空间。' : '请先打开一个本地工作空间。'}</p>
      <button
        type="button"
        className="sidebar-primary-button"
        disabled={!workspacePath}
        onClick={() => openTab({ type: 'company-accounts', title: '公司账目', icon: '账' })}
      >
        打开账目工作台
      </button>
      <ol>
        <li>导入一个月份的流水和凭证</li>
        <li>查看原件并人工确认</li>
        <li>查看月度与项目实际支出</li>
        <li>导出给代账并创建备份</li>
      </ol>
      <p className="sidebar-hint">凭证不会单独生成收支；智能建议始终需要人工确认。</p>
    </div>
  )
}

function ProjectsSidebarView({
  workspacePath,
  recentWorkspacePaths,
  loading,
  picking,
  switching,
  projectTabsCount,
  activeWorkspaceKey,
  activeWorkspaceKind,
  showWorkspaceOpen,
  openLocalWorkspace,
  closeWorkspace,
}: {
  workspacePath: string | null
  recentWorkspacePaths: string[]
  loading: boolean
  picking: boolean
  switching: boolean
  projectTabsCount: number
  activeWorkspaceKey: string | null
  activeWorkspaceKind: 'local' | 'remote' | 'global'
  showWorkspaceOpen: () => void
  openLocalWorkspace: (path: string) => Promise<boolean>
  closeWorkspace: () => Promise<void>
}): React.ReactElement {
  const setActivePanel = useUIStore((s) => s.setActivePanel)
  const activateFilesPanel = (): void => {
    if (useUIStore.getState().activePanel !== 'files') {
      setActivePanel('files')
    }
  }

  return (
    <>
      <div className="project-panel-header">
        <span className="project-panel-header-title">项目</span>
        <button
          className="project-panel-open-button"
          onClick={showWorkspaceOpen}
          disabled={loading || picking || switching}
          title="打开工作空间"
        >
          打开工作空间
        </button>
      </div>
      <div className="sidebar-section project-panel-list-section">
        <ProjectListSection
          workspacePath={workspacePath}
          recentWorkspacePaths={recentWorkspacePaths}
          loading={loading}
          picking={picking}
          switching={switching}
          projectTabsCount={projectTabsCount}
          activeWorkspaceKey={activeWorkspaceKey}
          activeWorkspaceKind={activeWorkspaceKind}
          showWorkspaceOpen={showWorkspaceOpen}
          openLocalWorkspace={openLocalWorkspace}
          closeWorkspace={closeWorkspace}
          onPicked={activateFilesPanel}
          showAddButton={false}
        />
      </div>
    </>
  )
}

function BrowserManagementView(): React.ReactElement {
  const tabs = useTabStore((s) => s.tabs)
  const activeTabId = useTabStore((s) => s.activeTabId)
  const activateTab = useTabStore((s) => s.activateTab)
  const browserTabs = useBrowserStore((s) => s.tabs)
  const bookmarks = useBrowserStore((s) => s.bookmarks)
  const addBookmark = useBrowserStore((s) => s.addBookmark)
  const removeBookmark = useBrowserStore((s) => s.removeBookmark)
  const activeWorkspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const showContextMenu = useContextMenuStore((s) => s.show)
  const showToast = useToastStore((s) => s.show)
  const [history, setHistory] = useState<BrowserHistoryEntry[]>([])
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const workspaceKey = workspaceRefKey(activeWorkspaceRef)
  const activeTab = tabs.find((tab) => tab.id === activeTabId)
  const browserWorkbenchTabs = useMemo(
    () => getBrowserTabsForWorkspace(tabs, activeWorkspaceRef),
    [activeWorkspaceRef, tabs],
  )
  const currentBrowserTab =
    activeTab && browserWorkbenchTabs.some((tab) => tab.id === activeTab.id)
      ? activeTab
      : (browserWorkbenchTabs[0] ?? null)
  const ensureBrowserFocus = (): string | null => {
    if (!currentBrowserTab) return null
    activateTab(currentBrowserTab.id)
    return currentBrowserTab.id
  }

  const loadHistory = useCallback(async (): Promise<void> => {
    setHistoryLoading(true)
    setHistoryError(null)
    try {
      setHistory(await window.cclinkStudio.browser.listHistory(50))
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : String(error))
    } finally {
      setHistoryLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadHistory()
    return window.cclinkStudio.browser.onUrlChanged(() => {
      void loadHistory()
    })
  }, [loadHistory])

  const openNewBrowser = (): void => {
    void openDefaultBrowserTab(activeWorkspaceRef)
  }

  const openBookmark = (bookmark: (typeof bookmarks)[number]): void => {
    const existing = findOrdinaryBrowserTabByUrl(browserWorkbenchTabs, browserTabs, bookmark.url)
    if (existing) {
      activateTab(existing.id)
      return
    }
    void openDefaultBrowserTab(activeWorkspaceRef, {
      initialUrl: bookmark.url,
      title: bookmark.title,
      reuseSiteLogin: true,
    })
  }

  const openHistoryEntry = (entry: BrowserHistoryEntry): void => {
    const existing = findOrdinaryBrowserTabByUrl(browserWorkbenchTabs, browserTabs, entry.url)
    if (existing) {
      activateTab(existing.id)
      return
    }
    void openDefaultBrowserTab(activeWorkspaceRef, {
      initialUrl: entry.url,
      title: entry.title?.trim() || '浏览器',
      reuseSiteLogin: true,
    })
  }

  const clearHistory = async (): Promise<void> => {
    setHistoryLoading(true)
    try {
      await window.cclinkStudio.browser.clearHistory()
      setHistory([])
      setHistoryError(null)
      notifyBrowserHistoryChanged()
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setHistoryLoading(false)
    }
  }

  return (
    <div className="browser-sidebar">
      <div
        className="browser-sidebar-scope"
        title={workspaceRefKey(activeWorkspaceRef) ?? '未归档'}
      >
        <IconLink size={12} />
        <span>{workspaceRefLabel(activeWorkspaceRef)}</span>
      </div>

      <div className="sidebar-section">
        <div className="sidebar-section-header browser-sidebar-section-header">
          <span>已打开</span>
          <span className="browser-sidebar-count">{browserWorkbenchTabs.length}</span>
          <button
            className="browser-sidebar-add"
            type="button"
            onClick={openNewBrowser}
            title="在当前项目新建浏览器"
            aria-label="在当前项目新建浏览器"
          >
            <IconPlus size={14} />
          </button>
        </div>

        <div className="browser-sidebar-list">
          {browserWorkbenchTabs.map((tab) => {
            const state = browserTabs[tab.id]
            const title = getBrowserDisplayTitle(tab.title, state?.title)
            const url = state?.url ?? tab.initialUrl ?? ''
            const bookmark = bookmarks.find((item) => item.url === url)
            return (
              <div
                className={`browser-sidebar-row ${tab.id === activeTabId ? 'active' : ''}`}
                key={tab.id}
              >
                <button
                  className="browser-sidebar-row-main"
                  type="button"
                  onClick={() => activateTab(tab.id)}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    showContextMenu({
                      target: { kind: 'tab', workspaceKey, tabId: tab.id, tabType: tab.type },
                      x: event.clientX,
                      y: event.clientY,
                      focusReturn: event.currentTarget,
                    })
                  }}
                  onKeyDown={(event) => {
                    if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
                    event.preventDefault()
                    event.stopPropagation()
                    showContextMenu(
                      buildKeyboardContextMenuInput(
                        { kind: 'tab', workspaceKey, tabId: tab.id, tabType: tab.type },
                        event.currentTarget,
                      ),
                    )
                  }}
                  title={url || title}
                >
                  <span className="browser-sidebar-favicon">
                    <BrowserFavicon src={state?.faviconUrl} size={18} />
                  </span>
                  <span className="project-panel-row-main">
                    <span className="project-panel-row-title">{title}</span>
                    <span className="project-panel-row-meta">
                      {url ? getBrowserUrlLabel(url) : '等待浏览器初始化'}
                    </span>
                  </span>
                  {tab.id === activeTabId && <span className="browser-sidebar-current">当前</span>}
                </button>
                <button
                  className={`browser-sidebar-bookmark ${bookmark ? 'active' : ''}`}
                  type="button"
                  disabled={!url}
                  aria-pressed={Boolean(bookmark)}
                  aria-label={bookmark ? '从当前项目收藏移除' : '收藏到当前项目'}
                  title={bookmark ? '从当前项目收藏移除' : '收藏到当前项目'}
                  onClick={() => {
                    if (!url) return
                    if (bookmark) {
                      removeBookmark(bookmark.id)
                    } else {
                      addBookmark({
                        url,
                        title,
                        faviconUrl: state?.faviconUrl ?? null,
                      })
                    }
                  }}
                >
                  <IconBookmark size={14} />
                </button>
              </div>
            )
          })}
          {browserWorkbenchTabs.length === 0 && (
            <div className="project-panel-empty">当前项目没有浏览器现场</div>
          )}
        </div>

        {currentBrowserTab && (
          <>
            <div className="project-panel-quick-actions">
              <button
                className="project-panel-quick-action"
                onClick={() => {
                  const tabId = ensureBrowserFocus()
                  if (tabId) window.cclinkStudio.browser.reload(tabId)
                }}
                title="刷新当前浏览器"
              >
                <IconRefresh size={14} />
                刷新
              </button>
              <button
                className="project-panel-quick-action"
                onClick={() => {
                  const tabId = ensureBrowserFocus()
                  if (tabId) window.cclinkStudio.browser.setDeviceMode(tabId, 'desktop')
                }}
                title="切换桌面视图"
              >
                <IconMonitor size={14} />
                桌面
              </button>
              <button
                className="project-panel-quick-action"
                onClick={() => {
                  const tabId = ensureBrowserFocus()
                  if (tabId) window.cclinkStudio.browser.setDeviceMode(tabId, 'mobile')
                }}
                title="切换手机视图"
              >
                <IconMobile size={14} />
                手机
              </button>
            </div>
            <div className="project-panel-quick-actions project-panel-quick-actions-single">
              <button
                className="project-panel-quick-action"
                onClick={() => {
                  const tabId = ensureBrowserFocus()
                  if (tabId) window.cclinkStudio.browser.fitWidth(tabId)
                }}
                title="适应当前侧栏/工作区宽度"
              >
                <IconFitWidth size={14} />
                适应宽度
              </button>
            </div>
          </>
        )}
      </div>

      <div className="sidebar-section browser-sidebar-bookmarks-section">
        <div className="sidebar-section-header browser-sidebar-section-header">
          <span>项目收藏</span>
          <span className="browser-sidebar-count">{bookmarks.length}</span>
        </div>
        <div className="browser-sidebar-list">
          {bookmarks.map((bookmark) => (
            <div className="browser-sidebar-row" key={bookmark.id}>
              <button
                className="browser-sidebar-row-main"
                type="button"
                onClick={() => openBookmark(bookmark)}
                title={bookmark.url}
              >
                <span className="browser-sidebar-favicon">
                  <BrowserFavicon src={bookmark.faviconUrl} size={18} />
                </span>
                <span className="project-panel-row-main">
                  <span className="project-panel-row-title">{bookmark.title}</span>
                  <span className="project-panel-row-meta">{getBrowserUrlLabel(bookmark.url)}</span>
                </span>
              </button>
              <button
                className="browser-sidebar-bookmark active"
                type="button"
                onClick={() => removeBookmark(bookmark.id)}
                title="从当前项目收藏移除"
                aria-label="从当前项目收藏移除"
              >
                <IconBookmark size={14} />
              </button>
            </div>
          ))}
          {bookmarks.length === 0 && <div className="project-panel-empty">暂无项目收藏</div>}
        </div>
      </div>

      <BrowserHistorySection
        history={history}
        loading={historyLoading}
        error={historyError}
        onOpen={openHistoryEntry}
        onClear={() => void clearHistory()}
        onRetry={() => void loadHistory()}
      />
    </div>
  )
}

function OperationsSidebarView({
  workspaceRef,
  workspacePath,
}: {
  workspaceRef: WorkspaceRef
  workspacePath: string | null
}): React.ReactElement | null {
  return <WebResourcesSidebar workspaceRef={workspaceRef} workspacePath={workspacePath} />
}

function FilesSidebarView({
  workspaceRef,
  workspacePath,
}: {
  workspaceRef: WorkspaceRef
  workspacePath: string | null
}): React.ReactElement {
  if (workspaceRef.kind === 'global') {
    return (
      <div className="project-panel-empty project-files-empty">
        未归档没有项目文件树，临时草稿请在会话或主工作区中打开。
      </div>
    )
  }

  if (workspaceRef.kind === 'remote') {
    return (
      <div className="sidebar-section project-files-section">
        <RemoteFileTree workspaceRef={workspaceRef} />
      </div>
    )
  }

  return (
    <div className="sidebar-section project-files-section">
      {workspacePath && <DiaryFileShortcuts />}
      {workspacePath ? <FileTree /> : <div className="project-panel-empty">尚未打开工作空间</div>}
    </div>
  )
}

/** The library under a 工作模式's work list; each view and its data belong to the former tool. */
function WorkModeLibrary({
  entry,
  workspacePath,
}: {
  entry: WorkModeEntry
  workspacePath: string | null
}): React.ReactElement | null {
  const workspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  switch (entry.panel) {
    case 'article-publishing':
      return <ArticlePublishingSidebar workspaceRef={workspaceRef} />
    case 'video-creation':
      return <VideoCreationSidebarView workspaceRef={workspaceRef} workspacePath={workspacePath} />
    case 'production':
      return <ProductionSidebarView workspaceRef={workspaceRef} workspacePath={workspacePath} />
    case 'product-shape':
      return (
        <div className="work-mode-library-empty">
          <p>从一句描述生成新的产品造型（不建工作）。</p>
          <button
            type="button"
            className="sidebar-primary-button"
            onClick={() =>
              useTabStore.getState().openTab({
                type: 'product-shape',
                title: '新建产品造型',
                icon: '◇',
                workspaceRef,
              })
            }
          >
            新建产品造型
          </button>
        </div>
      )
    default:
      return null
  }
}

function ProductionSidebarView({
  workspaceRef,
  workspacePath,
}: {
  workspaceRef: WorkspaceRef
  workspacePath: string | null
}): React.ReactElement {
  if (workspaceRef.kind === 'local' && workspacePath) {
    return (
      <HardwareProductionSection
        workspacePath={workspacePath}
        workspaceRef={workspaceRef}
        alwaysVisible
        defaultExpanded
      />
    )
  }

  return (
    <div className="project-panel-empty project-files-empty">
      硬件生产检查需要本地项目文件。请先打开包含 Gerber、BOM 或结构文件的本地工作空间。
    </div>
  )
}

function VideoCreationSidebarView({
  workspaceRef,
  workspacePath,
}: {
  workspaceRef: WorkspaceRef
  workspacePath: string | null
}): React.ReactElement {
  if (workspaceRef.kind === 'local' && workspacePath) {
    return <PromotionalVideoSidebar workspacePath={workspacePath} workspaceRef={workspaceRef} />
  }

  return (
    <div className="project-panel-empty project-files-empty">
      视频工程需要保存在本地工作空间。请先打开本地工作空间。
    </div>
  )
}

const TERMINAL_STATUS_LABEL: Record<TerminalStatus, string> = {
  idle: '未启动',
  starting: '启动中',
  running: '运行中',
  blocked: '等待确认',
  exited: '已退出',
  error: '异常',
}

function formatTerminalTime(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return '未知时间'
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function getTerminalTabWorkspaceKey(
  tab: ReturnType<typeof useTabStore.getState>['tabs'][number],
): string | null {
  return workspaceRefKey(tab.terminal?.runtime.workspaceRef ?? { kind: 'global' })
}

function TerminalSidebarView({ workspaceRef }: { workspaceRef: WorkspaceRef }): React.ReactElement {
  const tabs = useTabStore((s) => s.tabs)
  const activeTabId = useTabStore((s) => s.activeTabId)
  const openTab = useTabStore((s) => s.openTab)
  const activateTab = useTabStore((s) => s.activateTab)
  const showContextMenu = useContextMenuStore((s) => s.show)
  const [sessions, setSessions] = useState<TerminalSessionSnapshot[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const workspaceKey = workspaceRefKey(workspaceRef)

  const terminalTabs = useMemo(
    () =>
      tabs.filter(
        (tab) =>
          tab.type === 'terminal' &&
          tab.terminal &&
          getTerminalTabWorkspaceKey(tab) === workspaceKey,
      ),
    [tabs, workspaceKey],
  )

  const terminalSessionIds = useMemo(
    () => new Set(terminalTabs.map((tab) => tab.terminal?.sessionId).filter(Boolean)),
    [terminalTabs],
  )

  const sessionsById = useMemo(() => {
    const map = new Map<string, TerminalSessionSnapshot>()
    sessions.forEach((session) => map.set(session.sessionId, session))
    return map
  }, [sessions])

  const recoverableSessions = useMemo(
    () =>
      sessions.filter(
        (session) =>
          workspaceRefKey(session.runtime.workspaceRef) === workspaceKey &&
          session.attachable &&
          !terminalSessionIds.has(session.sessionId),
      ),
    [sessions, terminalSessionIds, workspaceKey],
  )

  const recordSessions = useMemo(
    () =>
      sessions
        .filter(
          (session) =>
            workspaceRefKey(session.runtime.workspaceRef) === workspaceKey &&
            !session.attachable &&
            !terminalSessionIds.has(session.sessionId),
        )
        .slice(0, 12),
    [sessions, terminalSessionIds, workspaceKey],
  )

  const refreshTerminalInfo = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const nextSessions = await window.cclinkStudio.terminal.listSessions()
      setSessions(nextSessions)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载 Terminal 信息失败')
    } finally {
      setLoading(false)
    }
  }, [workspaceKey])

  useEffect(() => {
    void refreshTerminalInfo()
  }, [refreshTerminalInfo, terminalTabs.length])

  const openRecoverableSession = (session: TerminalSessionSnapshot): void => {
    const existing = tabs.find((tab) => tab.terminal?.sessionId === session.sessionId)
    if (existing) {
      activateTab(existing.id)
      return
    }
    openTab(buildTerminalTabDraftFromSession(session))
  }

  const openRecordSession = (session: TerminalSessionSnapshot): void => {
    openTab(buildTerminalRecordTabDraft(session))
  }

  return (
    <>
      {terminalTabs.length > 0 && (
        <div className="sidebar-section">
          {terminalTabs.map((tab) => {
            const sessionId = tab.terminal?.sessionId
            const session = sessionId ? sessionsById.get(sessionId) : undefined
            const status = session?.status ?? tab.terminal?.status ?? 'idle'
            return (
              <button
                key={tab.id}
                className={`project-panel-row ${tab.id === activeTabId ? 'active' : ''}`}
                onClick={() => activateTab(tab.id)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  showContextMenu({
                    target: {
                      kind: 'tab',
                      workspaceKey,
                      tabId: tab.id,
                      tabType: tab.type,
                    },
                    x: event.clientX,
                    y: event.clientY,
                    focusReturn: event.currentTarget,
                  })
                }}
                onKeyDown={(event) => {
                  if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
                  event.preventDefault()
                  event.stopPropagation()
                  showContextMenu(
                    buildKeyboardContextMenuInput(
                      {
                        kind: 'tab',
                        workspaceKey,
                        tabId: tab.id,
                        tabType: tab.type,
                      },
                      event.currentTarget,
                    ),
                  )
                }}
                title={sessionId ?? tab.title}
              >
                <IconTerminal size={14} />
                <span className="project-panel-row-main">
                  <span className="project-panel-row-title">{tab.title}</span>
                  <span className="project-panel-row-meta">
                    {TERMINAL_STATUS_LABEL[status]} · {tab.terminal?.runtime.cwd ?? '默认目录'}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      )}

      {recoverableSessions.length > 0 && (
        <div className="sidebar-section">
          {recoverableSessions.map((session) => (
            <button
              key={session.sessionId}
              className={`project-panel-row terminal-sidebar-session status-${session.status}`}
              onClick={() => openRecoverableSession(session)}
              title="恢复这个 Terminal session"
            >
              <IconTerminal size={14} />
              <span className="project-panel-row-main">
                <span className="project-panel-row-title">
                  恢复 · {TERMINAL_STATUS_LABEL[session.status]}
                </span>
                <span className="project-panel-row-meta">
                  {session.runtime.cwd ?? '默认目录'} · {formatTerminalTime(session.updatedAt)}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="sidebar-section">
        {error ? (
          <div className="project-panel-empty terminal-sidebar-error">{error}</div>
        ) : loading && sessions.length === 0 ? (
          <div className="project-panel-empty">正在加载 Terminal 记录…</div>
        ) : recordSessions.length === 0 ? (
          <div className="project-panel-empty">暂无历史 Terminal 记录</div>
        ) : (
          recordSessions.map((session) => (
            <button
              key={session.sessionId}
              className="project-panel-row muted terminal-sidebar-history"
              onClick={() => openRecordSession(session)}
              title="查看 Terminal 只读记录"
            >
              <IconTerminal size={14} />
              <span className="project-panel-row-main">
                <span className="project-panel-row-title">
                  {TERMINAL_STATUS_LABEL[session.status]} · 查看记录
                </span>
                <span className="project-panel-row-meta">
                  {session.lastCommand ??
                    session.errorMessage ??
                    session.runtime.cwd ??
                    session.sessionId}{' '}
                  · {formatTerminalTime(session.updatedAt)}
                </span>
              </span>
            </button>
          ))
        )}
      </div>
    </>
  )
}

function SessionsSidebarView({
  workspaceRef,
  sessionGroups,
  activeConversationId,
  switchConversation,
  archiveConversation,
  restoreArchivedConversation,
  deleteConversation,
  renameConversation,
  tabs,
  closeTab,
  revealConversation,
}: {
  workspaceRef: WorkspaceRef
  sessionGroups: ReturnType<typeof getWorkspaceConversationGroups>
  activeConversationId: string
  switchConversation: (id: string) => void
  archiveConversation: ReturnType<typeof useAgentStore.getState>['archiveConversation']
  restoreArchivedConversation: ReturnType<
    typeof useAgentStore.getState
  >['restoreArchivedConversation']
  deleteConversation: ReturnType<typeof useAgentStore.getState>['deleteConversation']
  renameConversation: ReturnType<typeof useAgentStore.getState>['renameConversation']
  tabs: ReturnType<typeof useTabStore.getState>['tabs']
  closeTab: ReturnType<typeof useTabStore.getState>['closeTab']
  revealConversation: () => void
}): React.ReactElement {
  // 会话列表只在左侧（2026-12-04）。右侧“其他会话动态”摘要点进来时，只看那一类会话。
  const activityFilter = useUIStore((s) => s.sessionActivityFilter)
  const pending = useAgentStore((s) => s.pendingConfirmations)
  if (workspaceRef.kind === 'remote') {
    return <RemoteSessionsSidebar workspaceRef={workspaceRef} />
  }
  if (activityFilter) {
    const matching = conversationsByActivity(sessionGroups.current, activeConversationId, pending)[
      activityFilter
    ]
    return (
      <>
        <div className="session-filter-heading" role="group" aria-label="会话筛选">
          <span>
            {activityFilter} · {matching.length}
          </span>
          <button
            type="button"
            onClick={() => useUIStore.getState().setSessionActivityFilter(null)}
          >
            查看全部
          </button>
        </div>
        <LocalSessionsList
          workspaceRef={workspaceRef}
          sessionGroups={{ current: matching, closed: [] }}
          activityFilter={activityFilter}
          activeConversationId={activeConversationId}
          switchConversation={switchConversation}
          archiveConversation={archiveConversation}
          restoreArchivedConversation={restoreArchivedConversation}
          deleteConversation={deleteConversation}
          renameConversation={renameConversation}
          tabs={tabs}
          closeTab={closeTab}
          revealConversation={revealConversation}
        />
      </>
    )
  }
  return (
    <LocalSessionsList
      workspaceRef={workspaceRef}
      sessionGroups={sessionGroups}
      activeConversationId={activeConversationId}
      switchConversation={switchConversation}
      archiveConversation={archiveConversation}
      restoreArchivedConversation={restoreArchivedConversation}
      deleteConversation={deleteConversation}
      renameConversation={renameConversation}
      tabs={tabs}
      closeTab={closeTab}
      revealConversation={revealConversation}
    />
  )
}

function ProjectListSection({
  workspacePath,
  recentWorkspacePaths,
  loading,
  picking,
  switching,
  projectTabsCount,
  activeWorkspaceKey,
  activeWorkspaceKind,
  showWorkspaceOpen,
  openLocalWorkspace,
  closeWorkspace,
  onPicked,
  showAddButton = true,
}: {
  workspacePath: string | null
  recentWorkspacePaths: string[]
  loading: boolean
  picking: boolean
  switching: boolean
  projectTabsCount?: number
  activeWorkspaceKey: string | null
  activeWorkspaceKind: 'local' | 'remote' | 'global'
  showWorkspaceOpen: () => void
  openLocalWorkspace: (path: string) => Promise<boolean>
  closeWorkspace: () => Promise<void>
  onPicked: () => void
  showAddButton?: boolean
}): React.ReactElement {
  const showContextMenu = useContextMenuStore((state) => state.show)
  const recentProjects =
    workspacePath && !recentWorkspacePaths.includes(workspacePath)
      ? [workspacePath, ...recentWorkspacePaths]
      : recentWorkspacePaths
  const hasWorkspaces = recentProjects.length > 0

  return (
    <div className="project-switcher-list">
      {hasWorkspaces ? (
        <>
          {recentProjects.map((path) => {
            const ref = localWorkspaceRef(path)
            const active = workspaceRefKey(ref) === activeWorkspaceKey
            return (
              <button
                key={path}
                className={`project-panel-project-item ${active ? 'active' : ''}`}
                onClick={() => {
                  if (active) {
                    onPicked()
                    return
                  }
                  void openLocalWorkspace(path).then((success) => {
                    if (success) onPicked()
                  })
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  showContextMenu({
                    target: { kind: 'project', workspaceKey: path, path },
                    x: event.clientX,
                    y: event.clientY,
                    focusReturn: event.currentTarget,
                  })
                }}
                onKeyDown={(event) => {
                  if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
                  event.preventDefault()
                  event.stopPropagation()
                  showContextMenu(
                    buildKeyboardContextMenuInput(
                      { kind: 'project', workspaceKey: path, path },
                      event.currentTarget,
                    ),
                  )
                }}
                disabled={loading || picking || switching}
                title={active ? '当前工作空间' : path}
              >
                <IconProjects size={14} />
                <span className="project-panel-recent-main">
                  <span className="project-panel-recent-title">{getProjectName(path)}</span>
                  <span className="project-panel-recent-meta">
                    {active
                      ? `本地 · ${projectTabsCount ?? 0} 个标签页 · 已激活`
                      : `本地 · ${path}`}
                  </span>
                </span>
              </button>
            )
          })}
        </>
      ) : (
        <div className="project-panel-empty">暂无最近工作空间</div>
      )}
      <button
        className={`project-panel-project-item system ${activeWorkspaceKind === 'global' ? 'active' : ''}`}
        onClick={() => {
          if (activeWorkspaceKind === 'global') {
            onPicked()
            return
          }
          void closeWorkspace().then(() => {
            if (useWorkspaceStore.getState().activeWorkspaceRef.kind === 'global') {
              onPicked()
            }
          })
        }}
        disabled={loading || picking || switching}
        title={activeWorkspaceKind === 'global' ? '当前为未归档' : '切换到未归档'}
      >
        <IconBookmark size={14} />
        <span className="project-panel-recent-main">
          <span className="project-panel-recent-title">未归档</span>
          <span className="project-panel-recent-meta">临时草稿与全局会话</span>
        </span>
      </button>
      {showAddButton && (
        <button
          className="project-panel-project-item add"
          onClick={showWorkspaceOpen}
          disabled={loading || picking || switching}
          title="打开工作空间"
        >
          <IconPlus size={14} />
          <span className="project-panel-row-main">
            <span className="project-panel-row-title">打开工作空间</span>
            <span className="project-panel-row-meta">选择本地文件夹或 CCLink 远程目录</span>
          </span>
        </button>
      )}
    </div>
  )
}
