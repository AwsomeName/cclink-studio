import { archiveRetentionMs, type ArchivedConversationInfo } from '@shared/ipc/workspace-state'
import { isOwnerConversationId } from '@shared/legacy-owner'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import {
  conversationOwnerMatches,
  useAgentStore,
  type AgentConversationState,
} from '../../stores/agent-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import {
  getWorkspaceStateOwnerKey,
  flushPendingWorkspaceSectionWrites,
  isWorkspaceStateRestoring,
} from '../../utils/workspace-state'
import { closeSessionTabs, matchesSessionTab } from '../context-actions/domains/session-archive'
import { conversationBusyStatus } from './conversation-state'
import { belongsToProject } from './project-conversations'
import { captureSessionBatch, runSerially } from './session-batch'
import { clearSessionMarks, sessionPinKey } from './session-pins'

export function captureArchiveScope() {
  const batch = captureSessionBatch()
  const { page } = useAppPageStore.getState()
  const owner = getWorkspaceStateOwnerKey()
  const ref = batch.workspace.ref
  const { generation } = batch.workspace
  if (!owner || ref.kind !== 'local') return
  return {
    ...batch,
    ref,
    owner,
    generation,
    isCurrent: () =>
      batch.isCurrent() &&
      page === useAppPageStore.getState().page &&
      getWorkspaceStateOwnerKey() === owner,
  }
}
export type ArchiveScope = NonNullable<ReturnType<typeof captureArchiveScope>>
export type ArchiveItem = ArchivedConversationInfo & {
  workspaceKey: string
  owner: string
  source?: string | null
  title: string
  archivedAt: number
  messages: number
  open: boolean
  reason?: string
  parent?: string
}
export interface DeleteOutcome {
  item: ArchiveItem
  status: 'deleted' | 'skipped' | 'failed'
  reason?: string
}

const target = (scope: ArchiveScope, id: string) => ({
  kind: 'thread' as const,
  workspaceKey: workspaceRefKey(scope.ref),
  conversationId: id,
})

function inScope(scope: ArchiveScope, chat: AgentConversationState) {
  return (
    chat.runtime.location === 'local' &&
    conversationOwnerMatches(chat, scope.owner) &&
    !isOwnerConversationId(chat.id) &&
    belongsToProject(chat, scope.ref, scope.hubScope)
  )
}

export function archivedIds(scope: ArchiveScope) {
  if (!scope.isCurrent()) return []
  const { conversations, conversationOrder } = useAgentStore.getState()
  return conversationOrder.filter((id) => {
    const chat = conversations[id]
    return (
      chat?.archivedAt &&
      Number.isFinite(chat.archivedAt) &&
      chat.archivedAt > 0 &&
      inScope(scope, chat)
    )
  })
}

export async function inspectArchives(scope: ArchiveScope, ids: string[]) {
  const rows = new Map<string, ArchivedConversationInfo>()
  for (let i = 0; i < ids.length && scope.isCurrent(); i += 100) {
    const verified = await window.cclinkStudio.workspaceState.inspectArchived(
      scope.generation,
      scope.owner,
      ids.slice(i, i + 100),
    )
    for (const info of verified) rows.set(info.id, info)
  }
  return rows
}

function exclusion(
  scope: ArchiveScope,
  chat: AgentConversationState,
  info: ArchivedConversationInfo,
  now: number,
) {
  if (!chat.archivedAt) return '已恢复'
  if (now - chat.archivedAt <= archiveRetentionMs) return '归档未超过 30 天'
  if (chat.managedBy === 'bot' || chat.supervisorRef || info.blocked === 'bot')
    return '仍被 Bot 引用'
  if (info.blocked === 'affair') return '仍被交办或任务引用'
  if (chat.handoff?.switching || chat.remoteReview) return '正在交接或核对远端任务'
  if (useUIStore.getState().sessionPins[sessionPinKey(scope.ref, chat.id, chat.hubSource)])
    return '仍置顶'
  const { pendingConfirmations } = useAgentStore.getState()
  const busy = conversationBusyStatus(chat, pendingConfirmations)
  if (busy) return busy
  if (info.blocked === 'busy') return '运行中'
}

// A restored child still carries its delegationParentId. Never orphan it by
// deleting its parent while an excluded or unchecked child remains.
function protectParents(scope: ArchiveScope, items: ArchiveItem[]) {
  const byId = new Map(items.map((item) => [item.id, item]))
  for (const chat of Object.values(useAgentStore.getState().conversations)) {
    const parent = chat.delegationParentId && byId.get(chat.delegationParentId)
    if (!parent || parent.reason || !inScope(scope, chat) || byId.has(chat.id)) continue
    parent.reason = chat.archivedAt ? '仍有受保护的子会话' : '仍有未归档子会话'
  }
  for (const child of childrenFirst(items)) {
    const parent = child.parent && byId.get(child.parent)
    if (parent && child.reason) parent.reason ??= '仍有受保护的子会话'
  }
}

