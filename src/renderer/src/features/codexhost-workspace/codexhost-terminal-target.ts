import { remoteSendBlocked, useBoundTab } from '../agent-conversations/bound-tab-context'
import { MAX_CODEXHOST_TERMINAL_MOUNTS } from '@shared/codexhost-session'
import {
  sameWorkspaceIdentity,
  type RemoteWorkspaceRef,
  type WorkspaceRef,
} from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { isWorkspaceTargetCurrent, useWorkspaceStore } from '../../stores/workspace-store'
import type { AgentMountedResource, Tab } from '../../types'
import { tabResourceCandidate } from '../agent-conversations/view-model'
import type { TabMount } from '../agent-conversations/tab-mounts'
import {
  codexHostDraftKey,
  codexHostSideDraftKey,
  codexHostTabSession,
  codexHostWorkspaceEntry,
  useCodexHostSessionStore,
} from './codexhost-session-store'

const get = useCodexHostSessionStore.getState
export function hostTerminalWorkspace(tab: Tab | null, ref: WorkspaceRef) {
  return ref.kind === 'remote' &&
    ref.transport === 'codexhost' &&
    tab?.type === 'terminal' &&
    tab.terminal?.sessionId &&
    sameWorkspaceIdentity(tab.terminal.runtime.workspaceRef, ref)
    ? ref
    : undefined
}

export function hostTerminalTarget(
  workspaceRef: RemoteWorkspaceRef,
  conversationId: string | null,
  isCurrent: () => boolean,
  scopeKey = codexHostDraftKey(workspaceRef, conversationId),
) {
  const entry = codexHostWorkspaceEntry(get(), workspaceRef)
  const reason = () => {
    const state = get()
    const current = codexHostWorkspaceEntry(state, workspaceRef)
    if (!current || (state.links[workspaceRef.endpointId] ?? current.data?.link) !== 'online')
      return '设备未连接，重连后再挂载'
    if (
      conversationId &&
      (state.restoring[conversationId] || !codexHostTabSession(state, workspaceRef, conversationId))
    )
      return '当前会话不可用，请先确认会话状态'
    if (!conversationId && state.pendingActions[scopeKey]) return '正在创建会话，请稍后再挂载'
    return undefined
  }
  return {
    workspaceRef,
    conversationId,
    scopeKey,
    endpointName: entry?.data?.machineName ?? workspaceRef.endpointName ?? 'CodexHost',
    mounted: get().terminalMounts[scopeKey] ?? [],
    getDraft: () => get().drafts[scopeKey]?.text ?? '',
    updateMounts: (change: (items: AgentMountedResource[]) => AgentMountedResource[]) =>
      get().updateTerminalMounts(scopeKey, change),
    unavailable: reason(),
    canMount: () => isCurrent() && !reason(),
    limit: MAX_CODEXHOST_TERMINAL_MOUNTS,
    detail: '只读 · 每次发送时附带该终端的最新输出，可能包含敏感信息',
    onRevoked: (key: string) => {
      if (get().outboxes[scopeKey]?.items.some((item) => item.terminalMounts?.includes(key)))
        useToastStore.getState().show('排队中的消息将不再附带这条终端引用', 'info')
    },
  }
}

export function sideTerminalTarget(ref: RemoteWorkspaceRef, draftKey?: string) {
  const target = { ref, generation: useWorkspaceStore.getState().generation }
  const id = codexHostWorkspaceEntry(get(), ref)?.selectedSessionId ?? null
  const binding = useBoundTab.getState()
  const scopeKey = draftKey ?? codexHostSideDraftKey(ref, id)
  const terminal = hostTerminalTarget(
    ref,
    id,
    () =>
      isWorkspaceTargetCurrent(target) &&
      binding === useBoundTab.getState() &&
      !remoteSendBlocked(ref, id) &&
      codexHostWorkspaceEntry(get(), ref)?.selectedSessionId === id,
    scopeKey,
  )
  if (remoteSendBlocked(ref, id)) terminal.unavailable = '正在核对专属会话'
  return terminal
}

/** Derive the badge and removal choices from the same grants as the composer. */
export function hostTabMounts(
  state: ReturnType<typeof useCodexHostSessionStore.getState>,
  tab: Tab,
  ref: RemoteWorkspaceRef,
): TabMount[] {
  if (!hostTerminalWorkspace(tab, ref)) return []
  const resourceId = tabResourceCandidate(tab)?.id
  if (!resourceId) return []
  const draft = codexHostDraftKey(ref, null)
  return Object.entries(state.terminalMounts).flatMap(([conversationId, items]) => {
    if (!items.some((item) => item.id === resourceId && item.ref.terminalMount)) return []
    const session = codexHostTabSession(state, ref, conversationId)
    if (conversationId.startsWith(draft + ':bound:'))
      return [{ conversationId, title: '专属会话草稿', resourceIds: [resourceId] }]
    if (conversationId !== draft && !conversationId.startsWith(draft + ':capability:') && !session)
      return []
    return [{ conversationId, title: session?.title || '新会话', resourceIds: [resourceId] }]
  })
}
