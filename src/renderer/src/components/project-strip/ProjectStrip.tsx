import { isFixedSpacePath } from '@shared/fixed-spaces'
import { WorkCleanupDialog } from '../../features/running-work/WorkCleanupDialog'
import { usePendingProjects } from '../../features/project-affair/project-blockers'
import { ProjectCloseDialog } from '../../features/running-work/ProjectCloseDialog'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AudioSourcesPopover,
  ProjectAudioButton,
  type AudioGroup,
} from '../../features/browser-audio/BrowserAudio'
import { playingTabs, useBrowserAudioStore } from '../../features/browser-audio/browser-audio-store'
import {
  useAgentStore,
  useCommandStore,
  useFsStore,
  useOpenProjectsStore,
  useUIStore,
  useWorkspaceStore,
} from '../../stores'
import { useAppPageStore } from '../../stores/app-page-store'
import { closeProjectView } from '../../features/workspace-open/close-project'
import { useWorkspaceOpenStore } from '../../features/workspace-open/workspace-open-store'
import { remoteProjectName } from '../../features/workspace-open/project-name'
import { projectStripEntries } from '../../stores/open-projects-store'
import type { ContextTarget } from '../../features/context-actions/context-target'
import { localWorkspaceRef, remoteWorkspaceSubtitle, workspaceRefKey } from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import { cclinkProjectActivity } from '../../features/cclink-remote/remote-session-rows'
import { useCodexHostSessionStore } from '../../features/codexhost-workspace/codexhost-session-store'
import { codexHostProjectActivity } from '../../features/codexhost-workspace/codexhost-session-nodes'
import {
  localProjectActivity,
  summarizeProjectActivity,
  projectStatusDot,
  projectStatusTitle,
  type ProjectActivity,
  type ProjectActivityItem,
} from '../../features/agent-conversations/project-activity'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import {
  IconBookmark,
  IconBuilding,
  IconChevronDown,
  IconHome,
  IconPlus,
  IconHosts,
  IconProjects,
} from '../common/Icons'
import { RemoteHostIcon } from '../common/RemoteHostIcon'
import { useToastStore } from '../common/Toast'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'
import { openWorkspaceRef } from '../../features/workspace-open/workspace-open-controller'
import { openResearchBoard } from '../../features/project-hub/navigation'
import { openHostsWorkbench } from '../../features/hosts/navigation'
import { useEscapeDismiss } from '../common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../common/floating-surface-registry'

import {
  dismissIdleFirstUse,
  useFixedSpacesStore,
  refreshFixedSpaces,
  openPersonalSpace,
  openCompanySpaceHome,
} from '../../features/workspace-open/fixed-spaces-store'

type DropPlacement = 'before' | 'after'
type DropTarget = { key: string; placement: DropPlacement }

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

// Subscribe to counts only. Token deltas must not re-render the entire title bar.
function activitySignature(items: Iterable<ProjectActivityItem>) {
  return JSON.stringify([...summarizeProjectActivity(items)])
}

function ProjectStatusIcon({
  dot,
  children,
}: {
  dot: ReturnType<typeof projectStatusDot>
  children: React.ReactNode
}) {
  const mark = dot && <span className="project-status-dot" data-dot={dot} aria-hidden="true" />
  return children ? (
    <span className="project-status-icon">
      {children}
      {mark}
    </span>
  ) : (
    mark
  )
}

