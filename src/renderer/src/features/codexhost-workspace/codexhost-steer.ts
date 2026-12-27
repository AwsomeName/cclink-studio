import { followUpBlock, type FollowUpAction } from '../agent-conversations/follow-up-actions'
import { MAX_CODEXHOST_MESSAGE_LENGTH } from '@shared/codexhost-session'
import type { CodexHostSteerResult } from '@shared/ipc/codexhost-workspace'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { ContextTarget } from '../context-actions/context-target'
import { imageImportBlockReason } from '../agent-conversations/image-import-jobs'
import {
  allowedTerminalMounts,
  codexHostTabSession,
  hostDraftText,
  stopCodexHost,
  EMPTY_DRAFT,
  useCodexHostSessionStore,
} from './codexhost-session-store'

type Target = Extract<ContextTarget, { kind: 'codexhost-thread' }>

export function codexHostSteerReason(
  target: Target,
  action: FollowUpAction = 'supplement',
  queuedId?: string,
): string | null {
  const { workspaceKey, sessionId: id, turnId, epoch } = target
  const state = useCodexHostSessionStore.getState()
  const entry = state.workspaces[workspaceKey]
  if (state.handoffs[id]) return '请先取消交接预约或核对结果'
  if (state.held[id] || state.restoring[id]) return '请先核对远端会话和消息送达状态'
  const view = state.views[id]
  if (!view || view.removed || view.session.archivedAt || entry?.selectedSessionId !== id)
    return '会话已切换或不可用'
  if (
    !entry.data?.chatEnabled ||
    state.links[view.session.machineId] !== 'online' ||
    state.viewErrors[id]
  )
    return '请先检查远程连接和对话授权'
  if (!turnId || !epoch || view.activeTurnId !== turnId || view.epoch !== epoch)
    return '远端任务已结束或切换'
  if (state.pendingActions[id]?.kind === 'stop') return '正在等待停止确认'
  if (state.pendingActions[id] || state.outboxes[id]?.dispatchId) return '正在发送上一条消息'
  const last = state.steering[id]
  const item = state.outboxes[id]?.items.find((entry) => entry.id === queuedId)
  if (queuedId) {
    const ref = useWorkspaceStore.getState().activeWorkspaceRef
    if (
      ref.kind !== 'remote' ||
      ref.transport !== 'codexhost' ||
      workspaceRefKey(ref) !== workspaceKey ||
      !codexHostTabSession(state, ref, id)
    )
      return '会话已切换或不可用'
  }
  if (queuedId && (!item || action !== 'supplement' || state.outboxes[id]?.epoch !== epoch))
    return '排队消息或会话已变化'
  if (queuedId && view.session.harness !== 'codex') return '远端 AI 可能停止本轮，不能直接补充'
  const draft = item
    ? { text: item.content, images: item.pendingImages }
    : (state.drafts[id] ?? EMPTY_DRAFT)
  const terminals = item
    ? allowedTerminalMounts(id, item.terminalMounts)
    : (state.terminalMounts[id] ?? [])
  return (
    imageImportBlockReason('codexhost:' + workspaceKey + ':' + id) ??
    followUpBlock({
      action,
      maxLength: MAX_CODEXHOST_MESSAGE_LENGTH,
      items: state.outboxes[id]?.items,
      images: draft.images.length > 0,
      stopping: view.turns.at(-1)?.state === 'stopping',
      content: hostDraftText(draft, terminals),
      hasAttachments: false,
      // Only a new turn carries terminal output. Never drop it silently.
      unavailable: terminals.length
        ? '补充当前任务不会附带终端输出，请排队发送或先移除终端挂载'
        : undefined,
      awaitingReceipt:
        last?.status === 'pending' ||
        (last?.status === 'unknown' && last.turnId === turnId && last.epoch === epoch),
    })
  )
}

export async function steerCodexHost(
  target: Target,
  action: FollowUpAction = 'supplement',
  queuedId?: string,
): Promise<void> {
  const reason = codexHostSteerReason(target, action, queuedId)
  if (reason) throw new Error(reason)
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  const { sessionId: id, turnId, epoch } = target
  if (
    ref.kind !== 'remote' ||
    ref.transport !== 'codexhost' ||
    workspaceRefKey(ref) !== target.workspaceKey ||
    !turnId ||
    !epoch
  )
    throw new Error('工作空间或任务已切换')
  if (action === 'replace') return stopCodexHost({ sessionId: id, ref, turnId, epoch }, true)
  const store = useCodexHostSessionStore
  const current = store.getState()
  const item = current.outboxes[id]?.items.find((entry) => entry.id === queuedId)
  const content = (item ? item.content : current.drafts[id].text).trim()
  const messageId = crypto.randomUUID()
  const pending = { turnId, epoch, content, messageId, status: 'pending' as const }
  store.setState({ steering: { ...current.steering, [id]: pending } })
  if (item) current.updateOutbox(id, (box) => ({ ...box, dispatchId: item.id }))
  else current.updateDraft(id, () => EMPTY_DRAFT)
  const cancel = current.trackLocalSend(id, content)
  let result: CodexHostSteerResult
  try {
    const reply = await window.cclinkStudio.codexHostWorkspace.steer({
      ...(item ? { sameTurnOnly: true } : {}),
      ref,
      sessionId: id,
      turnId,
      epoch,
      messageId,
      content,
    })
    result = reply.success ? reply.value : { status: 'rejected', error: reply.error.message }
  } catch {
    result = { status: 'unknown', error: '远端接收未确认，请核对会话，勿重复发送' }
  }
  const state = store.getState()
  if (result.status !== 'received') cancel()
  if (state.steering[id] !== pending) return
  // A later draft belongs to the user. The notice keeps the original text if it cannot be restored.
  if (item && state.outboxes[id]?.dispatchId === item.id) {
    state.updateOutbox(id, (box) => ({
      ...box,
      dispatchId: undefined,
      items:
        result.status === 'received'
          ? box.items.filter((entry) => entry.id !== item.id)
          : box.items,
      pauseReason:
        result.status === 'received' ? box.pauseReason : result.error || '补充未确认，请核对后继续',
    }))
  }
  if (!item && result.status === 'rejected' && !state.drafts[id])
    state.updateDraft(id, () => current.drafts[id])
  if (state.outboxes[id] && (result.replacementTurnId || result.status === 'unknown'))
    state.updateOutbox(id, (box) => ({
      ...box,
      pauseReason: result.replacementTurnId
        ? '已停止后继续，原队列暂停'
        : '接收未确认，请核对后继续',
    }))
  store.setState((s) => ({ steering: { ...s.steering, [id]: { ...pending, ...result } } }))
  await state.loadSession(id)
}
