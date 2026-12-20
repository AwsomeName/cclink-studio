import { useProjectBlockers } from '../../features/owner/owner-signals'
import { ReviewEntries, useReviewPanels } from '../../features/work-task/custom/mode-library'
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
import { FloatingSurface } from '../common/FloatingSurface'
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
import type { ActivityPanel } from '../../types'
import {
  ActivityAffairsIcon,
  ActivityArticlePublishingIcon,
  ActivityBrowserIcon,
  ActivityDataSourcesIcon,
  ActivityFilesIcon,
  ActivityPersonalizationIcon,
  ActivityProductionIcon,
  ActivityProjectsIcon,
  ActivityRolesIcon,
  ActivityScheduledTasksIcon,
  ActivityTerminalIcon,
  ActivityVideoCreationIcon,
  ActivityWebAccountsIcon,
} from './activity-bar-icons'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { DiaryCalendar } from '../../features/workspace-open/DiaryCalendar'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import {
  countWorkByMode,
  DEFAULT_WORK_MODES,
  type WorkModeCount,
  type WorkModeEntry,
} from '../../features/work-task/work-modes'
import type { WorkTaskMode } from '@shared/work-task/work-task-file'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'

interface ActivityBarItem {
  id: ActivityPanel
  Icon: React.ComponentType<{ size?: number }>
  label: string
  hint?: string
  badge?: React.ReactNode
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
  'part-edit': IconCube,
  'board-check': ActivityProductionIcon,
}

function EntryMenu({
  label,
  trigger,
  active,
  children,
  className,
}: {
  label: string
  trigger: React.ReactNode
  active: boolean
  children: React.ReactNode
  className: string
}): React.ReactElement {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const close = () => {
    setOpen(false)
    anchor.current?.focus()
  }
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={`activity-bar-icon ${className} ${active ? 'active' : ''}`}
        title={label}
        aria-label={label}
        aria-pressed={active}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
          }
        }}
      >
        {trigger}
      </button>
      <FloatingSurface
        anchorRef={anchor}
        open={open}
        onRequestClose={close}
        initialFocusRef={list}
        role="dialog"
        className="activity-popup"
        // Activity context actions open above this surface (ContextMenuHost uses 10000).
        style={{ zIndex: 9990 }}
      >
        <div
          role="group"
          aria-label={label}
          tabIndex={-1}
          ref={list}
          onFocus={(e) => {
            if (e.target === list.current) list.current?.querySelector('button')?.focus()
          }}
          onClick={(e) => {
            if ((e.target as Element).closest('button')) close()
          }}
          onKeyDown={(e) => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>('button,summary'),
            ).filter((el) => el.checkVisibility() && !el.matches(':disabled'))
            const i = items.indexOf(document.activeElement as HTMLElement)
            e.preventDefault()
            items[
              e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? items.length - 1
                  : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
            ]?.focus()
          }}
        >
          {children}
        </div>
      </FloatingSurface>
    </>
  )
}

