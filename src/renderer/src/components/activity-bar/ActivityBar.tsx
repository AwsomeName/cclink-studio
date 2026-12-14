import { useDiaryNavigation } from '../../features/workspace-open/personal-diary-navigation'
import { showWorkspaceHome } from '../../features/workspace-open/workspace-home-navigation'
import { useProjectHomeNavigation } from '../../features/workspace-open/project-home-navigation'
import { openCompanyWorkspace } from '../../features/company-workspace/company-workspace-commands'
import React, { useEffect, useState } from 'react'
import {
  useUIStore,
  useTabStore,
  useCommandStore,
  useFsStore,
  useWorkspaceStore,
} from '../../stores'
import {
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
import type { ActivityPanel } from '../../types'
import {
  ActivityAffairsIcon,
  ActivityArticlePublishingIcon,
  ActivityBrowserIcon,
  ActivityDataSourcesIcon,
  ActivityCompanyAccountsIcon,
  ActivityFilesIcon,
  ActivityProductionIcon,
  ActivityProjectsIcon,
  ActivityRemoteIcon,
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
  WORK_MODE_ENTRIES,
  countWorkByMode,
  orderedWorkModes,
  type WorkModeCount,
  type WorkModeEntry,
} from '../../features/work-task/work-modes'
import type { WorkTaskMode } from '@shared/work-task/work-task-file'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'
import { useOwnerPrefs } from '../../features/owner/owner-status'
import { useProjectBlockers } from '../../features/owner/owner-signals'

interface ActivityBarItem {
  id: ActivityPanel
  Icon: React.ComponentType<{ size?: number }>
  label: string
  displayLabel?: string
}
const MAIN_ICON_GROUPS: Array<{ id: string; label: string; items: ActivityBarItem[] }> = [
  {
    id: 'work',
    label: '工作',
    items: [
      { id: 'workspace-home', Icon: ActivityProjectsIcon, label: '项目首页' },
      { id: 'files', Icon: ActivityFilesIcon, label: '文件' },
      { id: 'handoffs', Icon: ActivityAffairsIcon, label: '交办' },
      { id: 'bots', Icon: ActivityRolesIcon, label: 'Bot' },
      { id: 'browser', Icon: ActivityBrowserIcon, label: '浏览器' },
      { id: 'terminal', Icon: ActivityTerminalIcon, label: 'Terminal', displayLabel: '终端' },
    ],
  },
  {
    id: 'company',
    label: '经营',
    items: [
      { id: 'company-workspace', Icon: ActivityCompanyAccountsIcon, label: '公司经营' },
      { id: 'company-accounts', Icon: ActivityCompanyAccountsIcon, label: '公司账目' },
    ],
  },
  {
    id: 'flows',
    label: '流程',
    items: [
      { id: 'affairs', Icon: ActivityAffairsIcon, label: '网页事务' },
      { id: 'scheduled-tasks', Icon: ActivityScheduledTasksIcon, label: '定时调度' },
    ],
  },
  {
    id: 'resources',
    label: '资源',
    items: [
      { id: 'operations', Icon: ActivityWebAccountsIcon, label: '网站与账号' },
      { id: 'agent-roles', Icon: ActivityRolesIcon, label: '角色' },
      { id: 'data-sources', Icon: ActivityDataSourcesIcon, label: '数据源' },
    ],
  },
  {
    id: 'more',
    label: '更多工具',
    items: [{ id: 'cclink', Icon: ActivityRemoteIcon, label: 'CCLink 远程' }],
  },
]

/** 工作模式 icons: each 做法 keeps the icon its former tool entry had. */
const WORK_MODE_ICONS: Record<WorkTaskMode, React.ComponentType<{ size?: number }>> = {
  writing: IconPencil,
  publishing: ActivityArticlePublishingIcon,
  'ai-video': ActivityVideoCreationIcon,
  'part-edit': IconCube,
  'board-check': ActivityProductionIcon,
}

const WORK_MODE_PANELS = new Set<ActivityPanel>(WORK_MODE_ENTRIES.map((entry) => entry.panel))

export function ActivityBar(): React.ReactElement {
  const workspaceType = useWorkspaceStore(
    (state) => state.settingsSnapshot?.settings.type ?? 'general',
  )
  const pinnedTools = useUIStore((state) => state.pinnedTools)
  const toolsExpanded = useUIStore((state) => state.toolsExpanded)
  const diaryPage = useDiaryNavigation((state) => state.page)
  const projectPage = useProjectHomeNavigation((state) => state.page)
  const activeRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const personalPath = useFixedSpacesStore((state) => state.spaces?.personal?.workspacePath)
  const isPersonal = activeRef.kind === 'local' && activeRef.path === personalPath
  const activeTab = useTabStore((state) => state.tabs.find((tab) => tab.id === state.activeTabId))
  const activePanel = useUIStore((s) => s.activePanel)
  const sidebarVisible = useUIStore((s) => s.sidebarVisible)
  const agentPanelMode = useUIStore((s) => s.agentPanelMode)
  const setActivePanel = useUIStore((s) => s.setActivePanel)
  const setAgentPanelMode = useUIStore((s) => s.setAgentPanelMode)
  const showContextMenu = useContextMenuStore((s) => s.show)
  const [scheduledRunCount, setScheduledRunCount] = useState(0)
  // 只算归属本项目、卡住等你的交办（ADR 0042）；跨项目汇总在状态栏。
  const { total: projectRed, urgent: projectUrgent } = useProjectBlockers()
  const botBadgeCount = useOwnerPrefs((s) => s.prefs?.reminders.topbarCount ?? true)
  useEffect(() => {
    void useOwnerPrefs.getState().load()
  }, [])
  const [workCounts, setWorkCounts] = useState<Record<WorkTaskMode, WorkModeCount> | null>(null)

  // 每个做法未完成 / 等你确认的件数；任务文件经 Studio 变化时刷新。
  useEffect(() => {
    setWorkCounts(null)
    if (activeRef.kind !== 'local') return
    let disposed = false
    const refresh = (): void => {
      void window.cclinkStudio.workTask
        .list()
        .then((result) => {
          if (!disposed && result.success) setWorkCounts(countWorkByMode(result.data))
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
    if (id === 'workspace-home') {
      void useCommandStore.getState().executeCommand('workspace.home', { source: 'toolbar' })
      return
    }
    // Diary spaces show the file tree inline below the navigation, so clicking 文件 again
    // folds only the tree and keeps the left column (instead of collapsing the whole sidebar).
    if (id === 'files' && workspaceType === 'diary' && activePanel === 'files' && sidebarVisible) {
      useUIStore.getState().showPanel('workspace-home')
      return
    }
    if (agentPanelMode === 'center') {
      setAgentPanelMode('right', 'user')
      useUIStore.getState().showPanel(id)
    } else setActivePanel(id)
    if (id === 'files') void useFsStore.getState().refreshWorkspace()
    if (id === 'browser') setAgentPanelMode('right', 'user')
  }

  const homeSelected =
    activePanel !== 'files' && activeTab?.type === 'workspace-home' && !activeTab.settingsSection
  const inSettings = activeTab?.type === 'settings'
  const selectedItem = inSettings
    ? null
    : activePanel === 'company-workspace' && activeTab?.type === 'company-accounts'
      ? 'company-accounts'
      : activePanel
  // 网站与账号 is a tool everywhere except company spaces, whose 推广 section already holds it.
  const isTypeEntry = (id: ActivityPanel): boolean =>
    ['company-workspace', 'company-accounts', 'cclink', 'agent-roles'].includes(id) ||
    (workspaceType === 'company' && id === 'operations') ||
    (workspaceType === 'diary' && id === 'scheduled-tasks') ||
    WORK_MODE_PANELS.has(id)
  const visiblePinnedTools = pinnedTools.filter((id) => !isTypeEntry(id))
  const hiddenWorkModes = useUIStore((s) => s.hiddenWorkModes)
  const allModes = orderedWorkModes(workspaceType)
  const visibleModes = allModes.filter((entry) => !hiddenWorkModes.includes(entry.panel))
  const moreModes = allModes.filter((entry) => hiddenWorkModes.includes(entry.panel))
  const moreCount = moreModes.reduce(
    (sum, entry) => {
      const count = workCounts?.[entry.mode]
      return { open: sum.open + (count?.open ?? 0), waiting: sum.waiting + (count?.waiting ?? 0) }
    },
    { open: 0, waiting: 0 },
  )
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
  const renderWorkMode = ({ panel, mode, label, hint }: WorkModeEntry): React.ReactElement => {
    const Icon = WORK_MODE_ICONS[mode]
    return (
      <button
        type="button"
        key={panel}
        className={`activity-bar-icon ${selectedItem === panel ? 'active' : ''}`}
        onClick={() => handleClick(panel)}
        aria-label={label}
        aria-pressed={selectedItem === panel}
        title={hint}
        onContextMenu={(event) => {
          event.preventDefault()
          showContextMenu({
            target: { kind: 'activity', activityId: panel },
            x: event.clientX,
            y: event.clientY,
            focusReturn: event.currentTarget,
          })
        }}
        onKeyDown={(event) => {
          if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
          event.preventDefault()
          showContextMenu(
            buildKeyboardContextMenuInput(
              { kind: 'activity', activityId: panel },
              event.currentTarget,
            ),
          )
        }}
      >
        <Icon size={18} />
        <span className="activity-bar-label" aria-hidden="true">
          {label}
        </span>
        {countBadge(workCounts?.[mode], label)}
      </button>
    )
  }
  const renderGroup = (group: (typeof MAIN_ICON_GROUPS)[number]): React.ReactElement => (
    <div key={group.id} className="activity-bar-group" role="group" aria-label={group.label}>
      <div className="activity-bar-group-label" aria-hidden="true">
        {group.label}
      </div>
      {group.items.map(({ id, Icon, label, displayLabel }) => (
        <button
          type="button"
          key={id}
          className={`activity-bar-icon ${selectedItem === id ? 'active' : ''}`}
          onClick={() => handleClick(id)}
          aria-label={label}
          aria-pressed={selectedItem === id}
          title={label}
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
              buildKeyboardContextMenuInput(
                { kind: 'activity', activityId: id },
                event.currentTarget,
              ),
            )
          }}
        >
          <Icon size={18} />
          <span className="activity-bar-label" aria-hidden="true">
            {displayLabel ?? label}
          </span>
          {id === 'files' && (
            <span aria-hidden="true" className="activity-bar-jump">
              ›
            </span>
          )}
          {(id === 'handoffs' || id === 'bots') && projectRed > 0 && (
            <span
              className={
                'activity-bar-badge ' +
                (projectUrgent ? 'activity-bar-badge-urgent' : 'activity-bar-badge-quiet')
              }
              role="status"
              aria-label={`本项目 ${projectRed} 件交办卡住，等你处理`}
            >
              {!projectUrgent || (id === 'bots' && !botBadgeCount)
                ? '•'
                : projectUrgent > 99
                  ? '99+'
                  : projectUrgent}
            </span>
          )}
          {id === 'scheduled-tasks' && scheduledRunCount > 0 && (
            <span
              className="activity-bar-badge"
              role="status"
              aria-label={`${scheduledRunCount} 个任务排队或运行中`}
            >
              {scheduledRunCount > 99 ? '99+' : scheduledRunCount}
            </span>
          )}
        </button>
      ))}
    </div>
  )
  return (
    <div className={`activity-bar${sidebarVisible ? '' : ' activity-bar-compact'}`}>
      <div className="activity-bar-main">
        <div className="activity-bar-group" role="group" aria-label="项目功能">
          {workspaceType === 'diary' ? (
            <>
              {/* Product logic §3: 今天 is the default entry, then 主页 → 日记 and the rest. */}
              {/* The project strip already names 我的空间; only other diary projects keep a label. */}
              {!isPersonal && <div className="activity-bar-group-label">日记与计划</div>}
              {(
                [
                  ['今天', ActivityProjectsIcon],
                  ['主页', IconHome],
                  ['日记', IconPencil],
                  // 科技日报 is a My Space feature (docs/features/personal-techdaily.md §2).
                  ...(isPersonal ? ([['科技日报', IconNewspaper]] as const) : []),
                  ['计划', IconClipboard],
                  // 事务 reads My Space's 「项目进度与计划」 diary section.
                  ...(isPersonal ? ([['事务', IconHistory]] as const) : []),
                  ['定时整理', IconClock],
                  // 财务、健康、饮食、心理 gather My Space's diary header lines; sync is its own Git address
                  // (other diary projects use the Git panel).
                  ...(isPersonal
                    ? ([
                        ['财务', IconDollar],
                        ['健康', IconHeart],
                        ['饮食', IconDiet],
                        ['心理', IconMind],
                        ['Git', IconRefresh],
                      ] as const)
                    : []),
                ] as const
              ).map(([page, Icon]) => {
                const selected =
                  activePanel !== 'files' &&
                  activeTab?.type === 'workspace-home' &&
                  !activeTab.settingsSection &&
                  diaryPage === page
                return (
                  <button
                    key={page}
                    aria-current={selected ? 'page' : undefined}
                    className={`activity-bar-icon ${selected ? 'active' : ''}`}
                    onClick={() => {
                      useDiaryNavigation.getState().setPage(page)
                      if (page === '今天') handleClick('workspace-home')
                      else showWorkspaceHome(activeRef)
                    }}
                  >
                    <Icon size={18} />
                    {page === 'Git' ? '同步' : page}
                  </button>
                )
              })}
            </>
          ) : (
            <>
              <button
                className={`activity-bar-icon ${homeSelected && projectPage === 'home' ? 'active' : ''}`}
                onClick={() => {
                  useProjectHomeNavigation.getState().setPage('home')
                  handleClick('workspace-home')
                }}
              >
                <ActivityProjectsIcon size={18} />
                项目首页
              </button>
              {activeRef.kind === 'local' && (
                <button
                  className={`activity-bar-icon ${homeSelected && projectPage === 'progress' ? 'active' : ''}`}
                  aria-label="进度"
                  aria-current={homeSelected && projectPage === 'progress' ? 'page' : undefined}
                  title="进度：项目日志里每件事的目标、进展和计划"
                  onClick={() => {
                    useProjectHomeNavigation.getState().setPage('progress')
                    showWorkspaceHome(activeRef)
                  }}
                >
                  <IconHistory size={18} />
                  进度
                </button>
              )}
            </>
          )}
          {workspaceType === 'company' && (
            <>
              <div className="activity-bar-group-label">公司经营</div>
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
                    aria-pressed={selected}
                    className={`activity-bar-icon ${selected ? 'active' : ''}`}
                    onClick={() => openCompanyWorkspace(section)}
                  >
                    <Icon size={18} />
                    {label}
                  </button>
                )
              })}
            </>
          )}
        </div>
        {renderGroup({
          id: 'common',
          label: '工作',
          // 项目工作入口按交办、Bot、文件排列。
          items: (['handoffs', 'bots', 'files'] as const).flatMap((id) =>
            MAIN_ICON_GROUPS[0].items.filter((item) => item.id === id),
          ),
        })}
        {activeRef.kind === 'local' && (
          <div className="activity-bar-group" role="group" aria-label="工作模式">
            <div className="activity-bar-group-label" aria-hidden="true">
              工作模式
            </div>
            {visibleModes.map(renderWorkMode)}
            <button
              type="button"
              className={`activity-bar-icon ${selectedItem === 'longterm' ? 'active' : ''}`}
              onClick={() => handleClick('longterm')}
              aria-label="周期值守"
              aria-pressed={selectedItem === 'longterm'}
              title="周期值守：项目里定义的持续职责，按计划反复运行；是否在本机运行由你决定"
            >
              <IconClock size={18} />
              <span className="activity-bar-label" aria-hidden="true">
                周期值守
              </span>
            </button>
            {moreModes.length > 0 && (
              <details className="activity-more-modes">
                <summary aria-label="更多工作模式" title="右键做法可以放回">
                  <span className="activity-bar-label">更多工作模式</span>
                  {countBadge(moreCount, '更多工作模式')}
                </summary>
                {moreModes.map(renderWorkMode)}
              </details>
            )}
          </div>
        )}
        {visiblePinnedTools.length > 0 &&
          renderGroup({
            id: 'pinned',
            label: '常用工具',
            items: visiblePinnedTools.flatMap((id) =>
              MAIN_ICON_GROUPS.flatMap((group) => group.items).filter((item) => item.id === id),
            ),
          })}
        <details
          className="activity-more"
          open={toolsExpanded}
          onToggle={(event) => {
            if (event.currentTarget.open !== toolsExpanded)
              useUIStore.getState().setToolsExpanded(event.currentTarget.open)
          }}
        >
          <summary title="工具" aria-label="工具">
            <IconTool size={18} />
            <span className="activity-bar-label">工具</span>
          </summary>
          {renderGroup({
            id: 'tools',
            label: '全部工具',
            items: MAIN_ICON_GROUPS.flatMap((group) => group.items).filter(
              (item) =>
                !pinnedTools.includes(item.id) &&
                !isTypeEntry(item.id) &&
                !['workspace-home', 'files', 'handoffs', 'bots', 'agent-roles'].includes(item.id),
            ),
          })}
        </details>
      </div>
      {workspaceType === 'diary' && sidebarVisible && <DiaryCalendar />}
    </div>
  )
}
