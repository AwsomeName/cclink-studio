import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { CodexHostSessionView } from '@shared/codexhost-session'
import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../../components/common/Toast'
import {
  revealBranchMessage,
  type ConversationBranches,
  type BranchTarget,
} from '../agent-conversations/conversation-branch'
import { codexHostWorkspaceEntry, useCodexHostSessionStore } from './codexhost-session-store'
import { ACTIVE_CODEXHOST_TURN_STATES, projectTurns } from './codexhost-turn-projection'

const state = () => useCodexHostSessionStore.getState()

function idle(view: CodexHostSessionView) {
  return (
    !view.removed &&
    !view.session.archivedAt &&
    view.fork !== false &&
    !view.activeTurnId &&
    !view.interactions.length &&
    !view.turns.some(
      (t) => ACTIVE_CODEXHOST_TURN_STATES.has(t.state) || t.state === 'running-elsewhere',
    )
  )
}

export function hostBranches(
  ref: RemoteWorkspaceRef,
  view: CodexHostSessionView | undefined,
  replies: Map<string, string>,
  first: string | undefined,
  enabled: boolean,
  current: () => boolean,
  open: (id: string) => void,
): ConversationBranches | undefined {
  if (!view || view.removed) return
  const id = view.session.id
  const listed = () => codexHostWorkspaceEntry(state(), ref)?.data?.sessions ?? []
  const sessions = listed().filter((s) => !s.archivedAt)
  const session = sessions.find((s) => s.id === id)
  if (!session) return
  const branch = session.branch
  const parent = branch?.turnId && sessions.find((s) => s.id === branch.sourceId)
  const children = new Map<string, BranchTarget[]>()
  for (const child of sessions) {
    const edge = child.branch
    if (edge?.sourceId !== id || !edge.turnId) continue
    const message = replies.get(edge.turnId)
    if (!message) continue
    const group = children.get(message) ?? []
    group.push({ id: child.id, title: child.title, draft: !!state().drafts[child.id]?.text.trim() })
    children.set(message, group)
  }
  const points = new Map<string, string>()
  if (enabled && idle(view)) {
    for (const turn of view.turns) {
      const message = replies.get(turn.id)
      if (message && !turn.summaryOnly) points.set(message, turn.id)
    }
  }
  const canCreate = (key: string, message: string) => key === id && points.has(message)
  const available = (key: string) =>
    listed().some((s) => s.id === key && !s.archivedAt) && !state().views[key]?.removed
  return {
    canCreate,
    async create(key, message) {
      const turnId = points.get(message)
      const s = state(),
        live = s.views[id],
        box = s.outboxes[id]
      if (
        !turnId ||
        key !== id ||
        !current() ||
        !available(id) ||
        !live ||
        live.turns !== view.turns ||
        !idle(live)
      )
        throw Error('会话已变化，请重新选择已完成的回复')
      if (
        box?.items.length ||
        box?.dispatchId ||
        s.handoffs[id] ||
        s.restoring[id] ||
        s.awaitingRead[id] ||
        s.held[id] ||
        live.delivery?.state === 'unknown' ||
        ['pending', 'unknown'].includes(s.steering[id]?.status ?? '')
      )
        throw Error('请先处理待发送消息、交接和未确认投递')
      const finish = s.beginAction(id)
      if (!finish) throw Error('正在处理当前操作，请勿重复创建分支')
      const tab = useTabStore.getState().activeTabId
      try {
        const result = await window.cclinkStudio.codexHostWorkspace.branchSession({
          sessionId: id,
          turnId,
        })
        if (!result.success) throw Error(result.error.message)
        if (!current() || useTabStore.getState().activeTabId !== tab) return
        await state().loadWorkspace(ref, true)
        if (!current() || useTabStore.getState().activeTabId !== tab) return
        if (!available(result.value.id)) throw Error('分支已创建，请刷新远端会话列表')
        open(result.value.id)
      } finally {
        finish()
      }
    },
    row(key, message, surface) {
      if (key !== id) return
      const back = async () => {
        if (!current() || !parent || !branch?.turnId) return
        // A cold source or a recent-only view needs the full timeline before reveal.
        const tab = useTabStore.getState().activeTabId
        if (available(parent.id)) await state().loadSession(parent.id)
        if (!current() || useTabStore.getState().activeTabId !== tab) return
        const turn = state().views[parent.id]?.turns.find((t) => t.id === branch.turnId)
        const anchors = new Map<string, string>()
        if (turn) projectTurns([turn], parent.id, null, undefined, anchors)
        const target = anchors.get(branch.turnId)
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
        boundary: !!branch?.boundaryTurnId && replies.get(branch.boundaryTurnId) === message,
        children: children.get(message),
        open: (child) => {
          if (current() && available(child)) open(child)
        },
      }
    },
  }
}
