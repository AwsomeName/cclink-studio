import { CompanySidebar } from '../../features/company-workspace/CompanySidebar'
import { CompanyProductShortcuts } from '../../features/company-workspace/DashboardPanel'
import { activateAssets } from '../../features/promotion/asset-library'
import { promotionStages } from '../../features/promotion/promotion-stages'
import { isProjectAffairPath } from '@shared/project-affair/project-affair'
import { IconMobile } from '../common/Icons'
import { openVideo } from '../../features/media-production/video-navigation'
import {
  runProjectCommand,
  showProjectFiles,
  useTerminalReason,
} from '../../features/workspace-open/project-tools'
import { frontendTab } from '../../features/hosting/frontend-tab'
import { useProjectBlockers } from '../../features/project-affair/project-blockers'
import { usePublishingHistory } from '../../features/article-publishing/publishing-history'
import { useProjectNavigationScope } from '../../features/workspace-open/use-project-navigation-scope'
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
import { openDiarySync } from '../../features/workspace-open/open-diary-sync'
import {
  showDefaultWorkspaceHome,
  showWorkspaceHome,
} from '../../features/workspace-open/workspace-home-navigation'
import { openCompanyWorkspace } from '../../features/company-workspace/company-workspace-commands'
import { hasDiarySchedule } from '../../stores/capability-layout'
import { CapabilityGrid, type Capability } from './capability-grid'
import { useWorkCapabilities } from './project-mode-grid'
import { workspaceRefKey } from '@shared/workspace-ref'
import './ActivityBar.css'
import React, { useEffect, useRef, useState } from 'react'
import { useUIStore, useTabStore, useCommandStore, useWorkspaceStore } from '../../stores'
import {
  IconChevronDown,
  IconChevronRight,
  IconHome,
  IconRefresh,
  IconPencil,
  IconClipboard,
  IconCube,
  IconClock,
  IconDollar,
  IconHeart,
  IconDiet,
  IconMind,
  IconHistory,
  IconNewspaper,
  IconList,
  IconUser,
  IconSend,
} from '../common/Icons'
import { useAppPageStore } from '../../stores/app-page-store'
import { isProjectNavPanel, isViewingProjectNav } from '../../stores/ui-store'
import { isStandardProject } from '../../stores/workspace-store'
import type { ActivityPanel } from '../../types'
import {
  ActivityAffairsIcon,
  ActivityBrowserIcon,
  ActivityDataSourcesIcon,
  ActivityFilesIcon,
  ActivityServicesIcon,
  ActivityStructureIcon,
  ActivityPersonalizationIcon,
  ActivityProductionIcon,
  ActivityProjectsIcon,
  ActivityPromotionIcon,
  ActivityScheduledTasksIcon,
  ActivityTerminalIcon,
  ActivityVideoCreationIcon,
  ActivityWebAccountsIcon,
} from './activity-bar-icons'
import { useDiarySyncIndicator } from '../../features/workspace-open/diary-sync-controller'
import { DiaryCalendar } from '../../features/workspace-open/DiaryCalendar'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import type { WorkTaskListItemDto } from '@shared/ipc/work-task'
import type { WorkModeEntry } from '../../features/work-task/work-modes'
interface ActivityBarItem {
  id: ActivityPanel
  Icon: React.ComponentType<{ size?: number }>
  label: string
  hint?: string
}
const FILE_ENTRY: ActivityBarItem = { id: 'files', Icon: ActivityFilesIcon, label: '文件' }
const HANDOFF_ENTRY: ActivityBarItem = { id: 'handoffs', Icon: ActivityAffairsIcon, label: '交办' }
const TOOL_ENTRIES: ActivityBarItem[] = [
  { id: 'terminal', Icon: ActivityTerminalIcon, label: '终端记录' },
  { id: 'operations', Icon: ActivityWebAccountsIcon, label: '网站与账号' },
  {
    id: 'scheduled-tasks',
    Icon: ActivityScheduledTasksIcon,
    label: '定时任务',
  },
  { id: 'data-sources', Icon: ActivityDataSourcesIcon, label: '数据源' },
]
/** 工作模式 icons: each 做法 keeps the icon its former tool entry had. */
const WORK_MODE_ICONS: Record<WorkModeEntry['mode'], React.ComponentType<{ size?: number }>> = {
  custom: IconList,
  writing: IconPencil,
  'ai-video': ActivityVideoCreationIcon,
  'part-edit': ActivityStructureIcon,
  'board-check': ActivityProductionIcon,
}

/** App 与 ActivityBar 共用日历显示条件，决定会话区是否填满剩余空间。 */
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
  ...props
}: React.HTMLAttributes<HTMLDivElement> = {}): React.ReactElement {
  return (
    <div
      {...props}
      className={props.className ? 'activity-bar ' + props.className : 'activity-bar'}
    >
      {children ?? <ProjectActivities />}
    </div>
  )
}

