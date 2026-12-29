import { create } from 'zustand'
import { workspaceRefKey } from '@shared/workspace-ref'
import { hostIdFromScope } from '@shared/hosts'
import { useTabStore } from '../../stores/tab-store'
import type { Tab } from '../../types'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { isDesktopSessionLive, useDesktopSessionStore } from './desktop-session-store'

/** How long a live remote desktop survives outside its workspace or host scope. */
export const DESKTOP_KEEP_ALIVE_MS = 10 * 60_000

/**
 * Remote desktop Tabs whose project or host was switched away while connected. The Workbench keeps
 * their component mounted (hidden, view-only) so the VNC session survives; switching back
 * restores the same Tab id and the same connection. Closing a Tab is not parking: it still
 * unmounts and disconnects at once, and closing a project disconnects its parked desktops.
 * Nothing here is persisted.
 */
interface DesktopKeepAliveState {
  parked: Record<string, Tab>
}

export const useDesktopKeepAliveStore = create<DesktopKeepAliveState>(() => ({ parked: {} }))

const timers = new Map<string, ReturnType<typeof setTimeout>>()

function release(ids: string[]): void {
  const { parked } = useDesktopKeepAliveStore.getState()
  const gone = ids.filter((id) => id in parked)
  for (const id of ids) {
    clearTimeout(timers.get(id))
    timers.delete(id)
  }
  if (gone.length === 0) return
  const next = { ...parked }
  for (const id of gone) delete next[id]
  useDesktopKeepAliveStore.setState({ parked: next })
}

/** Only park VNC. Local capture must unmount immediately on workspace changes. */
export function parkLiveDesktopTabs(leaving: readonly Tab[], ttlMs = DESKTOP_KEEP_ALIVE_MS): void {
  const sessions = useDesktopSessionStore.getState().sessions
  const live = leaving.filter(
    (tab) =>
      tab.type === 'remote-desktop' &&
      sessions[tab.id]?.mode !== 'local-capture' &&
      isDesktopSessionLive(sessions[tab.id]),
  )
  if (live.length === 0) return
  const next = { ...useDesktopKeepAliveStore.getState().parked }
  for (const tab of live) {
    clearTimeout(timers.get(tab.id))
    timers.set(
      tab.id,
      setTimeout(() => release([tab.id]), ttlMs),
    )
    next[tab.id] = tab
  }
  useDesktopKeepAliveStore.setState({ parked: next })
}

/** Unpark Tabs that are back in the Workbench; their component stays mounted throughout. */
export function unparkDesktopTabs(presentIds: Iterable<string>): void {
  release([...presentIds])
}

/** Remote desktop Tabs to mount: the current ones plus parked ones from other projects. */
export function mountedDesktopTabs(tabs: readonly Tab[], parked: Record<string, Tab>): Tab[] {
  const current = tabs.filter((tab) => tab.type === 'remote-desktop')
  const ids = new Set(current.map((tab) => tab.id))
  return [...current, ...Object.values(parked).filter((tab) => !ids.has(tab.id))]
}

/** Disconnect parked desktops that belong to projects which were just closed. */
export function releaseParkedDesktopsOf(workspaceKeys: Iterable<string>): void {
  const closed = new Set(workspaceKeys)
  if (closed.size === 0) return
  release(
    Object.values(useDesktopKeepAliveStore.getState().parked)
      .filter((tab) => tab.workspaceRef && closed.has(workspaceRefKey(tab.workspaceRef) ?? ''))
      .map((tab) => tab.id),
  )
}

// Every close path ends by removing the project from the open list. React to removals only:
// spaces that never enter the list (such as the global space) keep the normal expiry.
useOpenProjectsStore.subscribe((next, previous) => {
  const open = new Set([
    ...next.openProjectPaths,
    ...next.openRemoteWorkspaceRefs.map((ref) => workspaceRefKey(ref)),
  ])
  releaseParkedDesktopsOf(
    [
      ...previous.openProjectPaths,
      ...previous.openRemoteWorkspaceRefs.map((ref) => workspaceRefKey(ref)),
    ].filter((key): key is string => key !== null && !open.has(key)),
  )
})

// Scoped tabs survive hydration. Update parking synchronously before React can commit a new scope.
useTabStore.subscribe?.((next, previous) => {
  if (next.tabScope === previous.tabScope && next.tabs === previous.tabs) return
  const scoped = next.tabs.filter(
    (tab) => tab.type === 'remote-desktop' && hostIdFromScope(tab.tabScope),
  )
  const parked = useDesktopKeepAliveStore.getState().parked
  const byId = new Map(scoped.map((tab) => [tab.id, tab]))
  const returning: string[] = []
  for (const tab of Object.values(parked)) {
    if (!hostIdFromScope(tab.tabScope)) continue
    const current = byId.get(tab.id)
    if (!current || current.tabScope === next.tabScope) returning.push(tab.id)
    else if (current !== tab) {
      // Linking SSH can change the scope without changing the socket or its deadline.
      useDesktopKeepAliveStore.setState((state) => ({
        parked: { ...state.parked, [tab.id]: current },
      }))
    }
  }
  if (hostIdFromScope(previous.tabScope) && next.tabScope !== previous.tabScope) {
    const leaving = previous.tabs.filter(
      (tab) =>
        tab.tabScope === previous.tabScope &&
        byId.has(tab.id) &&
        byId.get(tab.id)?.tabScope !== next.tabScope,
    )
    parkLiveDesktopTabs(leaving)
  }
  if (returning.length) unparkDesktopTabs(returning)
})

// A remote disconnect ends the lease even if the user stays in another workspace.
useDesktopSessionStore.subscribe(({ sessions }, previous) => {
  if (sessions === previous.sessions) return
  const ended = Object.keys(useDesktopKeepAliveStore.getState().parked).filter(
    (id) => isDesktopSessionLive(previous.sessions[id]) && !isDesktopSessionLive(sessions[id]),
  )
  if (ended.length) release(ended)
})
