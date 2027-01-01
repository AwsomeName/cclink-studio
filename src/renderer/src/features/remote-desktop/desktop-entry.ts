import { isFixedSpacePath } from '@shared/fixed-spaces'
import { hostIdFromScope } from '@shared/hosts'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { isHostsWorkspace, useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { StaleContextTargetError, type ContextTarget } from '../context-actions/context-target'
import { supportsLocalCapture } from './desktop-mode'
import { findLocalDesktopTab, openLocalDesktop } from './open-local-desktop'
import {
  findHostDesktopTab,
  hostDesktopTarget,
  projectDesktopTarget,
  openHostDesktop,
  returnToSession,
  type DesktopLaunchTarget,
} from './open-host-desktop'
import { useDesktopKeepAliveStore } from './desktop-keep-alive'
import {
  type DesktopSessionView,
  getDesktopController,
  isDesktopSessionLive,
  useDesktopSessionStore,
} from './desktop-session-store'

export type DesktopEntry =
  | { kind: 'host'; target: DesktopLaunchTarget }
  | { kind: 'workspace'; workspaceRef: WorkspaceRef; tabScope?: string; capture: boolean }
  | { kind: 'unsupported'; reason: string }
export type DesktopContext = Extract<ContextTarget, { kind: 'desktop-entry' }>

export function resolveDesktopEntry(workspaceRef: WorkspaceRef, tabScope?: string): DesktopEntry {
  const id = hostIdFromScope(tabScope)
  if (id !== undefined || isHostsWorkspace(workspaceRef)) {
    const target = id && hostDesktopTarget(id, workspaceRef)
    return target
      ? { kind: 'host', target }
      : {
          kind: 'unsupported',
          reason: '当前主机或设备不支持远程桌面，请选择 SSH、CodexHost 或 CCLink 主机。',
        }
  }
  if (workspaceRef.kind === 'remote' && !tabScope)
    return { kind: 'host', target: projectDesktopTarget(workspaceRef) }
  return {
    kind: 'workspace',
    workspaceRef,
    tabScope,
    capture:
      workspaceRef.kind === 'local' &&
      !isFixedSpacePath(useFixedSpacesStore.getState().spaces, workspaceRef.path) &&
      supportsLocalCapture({ workspaceRef, tabScope }),
  }
}

function stale(): never {
  throw new StaleContextTargetError('桌面会话已关闭或目标已变化，请重新选择。')
}

function currentEntry(context?: ContextTarget) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  const scope = useTabStore.getState().tabScope
  const entry = resolveDesktopEntry(ref, scope)
  if (
    context?.kind === 'desktop-entry' &&
    (context.workspaceKey !== workspaceRefKey(ref) ||
      context.tabScope !== scope ||
      context.hostKey !== (entry.kind === 'host' ? entry.target.hostKey : undefined))
  )
    stale()
  return entry
}

function contextTab(context: DesktopContext) {
  const id = context.tabId
  if (!id) return stale()
  const tab =
    useTabStore.getState().tabs.find((t) => t.id === id) ??
    useDesktopKeepAliveStore.getState().parked[id]
  if (
    tab?.type !== 'remote-desktop' ||
    !tab.workspaceRef ||
    (!context.elsewhere &&
      (workspaceRefKey(tab.workspaceRef) !== context.workspaceKey ||
        tab.tabScope !== context.tabScope))
  )
    return stale()
  return tab
}

export function connectionId(tabId: string) {
  const controller = getDesktopController(tabId)
  return controller?.currentSessionId?.() ?? controller?.currentSourceId?.()
}

export function disconnectDesktop(context?: ContextTarget) {
  if (context?.kind !== 'desktop-entry') return stale()
  currentEntry(context)
  const tab = contextTab(context)
  const controller = getDesktopController(tab.id)
  const view = useDesktopSessionStore.getState().sessions[tab.id]
  if (
    !controller ||
    connectionId(tab.id) !== context.connectionId ||
    !isDesktopSessionLive(view) ||
    disconnectLabel(view) !== context.disconnect
  )
    return stale()
  controller.disconnect()
}
export function disconnectLabel(view?: DesktopSessionView) {
  if (!view || !isDesktopSessionLive(view)) return
  return view.mode === 'local-capture'
    ? '停止预览'
    : view.phase === 'connected'
      ? '断开远程桌面'
      : '取消连接'
}

export function openDesktopEntry(
  onFocusGroup?: () => void,
  context?: ContextTarget,
  knownDeviceId?: string,
) {
  const entry = currentEntry(context)
  if (entry.kind === 'unsupported') throw Error(entry.reason)
  const expected = context?.kind === 'desktop-entry' ? context : undefined
  const { tabs, activeTabId } = useTabStore.getState()
  const { sessions } = useDesktopSessionStore.getState()
  if (
    expected?.tabId &&
    expected.disconnect &&
    (!isDesktopSessionLive(sessions[expected.tabId]) ||
      connectionId(expected.tabId) !== expected.connectionId)
  )
    return stale()
  if (expected?.elsewhere) {
    const other = contextTab(expected)
    if (!isDesktopSessionLive(sessions[other.id])) return stale()
    return returnToSession(other)
  }
  if (entry.kind === 'host') {
    const deviceId = expected?.deviceId ?? knownDeviceId
    if (
      expected &&
      findHostDesktopTab(entry.target, tabs, activeTabId, sessions, deviceId)?.id !== expected.tabId
    )
      return stale()
    return openHostDesktop(entry.target, onFocusGroup, deviceId, expected)
  }
  const tab = findLocalDesktopTab(
    entry.workspaceRef,
    tabs,
    activeTabId,
    sessions,
    entry.tabScope,
    entry.capture,
  )
  if (expected && tab?.id !== expected.tabId) return stale()
  return openLocalDesktop(tab, onFocusGroup, entry.capture, tab && sessions[tab.id])
}

export function openOtherVnc(onFocusGroup?: () => void, context?: ContextTarget) {
  currentEntry(context)
  onFocusGroup?.()
  useTabStore.getState().openTab({
    type: 'remote-desktop',
    title: '远程桌面',
    icon: '🖥',
    forceNew: true,
    desktopMode: 'vnc',
  })
}
