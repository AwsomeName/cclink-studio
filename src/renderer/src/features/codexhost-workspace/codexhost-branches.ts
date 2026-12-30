import {
  branchActions,
  branchReason,
  CheckBranchList,
  type BranchBlock,
} from '../agent-conversations/branch-actions'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { CodexHostSessionView } from '@shared/codexhost-session'
import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../../components/common/Toast'
import {
  revealBranchMessage,
  type ConversationBranches,
  type BranchTarget,
} from '../agent-conversations/conversation-branch'
import { codexHostWorkspaceEntry, useCodexHostSessionStore } from './codexhost-session-store'
import {
  ACTIVE_CODEXHOST_TURN_STATES,
  projectTurns,
  type TurnReplies,
} from './codexhost-turn-projection'

const state = () => useCodexHostSessionStore.getState()

export function hostBlock(
  ref: RemoteWorkspaceRef,
  view: CodexHostSessionView,
  fork?: boolean,
): BranchBlock | undefined {
  const s = state()
  const id = view.session.id
  const data = codexHostWorkspaceEntry(s, ref)?.data
  const session = data?.sessions.find((item) => item.id === id)
  const link = s.links[ref.endpointId] ?? data?.link ?? view.link
  if (view.removed || !session) return 'unavailable'
  if (session.archivedAt || view.session.archivedAt) return 'archived'
  if (link === 'connecting' || link === 'checking' || link === 'reconnecting') return 'restoring'
  if (link !== 'online') return 'disconnected'
  if (s.restoring[id]) return 'restoring'
  if (s.viewErrors[id]) return 'read'
  if (!data?.chatEnabled) return 'chatDisabled'
  if (view.forkBlock) return view.forkBlock
  if (fork === false) return 'unsupported'
  if (view.fork === false) return 'unavailable'
  if (
    view.interactions.length ||
    view.turns.some((t) => t.state === 'waiting-question' || t.state === 'waiting-approval')
  )
    return 'waiting'
  if (s.handoffs[id]) return 'handoff'
  if (
    view.delivery?.state === 'unknown' ||
    s.awaitingRead[id] ||
    ['pending', 'unknown'].includes(s.steering[id]?.status ?? '')
  )
    return 'delivery'
  if (s.held[id]) return 'held'
  if (
    view.activeTurnId ||
    view.turns.some(
      (t) => ACTIVE_CODEXHOST_TURN_STATES.has(t.state) || t.state === 'running-elsewhere',
    )
  )
    return 'running'
  const box = s.outboxes[id]
  if (box?.items.length || box?.dispatchId || box?.replacement) return 'queued'
  if (s.pendingActions[id]) return 'busy'
}