export function archivePreview(
  scope: ArchiveScope,
  verified: Map<string, ArchivedConversationInfo>,
  now = Date.now(),
) {
  const { conversations } = useAgentStore.getState()
  const { tabs } = useTabStore.getState()
  const items: ArchiveItem[] = []
  for (const id of archivedIds(scope)) {
    const info = verified.get(id)
    const chat = conversations[id]
    if (!info || !chat.archivedAt) continue
    items.push({
      ...info,
      workspaceKey: scope.ref.path,
      owner: scope.owner,
      source: scope.hubScope,
      archivedAt: chat.archivedAt,
      title: chat.title || '新会话',
      messages: chat.messages.length,
      open: tabs.some((tab) => matchesSessionTab(target(scope, id), tab)),
      parent: chat.delegationParentId,
      reason: exclusion(scope, chat, info, now),
    })
  }
  protectParents(scope, items)
  return items
}

// A child not selected or not successfully removed must keep its selected ancestors.
function childrenFirst(items: ArchiveItem[]) {
  const children = new Map<string, ArchiveItem[]>()
  for (const item of items) {
    if (!item.parent) continue
    const list = children.get(item.parent) ?? []
    list.push(item)
    children.set(item.parent, list)
  }
  const ordered: ArchiveItem[] = []
  const visited = new Set<string>()
  function visit(item: ArchiveItem) {
    if (visited.has(item.id)) return
    visited.add(item.id)
    children.get(item.id)?.forEach(visit)
    ordered.push(item)
  }
  items.forEach(visit)
  return ordered
}

let shutdownRevision = 0
export function stopArchiveDeletion() {
  shutdownRevision++
}

export async function deleteArchivedSessions(
  scope: ArchiveScope,
  selected: ArchiveItem[],
  progress: (done: number) => void,
) {
  const revision = shutdownRevision
  let switched = false
  const current = () => !switched && revision === shutdownRevision && scope.isCurrent()
  const results: DeleteOutcome[] = []
  const key = scope.ref.path
  const keptParents = new Set<string>()
  const record = (outcome: DeleteOutcome) => {
    if (outcome.status !== 'deleted' && outcome.item.parent) keptParents.add(outcome.item.parent)
    results.push(outcome)
    progress(results.length)
  }
  let closed = false
  if (scope.busy() || isWorkspaceStateRestoring()) throw Error('工作空间正在恢复或保存，请稍后重试')
  await scope.runWithLock(async () => {
    if (!current()) return
    if (
      selected.some(
        (item) =>
          item.owner !== scope.owner || item.workspaceKey !== key || item.source !== scope.hubScope,
      )
    )
      throw Error('项目或用户已切换')
    const unsubscribe = useAppPageStore.subscribe(() => {
      if (!scope.isCurrent()) switched = true
    })
    try {
      await flushPendingWorkspaceSectionWrites('agentConversations', key, scope.owner)
      await runSerially(childrenFirst(selected), current, async (item) => {
        const { id } = item
        let started = false
        const skip = (reason: string) => record({ item, status: 'skipped', reason })
        try {
          const info = (await inspectArchives(scope, [id])).get(id)
          if (!current()) return
          const state = useAgentStore.getState()
          const chat = state.conversations[id]
          if (!chat || !inScope(scope, chat) || !info) return skip('会话已移除或归属已变化')
          if (!chat.archivedAt) return skip('已恢复')
          if (chat.archivedAt !== item.archivedAt) return skip('已重新归档')
          if (keptParents.has(id)) return skip('子会话未成功删除')
          const reason = exclusion(scope, chat, info, Date.now())
          if (reason) return skip(reason)
          if (
            Object.values(state.conversations).some(
              (c) => c.delegationParentId === id && inScope(scope, c),
            )
          )
            return skip('仍有子会话未删除')
          if (isWorkspaceStateRestoring()) return skip('工作空间正在恢复')
          started = true
          await state.deleteConversation(id, item.archivedAt)
        } catch (error) {
          if (!current() && !started) return
          const reason = error instanceof Error ? error.message : String(error)
          if (reason.includes('项目或归档状态已变化') || reason.includes('归档状态正在变化'))
            return skip(reason)
          return record({ item, status: 'failed', reason })
        }
        record({ item, status: 'deleted' })
        if (scope.isCurrent()) {
          clearSessionMarks(scope.workspace, id, scope.hubScope)
          if (closeSessionTabs(target(scope, id))) closed = true
        }
      })
    } finally {
      unsubscribe()
    }
  })
  const deleted = results.filter((r) => r.status === 'deleted').length
  const remaining = selected.length - results.length
  const stopped = !current()
  if (stopped) {
    const cause = revision !== shutdownRevision ? '应用正在退出' : '项目或用户已切换'
    const failed = results.filter((r) => r.status === 'failed').length
    const skipped = results.length - failed - deleted
    useToastStore
      .getState()
      .show(
        `${cause}，已停止删除。已删除 ${deleted} 个，未处理 ${remaining} 个，已跳过 ${skipped} 个，失败 ${failed} 个`,
        'warning',
      )
  } else if (deleted === selected.length) {
    useToastStore
      .getState()
      .show(
        `已永久删除 ${deleted} 个 Studio 会话 · 已跳过 0 · 失败 0${closed ? '，并关闭关联标签页' : ''}`,
        'success',
      )
  }
  return { results, stopped }
}
