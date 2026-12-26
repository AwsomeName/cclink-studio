import { isProjectAffairPath } from '@shared/work-task/project-affair'
import { IconCloud, IconMobile } from '../common/Icons'
import { openVideo } from '../../features/media-production/video-navigation'
import { ProjectSyncButton } from '../../features/project-sync/ProjectSyncButton'
import { runProjectCommand, useTerminalReason } from '../../features/workspace-open/project-tools'
import { useProjectTools } from '../../features/project-sync/use-project-tools'
import { isRegisteredSite } from '@shared/registered-application'
import { isFixedSpacePath } from '@shared/fixed-spaces'
import { useProjectBlockers } from '../../features/owner/owner-signals'
import { useDetectRegisteredSite } from '../../features/personal-app/RegisteredApplication'
import { openHosting } from '../../features/personal-app/hosting-navigation'
import { toggleBrowserPanel } from '../../features/browser/toggle-browser-panel'
import { useCustomNavigation } from '../../features/personal-app/custom-navigation'
import type { SpacePage } from '@shared/personal-space'
import {
  defaultSpace,
  useDiaryNavigation,
} from '../../features/workspace-open/personal-diary-navigation'
import { PlanSidebarSlot } from '../../features/space-host/plan-sidebar'
import { SidebarHeightSash } from '../sidebar/SidebarHeightSash'
import { openDiarySync } from '../../features/workspace-open/open-diary-sync'
import { showWorkspaceHome } from '../../features/workspace-open/workspace-home-navigation'
import { openCompanyWorkspace } from '../../features/company-workspace/company-workspace-commands'
import { CapabilityGrid, type Capability } from './capability-grid'
import { useWorkCapabilities } from './project-mode-grid'
import { workspaceRefKey } from '@shared/workspace-ref'
import './ActivityBar.css'
import React, { useEffect, useRef, useState } from 'react'
import {
  useUIStore,
  useTabStore,
  useCommandStore,
  useFsStore,
  useWorkspaceStore,
} from '../../stores'
import {
  IconChevronDown,
  IconChevronRight,
  IconHome,
  IconRefresh,
  IconSync,
  IconSettings,
  IconConversation,
  IconPencil,
  IconClipboard,
  IconCube,
  IconClock,
  IconDollar,
  IconHeart,
  IconDiet,
  IconMind,
  IconBookmark,
  IconHistory,
  IconNewspaper,
  IconList,
  IconUser,
  IconSend,
} from '../common/Icons'
import { isProjectNavPanel, isViewingProjectNav } from '../../stores/ui-store'
import { isStandardProject } from '../../stores/workspace-store'
import type { ActivityPanel } from '../../types'
import {
  ActivityAffairsIcon,
  ActivityArticlePublishingIcon,
  ActivityBrowserIcon,
  ActivityDataSourcesIcon,
  ActivityFilesIcon,
  ActivityHomeIcon,
  ActivityServicesIcon,
  ActivityStructureIcon,
  ActivityPersonalizationIcon,
  ActivityProductionIcon,
  ActivityProjectsIcon,
  ActivityRolesIcon,
  ActivityScheduledTasksIcon,
  ActivityTerminalIcon,
  ActivityVideoCreationIcon,
  ActivityWebAccountsIcon,
} from './activity-bar-icons'
import { useDiarySyncIndicator } from '../../features/workspace-open/diary-sync-controller'
import { DiaryCalendar } from '../../features/workspace-open/DiaryCalendar'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import type { WorkTaskListItemDto } from '@shared/ipc/work-task'
import type { WorkTaskMode } from '@shared/work-task/work-task-file'
interface ActivityBarItem {
  id: ActivityPanel
  Icon: React.ComponentType<{ size?: number }>
  label: string
  hint?: string
}
const FILE_ENTRY: ActivityBarItem = { id: 'files', Icon: ActivityFilesIcon, label: '文件' }
const COMMON_ENTRIES: ActivityBarItem[] = [
  { id: 'handoffs', Icon: ActivityAffairsIcon, label: '交办' },
  { id: 'bots', Icon: ActivityRolesIcon, label: 'Bot' },
]
const TOOL_ENTRIES: ActivityBarItem[] = [
  { id: 'terminal', Icon: ActivityTerminalIcon, label: '终端记录' },
  { id: 'operations', Icon: ActivityWebAccountsIcon, label: '网站与账号' },
  {
    id: 'scheduled-tasks',
    Icon: ActivityScheduledTasksIcon,
    label: '定时调度',
  },
  { id: 'data-sources', Icon: ActivityDataSourcesIcon, label: '数据源' },
]
/** 工作模式 icons: each 做法 keeps the icon its former tool entry had. */
const WORK_MODE_ICONS: Record<WorkTaskMode, React.ComponentType<{ size?: number }>> = {
  custom: IconList,
  writing: IconPencil,
  publishing: ActivityArticlePublishingIcon,
  'ai-video': ActivityVideoCreationIcon,
  'part-edit': ActivityStructureIcon,
  'board-check': ActivityProductionIcon,
}

