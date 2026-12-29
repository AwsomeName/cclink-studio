import type { Tab } from '../../types'
import { workspacePage, isHostsWorkspace } from '../workspace-open/fixed-spaces-store'
export function supportsLocalCapture(tab: Pick<Tab, 'workspaceRef' | 'tabScope'>): boolean {
  return (
    tab.workspaceRef?.kind === 'local' &&
    tab.tabScope === undefined &&
    workspacePage(tab.workspaceRef) === 'workbench' &&
    !isHostsWorkspace(tab.workspaceRef)
  )
}
export function desktopModeOf(tab: Tab): NonNullable<Tab['desktopMode']> {
  if (!supportsLocalCapture(tab)) return 'vnc'
  return tab.desktopMode ?? (tab.desktopTarget ? 'vnc' : 'local-capture')
}
