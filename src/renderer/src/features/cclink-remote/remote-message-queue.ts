import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import { queueGate, nextQueueReadDelay } from '../agent-conversations/conversation-queue'
import { deviceAvailable } from './remote-message-queue-state'
import { useWorkspaceStore } from '../../stores/workspace-store'

/** One application subscription; both panel layouts only project the CCLink-owned queue. */
export function installRemoteMessageQueue(): () => void {
  let disposed = false
  let scheduled = false
  const lifecycle = new AbortController()
  // Bootstrap performs the initial reconnect read. Retry a missing idle confirmation
  // once per active workspace, regardless of how many conversations are waiting.
  let retry: ReturnType<typeof setTimeout> | undefined
  let delay = 0
  const cancelRetry = () => {
    clearTimeout(retry)
    retry = undefined
    delay = 0
  }
  const waitingWorkspace = () => {
    const state = useCclinkStore.getState()
    const ref = state.activeSessionsRef
    if (
      !ref ||
      !deviceAvailable(state, ref) ||
      !sameWorkspaceIdentity(ref, useWorkspaceStore.getState().activeWorkspaceRef)
    )
      return
    if (
      Object.values(state.remoteMessageQueues).some(
        (q) =>
          q.needsReconcile &&
          !q.dispatchId &&
          q.items.length &&
          sameWorkspaceIdentity(q.ref, ref) &&
          (!q.pauseReason ||
            !state.sessions.some(
              (s) => s.id === q.sessionId && s.statusUnconfirmed === 'unsupported',
            )),
      )
    )
      return ref
  }
  const schedule = (): void => {
    if (disposed || scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (disposed) return
      if (!waitingWorkspace()) cancelRetry()
      else if (!retry && !useCclinkStore.getState().loading) {
        delay = nextQueueReadDelay(delay)
        retry = setTimeout(() => {
          retry = undefined
          const ref = waitingWorkspace()
          const state = useCclinkStore.getState()
          if (ref && !disposed && !state.loading) void state.loadSessions(ref)
        }, delay)
        retry.unref?.()
      }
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
      cancelRetry()
      const remoteMessageQueues = { ...state.remoteMessageQueues }
      for (const [key, queue] of Object.entries(remoteMessageQueues)) {
        if (!disconnected && !lost.some((server) => server.id === queue.ref.endpointId)) continue
        remoteMessageQueues[key] = {
          ...queue,
          needsReconcile:
            !!queue.sessionId &&
            (queue.awaitingCompletion || !!queue.items.length || !!queue.needsReconcile),
          pauseReason:
            queueGate({
              pauseReason: queue.pauseReason,
              interruptedDelivery: queue.awaitingCompletion,
            }).pauseReason ?? null,
        }
      }
      useCclinkStore.setState({ remoteMessageQueues })
    }
    const active = state.activeSessionsRef
    const pending =
      active &&
      Object.values(state.remoteMessageQueues).some(
        (q) => sameWorkspaceIdentity(q.ref, active) && q.needsReconcile,
      )
    if (
      active &&
      sameWorkspaceIdentity(active, useWorkspaceStore.getState().activeWorkspaceRef) &&
      state.realtime.state === 'online' &&
      changes &&
      (previous.serversCheckedAt !== null || previous.servers.length || pending) &&
      state.servers.some((s) => s.id === active.endpointId && s.status === 'online') &&
      !previous.servers.some((s) => s.id === active.endpointId && s.status === 'online')
    ) {
      void state.loadSessions(active)
    }
    schedule()
  })
  const unsubscribeWorkspace = useWorkspaceStore.subscribe((state, previous) => {
    if (!sameWorkspaceIdentity(state.activeWorkspaceRef, previous.activeWorkspaceRef)) cancelRetry()
    schedule()
  })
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
    cancelRetry()
    lifecycle.abort()
    unsubscribe()
    unsubscribeWorkspace()
    unsubscribeUpload()
  }
}
