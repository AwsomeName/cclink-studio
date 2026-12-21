import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import { editingLastQueuedMessage } from '../agent-conversations/conversation-queue'
import { useWorkspaceStore } from '../../stores/workspace-store'

/** One application subscription; both panel layouts only project the CCLink-owned queue. */
export function installRemoteMessageQueue(): () => void {
  let disposed = false
  let scheduled = false
  const lifecycle = new AbortController()
  const schedule = (): void => {
    if (disposed || scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (disposed) return
      for (const key of Object.keys(useCclinkStore.getState().remoteMessageQueues)) {
        void useCclinkStore.getState().dispatchRemoteMessage(key, lifecycle.signal)
      }
    })
  }
  const unsubscribe = useCclinkStore.subscribe((state, previous) => {
    const disconnected = state.realtime.state !== 'online' && previous.realtime.state === 'online'
    const changes = state.servers !== previous.servers
    const lost = changes
      ? previous.servers.filter(
          (old) =>
            old.status === 'online' &&
            !state.servers.some((s) => s.id === old.id && s.status === 'online'),
        )
      : []
    if (disconnected || lost.length) {
      const remoteMessageQueues = { ...state.remoteMessageQueues }
      for (const [key, queue] of Object.entries(remoteMessageQueues)) {
        if (!disconnected && !lost.some((server) => server.id === queue.ref.endpointId)) continue
        remoteMessageQueues[key] = {
          ...queue,
          needsReconcile: queue.awaitingCompletion,
          pauseReason: editingLastQueuedMessage(queue)
            ? queue.pauseReason
            : '远程连接已中断，请恢复连接并核对执行结果后继续队列',
        }
      }
      useCclinkStore.setState({ remoteMessageQueues })
    }
    const active = state.activeSessionsRef
    if (
      changes &&
      active &&
      sameWorkspaceIdentity(active, useWorkspaceStore.getState().activeWorkspaceRef) &&
      state.realtime.state === 'online' &&
      (previous.serversCheckedAt !== null ||
        previous.servers.length > 0 ||
        Object.values(state.remoteMessageQueues).some(
          (q) => q.ref.endpointId === active.endpointId && q.needsReconcile,
        )) &&
      state.servers.some((s) => s.id === active.endpointId && s.status === 'online') &&
      !previous.servers.some((s) => s.id === active.endpointId && s.status === 'online')
    ) {
      void state.loadSessions(active)
    }
    schedule()
  })
  const unsubscribeWorkspace = useWorkspaceStore.subscribe(schedule)
  const unsubscribeUpload = window.cclinkStudio.cclink.onImageUploadProgress((progress) => {
    useCclinkStore.setState((state) => {
      const entry = Object.entries(state.remoteMessageQueues).find(
        ([, queue]) => queue.dispatchId === progress.uploadId,
      )
      if (!entry) return state
      return {
        remoteMessageQueues: {
          ...state.remoteMessageQueues,
          [entry[0]]: { ...entry[1], uploadProgress: progress },
        },
      }
    })
  })
  schedule()
  return () => {
    disposed = true
    lifecycle.abort()
    unsubscribe()
    unsubscribeWorkspace()
    unsubscribeUpload()
  }
}
