import type { RemoteWorkspaceRef } from '@shared/workspace-ref'

/**
 * Right-hand panel of a CodexHost remote workspace (ADR 0045). Sessions are projected by the
 * main process (CodexHostSessionService); they never enter the local agent store, and this
 * panel never starts the CCLink remote controller.
 */
export function CodexHostAgentPanel({
  workspaceRef,
}: {
  workspaceRef: RemoteWorkspaceRef
}): React.ReactElement {
  return (
    <div className="cclink-panel-state" data-codexhost-agent-panel={workspaceRef.endpointId}>
      <strong>CodexHost 会话</strong>
      <span>在这台电脑上新建会话、对话、审批和停止的功能正在接入。</span>
    </div>
  )
}

/** Session list of a CodexHost workspace: only sessions Studio created (ADR 0045 §3). */
export function CodexHostSessionsList(): React.ReactElement {
  return <div className="cclink-panel-state">还没有在 Studio 里建的 CodexHost 会话</div>
}
