import { useEffect } from 'react'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { remoteHostPresence, useCclinkStore } from '../../stores/cclink-store'
import { useWorkspaceStore } from '../../stores/workspace-store'

// One workbench observer feeds the status bar, project tools and all open conversations.
export function useRemoteWorkspaceStatus() {
  const activeWorkspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const status = useWorkspaceStore((s) => s.remoteStatus)
  const realtime = useCclinkStore((s) =>
    activeWorkspaceRef.kind === 'remote' && activeWorkspaceRef.transport === 'cclink'
      ? s.realtime.state
      : undefined,
  )
  const hostPresence = useCclinkStore((s) =>
    activeWorkspaceRef.kind === 'remote' && activeWorkspaceRef.transport === 'cclink'
      ? remoteHostPresence(s, activeWorkspaceRef.endpointId)
      : undefined,
  )
  const hostLink = useCodexHostSessionStore((s) =>
    activeWorkspaceRef.kind === 'remote' && activeWorkspaceRef.transport === 'codexhost'
      ? s.links[activeWorkspaceRef.endpointId]
      : undefined,
  )
  const committing = useWorkspaceStore((s) => s.committing)
  const generation = useWorkspaceStore((s) => s.generation)
  const disconnected =
    realtime !== undefined && (realtime !== 'online' || (hostPresence && hostPresence !== 'online'))
  useEffect(() => {
    // A reply during hydration would be discarded by isWorkspaceTargetCurrent.
    if (committing) return
    const workspace = useWorkspaceStore.getState()
    if (disconnected) workspace.invalidateRemoteStatus()
    else void workspace.refreshRemoteStatus()
  }, [committing, generation, realtime, hostPresence, hostLink, disconnected])

  useEffect(() => {
    if (committing || disconnected || realtime !== 'online' || !status?.remoteError?.retryable)
      return
    const timer = window.setTimeout(() => {
      const workspace = useWorkspaceStore.getState()
      if (workspace.generation === generation && workspace.remoteStatus === status)
        void workspace.refreshRemoteStatus()
    }, 5000)
    return () => window.clearTimeout(timer)
  }, [committing, generation, realtime, disconnected, status])
}
