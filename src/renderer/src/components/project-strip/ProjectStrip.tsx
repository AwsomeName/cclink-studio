import { WorkCleanupDialog } from '../../features/running-work/WorkCleanupDialog'
import { useOwners } from '../../features/owner/owner-store'
import { useAffairPresentations } from '../../features/owner/use-affair-presentations'
import { homeOf, homePath } from '../../features/owner/affair-home'
import { ProjectCloseDialog } from '../../features/running-work/ProjectCloseDialog'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  useAgentStore,
  useCommandStore,
  useFsStore,
  useOpenProjectsStore,
  useUIStore,
  useWorkspaceStore,
} from '../../stores'
import { workspaceStripGroup } from '../../stores/open-projects-store'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { ContextTarget } from '../../features/context-actions/context-target'
import { localWorkspaceRef, remoteWorkspaceSubtitle, workspaceRefKey } from '@shared/workspace-ref'
import { getRunningProjectCounts } from '../../features/agent-conversations/project-activity'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import {
  IconBookmark,
  IconBuilding,
  IconChevronDown,
  IconCloud,
  IconMonitor,
  IconHome,
  IconPlus,
  IconProjects,
} from '../common/Icons'
import { useToastStore } from '../common/Toast'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'
import { openWorkspaceRef } from '../../features/workspace-open/workspace-open-controller'
import { openResearchBoard } from '../../features/project-hub/navigation'
import { useAppPageStore } from '../../stores/app-page-store'
import { useEscapeDismiss } from '../common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../common/floating-surface-registry'

import { CompanySpaceDialog } from '../../features/workspace-open/CompanySpaceDialog'
import { PersonalFirstUseOverlay } from '../../features/workspace-open/PersonalFirstUseOverlay'
import {
  useFixedSpacesStore,
  refreshFixedSpaces,
  openPersonalSpace,
  openCompanySpaceHome,
} from '../../features/workspace-open/fixed-spaces-store'

type DropPlacement = 'before' | 'after'

function getProjectName(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path
}

function getParentName(path: string): string {
  const segments = path.split('/').filter(Boolean)
  return segments.at(-2) ?? path
}

function buildProjectLabels(paths: string[]): Map<string, string> {
  const counts = new Map<string, number>()
  for (const path of paths) {
    const name = getProjectName(path)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }

  return new Map(
    paths.map((path) => {
      const name = getProjectName(path)
      return [path, counts.get(name) === 1 ? name : `${name} · ${getParentName(path)}`]
    }),
  )
}

function ProjectRunCount({ count = 0 }: { count?: number }): React.ReactElement | null {
  if (!count) return null
  return (
    <span
      className="project-strip-run-status"
      title={`${count} 个任务运行中`}
      aria-label={`${count} 个任务运行中`}
    >
      <span className="project-strip-run-dot" />
      {count}
    </span>
  )
}

