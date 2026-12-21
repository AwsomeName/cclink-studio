import { useProjectBlockers } from '../../features/owner/owner-signals'
import {
  useRegisteredSite,
  visitProjectPage,
  useDetectRegisteredSite,
} from '../../features/personal-app/RegisteredApplication'
import { openHosting } from '../../features/personal-app/hosting-navigation'
import { toggleBrowserPanel } from '../../features/browser/toggle-browser-panel'
import { useCustomNavigation } from '../../features/personal-app/custom-navigation'
import type { SpacePage } from '@shared/personal-space'
import {
  defaultSpace,
  useDiaryNavigation,
} from '../../features/workspace-open/personal-diary-navigation'
import { PlanSidebarSlot } from '../../features/space-host/plan-sidebar'
import { showWorkspaceHome } from '../../features/workspace-open/workspace-home-navigation'
import { openCompanyWorkspace } from '../../features/company-workspace/company-workspace-commands'
import { ActivityButton, EntryMenu } from './activity-entry'
import { ProjectModeGrid } from './project-mode-grid'
export { ActivityButton } from './activity-entry'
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
  IconTool,
  IconList,
  IconUser,
  IconSend,
} from '../common/Icons'
import { isProjectNavPanel } from '../../stores/ui-store'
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
import { DiaryCalendar } from '../../features/workspace-open/DiaryCalendar'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import { countWorkByMode, type WorkModeCounts } from '../../features/work-task/work-modes'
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

export function ActivityMore({
  children,
  active = false,
}: {
  children: React.ReactNode
  active?: boolean
}) {
  return (
    <EntryMenu
      label="更多"
      className="activity-more"
      active={active}
      trigger={
        <>
          <IconTool size={18} />
          <span className="activity-bar-label">更多</span>
        </>
      }
    >
      {children}
    </EntryMenu>
  )
}

export function ActivityGrid({
  children,
  className = 'activity-grid',
  label = '项目功能',
}: {
  children: React.ReactNode
  className?: string
  label?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const grid = ref.current
    if (!grid?.classList.contains('project-grid')) return
    // Custom homepages scroll the whole activity bar. Spaces with a calendar or
    // company shortcuts scroll only their grid.
    const viewport = grid.classList.contains('custom-project-grid')
      ? grid.closest<HTMLElement>('.activity-bar')
      : grid
    if (!viewport) return
    // Follow the selected tile on reflow without scrolling the whole sidebar or
    // fighting manual scrolling. An open menu keeps its trigger in view.
    const reveal = () => {
      if (viewport.scrollHeight <= viewport.clientHeight || !viewport.clientHeight) return
      const tile = grid.querySelector('[aria-expanded="true"]') ?? grid.querySelector('.active')
      if (!tile) return
      const box = viewport.getBoundingClientRect()
      const item = tile.getBoundingClientRect()
      if (item.top < box.top) viewport.scrollTop += item.top - box.top
      else if (item.bottom > box.bottom) viewport.scrollTop += item.bottom - box.bottom
    }
    const resize = new ResizeObserver(reveal)
    resize.observe(grid)
    if (viewport !== grid) resize.observe(viewport)
    const changes = new MutationObserver((records) => {
      // Updating a count or a waiting dot must not undo a user's scroll.
      if (
        records.some(
          ({ target, type }) =>
            target === grid || (type === 'attributes' && target.parentElement === grid),
        )
      )
        reveal()
    })
    changes.observe(grid, {
      childList: true,
      subtree: true,
      attributeFilter: ['class', 'aria-expanded'],
    })
    return () => {
      resize.disconnect()
      changes.disconnect()
    }
  }, [className])
  return (
    <div ref={ref} className={className} role="group" aria-label={label}>
      {children}
    </div>
  )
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

function HandoffIndicator() {
  const { total } = useProjectBlockers()
  return total ? (
    <span className="activity-handoff-dot" aria-hidden="true" title="本项目有交办待处理" />
  ) : null
}

