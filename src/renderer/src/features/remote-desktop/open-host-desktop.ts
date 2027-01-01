import {
  remoteHostKey,
  sameWorkspaceIdentity,
  workspaceRefKey,
  workspaceRefLabel,
  type WorkspaceRef,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { hostIdFromScope, hostScope } from '@shared/hosts'
import { useToastStore } from '../../components/common/Toast'
import { openHostsWorkbench, selectHost } from '../hosts/navigation'
import { currentRemoteHost } from '../hosts/host-entries'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { useDesktopKeepAliveStore } from './desktop-keep-alive'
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

export interface DesktopLaunchTarget {
  hostKey: string
  hostName: string
  workspaceRef: WorkspaceRef
  tabScope?: string
}

export function projectDesktopTarget(ref: RemoteWorkspaceRef): DesktopLaunchTarget {
  return {
    hostKey: remoteHostKey(ref),
    hostName: ref.endpointName || ref.endpointId,
    workspaceRef: ref,
  }
}

export function hostDesktopTarget(
  id: string,
  workspaceRef: WorkspaceRef,
): DesktopLaunchTarget | undefined {
  const host = currentRemoteHost(id)
  if (host) return { ...host, workspaceRef, tabScope: hostScope(id) }
}

// An explicit standalone VNC form stays independent even when the user selects the bound device.
function matchesDevice(tab: Tab, deviceId?: string) {
  return (
    !!deviceId &&
    tab.desktopTarget?.deviceId === deviceId &&
    (tab.desktopMode !== 'vnc' || !!tab.desktopTarget.hostKey)
  )
}

function sameEntry(tab: Tab, target: DesktopLaunchTarget) {
  return (
    tab.tabScope === target.tabScope &&
    tab.workspaceRef &&
    sameWorkspaceIdentity(tab.workspaceRef, target.workspaceRef)
  )
}

export function findHostDesktopTab(
  target: DesktopLaunchTarget,
  tabs: readonly Tab[],
  activeId: string | null,
  sessions: Record<string, DesktopSessionView>,
  deviceId?: string,
): Tab | undefined {
  const key = target.hostKey
  let best: Tab | undefined
  let bestScore = -1
  for (const tab of tabs) {
    if (tab.type !== 'remote-desktop' || !sameEntry(tab, target)) continue
    const hostMatch = tab.desktopTarget?.hostKey === key
    if (!hostMatch && !matchesDevice(tab, deviceId)) continue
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

function live(tab: Tab) {
  return isDesktopSessionLive(useDesktopSessionStore.getState().sessions[tab.id])
}

export function findOtherSession(
  target: DesktopLaunchTarget,
  keys: readonly string[],
  deviceId: string | undefined,
  tabs: readonly Tab[],
  parked: Record<string, Tab>,
  sessions: Record<string, DesktopSessionView>,
  hostsPath: string | undefined,
) {
  const hosts = tabs.filter(
    (tab) =>
      hostIdFromScope(tab.tabScope) &&
      tab.workspaceRef?.kind === 'local' &&
      tab.workspaceRef.path === hostsPath,
  )
  const projects = Object.values(parked).filter(
    (tab) => !tab.tabScope && tab.workspaceRef?.kind === 'remote',
  )
  return [...hosts, ...projects].find(
    (tab) =>
      tab.type === 'remote-desktop' &&
      !sameEntry(tab, target) &&
      isDesktopSessionLive(sessions[tab.id]) &&
      (keys.includes(tab.desktopTarget?.hostKey ?? '') || matchesDevice(tab, deviceId)),
  )
}

export async function returnToSession(tab: Tab) {
  const toast = useToastStore.getState().show
  const ref = tab.workspaceRef!
  const hostId = hostIdFromScope(tab.tabScope)
  const name = tab.desktopTarget?.hostName || tab.title
  const controller = getDesktopController(tab.id)
  try {
    if (hostId) {
      if (!(await openHostsWorkbench())) throw Error('主机页打开失败')
    } else await openWorkspaceRef(ref)
    const current = useTabStore
      .getState()
      .tabs.some(
        (item) =>
          item.id === tab.id &&
          item.type === 'remote-desktop' &&
          item.workspaceRef &&
          sameWorkspaceIdentity(item.workspaceRef, ref) &&
          item.tabScope === tab.tabScope,
      )
    if (
      !sameWorkspaceIdentity(captureActiveWorkspaceTarget().ref, ref) ||
      !current ||
      !live(tab) ||
      getDesktopController(tab.id) !== controller
    ) {
      toast('远程桌面已断开或标签已关闭，请重新选择。', 'info')
      return
    }
    if (hostId) selectHost(hostId, name)
    useTabStore.getState().activateTab(tab.id)
    if (useTabStore.getState().activeTabId !== tab.id) throw Error('目标标签已不可用')
    toast(
      '已切回' + (hostId ? '主机「' + name : '项目「' + workspaceRefLabel(ref)) + '」的远程桌面',
      'info',
    )
  } catch (error) {
    toast('切回远程桌面失败：' + (error instanceof Error ? error.message : String(error)), 'error')
  }
}

const pending = new Set<string>()
export async function openHostDesktop(
  target: DesktopLaunchTarget,
  onFocusGroup?: () => void,
  knownDeviceId?: string,
  expected?: { tabId?: string },
): Promise<void> {
  const { workspaceRef: ref, hostKey, tabScope } = target
  const workspace = captureActiveWorkspaceTarget()
  const current = () =>
    isWorkspaceTargetCurrent(workspace) && useTabStore.getState().tabScope === tabScope
  const key = JSON.stringify([workspaceRefKey(ref), tabScope])
  if (pending.has(key) || !sameWorkspaceIdentity(workspace.ref, ref) || !current()) return
  const find = (deviceId?: string) => {
    const { tabs, activeTabId } = useTabStore.getState()
    return findHostDesktopTab(
      target,
      tabs,
      activeTabId,
      useDesktopSessionStore.getState().sessions,
      deviceId,
    )
  }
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
    // An ended Tab here must not reconnect over a session that is still live elsewhere.
    if (!tab || !live(tab)) {
      const other = findOtherSession(
        target,
        result?.hostKeys ?? [hostKey],
        device?.id,
        useTabStore.getState().tabs,
        useDesktopKeepAliveStore.getState().parked,
        useDesktopSessionStore.getState().sessions,
        useFixedSpacesStore.getState().spaces?.hosts?.workspacePath,
      )
      if (expected && expected.tabId !== (other ?? tab)?.id)
        throw Error('桌面目标已变化，请重新选择')
      if (other) return await returnToSession(other)
    }
    if (expected && expected.tabId !== tab?.id) throw Error('桌面目标已变化，请重新选择')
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
        desktopTarget: {
          hostKey,
          ...(tabScope ? { hostName: target.hostName } : {}),
          ...(device ? { deviceId: device.id } : {}),
        },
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
