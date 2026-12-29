import { sameWorkspaceIdentity, type WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import type { Tab } from '../../types'
import { isDesktopSessionLive, type DesktopSessionView } from './desktop-session-store'
export function findLocalDesktopTab(
  ref: WorkspaceRef,
  tabs: Tab[],
  active: string | null,
  sessions: Record<string, DesktopSessionView>,
) {
  const candidates = tabs.filter(
    (t) =>
      t.type === 'remote-desktop' &&
      t.tabScope === undefined &&
      t.workspaceRef &&
      sameWorkspaceIdentity(t.workspaceRef, ref),
  )
  return (
    candidates.find((t) => t.id === active) ??
    candidates.findLast((t) => isDesktopSessionLive(sessions[t.id])) ??
    candidates.at(-1)
  )
}
export function openLocalDesktop(tab?: Tab, onFocusGroup?: () => void) {
  const store = useTabStore.getState()
  if (tab) return store.activateTab(tab.id)
  onFocusGroup?.()
  return store.openTab({
    type: 'remote-desktop',
    title: '桌面',
    desktopMode: 'local-capture',
    icon: '🖥',
    forceNew: true,
  })
}
