import {
  remoteHostKey,
  sameWorkspaceIdentity,
  workspaceRefKey,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import type { Tab } from '../../types'
import {
  getDesktopController,
  isDesktopSessionLive,
  useDesktopSessionStore,
  type DesktopSessionView,
} from './desktop-session-store'

export function findHostDesktopTab(
  ref: RemoteWorkspaceRef,
  tabs: readonly Tab[],
  activeId: string | null,
  sessions: Record<string, DesktopSessionView>,
  deviceId?: string,
): Tab | undefined {
  const key = remoteHostKey(ref)
  let best: Tab | undefined
  let bestScore = -1
  for (const tab of tabs) {
    if (
      tab.type !== 'remote-desktop' ||
      tab.tabScope !== undefined ||
      !tab.workspaceRef ||
      !sameWorkspaceIdentity(tab.workspaceRef, ref)
    )
      continue
    const hostMatch = tab.desktopTarget?.hostKey === key
    if (!hostMatch && (!deviceId || tab.desktopTarget?.deviceId !== deviceId)) continue
    const score =
      (hostMatch ? 4 : 0) +
      (isDesktopSessionLive(sessions[tab.id]) ? 2 : 0) +
      (tab.id === activeId ? 1 : 0)
    if (score > bestScore) {
      best = tab
      bestScore = score
    }
  }
  return best
}

const pending = new Set<string>()
export async function openHostDesktop(
  ref: RemoteWorkspaceRef,
  onFocusGroup?: () => void,
  knownDeviceId?: string,
): Promise<void> {
  const workspace = captureActiveWorkspaceTarget()
  const current = () =>
    isWorkspaceTargetCurrent(workspace) && useTabStore.getState().tabScope === undefined
  const key = workspaceRefKey(ref)!
  if (pending.has(key) || !sameWorkspaceIdentity(workspace.ref, ref) || !current()) return
  const hostKey = remoteHostKey(ref)
  const find = (deviceId?: string) => {
    const { tabs, activeTabId } = useTabStore.getState()
    return findHostDesktopTab(
      ref,
      tabs,
      activeTabId,
      useDesktopSessionStore.getState().sessions,
      deviceId,
    )
  }
  const live = (tab: Tab) =>
    isDesktopSessionLive(useDesktopSessionStore.getState().sessions[tab.id])
  const existing = find(knownDeviceId)
  if (
    existing &&
    (live(existing) || useDesktopSessionStore.getState().connectRequests[existing.id])
  ) {
    useTabStore.getState().activateTab(existing.id)
    return
  }
  pending.add(key)
  try {
    let result
    try {
      result = await window.cclinkStudio.remoteDesktop.hostTarget(hostKey)
    } catch {
      result = null
    }
    if (!current()) return
    const device = result?.device
    let tab = find(device?.id)
    if (tab) {
      useTabStore.getState().activateTab(tab.id)
      if (!result) getDesktopController(tab.id)?.hostLookupFailed?.()
      if (live(tab) || !device) return
    } else {
      onFocusGroup?.()
      useTabStore.getState().openTab({
        type: 'remote-desktop',
        title: device?.name ?? '远程桌面',
        icon: '🖥',
        forceNew: true,
        workspaceRef: ref,
        desktopTarget: device ? { hostKey, deviceId: device.id } : { hostKey },
      })
      tab = find(device?.id)
    }
    if (tab && device && useTabStore.getState().activeTabId === tab.id) {
      if (tab.desktopTarget?.hostKey !== hostKey)
        useTabStore
          .getState()
          .setDesktopTarget(tab.id, device.name, { hostKey, deviceId: device.id })
      useDesktopSessionStore.getState().requestConnect(tab.id, device)
    }
  } finally {
    pending.delete(key)
  }
}