export function ProjectStrip({ openButton }: { openButton: React.ReactNode }): React.ReactElement {
  const spaces = useFixedSpacesStore((state) => state.spaces)
  const affairs = useOwners((s) => s.items),
    views = useAffairPresentations()
  const pendingPaths = new Set(
    affairs.filter((a) => views[a.id].notifyOutsideDesk).map((a) => homePath(homeOf(a), spaces)),
  )
  const pendingMark = (path: string | null | undefined, active: boolean) =>
    path && !active && pendingPaths.has(path) ? (
      <span className="own-tree-dot quiet" title="项目有待决事务" aria-hidden="true" />
    ) : null

  const allOpenProjectPaths = useOpenProjectsStore((state) => state.openProjectPaths)
  const personalPath = spaces?.personal?.workspacePath
  const companyPath = spaces?.company?.workspacePath
  const openProjectPaths = useMemo(
    () => allOpenProjectPaths.filter((path) => path !== personalPath && path !== companyPath),
    [allOpenProjectPaths, personalPath, companyPath],
  )
  useEffect(() => {
    void refreshFixedSpaces().catch(() => {})
  }, [])
  const reorderProject = useOpenProjectsStore((state) => state.reorderProject)
  const openRemoteWorkspaceRefs = useOpenProjectsStore((state) => state.openRemoteWorkspaceRefs)
  const pinnedWorkspaceKeys = useOpenProjectsStore((state) => state.pinnedWorkspaceKeys)
  const stripEntries = useMemo(() => {
    const entries = [...openProjectPaths.map(localWorkspaceRef), ...openRemoteWorkspaceRefs]
    const group = (key: string) => workspaceStripGroup(key, pinnedWorkspaceKeys)
    return entries.sort((a, b) => group(workspaceRefKey(a)!) - group(workspaceRefKey(b)!))
  }, [openProjectPaths, openRemoteWorkspaceRefs, pinnedWorkspaceKeys])
  const recentWorkspaceRefs = useOpenProjectsStore((state) => state.recentWorkspaceRefs)
  const removeRemoteProject = useOpenProjectsStore((state) => state.removeRemoteProject)
  const switchingPath = useFsStore((state) => state.switchingPath)
  const workspaceLoading = useFsStore((state) => state.loading)
  const workspacePicking = useFsStore((state) => state.picking)
  const closeWorkspace = useFsStore((state) => state.closeWorkspace)
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const conversations = useAgentStore((state) => state.conversations)
  const showToast = useToastStore((state) => state.show)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyPosition, setHistoryPosition] = useState({ left: 8, top: 42 })
  const [draggingPath, setDraggingPath] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState<{
    path: string
    placement: DropPlacement
  } | null>(null)
  const showContextMenu = useContextMenuStore((state) => state.show)

  const scrollRef = useRef<HTMLDivElement>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  const historyButtonRef = useRef<HTMLButtonElement>(null)
  const projectRefs = useRef(new Map<string, HTMLButtonElement>())
  const draggingPathRef = useRef<string | null>(null)
  const suppressClickRef = useRef(false)

  useFloatingSurfaceRegistration(historyOpen)
  useEscapeDismiss(historyOpen, () => {
    setHistoryOpen(false)
    historyButtonRef.current?.focus()
  })

  const settingsSnapshot = useWorkspaceStore((state) => state.settingsSnapshot)
  const inHub = useAppPageStore((s) => s.page === 'project-hub')
  const activePath = !inHub && activeWorkspaceRef.kind === 'local' ? activeWorkspaceRef.path : null
  const activeWorkspaceKey = workspaceRefKey(activeWorkspaceRef)
  const workspaceBusy = workspaceLoading || workspacePicking || switchingPath !== null
  const [appPaths, setAppPaths] = useState<Set<string>>(() => new Set())
  const [projectNames, setProjectNames] = useState<Record<string, string>>({})
  useEffect(() => {
    let alive = true
    void Promise.allSettled(
      openProjectPaths.map(async (path) => {
        const value = await window.cclinkStudio.workspaceState.getSettings(path)
        return [path, value.settings.name, value.customSpace] as const
      }),
    ).then((results) => {
      if (!alive) return
      setAppPaths(
        new Set(
          results.flatMap((r) => (r.status === 'fulfilled' && r.value[2] ? [r.value[0]] : [])),
        ),
      )
      setProjectNames(
        Object.fromEntries(
          results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : [])),
        ),
      )
    })
    return () => {
      alive = false
    }
  }, [openProjectPaths, settingsSnapshot?.revision, settingsSnapshot?.customSpace])
  const labels = useMemo(() => {
    const fallback = buildProjectLabels(openProjectPaths)
    for (const path of openProjectPaths)
      if (projectNames[path]) {
        const name = projectNames[path]
        const duplicates =
          openProjectPaths.filter((other) => projectNames[other] === name).length > 1
        fallback.set(path, duplicates ? `${name} · ${getParentName(path)}` : name)
      }
    return fallback
  }, [openProjectPaths, projectNames])
  const runningProjectCounts = useMemo(
    () => getRunningProjectCounts(conversations),
    [conversations],
  )
  const historyWorkspaceRefs = useMemo(() => {
    const openLocalPaths = new Set([...openProjectPaths, personalPath, companyPath])
    const openKeys = new Set(openRemoteWorkspaceRefs.map(workspaceRefKey))
    return recentWorkspaceRefs.filter((ref) =>
      ref.kind === 'local' ? !openLocalPaths.has(ref.path) : !openKeys.has(workspaceRefKey(ref)),
    )
  }, [openProjectPaths, openRemoteWorkspaceRefs, recentWorkspaceRefs, personalPath, companyPath])

  useEffect(() => {
    if (!activePath) return
    projectRefs.current
      .get(activePath)
      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
  }, [activePath, openProjectPaths])

  useEffect(() => {
    if (!historyOpen) return
    const handlePointerDown = (event: MouseEvent): void => {
      if (!historyRef.current?.contains(event.target as Node)) setHistoryOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
    }
  }, [historyOpen])

  const activateProject = async (path: string): Promise<boolean> => {
    // 点已亮的项目标签回到项目导览（ADR 0042）；切到别的项目时由目标项目恢复自己的左栏布局，
    // 不能先改 activePanel，否则会写进旧项目保存的布局。
    if (activePath === path) {
      useUIStore.getState().showProjectNav()
      return true
    }
    try {
      await openWorkspaceRef(localWorkspaceRef(path))
      return true
    } catch (error) {
      showToast(error instanceof Error ? error.message : '项目切换失败，已保留当前现场', 'error')
      return false
    }
  }

  const activateRemoteProject = async (
    ref: (typeof openRemoteWorkspaceRefs)[number],
  ): Promise<boolean> => {
    // 已亮的远程标签照旧重新确认连接（兼作重试），同时回到项目导览。
    if (workspaceRefKey(ref) === activeWorkspaceKey) useUIStore.getState().showProjectNav()
    try {
      await openWorkspaceRef(ref)
      return true
    } catch (error) {
      showToast(
        error instanceof Error ? `远程项目切换失败：${error.message}` : '远程项目切换失败',
        'error',
      )
      return false
    }
  }

  const closeRemoteProject = async (ref: RemoteWorkspaceRef): Promise<void> => {
    const closingActive = workspaceRefKey(ref) === activeWorkspaceKey
    if (!closingActive) {
      removeRemoteProject(ref)
      return
    }
    const fallbackRemote = openRemoteWorkspaceRefs.find(
      (candidate) => workspaceRefKey(candidate) !== workspaceRefKey(ref),
    )
    let switched = false
    if (fallbackRemote) {
      switched = await activateRemoteProject(fallbackRemote)
    } else {
      const fallbackLocal = openProjectPaths.at(-1)
      if (fallbackLocal) {
        switched = await activateProject(fallbackLocal)
      } else {
        await openPersonalSpace().catch((error) => showToast(String(error), 'error'))
        const active = useWorkspaceStore.getState().activeWorkspaceRef
        switched =
          active.kind === 'local' &&
          active.path === useFixedSpacesStore.getState().spaces?.personal?.workspacePath
        if (!switched) {
          showToast(useFsStore.getState().error || '项目关闭失败，已保留当前项目', 'error')
        }
      }
    }
    if (switched) removeRemoteProject(ref)
  }

  const openHistoryProject = async (path: string): Promise<void> => {
    if (await activateProject(path)) setHistoryOpen(false)
  }

  const openHistoryRemoteProject = async (
    ref: Extract<(typeof recentWorkspaceRefs)[number], { kind: 'remote' }>,
  ): Promise<void> => {
    if (await activateRemoteProject(ref)) setHistoryOpen(false)
  }

  const toggleHistory = (): void => {
    const rect = historyButtonRef.current?.getBoundingClientRect()
    if (rect) {
      const width = 320
      setHistoryPosition({
        left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
        top: rect.bottom + 6,
      })
    }
    const nextOpen = !historyOpen
    setHistoryOpen(nextOpen)
  }

  const handleDragOver = (event: React.DragEvent<HTMLButtonElement>, path: string): void => {
    const sourcePath = draggingPathRef.current
    if (
      !sourcePath ||
      sourcePath === path ||
      pinnedWorkspaceKeys.includes(sourcePath) !== pinnedWorkspaceKeys.includes(path)
    )
      return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    const placement: DropPlacement = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
    setDragOver({ path, placement })

    const scrollElement = scrollRef.current
    if (!scrollElement) return
    const scrollRect = scrollElement.getBoundingClientRect()
    if (event.clientX < scrollRect.left + 28) scrollElement.scrollLeft -= 18
    if (event.clientX > scrollRect.right - 28) scrollElement.scrollLeft += 18
  }

  const projectMenuHandlers = (target: ContextTarget) => ({
    onContextMenu: (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault()
      setHistoryOpen(false)
      showContextMenu({
        target,
        x: event.clientX,
        y: event.clientY,
        focusReturn: event.currentTarget,
      })
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
      event.preventDefault()
      setHistoryOpen(false)
      showContextMenu(buildKeyboardContextMenuInput(target, event.currentTarget))
    },
  })

  return (
    <div className="project-strip">
      <CompanySpaceDialog />
      <ProjectCloseDialog />
      <WorkCleanupDialog />
      <PersonalFirstUseOverlay />
      <div className="project-strip-shell">
        <div className="project-strip-spaces" role="group" aria-label="固定空间">
          {(
            [
              ['我的空间', personalPath, openPersonalSpace, IconHome],
              ['我的公司', companyPath, openCompanySpaceHome, IconBuilding],
            ] as const
          ).map(([label, path, open, Icon]) => {
            const active = !!path && path === activePath
            return (
              <button
                key={label}
                type="button"
                className={`project-strip-item project-strip-space ${active ? 'active' : ''}`}
                data-project-path={path}
                title={path ? `${label} · ${path}` : label}
                aria-current={active ? 'page' : undefined}
                disabled={workspaceBusy}
                ref={(element) => {
                  if (!path) return
                  if (element) projectRefs.current.set(path, element)
                  else projectRefs.current.delete(path)
                }}
                {...(path && projectMenuHandlers({ kind: 'project', workspaceKey: path, path }))}
                onClick={() => {
                  if (active) useUIStore.getState().showProjectNav()
                  void open().catch((error) => showToast(String(error), 'error'))
                }}
              >
                <Icon size={14} />
                <span className={active ? undefined : 'sr-only'}>{label}</span>
                {pendingMark(path, active)}
                <ProjectRunCount count={path ? runningProjectCounts.get(path) : undefined} />
              </button>
            )
          })}
          <button
            type="button"
            className={'project-strip-item project-strip-space' + (inHub ? ' active' : '')}
            aria-current={inHub ? 'page' : undefined}
            title="项目管理"
            aria-label="项目管理"
            disabled={workspaceBusy}
            onClick={openResearchBoard}
          >
            <IconProjects size={14} />
            {inHub && <span>项目管理</span>}
          </button>
        </div>
        <span className="project-strip-sep" aria-hidden="true" />
        <div
          ref={scrollRef}
          className="project-strip-scroll"
          onWheel={(event) => {
            if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
            event.preventDefault()
            event.currentTarget.scrollLeft += event.deltaY
          }}
        >
          <div className="project-strip-list">
            {stripEntries.map((ref) => {
              const key = workspaceRefKey(ref)!
              const pinned = pinnedWorkspaceKeys.includes(key)
              const target: ContextTarget =
                ref.kind === 'local'
                  ? { kind: 'project', workspaceKey: key, path: ref.path }
                  : { kind: 'remote-workspace', workspaceKey: key }
              const menuHandlers = projectMenuHandlers(target)
              if (ref.kind === 'remote') {
                const active = !inHub && key === activeWorkspaceKey
                return (
                  <div key={key} className="project-strip-remote-item">
                    <button
                      type="button"
                      className={`project-strip-item ${active ? 'active' : ''}`}
                      {...menuHandlers}
                      data-workspace-key={key}
                      title={`${pinned ? '已固定 · ' : ''}${remoteWorkspaceSubtitle(ref)} · ${ref.path}`}
                      aria-current={active ? 'page' : undefined}
                      disabled={workspaceBusy}
                      onClick={() => void activateRemoteProject(ref)}
                    >
                      {pinned ? (
                        <IconBookmark size={13} />
                      ) : ref.transport === 'codexhost' ? (
                        <IconMonitor size={13} />
                      ) : (
                        <IconCloud size={13} />
                      )}
                      <span className="project-strip-label">
                        {ref.label || getProjectName(ref.path)}
                      </span>
                    </button>
                    {!pinned && (
                      <button
                        type="button"
                        className="project-strip-remote-close"
                        aria-label={`移除远程项目 ${ref.label || getProjectName(ref.path)}`}
                        title="从项目条移除"
                        disabled={workspaceBusy}
                        onClick={() => void closeRemoteProject(ref)}
                      >
                        ×
                      </button>
                    )}
                  </div>
                )
              }
              const path = ref.path
              const active = path === activePath
              const runningCount = runningProjectCounts.get(path) ?? 0
              const dropClass = dragOver?.path === path ? `drop-${dragOver.placement}` : ''
              return (
                <button
                  key={path}
                  ref={(element) => {
                    if (element) projectRefs.current.set(path, element)
                    else projectRefs.current.delete(path)
                  }}
                  className={`project-strip-item ${active ? 'active' : ''} ${draggingPath === path ? 'dragging' : ''} ${dropClass}`}
                  draggable
                  data-project-path={path}
                  title={pinned ? `已固定 · ${path}` : path}
                  aria-current={active ? 'page' : undefined}
                  disabled={workspaceBusy}
                  onClick={() => {
                    if (suppressClickRef.current) return
                    void activateProject(path)
                  }}
                  {...menuHandlers}
                  onDragStart={(event) => {
                    suppressClickRef.current = true
                    draggingPathRef.current = path
                    setDraggingPath(path)
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('text/project-path', path)
                  }}
                  onDragOver={(event) => handleDragOver(event, path)}
                  onDrop={(event) => {
                    event.preventDefault()
                    const sourcePath =
                      event.dataTransfer.getData('text/project-path') || draggingPathRef.current
                    const rect = event.currentTarget.getBoundingClientRect()
                    const placement: DropPlacement =
                      event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
                    if (sourcePath) {
                      reorderProject(sourcePath, path, placement)
                    }
                    setDraggingPath(null)
                    draggingPathRef.current = null
                    setDragOver(null)
                  }}
                  onDragEnd={() => {
                    setDraggingPath(null)
                    draggingPathRef.current = null
                    setDragOver(null)
                    requestAnimationFrame(() => {
                      suppressClickRef.current = false
                    })
                  }}
                >
                  {pinned && <IconBookmark size={13} />}
                  {appPaths.has(path) && (
                    <span title="项目应用">
                      <IconProjects size={13} />
                    </span>
                  )}
                  <span className="project-strip-label">
                    {active && settingsSnapshot ? settingsSnapshot.settings.name : labels.get(path)}
                  </span>
                  {pendingMark(path, active)}
                  <ProjectRunCount count={runningCount} />
                </button>
              )
            })}
          </div>
        </div>

        <div className="project-strip-actions">
          {openButton}
          <div className="project-strip-history-wrap" ref={historyRef}>
            <button
              ref={historyButtonRef}
              className={`project-strip-history-button ${historyOpen ? 'active' : ''}`}
              type="button"
              title="历史项目"
              aria-label="历史项目"
              aria-expanded={historyOpen}
              onClick={toggleHistory}
            >
              <IconChevronDown size={12} />
            </button>

            {historyOpen && (
              <div className="project-history-popover" style={historyPosition}>
                <button
                  type="button"
                  className="project-history-item"
                  disabled={workspaceBusy}
                  onClick={() => {
                    setHistoryOpen(false)
                    void useCommandStore
                      .getState()
                      .executeCommand('workspace.open', { source: 'toolbar' })
                  }}
                >
                  <IconPlus size={14} />
                  <span>新建或打开项目…</span>
                </button>
                <div className="project-history-divider" role="separator" />
                <div className="project-history-header">历史项目</div>
                <div className="project-history-list">
                  <button
                    type="button"
                    className="project-history-item"
                    onClick={() => {
                      void closeWorkspace().then(() => setHistoryOpen(false))
                    }}
                  >
                    进入未归档
                  </button>
                  {historyWorkspaceRefs.length > 0 ? (
                    historyWorkspaceRefs.map((ref) =>
                      ref.kind === 'local' ? (
                        <button
                          key={ref.path}
                          type="button"
                          className="project-history-item"
                          title={ref.path}
                          disabled={workspaceBusy}
                          onClick={() => void openHistoryProject(ref.path)}
                        >
                          <IconProjects size={14} />
                          <span className="project-history-item-main">
                            <span>{getProjectName(ref.path)}</span>
                            <span>{ref.path}</span>
                          </span>
                        </button>
                      ) : (
                        <button
                          key={workspaceRefKey(ref)!}
                          type="button"
                          className="project-history-item"
                          title={`${remoteWorkspaceSubtitle(ref)} · ${ref.path}`}
                          disabled={workspaceBusy}
                          onClick={() => void openHistoryRemoteProject(ref)}
                        >
                          {ref.transport === 'codexhost' ? (
                            <IconMonitor size={14} />
                          ) : (
                            <IconCloud size={14} />
                          )}
                          <span className="project-history-item-main">
                            <span>{ref.label || getProjectName(ref.path)}</span>
                            <span>{remoteWorkspaceSubtitle(ref)}</span>
                          </span>
                        </button>
                      ),
                    )
                  ) : (
                    <div className="project-history-empty">暂无未打开的历史项目</div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
