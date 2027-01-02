import { sameWorkspaceIdentity, type ProjectRef } from '@shared/workspace-ref'
import { isRegisteredSite } from '@shared/registered-application'
import type { Tab } from '../../types'
import { frontendTab } from '../hosting/frontend-tab'
import { activateOrFocusTab } from '../../utils/activate-or-focus-tab'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { WorkspaceFrontend } from '@shared/ipc/personal-app'
import type { HostingTarget } from '@shared/backend-hosting'
export function projectAppTab(tab: Tab | undefined) {
  return (
    tab?.type === 'workspace-frontend' ||
    (tab?.type === 'browser' && isRegisteredSite(tab.initialUrl))
  )
}
export function openHosting(
  root: string | ProjectRef,
  target: 'frontend' | 'apps' | 'services' | 'cloud' | WorkspaceFrontend | HostingTarget,
) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (
    ref.kind === 'global' ||
    (ref.kind === 'remote' && target !== 'frontend') ||
    !sameWorkspaceIdentity(ref, typeof root === 'string' ? { kind: 'local', path: root } : root)
  )
    return
  const ui = useUIStore.getState()
  if (ui.agentPanelMode === 'center') ui.setAgentPanelMode('right', 'user')
  const app = typeof target === 'object' && !('platform' in target) ? target : undefined
  const store = useTabStore.getState()
  if (target === 'apps' || app) {
    ui.showPanel('workspace-home', 'user')
    store.openTab({
      workspaceRef: ref,
      type: app ? 'workspace-frontend' : 'settings',
      settingsSection: app ? undefined : 'personalization',
      title: app?.name ?? '项目应用',
      frontendId: app?.id,
      icon: '◫',
    })
    return
  }
  const backend = target !== 'frontend'
  const panel = backend ? 'backend-hosting' : 'frontend-hosting'
  ui.showPanel(panel, 'user')
  if (!backend) {
    const active = store.getActiveTab()
    const page =
      (active && active.type !== 'frontend-hosting' && frontendTab(active, root)
        ? active
        : undefined) ??
      store.tabs.find(
        (t) => t.workspaceRef && t.type !== 'frontend-hosting' && frontendTab(t, root),
      )
    if (page) {
      if (page !== active) void activateOrFocusTab(page.id)
      closeFrontendLanding(root)
      return
    }
  }
  store.openTab({
    workspaceRef: ref,
    type: panel,
    title:
      typeof target === 'object' && 'platform' in target && target.platform === 'google-cloud-run'
        ? '后端 · Google Cloud Run'
        : backend
          ? '后端'
          : '前端',
    icon: backend ? '☁' : '◫',
    hostingTarget:
      typeof target === 'object' && 'platform' in target
        ? target
        : target === 'services'
          ? { platform: 'local-service' }
          : undefined,
  })
}

export function closeFrontendLanding(root: string | ProjectRef) {
  const store = useTabStore.getState()
  for (const tab of store.tabs) {
    if (tab.type === 'frontend-hosting' && tab.workspaceRef && frontendTab(tab, root))
      store.closeTab(tab.id)
  }
}

export const legacyApp = { id: 'legacy', name: '项目自定义应用' } as const
