import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { OpenPages } from './open-pages'
import { ProjectSessionsDock } from '../agent-conversations/project-sessions-dock'

export function AppSidebarSections({
  activeWorkspaceRef,
  sidebarContentVisible,
  hasPanel,
  defaultExpanded,
  revealChatLayout,
  children,
}: {
  activeWorkspaceRef: WorkspaceRef
  sidebarContentVisible: boolean
  hasPanel: boolean
  defaultExpanded: boolean
  revealChatLayout: () => void
  children?: React.ReactNode
}) {
  const key = workspaceRefKey(activeWorkspaceRef) ?? 'global'
  return (
    <div className="open-pages-layout">
      {sidebarContentVisible && <OpenPages key={`pages:${key}`} hasPanel={hasPanel} />}
      {children}
      {activeWorkspaceRef.kind !== 'remote' && (
        <ProjectSessionsDock
          key={`sessions:${key}`}
          hasPanel={hasPanel}
          workspace={activeWorkspaceRef}
          defaultExpanded={defaultExpanded}
          revealChatLayout={revealChatLayout}
        />
      )}
    </div>
  )
}
