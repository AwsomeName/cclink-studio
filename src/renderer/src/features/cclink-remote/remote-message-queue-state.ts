import {
  submitConversationDraft,
  recoverConversationDraft,
  omitKey,
} from '../agent-conversations/conversation-submission'
import {
  EDIT_PAUSE,
  editingLastQueuedMessage,
  shouldEnqueue,
  insertWaiting,
  changeWaiting,
  queueFull,
  QUEUE_FULL,
} from '../agent-conversations/conversation-queue'
import { imageImportBlockReason, moveImageImport } from '../agent-conversations/image-import-jobs'
import type { StateCreator } from 'zustand'
import type { TransientImageAttachment } from '@shared/image-attachment'
import type { CclinkRealtimeEvent, CclinkImageUploadProgress } from '@shared/ipc/cclink'
import { remoteAgentComposerKey, sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import { sameWorkspaceIdentity, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { CclinkState } from '../../stores/cclink-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'

export interface RemoteQueuedMessage {
  terminalMounts?: string[]
  id: string
  content: string
  pendingImages: TransientImageAttachment[]
}

export interface RemoteMessageQueue {
  ref: RemoteWorkspaceRef
  sessionId: string | null
  items: RemoteQueuedMessage[]
  pauseReason: string | null
  dispatchId: string | null
  /** Current manual submission is never a waiting queue item. */
  directSubmission?: RemoteQueuedMessage
  /** A projection of the existing main-process conversation lifecycle, never a timer. */
  awaitingCompletion: boolean
  /** A disconnect may have hidden the terminal event. Wait for an online snapshot. */
  needsReconcile?: boolean
  uploadProgress?: CclinkImageUploadProgress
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
  const hasPendingMessages = queue.items.some((item) => item.id !== queue.dispatchId)
  return {
    ...queues,
    [key]: {
      ...queue,
      // The user row can land before the IPC receipt. Keep the dispatch lock until both settle.
      ...(event.phase === 'started' && event.message?.type === 'user' && queue.awaitingCompletion
        ? { directSubmission: undefined }
        : {}),
      awaitingCompletion: active,
      needsReconcile: false,
      pauseReason: editingLastQueuedMessage(queue)
        ? EDIT_PAUSE
        : event.phase === 'error' && hasPendingMessages
          ? '上一轮远程任务失败，请检查消息和诊断后继续队列'
          : event.phase === 'untracked'
            ? '已停止跟踪，不代表远端已取消；请确认远端状态后继续队列'
            : queue.pauseReason,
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
  })
  if (!change) return
  return {
    remoteMessageQueues: {
      ...state.remoteMessageQueues,
      [key]: { ...queue, items: change.items, pauseReason: change.pauseReason ?? null },
    },
    ...(action === 'edit'
      ? {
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
> = (set, get) => ({
  remoteTerminalMounts: {},
  remoteMessageQueues: {},
  enqueueRemoteAgentDraft: (ref, sessionId) => get().submitRemoteAgentDraft(ref, sessionId, true),
  submitRemoteAgentDraft: (ref, sessionId, forceQueue = false) => {
    const key = remoteAgentComposerKey(ref, sessionId)
    const state = get()
    const content = (state.remoteAgentDrafts[key] ?? '').trim()
    const pendingImages = [...(state.remoteAgentImages[key] ?? [])]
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
        session?.status === 'active' ||
        state.remoteQuestionControls[key]?.submitting,
      ),
      current?.items,
      pendingRemotePause(current),
    )
    if (!mustQueue && state.realtime.state !== 'online') {
      set({ error: '远程连接不可用，请恢复连接后发送' })
      return false
    }
    if (queueFull(current?.items)) {
      set({ error: QUEUE_FULL })
      return false
    }
    if (new TextEncoder().encode(content).length > 8 * 1024) {
      set({ error: '单条远程消息不能超过 8 KiB，请拆分后发送' })
      return false
    }
    const { item: submitted } = submitConversationDraft({ text: content, images: pendingImages })
    const keys = state.remoteTerminalMounts[key]?.flatMap((r) =>
      r.ref.terminalMount ? [r.ref.terminalMount] : [],
    )
    const item = {
      ...submitted,
      ...(keys?.length ? { terminalMounts: keys } : {}),
    }
    set({
      error: null,
      remoteAgentDrafts: omitKey(state.remoteAgentDrafts, key),
      remoteAgentImages: omitKey(state.remoteAgentImages, key),
      remoteMessageQueues: {
        ...state.remoteMessageQueues,
        [key]: {
          ...(current ?? {
            ref: { ...ref },
            sessionId,
            pauseReason:
              state.realtime.state === 'online' ? null : '远程连接不可用，请恢复连接后继续队列',
            dispatchId: null,
            awaitingCompletion: session?.status === 'active',
          }),
          items: mustQueue ? insertWaiting(current?.items, item) : [],
          ...(!mustQueue ? { directSubmission: item, pauseReason: null } : {}),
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
  pauseRemoteMessageQueue: (key, pauseReason) =>
    set((state) => {
      const queue = state.remoteMessageQueues[key]
      if (!queue) return state
      return {
        remoteMessageQueues: { ...state.remoteMessageQueues, [key]: { ...queue, pauseReason } },
      }
    }),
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
      (selectedId
        ? queue.directSubmission || queue.needsReconcile || get().remoteControls[key]?.submitting
        : queue.pauseReason) ||
      get().remoteQuestionControls[key]?.submitting ||
      !get().session.loggedIn ||
      get().realtime.state !== 'online' ||
      (get().serversCheckedAt !== null &&
        !get().servers.some((server) => server.id === queue.ref.endpointId)) ||
      get().servers.some(
        (server) => server.id === queue.ref.endpointId && server.status !== 'online',
      ) ||
      !sameWorkspaceIdentity(target.ref, queue.ref)
    )
      return
    if (
      queue.sessionId &&
      get().sessions.find(
        (session) =>
          session.id === queue.sessionId && sessionMatchesRemoteWorkspace(session, queue.ref),
      )?.status !== 'idle'
    )
      return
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
    const fail = (reason: string): void => {
      if (!ownsDispatch()) return
      set((state) => {
        const current = state.remoteMessageQueues[key]
        const { draft, items } = direct
          ? recoverConversationDraft(
              item,
              { text: state.remoteAgentDrafts[key], images: state.remoteAgentImages[key] },
              current.items,
              { imageScope: 'remote:' + key, keepOrder: true },
            )
          : { draft: undefined, items: current.items }
        return {
          error: reason,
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
              pauseReason: items.length ? reason : null,
            },
          },
        }
      })
    }
    set((state) => ({
      remoteMessageQueues: {
        ...state.remoteMessageQueues,
        [key]: { ...queue, dispatchId: item.id },
      },
    }))
    try {
      const status = await window.cclinkStudio.remote.getStatus(queue.ref)
      if (!ownsDispatch()) return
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
              projectHere && state.selectedSessionId === selectedAtDispatch
                ? session.id
                : state.selectedSessionId,
          }
        })
        key = newKey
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
        !session ||
        session.status !== 'idle' ||
        !sessionMatchesRemoteWorkspace(session, queue.ref)
      ) {
        throw new Error('远程会话当前不可发送，请核对会话状态后继续队列')
      }
      // Main emits started/completed; an IPC acceptance alone must never unlock the next item.
      update({ awaitingCompletion: true })
      const sent = await get().sendAgentMessage(
        queue.ref,
        sessionId,
        item.content,
        item.pendingImages,
        item.pendingImages.length ? item.id : undefined,
        ...(item.terminalMounts ? [item.terminalMounts] : []),
      )
      if (!ownsDispatch()) return
      if (!sent) {
        fail(get().error || '发送结果未确认，请核对消息历史后重试')
        return
      }
      if (!direct) {
        const state = get()
        const change = changeWaiting(
          { ...state.remoteMessageQueues[key], dispatchId: null },
          item.id,
          'remove',
          { text: state.remoteAgentDrafts[key] ?? '', images: state.remoteAgentImages[key] },
        )
        if (change) update({ items: change.items, pauseReason: change.pauseReason ?? null })
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
    } finally {
      update({ dispatchId: null, directSubmission: undefined, uploadProgress: undefined })
    }
  },
})
