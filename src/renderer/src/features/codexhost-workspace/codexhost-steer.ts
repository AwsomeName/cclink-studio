import type { CodexHostSteerResult } from '@shared/ipc/codexhost-workspace'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { ContextTarget } from '../context-actions/context-target'
import { imageImportBlockReason } from '../agent-conversations/image-import-jobs'
import { EMPTY_DRAFT, useCodexHostSessionStore } from './codexhost-session-store'

type Target = Extract<ContextTarget, { kind: 'codexhost-thread' }>

export function codexHostSteerReason(target: Target): string | null {
  const { workspaceKey, sessionId: id, turnId, epoch } = target
  const state = useCodexHostSessionStore.getState()
  const entry = state.workspaces[workspaceKey]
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
  if (view.turns.at(-1)?.state === 'stopping') return '正在等待停止确认'
  const last = state.steering[id]
  if (
    last?.status === 'pending' ||
    (last?.status === 'unknown' && last.turnId === turnId && last.epoch === epoch)
  )
    return '上一条补充仍未确认，请核对远端任务'
  const draft = state.drafts[id]
  const block = imageImportBlockReason('codexhost:' + workspaceKey + ':' + id, draft?.images ?? [])
  if (block) return block
  if (draft?.images.length) return '改变方向只支持文字，图片可按 Enter 排队'
  if (!draft?.text.trim()) return '请先输入消息'
  if (draft.text.trim().length > 8192) return '补充内容最多 8192 个字符'
  return null
}

export async function steerCodexHost(target: Target): Promise<void> {
  const reason = codexHostSteerReason(target)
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
  const store = useCodexHostSessionStore
  const current = store.getState()
  const content = current.drafts[id].text.trim()
  const messageId = crypto.randomUUID()
  const pending = { turnId, epoch, content, messageId, status: 'pending' as const }
  store.setState({ steering: { ...current.steering, [id]: pending } })
  current.updateDraft(id, () => EMPTY_DRAFT)
  const cancel = current.trackLocalSend(id, content)
  let result: CodexHostSteerResult
  try {
    const reply = await window.cclinkStudio.codexHostWorkspace.steer({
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
  if (result.status === 'rejected' && !state.drafts[id])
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
