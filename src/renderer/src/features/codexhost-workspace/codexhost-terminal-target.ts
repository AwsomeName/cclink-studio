import {
  MAX_CODEXHOST_MESSAGE_LENGTH,
  MAX_CODEXHOST_TERMINAL_MOUNTS,
} from '@shared/codexhost-session'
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

export function sideTerminalTarget(ref: RemoteWorkspaceRef) {
  const target = { ref, generation: useWorkspaceStore.getState().generation }
  const id = codexHostWorkspaceEntry(get(), ref)?.selectedSessionId ?? null
  return hostTerminalTarget(
    ref,
    id,
    () =>
      isWorkspaceTargetCurrent(target) &&
      codexHostWorkspaceEntry(get(), ref)?.selectedSessionId === id,
  )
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
    if (conversationId !== draft && !conversationId.startsWith(draft + ':capability:') && !session)
      return []
    return [{ conversationId, title: session?.title || '新会话', resourceIds: [resourceId] }]
  })
}

/** Bind the same immutable selection chip as local to the current side composer. */
export function mountHostSelection(ref: RemoteWorkspaceRef, resource: AgentMountedResource) {
  const state = get()
  const entry = codexHostWorkspaceEntry(state, ref)
  if (!entry) throw new Error('远程会话仍在读取，请稍后再添加')
  const id = entry.selectedSessionId
  if (id && !codexHostTabSession(state, ref, id))
    throw new Error('当前远程会话已失效，请先选择其他会话')
  const key = codexHostDraftKey(ref, id)
  if (!id && state.pendingActions[key]) throw new Error('正在创建会话，请稍后再添加选区')
  state.updateTerminalMounts(key, (items) => {
    const next = [...items, resource]
    const selected = next.flatMap((item) => (item.ref.selectedText ? [item.ref.selectedText] : []))
    if (selected.length > MAX_CODEXHOST_TERMINAL_MOUNTS)
      throw new Error(`最多引用 ${MAX_CODEXHOST_TERMINAL_MOUNTS} 段终端选区，请先移除不需要的选区`)
    if (
      (state.drafts[key]?.text.trim().length ?? 0) + JSON.stringify(selected).length >
      MAX_CODEXHOST_MESSAGE_LENGTH
    )
      throw new Error(
        `选区加上当前输入超过 ${MAX_CODEXHOST_MESSAGE_LENGTH} 个字符，请缩小 Terminal 选区`,
      )
    return next
  })
}