/** 日历是否占据快捷入口下方；App 与 ActivityBar 共用，避免重复分隔条。 */
export function useDiarySidebarLayout() {
  const diary = useWorkspaceStore(
    (s) =>
      s.activeWorkspaceRef.kind === 'local' &&
      s.settingsSnapshot?.workspacePath === s.activeWorkspaceRef.path &&
      s.settingsSnapshot.settings.type === 'diary',
  )
  const activeRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const personalPath = useFixedSpacesStore((s) => s.spaces?.personal?.workspacePath)
  const personal = useDiaryNavigation((s) =>
    s.personal?.path === personalPath ? s.personal?.layout : undefined,
  )
  const shown = useUIStore((s) => isViewingProjectNav(s))
  const isPersonal = activeRef.kind === 'local' && activeRef.path === personalPath
  const layout = isPersonal && personal ? personal : defaultSpace
  const showCalendar = diary && shown && (!isPersonal || layout.calendar)
  return { personalPath: isPersonal ? personalPath : null, isPersonal, layout, showCalendar }
}

export function ActivityBar({
  children,
  hasPlanSidebar = false,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { hasPlanSidebar?: boolean } = {}): React.ReactElement {
  return (
    <div
      {...props}
      className={props.className ? 'activity-bar ' + props.className : 'activity-bar'}
    >
      {children ?? <ProjectActivities hasPlanSidebar={hasPlanSidebar} />}
    </div>
  )
}

function ProjectActivities({ hasPlanSidebar }: { hasPlanSidebar: boolean }): React.ReactElement {
  const workspaceType = useWorkspaceStore((s) =>
    s.activeWorkspaceRef.kind === 'local' &&
    s.settingsSnapshot?.workspacePath === s.activeWorkspaceRef.path
      ? s.settingsSnapshot.settings.type
      : 'general',
  )
  const terminalReason = useTerminalReason()
  const diaryPage = useDiaryNavigation((state) => state.page)
  const activeRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const { personalPath, isPersonal, layout, showCalendar } = useDiarySidebarLayout()
  const customRoot = useWorkspaceStore((s) =>
    s.settingsSnapshot?.customSpace ? s.settingsSnapshot.workspacePath : undefined,
  )
  const customNav = useCustomNavigation((s) => s.current)
  const custom = activeRef.kind === 'local' && customRoot === activeRef.path
  const syncIndicator = useDiarySyncIndicator(personalPath)
  const customPages =
    isPersonal &&
    layout !== defaultSpace &&
    JSON.stringify(layout.pages) !== JSON.stringify(defaultSpace.pages)
  const legacy = useUIStore((s) => s.capabilities.legacy)
  const pages: SpacePage[] = isPersonal
    ? layout.pages
    : [
        { id: '今天' },
        { id: '主页' },
        { id: '日记' },
        { id: '计划' },
        { id: '文件' },
        { id: '定时整理', short: '定时' },
      ]
  const activeTab = useTabStore((state) => state.tabs.find((tab) => tab.id === state.activeTabId))
  const lastAffair = useRef<{ path: string; tab: string } | null>(null)
  useEffect(() => {
    if (
      activeRef.kind === 'local' &&
      activeTab &&
      (activeTab.ownerAffair?.affairId ||
        (activeTab.type === 'work-task' && isProjectAffairPath(activeTab.filePath)))
    )
      lastAffair.current = { path: activeRef.path, tab: activeTab.id }
  }, [activeRef, activeTab])
  const activePanel = useUIStore((s) => s.activePanel)
  const sidebarVisible = useUIStore((s) => s.sidebarVisible)
  const agentPanelMode = useUIStore((s) => s.agentPanelMode)
  const setActivePanel = useUIStore((s) => s.setActivePanel)
  const setAgentPanelMode = useUIStore((s) => s.setAgentPanelMode)
  const [scheduledRunCount, setScheduledRunCount] = useState(0)
  const [work, setWork] = useState<{ root: string; items: WorkTaskListItemDto[]; error: boolean }>()
  const [reload, retry] = useState(0)

  // 每个做法未完成 / 等你确认的件数；任务文件经 Studio 变化时刷新。
  useEffect(() => {
    setWork(undefined)
    if (activeRef.kind !== 'local') return
    let disposed = false
    let generation = 0
    const refresh = (): void => {
      const requested = ++generation
      void window.cclinkStudio.workTask
        .list()
        .then((result) => {
          if (!disposed && requested === generation)
            setWork({
              root: activeRef.path,
              items: result.success ? result.data : [],
              error: !result.success || !!result.warning,
            })
        })
        .catch(() => {
          if (!disposed && requested === generation)
            setWork({ root: activeRef.path, items: [], error: true })
        })
    }
    refresh()
    const unsubscribe = window.cclinkStudio.workTask.onChanged((root) => {
      if (root === activeRef.path) refresh()
    })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [activeRef, reload])

  useEffect(() => {
    setScheduledRunCount(0)
    if (activeRef.kind !== 'local') return
    let disposed = false
    let generation = 0
    const refresh = (): void => {
      const requested = ++generation
      void window.cclinkStudio.scheduledTasks
        .inspect(activeRef.path)
        .then((status) => {
          if (!disposed && requested === generation)
            setScheduledRunCount(
              status.tasks.filter(
                (t) => t.latestRun?.status === 'queued' || t.latestRun?.status === 'running',
              ).length,
            )
        })
        .catch(() => {
          if (!disposed && requested === generation) setScheduledRunCount(0)
        })
    }
    refresh()
    const unsubscribe = window.cclinkStudio.scheduledTasks.onChanged((path) => {
      if (path === activeRef.path) refresh()
    })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [activeRef])

  const handleClick = (id: ActivityPanel, fromMenu = false): void => {
    if (id === 'video-creation' && activeRef.kind === 'local') {
      if (agentPanelMode !== 'right') setAgentPanelMode('right', 'user')
      if (
        activeTab?.type === 'media-production' &&
        activeTab.workspaceRef?.kind === 'local' &&
        activeTab.workspaceRef.path === activeRef.path
      )
        useUIStore.getState().showPanel(id)
      else openVideo(activeRef.path)
      return
    }
    if (fromMenu && id === activePanel && sidebarVisible && id !== 'workspace-home') return
    if (id === 'browser') {
      void toggleBrowserPanel()
      return
    }
    if (id === 'workspace-home') {
      void useCommandStore.getState().executeCommand('workspace.home', { source: 'toolbar' })
      return
    }
    if (id === activePanel && sidebarVisible) {
      useUIStore.getState().showProjectNav()
      return
    }
    if (agentPanelMode === 'center') {
      setAgentPanelMode('right', 'user')
      useUIStore.getState().showPanel(id)
    } else setActivePanel(id)
    if (
      id === 'handoffs' &&
      activeRef.kind === 'local' &&
      !activeTab?.ownerAffair &&
      !isProjectAffairPath(activeTab?.filePath)
    ) {
      const last = lastAffair.current
      const tabs = useTabStore.getState()
      if (
        last?.path === activeRef.path &&
        tabs.tabs.some(
          (t) =>
            t.id === last.tab &&
            (t.ownerAffair?.affairId ||
              (t.type === 'work-task' && isProjectAffairPath(t.filePath))),
        )
      )
        tabs.activateTab(last.tab)
    }
    // RemoteFileTree reads its own root on mount.
    if (
      id === 'files' &&
      activeRef.kind === 'local' &&
      activeRef.path === useFsStore.getState().workspacePath
    )
      void useFsStore.getState().refreshWorkspace()
  }

  useDetectRegisteredSite()
  const nav = isProjectNavPanel(activePanel)
  const homeSelected = nav && activeTab?.type === 'workspace-home' && !activeTab.settingsSection
  const fixed = useFixedSpacesStore((s) => s.spaces)
  const hosting = activeRef.kind === 'local' && !isFixedSpacePath(fixed, activeRef.path)
  const projectTools = activeRef.kind === 'remote' || (hosting && workspaceType !== 'diary')
  // Keep the original sidebar sizing for existing custom spaces.
  const standard = useWorkspaceStore(isStandardProject) && hosting
  let gridClass = 'activity-grid'
  if (custom) gridClass += ' project-grid custom-project-grid'
  else if (activeRef.kind !== 'global') {
    gridClass += ' project-grid standard-project-grid'
    if (!standard && activeRef.kind === 'local') gridClass += ' space-grid'
  }
  const entries: Capability[] = []
  const root = activeRef.kind === 'local' ? activeRef.path : undefined
  const jobs = work && work.root === root ? work : undefined
  const modes = useWorkCapabilities(
    root,
    jobs?.items ?? [],
    WORK_MODE_ICONS,
    handleClick,
    workspaceType,
  )
  const { total } = useProjectBlockers()
  const panel = ({ id, Icon, label, hint }: ActivityBarItem): Capability => ({
    id,
    Icon,
    label,
    hint,
    panel: true,
    active: activePanel === id,
    open: (fromMenu) => handleClick(id, fromMenu),
  })
  const hostingEntries: Capability[] = hosting
    ? [
        {
          id: 'apps',
          label: '应用',
          Icon: ActivityProjectsIcon,
          hint: '项目应用',
          recommended: custom,
          active:
            nav &&
            (activeTab?.type === 'workspace-apps' ||
              activeTab?.type === 'workspace-frontend' ||
              (activeTab?.type === 'browser' && isRegisteredSite(activeTab.initialUrl))),
          open: () => openHosting(activeRef.path, 'apps'),
        },
        {
          id: 'cloud-services',
          label: '云服务',
          Icon: IconCloud,
          hint: 'Cloudflare · 查看状态与部署',
          recommended: false,
          legacy: false,
          active: nav && activeTab?.type === 'cloud-services',
          open: () => openHosting(activeRef.path, 'cloud'),
        },
        {
          id: 'services',
          label: '后台',
          Icon: standard || custom ? ActivityServicesIcon : IconCube,
          hint: '后台管理',
          recommended: custom,
          active: nav && activeTab?.type === 'workspace-services',
          open: () => openHosting(activeRef.path, 'services'),
          badge: customNav?.root === activeRef.path && customNav?.state.service?.running && (
            <span className="hosting-running" aria-label="本项目清单服务运行中" />
          ),
        },
      ]
    : []
  const diaryEntry = ({
    id: page,
    label: caption,
    short,
  }: SpacePage | { id: '个性化'; label?: string; short?: string }): Capability => {
    if (page === '文件') return panel(FILE_ENTRY)
    const icons = {
      今天: ActivityProjectsIcon,
      主页: IconHome,
      日记: IconPencil,
      计划: IconClipboard,
      事务: IconHistory,
      科技日报: IconNewspaper,
      定时整理: IconClock,
      财务: IconDollar,
      健康: IconHeart,
      饮食: IconDiet,
      心理: IconMind,
      记忆: IconBookmark,
      Git: IconRefresh,
      个性化: ActivityPersonalizationIcon,
      应用: ActivityProjectsIcon,
    }
    const Icon = icons[page as keyof typeof icons] ?? ActivityProjectsIcon
    const label = caption ?? (page === 'Git' ? '同步' : page)
    const hint = page === 'Git' && isPersonal && syncIndicator.hint
    const selected =
      page === '个性化'
        ? nav && activeTab?.type === 'settings' && activeTab.settingsSection === 'personalization'
        : isProjectNavPanel(activePanel) &&
          activeTab?.type === 'workspace-home' &&
          !activeTab.settingsSection &&
          diaryPage === page
    return {
      id: 'diary:' + page,
      Icon,
      label,
      short,
      active: selected,
      locked: page === 'Git',
      recommended:
        !isPersonal ||
        customPages ||
        page === layout.home ||
        ['今天', '日记', '计划', '记忆'].includes(page),
      hint: hint ? syncIndicator.label : label,
      badge: hint ? <span className="ds-dot" aria-hidden="true" /> : undefined,
      open: () => {
        if (page === '个性化') return showWorkspaceHome(activeRef, 'user', 'personalization')
        if (page === 'Git' && isPersonal) return openDiarySync(activeRef)
        useDiaryNavigation.getState().setPage(page)
        if (page === '今天') handleClick('workspace-home')
        else showWorkspaceHome(activeRef)
      },
    }
  }
  const fixedCompany = workspaceType === 'company' && !hosting && activeRef.kind === 'local'
  const { target, refresh, pending, label: syncLabel } = useProjectTools()
  const switching = useFsStore((s) => !!s.switchingPath || s.loading || s.picking)
  if (workspaceType === 'diary') {
    entries.push(...hostingEntries, ...pages.map(diaryEntry))
    if (isPersonal && !pages.some((p) => p.id === '记忆')) entries.push(diaryEntry({ id: '记忆' }))
  } else {
    entries.push({
      id: 'workspace-home',
      label: '项目首页',
      short: '首页',
      Icon: projectTools ? ActivityHomeIcon : ActivityProjectsIcon,
      active: homeSelected,
      open: () => handleClick('workspace-home'),
    })
    if (hosting && activeRef.kind === 'local') {
      entries.push({
        id: 'app-development',
        Icon: IconMobile,
        label: 'App 开发',
        hint: '查看项目中的产品功能与画面',
        active: nav && activeTab?.type === 'app-development',
        open: () => {
          const ui = useUIStore.getState()
          ui.showPanel('workspace-home')
          ui.setAgentPanelMode('right', 'user')
          ui.showAgentChat()
          useTabStore.getState().openTab({
            type: 'app-development',
            title: 'App 开发',
            icon: '◫',
            workspaceRef: activeRef,
          })
        },
      })
    }
    if (projectTools || (fixedCompany && !legacy)) entries.push(panel(FILE_ENTRY))
    else entries.push(...hostingEntries)
    if (activeRef.kind !== 'global')
      entries.push({
        id: 'progress',
        label: '进度',
        recommended: !fixedCompany,
        Icon: IconHistory,
        hint:
          activeRef.kind === 'remote'
            ? '从项目首页查看研发进度'
            : '进度：项目日志里每件事的目标、进展和计划',
        active: nav && activeTab?.type === 'workspace-progress',
        open: () => showWorkspaceHome(activeRef, 'user', 'progress'),
      })
  }
  if (projectTools)
    entries.push(
      {
        id: 'refresh',
        label: '刷新',
        Icon: IconRefresh,
        locked: true,
        hint: '重新读取项目，不拉取或推送',
        reason: pending || switching ? '项目正在处理' : undefined,
        open: () => void refresh(),
      },
      {
        id: 'sync',
        label: '同步',
        Icon: IconSync,
        locked: true,
        open: () => {},
        direct: (
          <ProjectSyncButton
            key="sync"
            data-capability="sync"
            className="activity-bar-icon"
            aria-label="同步"
            title={'Git 同步 · ' + syncLabel}
            disabled={switching}
          >
            <IconSync size={18} />
            <span className="activity-bar-label">同步</span>
          </ProjectSyncButton>
        ),
      },
      {
        id: 'settings',
        label: '设置',
        Icon: IconSettings,
        locked: true,
        hint: '项目设置',
        active: activeTab?.type === 'settings' && activeTab.settingsSection === 'workspace',
        reason: switching ? '正在切换项目' : undefined,
        open: () => showWorkspaceHome(target.ref, 'user', 'workspace'),
      },
    )
  for (const item of COMMON_ENTRIES)
    entries.push({
      ...panel(item),
      locked: true,
      reason:
        activeRef.kind === 'remote'
          ? item.id === 'bots'
            ? '远程项目暂不支持运行本地 Bot'
            : '远程项目暂不支持运行本地交办'
          : undefined,
      badge:
        activeRef.kind !== 'remote' && item.id === 'handoffs' && total > 0 ? (
          <span className="activity-handoff-dot" aria-hidden="true" title="本项目有交办待处理" />
        ) : undefined,
    })
  if (projectTools)
    entries.push(
      {
        id: 'conversations',
        label: '会话',
        Icon: IconConversation,
        open: () => void runProjectCommand('agent.showConversations'),
      },
      {
        id: 'new-terminal',
        label: '终端',
        Icon: ActivityTerminalIcon,
        hint: '新建项目终端',
        reason: terminalReason,
        open: () => void runProjectCommand('terminal.newTab'),
      },
    )
  if (!projectTools && workspaceType !== 'diary' && !(fixedCompany && !legacy))
    entries.push(panel(FILE_ENTRY))
  entries.push({
    ...panel({ id: 'browser', Icon: ActivityBrowserIcon, label: '浏览器' }),
    recommended: !fixedCompany,
  })
  if (projectTools) entries.push(...hostingEntries)
  if (workspaceType === 'diary' && isPersonal) entries.push(diaryEntry({ id: '个性化' }))
  if (!legacy && workspaceType === 'electronics') {
    modes.sort(
      (a, b) =>
        Number(b.id === 'product-shape' || b.id === 'production') -
        Number(a.id === 'product-shape' || a.id === 'production'),
    )
  }
  if (!fixedCompany || legacy) entries.push(...modes)
  if (workspaceType === 'company') {
    for (const [section, label, short, Icon] of [
      ['projects', '业务项目', '项目', IconList],
      ['promote', '推广', '推广', IconSend],
      ['customers', '客户与售后', '客户', IconUser],
      ['finance', '公司账目', '账目', IconDollar],
    ] as const) {
      const current = activeTab?.companyWorkspace?.section
      const selected =
        nav &&
        (activeTab?.type === 'company-accounts'
          ? section === 'finance'
          : activeTab?.type === 'article-publishing'
            ? section === 'promote'
            : activeTab?.type === 'company-workspace' &&
              (current === 'operations' ? 'promote' : current) === section)
      entries.push({
        id: 'company:' + section,
        label,
        short,
        Icon,
        active: selected,
        open: () => openCompanyWorkspace(section),
      })
    }
  }
  if (fixedCompany && !legacy)
    entries.push(
      ...modes.map((item) => (item.id === 'writing' ? { ...item, recommended: false } : item)),
    )
  if (activeRef.kind === 'remote') {
    for (const [id, label, Icon] of [
      ['app-development', 'App 开发', IconMobile],
      ['apps', '应用', ActivityProjectsIcon],
      ['product-shape', '结构设计', ActivityStructureIcon],
      ['services', '后台', ActivityServicesIcon],
      ['cloud-services', '云服务', IconCloud],
      ['scheduled-tasks', '定时调度', ActivityScheduledTasksIcon],
      ['longterm', '周期值守', IconClock],
    ] as const)
      entries.push({
        id,
        label,
        Icon,
        reason: '需要本地项目',
        legacy: false,
        recommended: false,
        open: () => {},
      })
  }
  for (const item of TOOL_ENTRIES) {
    if ((workspaceType === 'diary' || activeRef.kind === 'remote') && item.id === 'scheduled-tasks')
      continue
    entries.push({
      ...panel(item),
      legacy: false,
      recommended: false,
      badge:
        item.id === 'scheduled-tasks' && scheduledRunCount > 0 ? (
          <span
            className="activity-bar-badge"
            role="status"
            aria-label={scheduledRunCount + ' 个任务排队或运行中'}
          >
            {scheduledRunCount > 99 ? '99+' : scheduledRunCount}
          </span>
        ) : undefined,
    })
  }
  if (root)
    entries.push({
      ...panel({ id: 'longterm', label: '周期值守', Icon: IconClock }),
      legacy: false,
      recommended: false,
    })
  const showPlans =
    workspaceType === 'diary' &&
    (diaryPage === '计划' || (isPersonal && diaryPage === '记忆')) &&
    homeSelected &&
    sidebarVisible
  return (
    <>
      <div className="activity-bar-main">
        <CapabilityGrid
          key={workspaceRefKey(activeRef)}
          entries={entries}
          root={root}
          note={
            activeRef.kind === 'remote'
              ? '本地 Bot、交办、App 开发、应用、后台、云服务、工作模式、定时调度和周期值守需要本地项目。'
              : undefined
          }
          className={gridClass}
          retry={jobs?.error ? () => retry((n) => n + 1) : undefined}
        />
      </div>
      {(showCalendar || hasPlanSidebar) && (
        <SidebarHeightSash key={workspaceRefKey(activeRef)} pane="shortcuts" />
      )}
      {(showPlans || showCalendar) && (
        <div className="activity-below">
          {showPlans && activeRef.kind === 'local' && (
            <PlanSidebarSlot workspace={activeRef.path} />
          )}
          {showCalendar && (
            <details
              key={showPlans ? 'plans' : 'calendar'}
              open={!showPlans}
              className="activity-calendar"
            >
              <summary>
                <IconChevronRight size={12} className="calendar-collapsed" />
                <IconChevronDown size={12} className="calendar-expanded" />
                日历
              </summary>
              <DiaryCalendar />
            </details>
          )}
        </div>
      )}
    </>
  )
}
