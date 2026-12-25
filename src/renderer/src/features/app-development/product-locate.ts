import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useUIStore } from '../../stores/ui-store'

type Place = { target: string } | { path: string }
let locator: ((place: Place) => boolean) | undefined

/** The open App 开发 session answers. Anything outside its verified tree is left to the caller. */
export function setProductLocator(next?: (place: Place) => boolean) {
  locator = next
}

export function locateProductPath(path: string): boolean {
  return locator?.({ path }) ?? false
}

/** From a sent message back to its object, reopening the single project tab when needed. */
export function locateProductTarget(target: string): boolean {
  if (locator) return locator({ target })
  const workspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
  if (workspaceRef.kind !== 'local') return false
  useUIStore.getState().showPanel('workspace-home')
  const store = useTabStore.getState()
  store.openTab({ type: 'app-development', title: 'App 开发', icon: '◫', workspaceRef })
  useTabStore.setState((s) => ({
    tabs: s.tabs.map((t) =>
      t.id === s.activeTabId && t.type === 'app-development'
        ? { ...t, productSelection: target, productVia: undefined }
        : t,
    ),
  }))
  return true
}