function ProjectActivities(): React.ReactElement {
  const { activeRef, workspaceType, fixed, projectRef } = useProjectNavigationScope()
  const terminalReason = useTerminalReason()
  const diaryDefault = useDiaryNavigation((state) => state.defaultPage)
  const diaryPage = useDiaryNavigation((state) => state.page)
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
      activeTab.type === 'work-task' &&
      isProjectAffairPath(activeTab.filePath)
    )
      lastAffair.current = { path: activeRef.path, tab: activeTab.id }
  }, [activeRef, activeTab])
  const activePanel = useUIStore((s) => s.activePanel)
  const sidebarVisible = useUIStore((s) => s.sidebarVisible)
  const agentPanelMode = useUIStore((s) => s.agentPanelMode)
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

  const handleClick = (id: ActivityPanel, destination?: 'existing-work'): void => {
    if (id === 'promotion-assets' && projectRef) return activateAssets(projectRef)
    if (id === 'video-creation' && activeRef.kind === 'local' && !destination) {
      if (agentPanelMode !== 'right') setAgentPanelMode('right', 'user')
      if (
        activeTab?.type === 'media-production' &&
        activeTab.workspaceRef?.kind === 'local' &&
        activeTab.workspaceRef.path === activeRef.path
      )
        useUIStore.getState().showPanel(id, 'user')
      else openVideo(activeRef.path)
      return
    }
    if (id === activePanel && sidebarVisible) return
    if (id === 'browser') {
      void toggleBrowserPanel()
      return
    }
    if (id === 'workspace-home') {
      void useCommandStore.getState().executeCommand('workspace.home', { source: 'toolbar' })
      return
    }
    if (agentPanelMode === 'center') setAgentPanelMode('right', 'user')
    if (id === 'files') return showProjectFiles()
    useUIStore.getState().showPanel(id, 'user')
    if (
      id === 'handoffs' &&
      activeRef.kind === 'local' &&
      !isProjectAffairPath(activeTab?.filePath)
    ) {
      const last = lastAffair.current
      const tabs = useTabStore.getState()
      if (
        last?.path === activeRef.path &&
        tabs.tabs.some(
          (t) => t.id === last.tab && t.type === 'work-task' && isProjectAffairPath(t.filePath),
        )
      )
        tabs.activateTab(last.tab)
    }
  }

  useDetectRegisteredSite()
  const nav = isProjectNavPanel(activePanel)
  const homeSelected = nav && activeTab?.type === 'workspace-home' && !activeTab.settingsSection
  const hosting = activeRef.kind === 'local' && !fixed
  const projectTools = activeRef.kind === 'remote' || (hosting && workspaceType !== 'diary')
  const standard = useWorkspaceStore(isStandardProject) && hosting
  const standardGeneral = standard && workspaceType === 'general'
  const entries: Capability[] = []
  const root = activeRef.kind === 'local' ? activeRef.path : undefined
  const jobs = work && work.root === root ? work : undefined
  const modes = useWorkCapabilities(
    activeRef,
    jobs?.items ?? [],
    WORK_MODE_ICONS,
    handleClick,
    workspaceType,
    standardGeneral,
  )
  const { total } = useProjectBlockers()
  const { pending } = usePublishingHistory()
  const panel = ({ id, Icon, label, hint }: ActivityBarItem): Capability => ({
    id,
    Icon,
    label,
    hint,
    panel: true,
    active: activePanel === id,
    open: () => handleClick(id),
  })
  const hostingEntries: Capability[] = hosting
    ? [
        {
          id: 'frontend-hosting',
          label: '前端',
          Icon: ActivityProjectsIcon,
          hint: 'HTML 页面与网址',
          active:
            activePanel === 'frontend-hosting' ||
            (nav && !!activeTab && frontendTab(activeTab, activeRef.path)),
          open: () => openHosting(activeRef.path, 'frontend'),
        },
        {
          id: 'backend-hosting',
          label: '后端',
          Icon: standard || custom ? ActivityServicesIcon : IconCube,
          hint: 'Cloudflare 与本机后台服务',
          active:
            activePanel === 'backend-hosting' || (nav && activeTab?.type === 'backend-hosting'),
          open: () => openHosting(activeRef.path, 'cloud'),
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
          !diaryDefault &&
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
        ['今天', '日记', '计划'].includes(page),
      hint: hint ? syncIndicator.label : label,
      badge: hint ? <span className="ds-dot" aria-hidden="true" /> : undefined,
      open: () => {
        if (page === '记忆') return useAppPageStore.getState().openMemory()
        if (page === '个性化') return showWorkspaceHome(activeRef, 'user', 'personalization')
        if (page === 'Git' && isPersonal) return openDiarySync(activeRef)
        useDiaryNavigation.getState().setPage(page)
        showWorkspaceHome(activeRef)
      },
    }
  }
  const boundCompany = useFixedSpacesStore(
    (s) =>
      activeRef.kind === 'local' &&
      s.spaces?.company?.workspacePath === activeRef.path &&
      s.spaces.company.requireCompanyData !== false,
  )
  const fixedCompany = workspaceType === 'company' && !hosting && activeRef.kind === 'local'
  if (workspaceType === 'diary') {
    entries.push(...pages.filter((p) => p.id !== '记忆').map(diaryEntry), ...hostingEntries)
  } else {
    if (hosting && activeRef.kind === 'local') {
      entries.push({
        id: 'app-development',
        Icon: IconMobile,
        label: 'App 开发',
        recommended: !standardGeneral,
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
        recommended: !standardGeneral && !fixedCompany,
        Icon: IconHistory,
        hint:
          activeRef.kind === 'remote'
            ? '从项目首页查看研发进度'
            : '进度：项目日志里每件事的目标、进展和计划',
        active: nav && activeTab?.type === 'workspace-progress',
        open: () => showWorkspaceHome(activeRef, 'user', 'progress'),
      })
  }
  entries.push({
    ...panel(HANDOFF_ENTRY),
    locked: true,
    waiting: total,
    reason: activeRef.kind === 'remote' ? '远程项目暂不支持运行本地交办' : undefined,
    badge:
      activeRef.kind !== 'remote' && total > 0 ? (
        <span className="activity-handoff-dot" aria-hidden="true" title="本项目有交办待处理" />
      ) : undefined,
  })
  if (projectTools)
    entries.push({
      id: 'new-terminal',
      label: '终端',
      Icon: ActivityTerminalIcon,
      hint: '新建项目终端',
      actionOnly: true,
      reason: terminalReason,
      open: () => void runProjectCommand('terminal.newTab'),
    })
  if (!projectTools && workspaceType !== 'diary' && !(fixedCompany && !legacy))
    entries.push(panel(FILE_ENTRY))
  entries.push({
    ...panel({ id: 'browser', Icon: ActivityBrowserIcon, label: '浏览器' }),
    recommended: !fixedCompany,
  })
  if (projectRef) {
    const icons = {
      assets: ActivityFilesIcon,
      topics: IconClock,
      drafts: IconPencil,
      publish: ActivityPromotionIcon,
    }
    for (const { id, panelId, name, label } of promotionStages)
      entries.push({
        ...panel({ id: panelId, Icon: icons[id], label: name, hint: label }),
        recommended: false,
        legacy: false,
        badge:
          id === 'publish' && pending ? (
            <span
              className="activity-bar-badge"
              role="status"
              aria-label={pending + ' 项投稿待我处理'}
            >
              {pending > 99 ? '99+' : pending}
            </span>
          ) : undefined,
      })
  }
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
  if (activeRef.kind === 'local' && (workspaceType === 'company' || boundCompany))
    entries.push(
      panel({
        id: 'company-dashboards',
        Icon: ActivityProjectsIcon,
        label: '看板',
        hint: '固定产品与托管服务',
      }),
    )
  if (fixedCompany && !legacy)
    entries.push(
      ...modes.map((item) => (item.id === 'writing' ? { ...item, recommended: false } : item)),
    )
  if (activeRef.kind === 'remote') {
    for (const [id, label, Icon] of [
      ['app-development', 'App 开发', IconMobile],
      ['frontend-hosting', '前端', ActivityProjectsIcon],
      ['product-shape', '结构设计', ActivityStructureIcon],
      ['backend-hosting', '后端', ActivityServicesIcon],
      ['scheduled-tasks', '定时任务', ActivityScheduledTasksIcon],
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
    if (item.id === 'scheduled-tasks' && (activeRef.kind === 'remote' || hasDiarySchedule(entries)))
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
  const showPlans =
    workspaceType === 'diary' && diaryPage === '计划' && homeSelected && sidebarVisible
  return (
    <>
      <CapabilityGrid
        key={workspaceRefKey(activeRef)}
        entries={entries}
        root={root}
        note={
          activeRef.kind === 'remote'
            ? '能力页面只读，新建与定制由远端 Agent 执行。交办、App 开发、前端、后端、定时任务需要本地项目。'
            : undefined
        }
        terminalActive={activeTab?.type === 'terminal'}
        defaultHint={
          workspaceType === 'diary' ? '普通模式 · 空间首页' : '普通模式 · 首页与项目会话'
        }
        openDefault={() => {
          if (activeRef.kind === 'global') {
            void useCommandStore.getState().executeCommand('workspace.home', { source: 'toolbar' })
            return
          }
          showDefaultWorkspaceHome(activeRef)
        }}
        retry={jobs?.error ? () => retry((n) => n + 1) : undefined}
      />
      {fixedCompany && activeRef.kind === 'local' && (
        <>
          <CompanyProductShortcuts key={activeRef.path} workspaceRef={activeRef} />
          <CompanySidebar />
        </>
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
