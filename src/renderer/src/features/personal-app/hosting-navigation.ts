import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { WorkspaceFrontend } from '@shared/ipc/personal-app'
export function openHosting(
  root: string,
  target: 'apps' | 'services' | 'cloud' | WorkspaceFrontend,
) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (ref.kind !== 'local' || ref.path !== root) return
  const ui = useUIStore.getState()
  if (ui.agentPanelMode === 'center') ui.setAgentPanelMode('right', 'user')
  ui.showPanel('workspace-home')
  useTabStore.getState().openTab({
    workspaceRef: ref,
    type:
      target === 'cloud'
        ? 'cloud-services'
        : target === 'apps'
          ? 'workspace-apps'
          : target === 'services'
            ? 'workspace-services'
            : 'workspace-frontend',
    title:
      target === 'cloud'
        ? '云服务'
        : target === 'apps'
          ? '应用'
          : target === 'services'
            ? '后台管理'
            : target.name,
    frontendId: typeof target === 'object' ? target.id : undefined,
    icon: target === 'cloud' ? '☁' : target === 'services' ? '▤' : '◫',
  })
}

export const legacyApp = { id: 'legacy', name: '项目自定义应用' } as const