export function hostBranches(
  ref: RemoteWorkspaceRef,
  view: CodexHostSessionView | undefined,
  replies: Map<string, TurnReplies>,
  first: string | undefined,
  fork: boolean | undefined,
  current: () => boolean,
  open: (id: string) => void,
): ConversationBranches | undefined {
  if (!view) return
  const id = view.session.id
  const listed = () => codexHostWorkspaceEntry(state(), ref)?.data?.sessions ?? []
  const sessions = listed().filter((s) => !s.archivedAt)
  const session = sessions.find((s) => s.id === id)
  const branch = session?.branch
  const parent = branch?.turnId && sessions.find((s) => s.id === branch.sourceId)
  const children = new Map<string, BranchTarget[]>()
  for (const child of sessions) {
    const edge = child.branch
    if (edge?.sourceId !== id || !edge.turnId) continue
    const message = replies.get(edge.turnId)?.anchor
    if (!message) continue
    const group = children.get(message) ?? []
    group.push({ id: child.id, title: child.title, draft: !!state().drafts[child.id]?.text.trim() })
    children.set(message, group)
  }
  const points = new Map<string, string>()
  const replyBlocks = new Map<string, BranchBlock>()
  for (const turn of view.turns) {
    const group = replies.get(turn.id)
    if (!group) continue
    for (const message of group.ids) {
      if (turn.state !== 'completed') replyBlocks.set(message, 'unfinished')
      else if (turn.summaryOnly) replyBlocks.set(message, 'summary')
      else if (message === group.anchor) points.set(message, turn.id)
      else if (message !== group.ids.at(-1)) replyBlocks.set(message, 'earlier')
    }
  }
  const available = (key: string) =>
    listed().some((s) => s.id === key && !s.archivedAt) && !state().views[key]?.removed
  let checked = state()
  let blocked = hostBlock(ref, view, fork)
  const block = (key: string, message: string): BranchBlock | undefined => {
    if (key !== id) return 'previous'
    if (checked !== state()) {
      checked = state()
      blocked = hostBlock(ref, view, fork)
    }
    if (blocked) return blocked
    if (!points.has(message)) return replyBlocks.get(message) ?? 'missing'
  }
  return {
    ...branchActions(
      (key) => JSON.stringify(['host', workspaceRefKey(ref), key]),
      block,
      async (key, message) => {
        const turnId = points.get(message)
        const s = state(),
          live = s.views[id]
        if (!turnId || key !== id || !current() || !live || live.turns !== view.turns)
          throw Error('会话已变化，请重新选择已完成的回复')
        const reason = hostBlock(ref, live, fork)
        if (reason) throw Error(branchReason(reason))
        const finish = s.beginAction(id)
        if (!finish) throw Error('正在处理当前操作，请勿重复创建分支')
        const tab = useTabStore.getState().activeTabId
        try {
          const result = await window.cclinkStudio.codexHostWorkspace
            .branchSession({
              sessionId: id,
              turnId,
            })
            .catch(() => {
              throw new CheckBranchList('未收到远端分支结果。')
            })
          if (!result.success) {
            if (result.error.code === 'THREAD_UNKNOWN')
              throw new CheckBranchList(
                result.error.message.replace(/请先核对远端会话列表。?$/u, ''),
              )
            throw Error(result.error.message)
          }
          if (!current() || useTabStore.getState().activeTabId !== tab) return
          try {
            await state().loadWorkspace(ref, true)
          } catch {
            throw new CheckBranchList('分支已创建，会话列表读取失败。')
          }
          if (!current() || useTabStore.getState().activeTabId !== tab) return
          if (!available(result.value.id))
            throw new CheckBranchList('分支已创建，尚未在列表中找到。')
          open(result.value.id)
        } finally {
          finish()
        }
      },
      async () => {
        if (!current()) return
        await state().loadWorkspace(ref, true)
        if (current()) await state().loadSession(id)
        const error = codexHostWorkspaceEntry(state(), ref)?.error || state().viewErrors[id]
        if (error) throw Error(error)
      },
    ),
    row(key, message, surface) {
      if (key !== id) return
      const back = async () => {
        if (!current() || !parent || !branch?.turnId) return
        // A cold source or a recent-only view needs the full timeline before reveal.
        const tab = useTabStore.getState().activeTabId
        if (available(parent.id)) await state().loadSession(parent.id)
        if (!current() || useTabStore.getState().activeTabId !== tab) return
        const turn = state().views[parent.id]?.turns.find((t) => t.id === branch.turnId)
        const anchors = new Map<string, TurnReplies>()
        if (turn) projectTurns([turn], parent.id, null, undefined, anchors)
        const target = anchors.get(branch.turnId)?.anchor
        if (!target || !available(parent.id) || state().viewErrors[parent.id]) {
          useToastStore.getState().show('原回复不可用', 'warning')
          return
        }
        open(parent.id)
        revealBranchMessage(parent.id, surface, target)
      }
      return {
        origin:
          branch && message === first
            ? { title: parent ? parent.title : undefined, open: back }
            : undefined,
        boundary:
          !!branch?.boundaryTurnId && replies.get(branch.boundaryTurnId)?.anchor === message,
        children: children.get(message),
        open: (child) => {
          if (current() && available(child)) open(child)
        },
      }
    },
  }
}
