import { frontendTab } from '../hosting/frontend-tab'
import { activateOrFocusTab } from '../../utils/activate-or-focus-tab'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { WorkspaceFrontend } from '@shared/ipc/personal-app'
import type { HostingTarget } from '@shared/backend-hosting'
export function openHosting(
  root: string,
  target: 'apps' | 'services' | 'cloud' | WorkspaceFrontend | HostingTarget,
  { autoOpen = true }: { autoOpen?: boolean } = {},
) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (ref.kind !== 'local' || ref.path !== root) return
  const ui = useUIStore.getState()
  if (ui.agentPanelMode === 'center') ui.setAgentPanelMode('right', 'user')
  const app = typeof target === 'object' && !('platform' in target) ? target : undefined
  const backend = target !== 'apps' && !app
  const panel = backend ? 'backend-hosting' : 'frontend-hosting'
  ui.showPanel(panel, 'user')
  const store = useTabStore.getState()
  if (target === 'apps' && autoOpen) {
    const active = store.getActiveTab()
    if (active && frontendTab(active, root)) return
    const existing = store.tabs.find(
      (t) => t.workspaceRef && t.type !== 'frontend-hosting' && frontendTab(t, root),
    )
    if (existing) return void activateOrFocusTab(existing.id)
  }
  store.openTab({
    frontendAutoOpen: target === 'apps' ? autoOpen : undefined,
    workspaceRef: ref,
    type: app ? 'workspace-frontend' : panel,
    title:
      app?.name ??
      (typeof target === 'object' && 'platform' in target && target.platform === 'google-cloud-run'
        ? '后端 · Google Cloud Run'
        : backend
          ? '后端'
          : '前端'),
    frontendId: app?.id,
    icon: backend ? '☁' : '◫',
    hostingTarget:
      typeof target === 'object' && 'platform' in target
        ? target
        : target === 'services'
          ? { platform: 'local-service' }
          : undefined,
  })
}

export const legacyApp = { id: 'legacy', name: '项目自定义应用' } as const
