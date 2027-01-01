import { sameWorkspaceIdentity, type WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import type { Tab } from '../../types'
import {
  getDesktopController,
  isDesktopSessionLive,
  type DesktopSessionView,
} from './desktop-session-store'
export function findLocalDesktopTab(
  ref: WorkspaceRef,
  tabs: Tab[],
  active: string | null,
  sessions: Record<string, DesktopSessionView>,
  tabScope?: string,
  capture = true,
) {
  const candidates = tabs.filter(
    (t) =>
      t.type === 'remote-desktop' &&
      t.tabScope === tabScope &&
      (!capture ||
        t.desktopMode !== 'vnc' ||
        t.desktopTarget ||
        isDesktopSessionLive(sessions[t.id]) ||
        sessions[t.id]?.interrupted) &&
      t.workspaceRef &&
      sameWorkspaceIdentity(t.workspaceRef, ref),
  )
  return (
    candidates.find((t) => t.id === active) ??
    candidates.findLast((t) => isDesktopSessionLive(sessions[t.id])) ??
    candidates.at(-1)
  )
}
export function openLocalDesktop(
  tab?: Tab,
  onFocusGroup?: () => void,
  capture = true,
  view?: DesktopSessionView,
) {
  const store = useTabStore.getState()
  if (tab) {
    store.activateTab(tab.id)
    if (
      view?.mode === 'vnc' &&
      view.interrupted &&
      !isDesktopSessionLive(view) &&
      useTabStore.getState().activeTabId === tab.id
    )
      getDesktopController(tab.id)?.reconnect()
    return
  }
  onFocusGroup?.()
  return store.openTab({
    type: 'remote-desktop',
    title: capture ? '桌面' : '远程桌面',
    desktopMode: capture ? 'local-capture' : 'vnc',
    icon: '🖥',
    forceNew: true,
  })
}