export function ActivityButton({
  Icon,
  label,
  active = false,
  children,
  className = '',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> &
  Pick<ActivityBarItem, 'Icon' | 'label'> & { active?: boolean }) {
  return (
    <button
      type="button"
      className={`activity-bar-icon ${className} ${active ? 'active' : ''}`}
      aria-label={label}
      title={label}
      {...props}
    >
      <Icon size={18} />
      <span className="activity-bar-label" aria-hidden="true">
        {label}
      </span>
      {children}
    </button>
  )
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
  return (
    <div className={className} role="group" aria-label={label}>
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
  const showContextMenu = useContextMenuStore((s) => s.show)
  const [scheduledRunCount, setScheduledRunCount] = useState(0)
  const [workCounts, setWorkCounts] = useState<Record<WorkTaskMode, WorkModeCount> | null>(null)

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
  const homeSelected =
    isProjectNavPanel(activePanel) &&
    activeTab?.type === 'workspace-home' &&
    !activeTab.settingsSection
  const companyPath = useFixedSpacesStore((s) => s.spaces?.company?.workspacePath)
  const hosting = activeRef.kind === 'local' && !isPersonal && activeRef.path !== companyPath
  const gridClass = !hosting
    ? 'activity-grid'
    : custom || workspaceType === 'diary'
      ? 'activity-grid hosting-grid'
      : 'activity-grid project-grid'
  const entries = hosting && (
    <>
      <button
        type="button"
        className={
          'activity-bar-icon ' +
          (activeTab?.type === 'workspace-apps' ||
          activeTab?.type === 'workspace-frontend' ||
          (activeTab?.id === site?.tabId && !!site?.tabId)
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
          'activity-bar-icon ' + (activeTab?.type === 'workspace-services' ? 'active' : '')
        }
        aria-label="后台"
        title="后台管理"
        onClick={() => openHosting(activeRef.path, 'services')}
      >
        <IconCube size={18} />
        后台
        {customNav?.root === activeRef.path && customNav?.state.service?.running && (
          <span className="hosting-running" aria-label="本项目清单服务运行中" />
        )}
      </button>
    </>
  )
  const progressSelected =
    isProjectNavPanel(activePanel) && activeTab?.type === 'workspace-progress'
  const moreTools = TOOL_ENTRIES.filter(
    (item) => workspaceType !== 'diary' || item.id !== 'scheduled-tasks',
  )
  const hiddenWorkModes = useUIStore((s) => s.hiddenWorkModes)
  const allModes = DEFAULT_WORK_MODES
  const visibleModes = allModes.filter((entry) => !hiddenWorkModes.includes(entry.panel))
  const moreModes = allModes.filter((entry) => hiddenWorkModes.includes(entry.panel))
  const sumCounts = (entries: readonly WorkModeEntry[]) =>
    entries.reduce(
      (sum, entry) => {
        const count = workCounts?.[entry.mode]
        return { open: sum.open + (count?.open ?? 0), waiting: sum.waiting + (count?.waiting ?? 0) }
      },
      { open: 0, waiting: 0 },
    )
  const moreCount = sumCounts(moreModes)
  const countBadge = (count: WorkModeCount | undefined, label: string): React.ReactNode =>
    count &&
    count.open > 0 && (
      <span
        className={`activity-bar-badge${count.waiting > 0 ? ' activity-bar-badge-waiting' : ''}`}
        role="status"
        aria-label={
          count.waiting > 0
            ? `${label}：${count.open} 件未完成，${count.waiting} 件等你确认`
            : `${label}：${count.open} 件未完成`
        }
      >
        {count.open > 99 ? '99+' : count.open}
      </span>
    )
  const renderItem = ({ id, Icon, label, hint, badge }: ActivityBarItem) => (
    <ActivityButton
      Icon={Icon}
      label={label}
      key={id}
      active={activePanel === id}
      onClick={() => handleClick(id)}
      aria-pressed={activePanel === id}
      title={hint ?? label}
      onContextMenu={(event) => {
        event.preventDefault()
        showContextMenu({
          target: { kind: 'activity', activityId: id },
          x: event.clientX,
          y: event.clientY,
          focusReturn: event.currentTarget,
        })
      }}
      onKeyDown={(event) => {
        if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
        event.preventDefault()
        showContextMenu(
          buildKeyboardContextMenuInput({ kind: 'activity', activityId: id }, event.currentTarget),
        )
      }}
    >
      {badge}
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
        ? activeTab?.type === 'settings' && activeTab.settingsSection === 'personalization'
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
  const renderWorkMode = ({ panel, mode, label, hint }: WorkModeEntry) =>
    renderItem({
      id: panel,
      Icon: WORK_MODE_ICONS[mode],
      label,
      hint,
      badge: countBadge(workCounts?.[mode], label),
    })
  const mode = allModes.find((entry) => entry.panel === activePanel)
  const ModeIcon = mode ? WORK_MODE_ICONS[mode.mode] : IconList
  const reviewName = useReviewPanels((s) => s.name)
  const modeLabel =
    mode?.label ?? (activePanel === 'custom-work' ? (reviewName ?? '自定义工作') : '工作模式')
  const totals = sumCounts(allModes)
  const moreMenu = (
    <ActivityMore active={moreTools.some((item) => item.id === activePanel)}>
      {moreTools.map(renderItem)}
    </ActivityMore>
  )
  const nav = isProjectNavPanel(activePanel)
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
                <IconHome size={18} />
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
                <ActivityProjectsIcon size={18} />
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
          {activeRef.kind === 'remote' && moreMenu}
        </ActivityGrid>
        {activeRef.kind !== 'remote' && (
          <div className="activity-tools-row">
            {activeRef.kind === 'local' && (
              <EntryMenu
                label={modeLabel}
                active={!!mode || activePanel === 'custom-work'}
                className="activity-mode"
                trigger={
                  <>
                    <ModeIcon size={16} />
                    <span className="activity-mode-label">{modeLabel}</span>
                    {totals.open > 0 && (
                      <span className={totals.waiting ? 'mode-count waiting' : 'mode-count'}>
                        {totals.waiting ? `${totals.waiting} 待确认` : totals.open}
                      </span>
                    )}
                    <span className="activity-caret" aria-hidden="true">
                      <IconChevronDown size={12} />
                    </span>
                  </>
                }
              >
                {visibleModes.map(renderWorkMode)}
                <ReviewEntries root={activeRef.path} />
                {moreModes.length > 0 && (
                  <details className="activity-more-modes">
                    <summary aria-label="更多工作模式" title="右键做法可以放回">
                      <span className="activity-bar-label">更多工作模式</span>
                      {countBadge(moreCount, '更多工作模式')}
                    </summary>
                    {moreModes.map(renderWorkMode)}
                  </details>
                )}
              </EntryMenu>
            )}
            {moreMenu}
          </div>
        )}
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
                activeTab?.type === 'company-accounts'
                  ? section === 'finance'
                  : activeTab?.type === 'article-publishing'
                    ? section === 'promote'
                    : activeTab?.type === 'company-workspace' &&
                      (current === 'operations' ? 'promote' : current) === section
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
