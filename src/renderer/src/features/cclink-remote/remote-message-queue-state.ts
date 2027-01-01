import {
  attachmentWarning,
  queueBlock,
  REVIEW_PAUSE,
  RESTORED_PAUSE,
} from '../agent-conversations/remote-draft-recovery'
import { checkpointRemoteSend } from '../agent-conversations/remote-draft-flush'
import { inlineTerminalGrants } from '../agent-composer/inline-terminal-grants'
import { remoteReferenceError } from '../agent-conversations/payload'
import {
  boundMessage,
  remoteDispatchGuard,
  remoteSendBlocked,
} from '../agent-conversations/bound-tab-context'
import {
  submissionPreview,
  type SubmissionPreview,
  submitConversationDraft,
  recoverConversationDraft,
  omitKey,
} from '../agent-conversations/conversation-submission'
import {
  INTERRUPTED_DELIVERY,
  afterDeliveryReview,
  queueGate,
  editingLastQueuedMessage,
  shouldEnqueue,
  insertWaiting,
  pauseAfterEnqueue,
  changeWaiting,
  queueFull,
  QUEUE_FULL,
  terminalMountKeys,
  type TerminalQueueMessage,
} from '../agent-conversations/conversation-queue'
import { imageImportBlockReason, moveImageImport } from '../agent-conversations/image-import-jobs'
import type { StateCreator } from 'zustand'
import type { CclinkRealtimeEvent, CclinkImageUploadProgress } from '@shared/ipc/cclink'
import { remoteAgentComposerKey, sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import {
  workspaceRefKey,
  sameWorkspaceIdentity,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import type { CclinkState } from '../../stores/cclink-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'

export function remoteMessageSizeError(content: string): string | undefined {
  if (new TextEncoder().encode(content.trim()).length > 8 * 1024)
    return '单条远程消息不能超过 8 KiB，请拆分后发送'
  return undefined
}

export const TRACKING_STOPPED = '已停止跟踪，不代表远端已取消；请确认远端状态后继续队列'

export type RemoteQueuedMessage = TerminalQueueMessage

export interface RemoteMessageQueue {
  ref: RemoteWorkspaceRef
  sessionId: string | null
  items: RemoteQueuedMessage[]
  pauseReason: string | null
  dispatchId: string | null
  /** Current manual submission is never a waiting queue item. */
  directSubmission?: RemoteQueuedMessage
  manualResumeId?: string
  acceptedSubmission?: SubmissionPreview
  projectedDispatch?: boolean
  /** A projection of the existing main-process conversation lifecycle, never a timer. */
  lastTerminal?: string
  awaitingCompletion: boolean
  /** A disconnect may have hidden the terminal event. Wait for an online snapshot. */
  needsReconcile?: boolean
  uploadProgress?: CclinkImageUploadProgress
}

export function remoteHostPresence(
  state: Pick<CclinkState, 'servers' | 'serversCheckedAt'>,
  endpointId: string,
) {
  return (
    state.servers.find((server) => server.id === endpointId)?.status ??
    (state.serversCheckedAt !== null ? 'missing' : undefined)
  )
}

export function deviceAvailable(state: CclinkState, ref: RemoteWorkspaceRef) {
  const presence = remoteHostPresence(state, ref.endpointId)
  return state.realtime.state === 'online' && (!presence || presence === 'online')
}

// A completed or failed direct send can leave a transport pause on an empty outbox.
// Editing the last waiting item, however, deliberately keeps the queue paused.
export function pendingRemotePause(queue?: RemoteMessageQueue) {
  return queue && (queue.items.length || editingLastQueuedMessage(queue)) ? queue.pauseReason : null
}

export { remoteAgentComposerKey }

export interface RemoteMessageQueueSlice {
  remoteTerminalMounts: Record<string, import('../../types').AgentMountedResource[]>
  remoteMessageQueues: Record<string, RemoteMessageQueue>
  submitRemoteAgentDraft(
    ref: RemoteWorkspaceRef,
    sessionId: string | null,
    forceQueue?: boolean,
    instruction?: string,
  ): boolean
  enqueueRemoteAgentDraft(ref: RemoteWorkspaceRef, sessionId: string | null): boolean
  editRemoteQueuedMessage(key: string, id: string): boolean
  removeRemoteQueuedMessage(key: string, id: string): void
  pauseRemoteMessageQueue(key: string, reason: string | null): void
  dispatchRemoteMessage(key: string, signal?: AbortSignal, selectedId?: string): Promise<void>
}

export function projectRemoteQueueEvent(
  queues: Record<string, RemoteMessageQueue>,
  event: CclinkRealtimeEvent,
  online = true,
): Record<string, RemoteMessageQueue> {
  if (event.type !== 'conversation') return queues
  const entries = Object.entries(queues).filter(
    ([, queue]) =>
      queue.sessionId === event.sessionId &&
      queue.ref.endpointId === event.serverId &&
      (!event.ref || sameWorkspaceIdentity(queue.ref, event.ref)),
  )
  // Legacy events only identify the device and session. Never guess between roots.
  if (entries.length !== 1) return queues
  const [key, queue] = entries[0]
  const active = event.phase === 'started' || event.phase === 'streaming'
  const terminal = ['completed', 'error', 'untracked'].includes(event.phase ?? '')
  if (!active && !terminal) return queues
  // The current item can still await its send receipt after the run has failed.
  // Only queued follow-ups need pausing; an empty queue must allow a fresh manual send.
  const projected =
    event.phase === 'started' && event.message?.type === 'user' && event.submissionId
  const hasPendingMessages = queue.items.some((item) => item.id !== queue.dispatchId)
  return {
    ...queues,
    [key]: {
      ...queue,
      // The user row can land before the IPC receipt. Keep the dispatch lock until both settle.
      ...(projected && projected === queue.dispatchId
        ? { directSubmission: undefined, projectedDispatch: true }
        : {}),
      ...(terminal || (projected && projected === queue.acceptedSubmission?.id)
        ? { acceptedSubmission: undefined }
        : {}),
      awaitingCompletion: active,
      lastTerminal: terminal ? event.phase : undefined,
      needsReconcile: queue.needsReconcile && (!terminal || !online),
      pauseReason:
        queueGate({
          pauseReason: afterDeliveryReview(
            queue.pauseReason,
            INTERRUPTED_DELIVERY,
            !!queue.needsReconcile && queue.awaitingCompletion && event.phase === 'completed',
          ),
          review:
            event.phase === 'error' && hasPendingMessages
              ? '上一轮远程任务失败，请检查消息和诊断后继续队列'
              : event.phase === 'untracked'
                ? TRACKING_STOPPED
                : undefined,
        }).pauseReason ?? null,
    },
  }
}

function changeRemoteWaiting(
  state: CclinkState,
  key: string,
  id: string,
  action: 'edit' | 'remove',
) {
  const queue = state.remoteMessageQueues[key]
  const reply = state.remoteQuestionControls[key]
  if (!queue || (reply?.submitting && reply.queuedMessageId === id)) return
  const change = changeWaiting(queue, id, action, {
    text: state.remoteAgentDrafts[key] ?? '',
    images: state.remoteAgentImages[key],
    hasTransientResources: !!attachmentWarning(state.remoteMissingAttachments[key]),
  })
  if (!change) return
  return {
    remoteMessageQueues: {
      ...state.remoteMessageQueues,
      [key]: {
        ...queue,
        items: change.items,
        pauseReason:
          change.pauseReason === REVIEW_PAUSE && !change.items.some((row) => row.needsReview)
            ? RESTORED_PAUSE
            : (change.pauseReason ?? null),
      },
    },
    ...(action === 'edit'
      ? {
          remoteMissingAttachments: {
            ...state.remoteMissingAttachments,
            [key]: {
              missingImages: change.item.missingImages,
              missingTerminal: change.item.missingTerminal,
            },
          },
          remoteAgentDrafts: { ...state.remoteAgentDrafts, [key]: change.item.content },
          remoteAgentImages: { ...state.remoteAgentImages, [key]: change.item.pendingImages },
        }
      : {}),
  }
}

export const createRemoteMessageQueueSlice: StateCreator<
  CclinkState,
  [],
  [],
  RemoteMessageQueueSlice
> = (set, get, store) => ({
  remoteTerminalMounts: {},
  remoteMessageQueues: {},
  enqueueRemoteAgentDraft: (ref, sessionId) => get().submitRemoteAgentDraft(ref, sessionId, true),
  submitRemoteAgentDraft: (ref, sessionId, forceQueue = false, instruction) => {
    const key = remoteAgentComposerKey(ref, sessionId)
    const state = get()
    const missing = attachmentWarning(state.remoteMissingAttachments[key])
    if (!instruction && missing) {
      set({ error: missing })
      return false
    }
    if (!instruction && remoteSendBlocked(ref, sessionId)) return false
    const content = instruction ?? (state.remoteAgentDrafts[key] ?? '').trim()
    const wireContent = instruction ?? boundMessage(content, sessionId ?? '', ref)
    const pendingImages = instruction ? [] : [...(state.remoteAgentImages[key] ?? [])]
    const imageBlock = imageImportBlockReason(`remote:${key}`)
    if (imageBlock) {
      set({ error: imageBlock })
      return false
    }
    const session = state.sessions.find((item) => item.id === sessionId)
    if (
      (!content && !pendingImages.length) ||
      !state.session.loggedIn ||
      !sameWorkspaceIdentity(captureActiveWorkspaceTarget().ref, ref) ||
      (sessionId &&
        (!session || session.status === 'archived' || !sessionMatchesRemoteWorkspace(session, ref)))
    )
      return false
    const current = state.remoteMessageQueues[key]
    const mustQueue = shouldEnqueue(
      Boolean(
        forceQueue ||
        current?.dispatchId ||
        current?.awaitingCompletion ||
        current?.needsReconcile ||
        session?.status === 'active' ||
        state.remoteQuestionControls[key]?.submitting,
      ),
      current?.items,
      pendingRemotePause(current),
    )
    if (!mustQueue && !deviceAvailable(state, ref)) {
      set({ error: '远程连接不可用，请恢复连接后发送' })
      return false
    }
    if (queueFull(current?.items)) {
      set({ error: QUEUE_FULL })
      return false
    }
    const error =
      remoteMessageSizeError(wireContent) ??
      remoteReferenceError(
        wireContent,
        state.remoteTerminalMounts[key] ?? [],
        workspaceRefKey(ref)!,
        ref.transport,
      )
    if (error) {
      set({ error })
      return false
    }
    const { item: submitted } = submitConversationDraft({ text: content, images: pendingImages })
    const keys = instruction ? [] : terminalMountKeys(state.remoteTerminalMounts[key])
    const item = {
      ...submitted,
      ...(content !== wireContent && { wireContent }),
      ...(keys.length ? { terminalMounts: keys } : {}),
    }
    set({
      error: null,
      ...(!instruction && {
        remoteAgentDrafts: omitKey(state.remoteAgentDrafts, key),
        remoteAgentImages: omitKey(state.remoteAgentImages, key),
      }),
      remoteMessageQueues: {
        ...state.remoteMessageQueues,
        [key]: {
          ...(current ?? {
            ref: { ...ref },
            sessionId,
            pauseReason: null,

            dispatchId: null,
            awaitingCompletion: session?.status === 'active',
          }),
          needsReconcile: current?.needsReconcile || (!!sessionId && !deviceAvailable(state, ref)),
          items: mustQueue ? insertWaiting(current?.items, item) : [],
          ...(mustQueue
            ? current && {
                pauseReason: pauseAfterEnqueue(current.pauseReason, !instruction) ?? null,
              }
            : { directSubmission: item, pauseReason: null }),
        },
      },
    })
    // Start this user command immediately. The queue subscription only handles follow-ups.
    if (!mustQueue) void get().dispatchRemoteMessage(key)
    return true
  },
  editRemoteQueuedMessage: (key, id) => {
    const change = changeRemoteWaiting(get(), key, id, 'edit')
    if (!change) return false
    set(change)
    return true
  },
  removeRemoteQueuedMessage: (key, id) =>
    set((state) => changeRemoteWaiting(state, key, id, 'remove') ?? state),
  pauseRemoteMessageQueue: (key, pauseReason) => {
    const state = get()
    const queue = state.remoteMessageQueues[key]
    if (!queue || (!pauseReason && state.remoteControls[key]?.submitting)) return
    if (!pauseReason) pauseReason = queueBlock(queue.items, queue.items[0]) ?? null
    let next: RemoteMessageQueue = {
      ...queue,
      pauseReason,
      manualResumeId: !pauseReason && queue.pauseReason ? queue.items[0]?.id : undefined,
    }
    if (pauseReason === null && queue.pauseReason && queue.needsReconcile) {
      const target = captureActiveWorkspaceTarget()
      const session = state.sessions.find(
        (s) => s.id === queue.sessionId && sessionMatchesRemoteWorkspace(s, queue.ref),
      )
      if (
        queue.dispatchId ||
        !session ||
        session.status === 'archived' ||
        !deviceAvailable(state, queue.ref) ||
        !sameWorkspaceIdentity(target.ref, queue.ref)
      )
        return
      if (session.status === 'active' && session.statusUnconfirmed === 'unsupported') {
        // A legacy Agent cannot retire the cached active request. Only the user's
        // explicit review may release it, through the existing tracking owner.
        const control = { submitting: true }
        set({ remoteControls: { ...state.remoteControls, [key]: control } })
        void state.stopTrackingAgentRun(queue.ref, session.id).then((ok) => {
          const controls = get().remoteControls
          if (controls[key] !== control) return
          set({ remoteControls: omitKey(controls, key) })
          const current = get().remoteMessageQueues[key]
          if (current?.pauseReason !== TRACKING_STOPPED) return
          if (!ok) get().pauseRemoteMessageQueue(key, queue.pauseReason)
          else if (
            isWorkspaceTargetCurrent(target) &&
            current.items[0] === queue.items[0] &&
            !current.needsReconcile &&
            !current.awaitingCompletion
          )
            get().pauseRemoteMessageQueue(key, null)
        })
        return
      }
      if (session.status === 'idle')
        next = {
          ...next,
          acceptedSubmission: undefined,
          awaitingCompletion: false,
          needsReconcile: false,
        }
    }
    set({ remoteMessageQueues: { ...state.remoteMessageQueues, [key]: next } })
  },
  dispatchRemoteMessage: async (initialKey, signal, selectedId) => {
    let key = initialKey
    const queue = get().remoteMessageQueues[key]
    const item = selectedId
      ? queue?.items.find((entry) => entry.id === selectedId)
      : (queue?.directSubmission ?? queue?.items[0])
    const direct = Boolean(queue?.directSubmission)
    const target = captureActiveWorkspaceTarget()
    if (
      signal?.aborted ||
      !item ||
      queue.dispatchId ||
      queue.awaitingCompletion ||
      queue.needsReconcile ||
      (selectedId
        ? queue.directSubmission || get().remoteControls[key]?.submitting
        : queue.pauseReason) ||
      get().remoteQuestionControls[key]?.submitting ||
      !get().session.loggedIn ||
      !deviceAvailable(get(), queue.ref) ||
      !sameWorkspaceIdentity(target.ref, queue.ref)
    )
      return
    const blocked = queueBlock(queue.items, item)
    if (blocked) {
      get().pauseRemoteMessageQueue(key, blocked)
      return
    }
    if (
      queue.sessionId &&
      get().sessions.find(
        (session) =>
          session.id === queue.sessionId && sessionMatchesRemoteWorkspace(session, queue.ref),
      )?.status !== 'idle'
    )
      return
    const verified =
      queue.sessionId && remoteDispatchGuard(workspaceRefKey(queue.ref)!, queue.sessionId)
    if (!direct && verified && !verified()) return
    const manual = direct || !!selectedId || queue.manualResumeId === item.id
    const accountId = get().session.user?.id
    const selectedAtDispatch = get().selectedSessionId
    const ownsDispatch = (): boolean =>
      get().session.user?.id === accountId && get().remoteMessageQueues[key]?.dispatchId === item.id
    const update = (patch: Partial<RemoteMessageQueue>): void => {
      if (!ownsDispatch()) return
      set((state) => ({
        remoteMessageQueues: {
          ...state.remoteMessageQueues,
          [key]: { ...state.remoteMessageQueues[key], ...patch },
        },
      }))
    }
    const fail = (reason: string, unknown = false): void => {
      if (!ownsDispatch()) return
      set((state) => {
        const current = state.remoteMessageQueues[key]
        const { draft, items } = unknown
          ? {
              draft: undefined,
              items: (direct ? [item, ...current.items] : current.items).map((row) =>
                row.id === item.id ? { ...row, needsReview: true } : row,
              ),
            }
          : direct
            ? recoverConversationDraft(
                item,
                { text: state.remoteAgentDrafts[key], images: state.remoteAgentImages[key] },
                current.items,
                { imageScope: 'remote:' + key },
              )
            : { draft: undefined, items: current.items }
        return {
          ...(isWorkspaceTargetCurrent(target) &&
          (state.selectedSessionId === selectedAtDispatch ||
            state.selectedSessionId === current.sessionId)
            ? { error: reason }
            : {}),
          ...(draft
            ? {
                remoteAgentDrafts: { ...state.remoteAgentDrafts, [key]: draft.text },
                remoteAgentImages: { ...state.remoteAgentImages, [key]: draft.images },
              }
            : {}),
          remoteMessageQueues: {
            ...state.remoteMessageQueues,
            [key]: {
              ...current,
              items,
              directSubmission: undefined,
              awaitingCompletion: false,
              needsReconcile: false,
              pauseReason: unknown
                ? REVIEW_PAUSE
                : items.length
                  ? (current.pauseReason ?? reason)
                  : null,
            },
          },
        }
      })
    }
    set((state) => ({
      error: null,
      remoteMessageQueues: {
        ...state.remoteMessageQueues,
        [key]: { ...queue, dispatchId: item.id, manualResumeId: undefined },
      },
    }))
    try {
      if (verified && !verified()) throw Error('正在核对专属会话，请核对后重试')
      const saving = checkpointRemoteSend('cclink', key, manual)
      if (saving) await saving
      if (!ownsDispatch()) return
      const status = await window.cclinkStudio.remote.getStatus(queue.ref)
      if (!ownsDispatch()) return
      if (!direct && !selectedId && get().remoteMessageQueues[key].needsReconcile) return
      if (!direct && !selectedId && queue.sessionId && status.state === 'offline') {
        update({ needsReconcile: true })
        return
      }
      if (signal?.aborted) throw new Error('队列调度已停止，请确认后继续队列')
      if (
        status.state !== 'online' ||
        status.compatibility === 'upgrade-required' ||
        !status.capabilities.agent.session ||
        !status.capabilities.agent.stream ||
        (item.pendingImages.length > 0 && !status.capabilities.agent.imageInput)
      ) {
        throw new Error(
          status.remoteError?.message || '远程 Agent 离线或不支持这条消息，请检查后继续队列',
        )
      }
      if (!isWorkspaceTargetCurrent(target))
        throw new Error('工作空间已切换，请返回原会话后继续队列')
      let sessionId = queue.sessionId
      if (!sessionId) {
        const session = await window.cclinkStudio.cclink.createSession({
          ref: queue.ref,
          name: '新远程会话',
        })
        if (!ownsDispatch()) return
        if (!sessionMatchesRemoteWorkspace(session, queue.ref))
          throw Error('新会话来源与原工作空间不一致')
        sessionId = session.id
        const newKey = remoteAgentComposerKey(queue.ref, sessionId)
        moveImageImport('remote:' + key, {
          scope: 'remote:' + newKey,
          getImages: () => get().remoteAgentImages[newKey] ?? [],
          accept: (images) => {
            if (get().session.user?.id === accountId && isWorkspaceTargetCurrent(target))
              get().addRemoteAgentImages(newKey, images)
          },
        })
        set((state) => {
          const projectHere =
            isWorkspaceTargetCurrent(target) &&
            (!state.activeSessionsRef || sameWorkspaceIdentity(state.activeSessionsRef, queue.ref))
          const queues = { ...state.remoteMessageQueues }
          queues[newKey] = { ...queues[key], sessionId }
          delete queues[key]
          const terminals = { ...state.remoteTerminalMounts }
          if (terminals[key]) {
            terminals[newKey] = terminals[key]
            delete terminals[key]
          }
          const drafts = { ...state.remoteAgentDrafts }
          const images = { ...state.remoteAgentImages }
          if (drafts[key] !== undefined) {
            drafts[newKey] = drafts[key]
            delete drafts[key]
          }
          if (images[key]) {
            images[newKey] = images[key]
            delete images[key]
          }
          return {
            remoteMessageQueues: queues,
            remoteTerminalMounts: terminals,
            remoteAgentDrafts: drafts,
            remoteAgentImages: images,
            sessions: projectHere
              ? [session, ...state.sessions.filter((entry) => entry.id !== session.id)]
              : state.sessions,
            selectedSessionId:
              projectHere && selectedAtDispatch === null && state.selectedSessionId === null
                ? session.id
                : state.selectedSessionId,
          }
        })
        if (isWorkspaceTargetCurrent(target))
          useTabStore.getState().bindRemoteDraft(queue.ref, sessionId, session.name)
        key = newKey
        await checkpointRemoteSend('cclink', key, manual)
        if (!ownsDispatch()) return
      }
      if (!isWorkspaceTargetCurrent(target))
        throw new Error('工作空间已切换，请返回原会话后继续队列')
      if (signal?.aborted) throw new Error('队列调度已停止，请确认后继续队列')
      if (
        (get().remoteMessageQueues[key].pauseReason &&
          (!selectedId || get().remoteMessageQueues[key].pauseReason !== queue.pauseReason)) ||
        (selectedId &&
          (get().remoteControls[key]?.submitting ||
            get().remoteMessageQueues[key].awaitingCompletion)) ||
        get().remoteQuestionControls[key]?.submitting ||
        get().realtime.state !== 'online'
      )
        throw new Error(
          get().remoteMessageQueues[key].pauseReason || '当前远程会话不可发送，请检查后重试',
        )
      const session = get().sessions.find((entry) => entry.id === sessionId)
      if (
        !direct &&
        !selectedId &&
        session?.status === 'active' &&
        sessionMatchesRemoteWorkspace(session, queue.ref)
      )
        return
      if (
        !session ||
        session.status !== 'idle' ||
        !sessionMatchesRemoteWorkspace(session, queue.ref)
      ) {
        throw new Error('远程会话当前不可发送，请核对会话状态后继续队列')
      }
      // Main emits started/completed; an IPC acceptance alone must never unlock the next item.
      const mounted = (get().remoteTerminalMounts[key] ?? []).filter((r) =>
        item.terminalMounts?.includes(r.ref.terminalMount ?? ''),
      )
      const reason = remoteReferenceError(
        item.content,
        mounted,
        workspaceRefKey(queue.ref)!,
        queue.ref.transport,
      )
      if (reason) throw Error(reason)
      const access = await inlineTerminalGrants(
        item.content,
        initialKey,
        sessionId,
        mounted,
        () => ownsDispatch() && isWorkspaceTargetCurrent(target) && !signal?.aborted,
      )
      if (
        !ownsDispatch() ||
        signal?.aborted ||
        !isWorkspaceTargetCurrent(target) ||
        (verified && !verified())
      ) {
        await access.release()
        throw Error('队列调度已停止')
      }
      const terminalKeys = [...new Set([...(item.terminalMounts ?? []), ...access.grants.values()])]
      update({ awaitingCompletion: true })
      access.watch(store.subscribe, () =>
        Boolean(get().remoteMessageQueues[key]?.awaitingCompletion),
      )
      const receipt = await window.cclinkStudio.cclink
        .sendAgentMessage({
          ref: queue.ref,
          sessionId,
          content: item.wireContent ?? item.content,
          submissionId: item.id,
          ...(item.pendingImages.length
            ? { images: item.pendingImages, imageUploadId: item.id }
            : {}),
          ...(terminalKeys.length ? { terminalMounts: terminalKeys } : {}),
        })
        .catch((error: unknown) => ({
          success: false,
          deliveryUnknown: true,
          error: error instanceof Error ? error.message : String(error),
        }))
      if (!ownsDispatch()) return
      const state = get()
      const current = state.remoteMessageQueues[key]
      if (!receipt.success && !current.projectedDispatch) {
        void access.release()
        fail(receipt.error || '远程消息发送失败', receipt.deliveryUnknown)
        return
      }
      const acceptedSubmission =
        !current.projectedDispatch && current.awaitingCompletion
          ? { ...submissionPreview(item), accepted: true }
          : undefined
      if (direct) update({ directSubmission: undefined, acceptedSubmission })
      else {
        const change = changeWaiting({ ...current, dispatchId: null }, item.id, 'remove', {
          text: state.remoteAgentDrafts[key] ?? '',
          images: state.remoteAgentImages[key],
        })
        if (change)
          update({
            items: change.items,
            pauseReason: change.pauseReason ?? null,
            acceptedSubmission,
          })
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
    } finally {
      // An idle snapshot received while the IPC write was unresolved cannot prove
      // this run ended. Re-read after releasing the lock, leaving follow-ups paused.
      const reconcile =
        ownsDispatch() &&
        get().remoteMessageQueues[key].needsReconcile &&
        get().remoteMessageQueues[key].awaitingCompletion
      update({
        dispatchId: null,
        projectedDispatch: undefined,
        directSubmission: undefined,
        uploadProgress: undefined,
      })
      const state = get()
      if (
        reconcile &&
        state.remoteMessageQueues[key]?.needsReconcile &&
        deviceAvailable(state, queue.ref) &&
        state.activeSessionsRef &&
        sameWorkspaceIdentity(state.activeSessionsRef, queue.ref) &&
        sameWorkspaceIdentity(captureActiveWorkspaceTarget().ref, queue.ref)
      )
        void state.loadSessions(queue.ref)
    }
  },
})