function ProjectActivities(): React.ReactElement {
  const workspaceType = useWorkspaceStore(
    (state) => state.settingsSnapshot?.settings.type ?? 'general',
  )
  const diaryPage = useDiaryNavigation((state) => state.page)
  const activeRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const personalPath = useFixedSpacesStore((state) => state.spaces?.personal?.workspacePath)
  const customRoot = useWorkspaceStore((s) =>
    s.settingsSnapshot?.customSpace ? s.settingsSnapshot.workspacePath : undefined,
  )
  const customNav = useCustomNavigation((s) => s.current)
  const custom = activeRef.kind === 'local' && customRoot === activeRef.path
  const isPersonal = activeRef.kind === 'local' && activeRef.path === personalPath
  const personal = useDiaryNavigation((state) => state.personal)
  const layout =
    isPersonal && personal && personal.path === personalPath ? personal.layout : defaultSpace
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
    if (activeRef.kind === 'local' && activeTab?.ownerAffair?.affairId)
      lastAffair.current = { path: activeRef.path, tab: activeTab.id }
  }, [activeRef, activeTab])
  const activePanel = useUIStore((s) => s.activePanel)
  const sidebarVisible = useUIStore((s) => s.sidebarVisible)
  const agentPanelMode = useUIStore((s) => s.agentPanelMode)
  const setActivePanel = useUIStore((s) => s.setActivePanel)
  const setAgentPanelMode = useUIStore((s) => s.setAgentPanelMode)
  const [scheduledRunCount, setScheduledRunCount] = useState(0)
  const [workCounts, setWorkCounts] = useState<WorkModeCounts | null>(null)

  // 每个做法未完成 / 等你确认的件数；任务文件经 Studio 变化时刷新。
  useEffect(() => {
    setWorkCounts(null)
    if (activeRef.kind !== 'local') return
    let disposed = false
    let generation = 0
    const refresh = (): void => {
      const requested = ++generation
      void window.cclinkStudio.workTask
        .list()
        .then((result) => {
          if (!disposed && requested === generation)
            setWorkCounts(result.success && !result.warning ? countWorkByMode(result.data) : null)
        })
        .catch(() => undefined)
    }
    refresh()
    const unsubscribe = window.cclinkStudio.workTask.onChanged((root) => {
      if (root === activeRef.path) refresh()
    })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [activeRef])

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

  const handleClick = (id: ActivityPanel): void => {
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
    if (id === 'handoffs' && activeRef.kind === 'local' && !activeTab?.ownerAffair) {
      const last = lastAffair.current
      const tabs = useTabStore.getState()
      if (
        last?.path === activeRef.path &&
        tabs.tabs.some((t) => t.id === last.tab && t.ownerAffair?.affairId)
      )
        tabs.activateTab(last.tab)
    }
    if (id === 'files') void useFsStore.getState().refreshWorkspace()
  }

  useDetectRegisteredSite()
  const site = useRegisteredSite()
  const nav = isProjectNavPanel(activePanel)
  const homeSelected = nav && activeTab?.type === 'workspace-home' && !activeTab.settingsSection
  const companyPath = useFixedSpacesStore((s) => s.spaces?.company?.workspacePath)
  const hosting = activeRef.kind === 'local' && !isPersonal && activeRef.path !== companyPath
  // A custom homepage changes the page shortcuts, not the project's work modes.
  const standard = useWorkspaceStore(isStandardProject) && hosting
  let gridClass = 'activity-grid'
  if (custom) gridClass += ' project-grid custom-project-grid'
  else if (activeRef.kind === 'local') {
    gridClass += ' project-grid standard-project-grid'
    if (!standard) gridClass += ' space-grid'
  }
  const entries = hosting && (
    <>
      <button
        type="button"
        className={
          'activity-bar-icon ' +
          (nav &&
          (activeTab?.type === 'workspace-apps' ||
            activeTab?.type === 'workspace-frontend' ||
            (activeTab?.id === site?.tabId && !!site?.tabId))
            ? 'active'
            : '')
        }
        aria-label="应用"
        title="项目应用"
        onClick={() => openHosting(activeRef.path, 'apps')}
      >
        <ActivityProjectsIcon size={18} />
        应用
      </button>
      <button
        type="button"
        className={
          'activity-bar-icon ' + (nav && activeTab?.type === 'workspace-services' ? 'active' : '')
        }
        aria-label="后台"
        title="后台管理"
        onClick={() => openHosting(activeRef.path, 'services')}
      >
        {standard ? <ActivityServicesIcon size={18} /> : <IconCube size={18} />}
        后台
        {customNav?.root === activeRef.path && customNav?.state.service?.running && (
          <span className="hosting-running" aria-label="本项目清单服务运行中" />
        )}
      </button>
    </>
  )
  const progressSelected = nav && activeTab?.type === 'workspace-progress'
  const moreTools = TOOL_ENTRIES.filter(
    (item) => workspaceType !== 'diary' || item.id !== 'scheduled-tasks',
  )
  const renderItem = ({ id, Icon, label, hint }: ActivityBarItem) => (
    <ActivityButton
      Icon={Icon}
      label={label}
      key={id}
      active={activePanel === id}
      onClick={() => handleClick(id)}
      aria-pressed={activePanel === id}
      title={hint ?? label}
      contextId={id}
    >
      {id === 'handoffs' && <HandoffIndicator />}
      {id === 'scheduled-tasks' && scheduledRunCount > 0 && (
        <span
          className="activity-bar-badge"
          role="status"
          aria-label={`${scheduledRunCount} 个任务排队或运行中`}
        >
          {scheduledRunCount > 99 ? '99+' : scheduledRunCount}
        </span>
      )}
    </ActivityButton>
  )
  const renderDiaryPage = ({
    id: page,
    label: caption,
    short,
  }: SpacePage | { id: '个性化'; label?: string; short?: string }) => {
    if (page === '文件') return renderItem(FILE_ENTRY)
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
    const selected =
      page === '个性化'
        ? nav && activeTab?.type === 'settings' && activeTab.settingsSection === 'personalization'
        : isProjectNavPanel(activePanel) &&
          activeTab?.type === 'workspace-home' &&
          !activeTab.settingsSection &&
          diaryPage === page
    return (
      <button
        key={page}
        aria-label={label}
        title={label}
        aria-current={selected ? 'page' : undefined}
        className={`activity-bar-icon ${selected ? 'active' : ''}`}
        onClick={() => {
          if (page === '个性化') {
            showWorkspaceHome(activeRef, 'user', 'personalization')
            return
          }
          useDiaryNavigation.getState().setPage(page)
          if (page === '今天') handleClick('workspace-home')
          else showWorkspaceHome(activeRef)
        }}
      >
        <Icon size={18} />
        {short ?? label}
      </button>
    )
  }
  const showPlans =
    workspaceType === 'diary' && diaryPage === '计划' && homeSelected && sidebarVisible
  return (
    <>
      <div className="activity-bar-main">
        <ActivityGrid className={gridClass}>
          {site ? (
            <>
              <button
                className={
                  'activity-bar-icon ' + (homeSelected && site.page === 'home' ? 'active' : '')
                }
                title="项目首页"
                aria-label="项目首页"
                onClick={() => visitProjectPage(site, 'home')}
              >
                {standard ? <ActivityHomeIcon size={18} /> : <IconHome size={18} />}
                首页
              </button>
              {entries}
              <button
                className={'activity-bar-icon ' + (progressSelected ? 'active' : '')}
                title="进度"
                onClick={() => showWorkspaceHome(activeRef, 'user', 'progress')}
              >
                <IconClock size={18} />
                进度
              </button>
            </>
          ) : custom ? (
            <>
              {entries}
              {(customNav?.root === customRoot && customNav?.state.mode === 'live'
                ? customNav.state.layout?.pages
                : undefined
              )?.map((p) => (
                <button
                  type="button"
                  className={
                    'activity-bar-icon ' +
                    (homeSelected && customNav?.state.page === p.id ? 'active' : '')
                  }
                  key={p.id}
                  title={p.label}
                  onClick={() => {
                    showWorkspaceHome(activeRef)
                    customNav?.go(p.id)
                  }}
                >
                  <ActivityProjectsIcon size={18} />
                  {p.short ?? p.label}
                </button>
              )) ?? (
                <button
                  type="button"
                  className="activity-bar-icon"
                  onClick={() => showWorkspaceHome(activeRef)}
                >
                  <ActivityProjectsIcon size={18} />
                  首页
                </button>
              )}
              <button
                type="button"
                className="activity-bar-icon"
                onClick={() => showWorkspaceHome(activeRef, 'user', 'personalization')}
              >
                <ActivityProjectsIcon size={18} />
                个性化
              </button>
            </>
          ) : workspaceType === 'diary' ? (
            <>
              {entries}
              {pages.map(renderDiaryPage)}
            </>
          ) : (
            <>
              <button
                className={`activity-bar-icon ${homeSelected ? 'active' : ''}`}
                aria-label="项目首页"
                title="项目首页"
                aria-current={homeSelected ? 'page' : undefined}
                onClick={() => {
                  handleClick('workspace-home')
                }}
              >
                {standard ? <ActivityHomeIcon size={18} /> : <ActivityProjectsIcon size={18} />}
                首页
              </button>
              {entries}
              {activeRef.kind === 'local' && (
                <button
                  className={`activity-bar-icon ${progressSelected ? 'active' : ''}`}
                  aria-label="进度"
                  aria-current={progressSelected ? 'page' : undefined}
                  title="进度：项目日志里每件事的目标、进展和计划"
                  onClick={() => {
                    showWorkspaceHome(activeRef, 'user', 'progress')
                  }}
                >
                  <IconHistory size={18} />
                  进度
                </button>
              )}
            </>
          )}
          {COMMON_ENTRIES.map(renderItem)}
          {(custom || workspaceType !== 'diary') && renderItem(FILE_ENTRY)}
          {renderItem({ id: 'browser', Icon: ActivityBrowserIcon, label: '浏览器' })}
          {workspaceType === 'diary' && isPersonal && renderDiaryPage({ id: '个性化' })}
          {site && custom && (
            <>
              {customNav?.root === customRoot && customNav?.state.mode === 'live' ? (
                customNav.state.layout?.pages.map((p) => (
                  <button
                    key={p.id}
                    className="activity-bar-icon"
                    title={p.label}
                    onClick={() => {
                      visitProjectPage(site, 'custom')
                      customNav.go(p.id)
                    }}
                  >
                    <IconList size={18} />
                    {p.short ?? p.label}
                  </button>
                ))
              ) : (
                <button
                  className="activity-bar-icon"
                  onClick={() => visitProjectPage(site, 'custom')}
                >
                  <IconList size={18} />
                  空间
                </button>
              )}
              <button
                className="activity-bar-icon"
                onClick={() => showWorkspaceHome(activeRef, 'user', 'personalization')}
              >
                <ActivityPersonalizationIcon size={18} />
                个性化
              </button>
            </>
          )}
          {activeRef.kind === 'local' && (
            <ProjectModeGrid
              key={activeRef.path}
              root={activeRef.path}
              counts={workCounts}
              icons={WORK_MODE_ICONS}
              onSelect={handleClick}
            />
          )}
          <ActivityMore active={moreTools.some((item) => item.id === activePanel)}>
            {moreTools.map(renderItem)}
          </ActivityMore>
        </ActivityGrid>
        {workspaceType === 'company' && (
          <div className="activity-grid company-grid" role="group" aria-label="公司经营">
            {(
              [
                ['projects', '业务项目', IconList],
                ['promote', '推广', IconSend],
                ['customers', '客户与售后', IconUser],
                ['finance', '公司账目', IconDollar],
              ] as const
            ).map(([section, label, Icon]) => {
              const current = activeTab?.companyWorkspace?.section
              const selected =
                nav &&
                (activeTab?.type === 'company-accounts'
                  ? section === 'finance'
                  : activeTab?.type === 'article-publishing'
                    ? section === 'promote'
                    : activeTab?.type === 'company-workspace' &&
                      (current === 'operations' ? 'promote' : current) === section)
              return (
                <button
                  key={section}
                  aria-label={label}
                  title={label}
                  aria-pressed={selected}
                  className={`activity-bar-icon ${selected ? 'active' : ''}`}
                  onClick={() => openCompanyWorkspace(section)}
                >
                  <Icon size={18} />
                  {
                    { projects: '项目', promote: '推广', customers: '客户', finance: '账目' }[
                      section
                    ]
                  }
                </button>
              )
            })}
          </div>
        )}
      </div>
      {showPlans && activeRef.kind === 'local' && <PlanSidebarSlot workspace={activeRef.path} />}
      {workspaceType === 'diary' && (!isPersonal || layout.calendar) && sidebarVisible && nav && (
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
    </>
  )
}
