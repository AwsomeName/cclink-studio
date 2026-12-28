import type { StateCreator } from 'zustand'
import type { CclinkRemoteMessage } from '@shared/cclink'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { CclinkState } from '../../stores/cclink-store'
import { remoteAgentComposerKey } from './remote-message-queue-state'

type ToolMessage = Extract<CclinkRemoteMessage, { type: 'agentTool' }>
type Control = { submitting: boolean; error?: string }

export function approvalKey(composerKey: string, message: ToolMessage) {
  return JSON.stringify([composerKey, message.id, message.tool.requestId, message.tool.id])
}

export function needsApproval(message: CclinkRemoteMessage): message is ToolMessage {
  return (
    message.type === 'agentTool' &&
    Boolean(
      message.tool.requiresApproval &&
      !message.tool.managedApproval &&
      !message.tool.approvalResolved &&
      message.tool.requestId &&
      (message.tool.state === 'pending' || message.tool.state === 'executing'),
    )
  )
}

export interface RemoteControlSlice {
  /** In-flight requests are shared by all windows. Only the server can end a run or resolve an approval. */
  remoteControls: Record<string, Control>
  stopAgentRun(ref: RemoteWorkspaceRef, sessionId: string): Promise<boolean>
  decideToolApproval(
    ref: RemoteWorkspaceRef,
    sessionId: string,
    message: ToolMessage,
    approved: boolean,
  ): Promise<void>
  pendingPermissions: Array<{
    serverId: string
    sessionId?: string
    requestId: string
    path: string
    operation: string
    submitting?: boolean
    error?: string
  }>
  respondPermission(serverId: string, requestId: string, approved: boolean): Promise<void>
}

export const createRemoteControlSlice: StateCreator<CclinkState, [], [], RemoteControlSlice> = (
  set,
  get,
) => {
  const submit = async (
    key: string,
    request: (current: () => boolean) => Promise<{ success: boolean; error?: string }>,
    fallback: string,
    errorScope: 'session' | 'tool',
  ) => {
    if (get().remoteControls[key]?.submitting) return false
    const control = { submitting: true }
    const current = () => get().remoteControls[key] === control
    const reportError = errorScope === 'session'
    set((state) => ({
      remoteControls: { ...state.remoteControls, [key]: control },
      ...(reportError ? { error: null } : {}),
    }))
    let error: string | undefined
    try {
      const result = await request(current)
      if (!result.success) error = result.error || fallback
    } catch (failure) {
      error = (failure instanceof Error ? failure.message : String(failure)) || fallback
    }
    if (!current()) return false
    set((state) => {
      const remoteControls = { ...state.remoteControls }
      if (error && !reportError) remoteControls[key] = { submitting: false, error }
      else delete remoteControls[key]
      return { remoteControls, ...(error && reportError ? { error } : {}) }
    })
    return !error
  }
  return {
    remoteControls: {},
    pendingPermissions: [],
    stopAgentRun(ref, sessionId) {
      const key = remoteAgentComposerKey(ref, sessionId)
      return submit(
        key,
        () => {
          get().pauseRemoteMessageQueue(key, '已请求停止任务；队列已暂停，请确认后继续')
          return window.cclinkStudio.cclink.stopAgentRun({ ref, sessionId })
        },
        '远程任务停止失败',
        'session',
      )
    },
    async decideToolApproval(ref, sessionId, message, approved) {
      const state = get()
      const composerKey = remoteAgentComposerKey(ref, sessionId)
      const key = approvalKey(composerKey, message)
      const current = state.messages[composerKey]?.find((item) => item.id === message.id)
      if (
        !current ||
        !needsApproval(current) ||
        approvalKey(composerKey, current) !== key ||
        state.realtime.state !== 'online' ||
        !state.session.loggedIn ||
        state.remoteControls[composerKey]?.submitting
      )
        return
      const requestId = current.tool.requestId!
      await submit(
        key,
        async (isCurrent) => {
          const result = await window.cclinkStudio.cclink.resolveToolApproval({
            ref,
            sessionId,
            requestId,
            toolUseId: current.tool.id,
            approved,
          })
          if (
            result.success &&
            isCurrent() &&
            get().session.user?.id === state.session.user?.id &&
            get().session.loggedIn
          )
            await get().loadMessages(sessionId, ref)
          return result
        },
        '远程审批发送失败',
        'tool',
      )
    },
    async respondPermission(serverId, requestId, approved) {
      const pending = get().pendingPermissions.find(
        (p) => p.serverId === serverId && p.requestId === requestId,
      )
      if (!pending || pending.submitting || get().realtime.state !== 'online') return
      const request = { ...pending, submitting: true, error: undefined }
      set((state) => ({
        pendingPermissions: state.pendingPermissions.map((p) => (p === pending ? request : p)),
      }))
      let error: string | undefined
      try {
        const result = await window.cclinkStudio.cclink.respondPermission({
          serverId,
          requestId,
          approved,
          remember: false,
        })
        if (!result.success) error = result.error || '远程权限响应失败'
      } catch (failure) {
        error = (failure instanceof Error ? failure.message : String(failure)) || '远程权限响应失败'
      }
      set((state) =>
        state.pendingPermissions.includes(request)
          ? {
              pendingPermissions: error
                ? state.pendingPermissions.map((p) => (p === request ? { ...pending, error } : p))
                : state.pendingPermissions.filter((p) => p !== request),
              ...(error ? { error } : {}),
            }
          : state,
      )
    },
  }
}