export function ProjectStrip({
  openButton,
  fixedSetup,
}: {
  openButton: React.ReactNode
  fixedSetup: 'personal' | 'company' | undefined
}): React.ReactElement {
  const spaces = useFixedSpacesStore((state) => state.spaces)
  const pendingPaths = usePendingProjects((s) => s.paths)
  const allOpenProjectPaths = useOpenProjectsStore((state) => state.openProjectPaths)
  const personalPath = spaces?.personal?.workspacePath
  const companyPath = spaces?.company?.workspacePath
  const hubPath = spaces?.hub?.workspacePath
  const openProjectPaths = useMemo(
    () => allOpenProjectPaths.filter((path) => !isFixedSpacePath(spaces, path)),
    [allOpenProjectPaths, spaces],
  )
  useEffect(() => {
    void refreshFixedSpaces().catch(() => {})
  }, [])
  const reorderProject = useOpenProjectsStore((state) => state.reorderProject)
  const openRemoteWorkspaceRefs = useOpenProjectsStore((state) => state.openRemoteWorkspaceRefs)
  const pinnedWorkspaceKeys = useOpenProjectsStore((state) => state.pinnedWorkspaceKeys)
  const openWorkspaceRefs = useOpenProjectsStore((state) => state.openWorkspaceRefs)
  const stripEntries = useMemo(
    () => projectStripEntries({ openWorkspaceRefs, pinnedWorkspaceKeys }, spaces),
    [openWorkspaceRefs, pinnedWorkspaceKeys, spaces],
  )
  const remoteProjectNames = useOpenProjectsStore((state) => state.remoteProjectNames)
  const projectNamesRevision = useOpenProjectsStore((state) => state.projectNamesRevision)
  const recentWorkspaceRefs = useOpenProjectsStore((state) => state.recentWorkspaceRefs)
  const switchingPath = useFsStore((state) => state.switchingPath)
  const workspaceLoading = useFsStore((state) => state.loading)
  const workspacePicking = useFsStore((state) => state.picking)
  const closeWorkspace = useFsStore((state) => state.closeWorkspace)
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const hubSource = useAppPageStore((s) => s.hubSource)
  const local = useAgentStore((s) =>
    activitySignature(
      localProjectActivity(s.conversations, s.pendingConfirmations, hubPath, hubSource),
    ),
  )
  const host = useCodexHostSessionStore((s) =>
    activitySignature(codexHostProjectActivity(s, openRemoteWorkspaceRefs)),
  )
  const cloud = useCclinkStore((s) =>
    activitySignature(cclinkProjectActivity(s, openRemoteWorkspaceRefs)),
  )
  const activities = useMemo(
    () =>
      new Map<string, ProjectActivity>([local, host, cloud].flatMap((value) => JSON.parse(value))),
    [local, host, cloud],
  )
  function status(key: string | undefined, title: string, active: boolean) {
    const activity = key ? activities.get(key) : undefined
    const affair = !!key && !active && pendingPaths.has(key)
    return {
      dot: projectStatusDot(activity, affair),
      title: projectStatusTitle(title, activity, affair),
    } as const
  }
  const showToast = useToastStore((state) => state.show)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyPosition, setHistoryPosition] = useState({ left: 8, top: 42 })
  const [draggingKey, setDraggingKey] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState<DropTarget | null>(null)
  const showContextMenu = useContextMenuStore((state) => state.show)

  const scrollRef = useRef<HTMLDivElement>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  const historyButtonRef = useRef<HTMLButtonElement>(null)
  const projectRefs = useRef(new Map<string, HTMLButtonElement>())
  const draggingKeyRef = useRef<string | null>(null)
  const suppressClickRef = useRef(false)
  // The clicked entry shows progress until it is on screen. Resolving it can take seconds
  // before the shared switching state is set, and another click would restart the request.
  const [pendingKey, setPendingKey] = useState<string | null>(null)
  const pendingRef = useRef<{ key: string } | null>(null)
  const openWithProgress = async (key: string, open: () => Promise<unknown>): Promise<void> => {
    if (pendingRef.current?.key === key) return
    const request = { key }
    pendingRef.current = request
    setPendingKey(key)
    try {
      await open()
    } finally {
      if (pendingRef.current === request) {
        pendingRef.current = null
        setPendingKey(null)
      }
    }
  }

  useFloatingSurfaceRegistration(historyOpen)
  useEscapeDismiss(historyOpen, () => {
    setHistoryOpen(false)
    historyButtonRef.current?.focus()
  })

  const settingsSnapshot = useWorkspaceStore((state) => state.settingsSnapshot)
  const inGlobalOverlay = useAppPageStore(
    (state) =>
      state.page === 'settings' || state.settingsIntent === 'settings' || state.page === 'memory',
  )
  const activePath = activeWorkspaceRef.kind === 'local' ? activeWorkspaceRef.path : null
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
  }, [
    openProjectPaths,
    projectNamesRevision,
    settingsSnapshot?.revision,
    settingsSnapshot?.customSpace,
  ])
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
  const historyWorkspaceRefs = useMemo(() => {
    const openLocalPaths = new Set(openProjectPaths)
    const openKeys = new Set(openRemoteWorkspaceRefs.map(workspaceRefKey))
    return recentWorkspaceRefs.filter((ref) =>
      ref.kind === 'local'
        ? !isFixedSpacePath(spaces, ref.path) && !openLocalPaths.has(ref.path)
        : !openKeys.has(workspaceRefKey(ref)),
    )
  }, [openProjectPaths, openRemoteWorkspaceRefs, recentWorkspaceRefs, spaces])

  // Closed projects keep their saved names. Reading an entry never initializes the folder.
  const [historyNames, setHistoryNames] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!historyOpen) return
    let alive = true
    for (const ref of historyWorkspaceRefs) {
      if (ref.kind !== 'local') continue
      void window.cclinkStudio.workspaceState
        .inspectWorkspaceEntry(ref.path)
        .then((entry) => {
          if (alive && entry) setHistoryNames((names) => ({ ...names, [ref.path]: entry.name }))
        })
        .catch(() => {})
    }
    return () => {
      alive = false
    }
  }, [historyOpen, historyWorkspaceRefs])

  // Opening continues in the background after the switch; the entry is already usable.
  const activeRole =
    activePath &&
    (['personal', 'company', 'hub', 'hosts'] as const).find(
      (role) => spaces?.[role]?.workspacePath === activePath,
    )
  useEffect(() => {
    const key = pendingRef.current?.key
    if (!key || (key !== activeWorkspaceKey && key !== activeRole)) return
    pendingRef.current = null
    setPendingKey(null)
  }, [activeWorkspaceKey, activeRole])

  // Reveal an activated or restored item without pulling the viewport away from a drop.
  const activeListed = stripEntries.some((ref) => workspaceRefKey(ref) === activeWorkspaceKey)
  const activePinned = !!activeWorkspaceKey && pinnedWorkspaceKeys.includes(activeWorkspaceKey)
  useEffect(() => {
    if (!activeWorkspaceKey) return
    projectRefs.current
      .get(activeWorkspaceKey)
      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
  }, [activeWorkspaceKey, activeListed, activePinned])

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
      const inspect = window.cclinkStudio?.workspaceState?.inspectWorkspaceEntry
      const missing = inspect ? (await inspect(path).catch(() => undefined)) === null : false
      if (missing) {
        setHistoryOpen(false)
        useWorkspaceOpenStore.getState().showRecovery(path)
        return false
      }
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

  const finishDrag = (): void => {
    draggingKeyRef.current = null
    setDraggingKey(null)
    setDragOver(null)
    requestAnimationFrame(() => {
      if (!draggingKeyRef.current) suppressClickRef.current = false
    })
  }

  // The gap between buttons belongs to the list. At the pin boundary it
  // represents either the end of the pinned group or the start of the next.
  // Anything right of the visible tabs, including the add button, means the end.
  const dropTarget = (clientX: number): DropTarget | null => {
    const sourceKey = draggingKeyRef.current
    const viewport = scrollRef.current?.getBoundingClientRect()
    if (!sourceKey || workspaceBusy || !viewport || clientX < viewport.left) return null
    const x = clientX >= viewport.right ? Infinity : clientX
    const pinned = pinnedWorkspaceKeys.includes(sourceKey)
    let previous: string | null = null
    for (const ref of stripEntries) {
      const key = workspaceRefKey(ref)!
      const rect = projectRefs.current.get(key)?.getBoundingClientRect()
      if (!rect) continue
      if (x >= rect.right) {
        previous = key
        continue
      }
      if (pinnedWorkspaceKeys.includes(key) !== pinned) {
        if (
          x < rect.left &&
          previous &&
          previous !== sourceKey &&
          pinnedWorkspaceKeys.includes(previous) === pinned
        )
          return { key: previous, placement: 'after' }
        return null
      }
      if (key === sourceKey) return null
      return { key, placement: x < rect.left + rect.width / 2 ? 'before' : 'after' }
    }
    return previous && previous !== sourceKey && pinnedWorkspaceKeys.includes(previous) === pinned
      ? { key: previous, placement: 'after' }
      : null
  }

  const updateDropTarget = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!draggingKeyRef.current || workspaceBusy) return
    const target = dropTarget(event.clientX)
    setDragOver(target)
    if (target) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
    }
    // Entering a gap can be the final movement before release. Show the
    // marker immediately, but only drive edge scrolling on dragover.
    if (event.type !== 'dragover') return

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

  const audioTabs = useBrowserAudioStore((state) => state.tabs)
  const audioByProject = useMemo(() => {
    const groups = new Map<string | null, ReturnType<typeof playingTabs>>()
    for (const tab of playingTabs(audioTabs))
      groups.set(tab.workspaceKey, [...(groups.get(tab.workspaceKey) ?? []), tab])
    return groups
  }, [audioTabs])
  const [visibleAudio, setVisibleAudio] = useState('')
  const [audioOpen, setAudioOpen] = useState<string | null>(null)
  const audioAnchorRef = useRef<HTMLButtonElement | null>(null)
  const closeAudio = useCallback(() => setAudioOpen(null), [])
  const toggleAudio = (key: string, anchor: HTMLButtonElement): void => {
    audioAnchorRef.current = anchor
    setHistoryOpen(false)
    setAudioOpen((current) => (current === key ? null : key))
  }
  // 汇总喇叭只兜底看不见的来源：滚出项目条，或项目已不在项目条中。
  useLayoutEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    const measure = (): void => {
      const box = scroll.getBoundingClientRect()
      const visible = [...audioByProject.keys()].filter((key) => {
        const element = key === null ? undefined : projectRefs.current.get(key)
        if (!element) return false
        if (!scroll.contains(element)) return true
        const { left, right } = element.getBoundingClientRect()
        // 喇叭在项目名右侧，只露出一半也算看不见。
        return right <= box.right + 1 && right - 28 >= box.left - 1 && left < box.right
      })
      setVisibleAudio(JSON.stringify(visible))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroll)
    if (scroll.firstElementChild) observer.observe(scroll.firstElementChild)
    scroll.addEventListener('scroll', measure, { passive: true })
    return () => {
      observer.disconnect()
      scroll.removeEventListener('scroll', measure)
    }
  }, [audioByProject, stripEntries, spaces])
  const audioGroups = useMemo((): AudioGroup[] => {
    const visible = new Set<string | null>(visibleAudio ? JSON.parse(visibleAudio) : [])
    const fixedNames = new Map([
      [personalPath, '我的空间'],
      [companyPath, '我的公司'],
      [hubPath, '项目管理'],
      [spaces?.hosts?.workspacePath, '主机'],
    ])
    return [...audioByProject].map(([key, tabs]) => {
      const remote = openRemoteWorkspaceRefs.find((ref) => workspaceRefKey(ref) === key)
      return {
        key: key ?? '',
        label:
          key === null
            ? '未归档'
            : (fixedNames.get(key) ??
              (remote
                ? remoteProjectName(remote, remoteProjectNames)
                : (labels.get(key) ?? getProjectName(key)))),
        tabs,
        hidden: !visible.has(key),
      }
    })
  }, [
    audioByProject,
    visibleAudio,
    personalPath,
    companyPath,
    hubPath,
    spaces,
    openRemoteWorkspaceRefs,
    remoteProjectNames,
    labels,
  ])
  const hiddenAudio = visibleAudio ? audioGroups.filter((group) => group.hidden) : []
  const audioButton = (key: string | undefined, label: string | undefined) => {
    const tabs = key ? audioByProject.get(key) : undefined
    return key && tabs ? (
      <ProjectAudioButton
        tabs={tabs}
        label={label ?? getProjectName(key)}
        open={audioOpen === key}
        onToggle={(anchor) => toggleAudio(key, anchor)}
      />
    ) : null
  }

  return (
    <div
      className="project-strip"
      onDragEnter={updateDropTarget}
      onDragOver={updateDropTarget}
      onDragLeave={(event) => {
        const next = event.relatedTarget
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) setDragOver(null)
      }}
      onDrop={(event) => {
        const sourceKey = draggingKeyRef.current
        if (!sourceKey) return
        event.preventDefault()
        const target = dropTarget(event.clientX)
        if (target) reorderProject(sourceKey, target.key, target.placement)
        finishDrag()
      }}
    >
      <ProjectCloseDialog />
      <WorkCleanupDialog />
      <div className="project-strip-shell">
        <div className="project-strip-spaces" role="group" aria-label="工作空间">
          {(
            [
              ['personal', '我的空间', personalPath, openPersonalSpace, IconHome],
              ['company', '我的公司', companyPath, openCompanySpaceHome, IconBuilding],
              ['hub', '项目管理', hubPath, openResearchBoard, IconProjects],
              ['hosts', '主机', spaces?.hosts?.workspacePath, openHostsWorkbench, IconHosts],
            ] as const
          ).map(([role, label, path, open, Icon]) => {
            // Setup is the visible page; the underlying project stays bound until confirmation.
            const active =
              !inGlobalOverlay && (fixedSetup ? role === fixedSetup : !!path && path === activePath)
            const pending = !active && pendingKey === role
            const activity = status(path, path ? `${label} · ${path}` : label, active)
            return (
              <Fragment key={label}>
                <button
                  type="button"
                  className={`project-strip-item project-strip-space ${path && audioByProject.has(path) ? 'has-audio' : ''} ${active ? 'active' : ''} ${pending ? 'pending' : ''}`}
                  aria-busy={pending || undefined}
                  aria-label={label}
                  data-project-path={path}
                  title={activity.title}
                  aria-current={active ? 'page' : undefined}
                  disabled={workspaceBusy}
                  ref={(element) => {
                    if (!path) return
                    if (element) projectRefs.current.set(path, element)
                    else projectRefs.current.delete(path)
                  }}
                  {...(path && projectMenuHandlers({ kind: 'project', workspaceKey: path, path }))}
                  onClick={() => {
                    if (fixedSetup) {
                      if (active) return
                      dismissIdleFirstUse()
                      if (role !== 'company' && path && path === activePath) return
                    } else if (active) useUIStore.getState().showProjectNav(path === hubPath)
                    void openWithProgress(role, open).catch((error) =>
                      showToast(String(error), 'error'),
                    )
                  }}
                >
                  <ProjectStatusIcon dot={activity.dot}>
                    <Icon size={14} />
                  </ProjectStatusIcon>
                  <span className={active ? undefined : 'sr-only'}>{label}</span>
                </button>
                {audioButton(path, label)}
              </Fragment>
            )
          })}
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
              const active = !inGlobalOverlay && !fixedSetup && key === activeWorkspaceKey
              const pending = !active && pendingKey === key
              const dropClass = dragOver?.key === key ? `drop-${dragOver.placement}` : ''
              const remote = ref.kind === 'remote'
              const path = ref.path
              const title = remote ? `${remoteWorkspaceSubtitle(ref)} · ${path}` : path
              const label = remote
                ? remoteProjectName(ref, remoteProjectNames)
                : active && settingsSnapshot
                  ? settingsSnapshot.settings.name
                  : labels.get(path)
              // The tab may add its parent folder to tell duplicates apart. Rename only the name.
              const name = remote || (active && settingsSnapshot) ? label : projectNames[path]
              const target: ContextTarget = remote
                ? { kind: 'remote-workspace', workspaceKey: key, name }
                : { kind: 'project', workspaceKey: key, path, name }
              const activity = status(key, pinned ? `已固定 · ${title}` : title, active)
              const appIcon =
                !remote && appPaths.has(path) ? (
                  <span title="项目应用">
                    <IconProjects size={13} />
                  </span>
                ) : null
              const button = (
                <button
                  type="button"
                  key={key}
                  ref={(element) => {
                    if (element) projectRefs.current.set(key, element)
                    else projectRefs.current.delete(key)
                  }}
                  className={`project-strip-item ${audioByProject.has(key) ? 'has-audio' : ''} ${active ? 'active' : ''} ${pending ? 'pending' : ''} ${draggingKey === key ? 'dragging' : ''} ${dropClass}`}
                  aria-busy={pending || undefined}
                  draggable={!workspaceBusy}
                  data-project-entry
                  data-project-path={remote ? undefined : path}
                  data-workspace-key={remote ? key : undefined}
                  title={activity.title}
                  aria-current={active ? 'page' : undefined}
                  disabled={workspaceBusy}
                  onClick={() => {
                    if (suppressClickRef.current) return
                    if (fixedSetup && key === activeWorkspaceKey) return dismissIdleFirstUse()
                    void openWithProgress(key, () =>
                      remote ? activateRemoteProject(ref) : activateProject(path),
                    )
                  }}
                  {...projectMenuHandlers(target)}
                  onDragStart={(event) => {
                    suppressClickRef.current = true
                    draggingKeyRef.current = key
                    setDraggingKey(key)
                    event.dataTransfer.effectAllowed = 'move'
                    // Keep workspace paths and remote identities inside this strip.
                    event.dataTransfer.setData('application/x-studio-workspace', 'move')
                  }}
                  onDragEnd={finishDrag}
                >
                  <ProjectStatusIcon dot={activity.dot}>
                    {remote ? (
                      <RemoteHostIcon host={ref} pinned={pinned} size={13} />
                    ) : pinned ? (
                      <IconBookmark size={13} />
                    ) : (
                      appIcon
                    )}
                  </ProjectStatusIcon>
                  {pinned && appIcon}
                  <span className="project-strip-label">{label}</span>
                </button>
              )
              const audio = audioButton(key, label)
              if (!remote)
                return (
                  <Fragment key={key}>
                    {button}
                    {audio}
                  </Fragment>
                )
              return (
                <div key={key} className="project-strip-remote-item">
                  {button}
                  {audio}
                  {!pinned && (
                    <button
                      type="button"
                      className="project-strip-remote-close"
                      aria-label={`移除远程项目 ${label}`}
                      title="从项目条移除"
                      disabled={workspaceBusy}
                      style={draggingKey ? { pointerEvents: 'none' } : undefined}
                      onClick={() => {
                        if (suppressClickRef.current) return
                        void closeProjectView(ref).catch((error) =>
                          showToast(String(error), 'error'),
                        )
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        <div className="project-strip-actions">
          {hiddenAudio.length > 0 && (
            <ProjectAudioButton
              summary
              tabs={hiddenAudio.flatMap((group) => group.tabs)}
              label="未显示的项目"
              open={audioOpen === 'summary'}
              onToggle={(anchor) => toggleAudio('summary', anchor)}
            />
          )}
          {audioOpen !== null && (
            <AudioSourcesPopover
              key={audioOpen}
              anchorRef={audioAnchorRef}
              groups={
                audioOpen === 'summary'
                  ? hiddenAudio
                  : audioGroups.filter((group) => group.key === audioOpen)
              }
              onClose={closeAudio}
            />
          )}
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
                            <span>{historyNames[ref.path] ?? getProjectName(ref.path)}</span>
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
                          <RemoteHostIcon host={ref} size={14} />
                          <span className="project-history-item-main">
                            <span>{remoteProjectName(ref, remoteProjectNames)}</span>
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
