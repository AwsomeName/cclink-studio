import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { InterruptedDelegation } from '@shared/agent-protocol'
import { visitDelegation } from './delegation-link'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import {
  waitForSendAcceptance,
  type ConversationRunController,
} from './conversation-run-controller'

function blocked(chat: AgentConversationState | undefined) {
  if (!chat || chat.archivedAt) return '会话已关闭'
  if (chat.input) return '输入框有文字，请先处理草稿'
  if (chat.pendingImages?.length) return '输入框有图片，请先处理图片'
  if (chat.mountedResources.length || chat.mountedSkills.length) return '请先移除挂载资源或技能'
  if (chat.queuedMessages?.length || chat.queuedMessageDispatchId || chat.messageQueuePauseReason)
    return '请先处理排队消息'
  if (chat.handoff?.switching) return '正在切换 AI'
  if (chat.contextCompaction.status === 'compacting') return '正在压缩上下文'
  if (chat.loading || chat.activeRunId || chat.remoteReview || waitForSendAcceptance(chat.id))
    return '正在发送或运行'
}

function remoteSession(state: ReturnType<typeof useCodexHostSessionStore.getState>, id: string) {
  const view = state.views[id]
  if (view) return view.removed ? undefined : view.session
  for (const entry of Object.values(state.workspaces)) {
    const session = entry.data?.sessions.find((item) => item.id === id)
    if (session) return session
  }
}

function TaskTitle({ item }: { item: InterruptedDelegation }) {
  const local = useAgentStore(
    (state) => item.origin === 'local' && state.conversations[item.child]?.title,
  )
  const remote = useCodexHostSessionStore(
    (state) => item.origin === 'codexhost' && remoteSession(state, item.child)?.title,
  )
  const title = local || remote || item.child
  return <b title={title}>{title}</b>
}

interface Notice {
  items: InterruptedDelegation[]
  pending?: boolean
  error?: string
}

// The panel and a pinned tab share a single in-flight action and its result.
// Drop the projection with the last view. Main owns claims across windows and restarts.
interface NoticeView {
  notice?: Notice
  listeners: Set<() => void>
}
const views = new Map<string, NoticeView>()

function update(view: NoticeView, notice: Notice) {
  view.notice = notice
  for (const notify of view.listeners) notify()
}

async function query(view: NoticeView, id: string) {
  try {
    const { items } = await window.cclinkStudio.agent.getInterruptedDelegations(id)
    if (Array.isArray(items) && items.length) update(view, { items })
  } catch {
    // The composer remains usable when the optional projection is unavailable.
  }
}

function useNotice(key: string, id: string) {
  const subscribe = useCallback(
    (notify: () => void) => {
      const view = views.get(key) ?? { listeners: new Set<() => void>() }
      view.listeners.add(notify)
      if (!views.has(key)) {
        views.set(key, view)
        void query(view, id)
      }
      return () => {
        view.listeners.delete(notify)
        if (!view.listeners.size && !view.notice?.pending) views.delete(key)
      }
    },
    [key, id],
  )
  return useSyncExternalStore(
    subscribe,
    () => views.get(key)?.notice,
    () => undefined,
  )
}

export function DelegationRestartNotice({
  sessionId,
  workspaceKey,
  send,
}: {
  sessionId: string
  workspaceKey: string
  send: ConversationRunController['send']
}) {
  const key = JSON.stringify([workspaceKey, sessionId])
  const notice = useNotice(key, sessionId)
  const chat = useAgentStore((state) => state.conversations[sessionId])
  const acceptance = notice?.items.length && waitForSendAcceptance(sessionId)
  const [, refresh] = useState(0)
  useEffect(() => {
    if (acceptance) void acceptance.then(() => refresh((n) => n + 1))
  }, [acceptance])
  if (!notice?.items.length) return null
  const { items, pending, error } = notice
  const ready = items.filter((item) => item.action === 'ready')
  const reason = blocked(chat)
  const reviews = items.filter((item) => item.action === 'review')

  async function actOn(action: 'resume' | 'dismiss' | 'review', selected: InterruptedDelegation[]) {
    const view = views.get(key)
    if (!view || view.notice !== notice || pending) return
    const ids = selected.map(({ id }) => id)
    if (action === 'resume' && blocked(useAgentStore.getState().conversations[sessionId])) return
    update(view, { items, pending: true })
    try {
      if (action === 'review') {
        await visitDelegation(selected[0].child, workspaceKey)
        return update(view, { items })
      }
      if (action === 'dismiss') {
        await window.cclinkStudio.agent.dismissInterruptedDelegations(sessionId, ids)
      } else {
        const result = await send('', undefined, {
          onlyIfIdle: true,
          delegationResume: { operationId: crypto.randomUUID(), ids },
        })
        if (result.status === 'failed' && result.reason === 'unknown') {
          return update(view, {
            items: items.map((item) =>
              selected.includes(item) ? { ...item, action: 'review', reason: 'unknown' } : item,
            ),
          })
        }
        if (result.status !== 'accepted')
          return update(view, {
            items,
            error: result.status === 'failed' ? result.error : '会话正忙，请稍后重试',
          })
      }
      update(view, { items: items.filter((item) => !selected.includes(item)) })
    } catch (cause) {
      update(view, { items, error: cause instanceof Error ? cause.message : '操作失败，请重试' })
    } finally {
      if (!view.listeners.size) views.delete(key)
    }
  }

  function task(item: InterruptedDelegation) {
    return (
      <div key={item.id}>
        <TaskTitle item={item} />
        <span>
          {item.reason === 'unknown'
            ? '上次续接结果不明，请核对'
            : item.origin === 'local'
              ? '上次退出时中断'
              : '上次退出时仍在进行，请核对'}
        </span>
        {item.action === 'review' && (
          <button type="button" disabled={pending} onClick={() => void actOn('review', [item])}>
            打开会话核对
          </button>
        )}
        <button type="button" disabled={pending} onClick={() => void actOn('dismiss', [item])}>
          忽略
        </button>
      </div>
    )
  }

  return (
    <div className="session-relations delegation-restart" aria-label="上次退出时的委派">
      {ready.map(task)}
      {ready.length > 0 && (
        <div>
          <button
            type="button"
            disabled={pending || !!reason}
            title={reason}
            onClick={() => void actOn('resume', ready)}
          >
            继续汇总
          </button>
          {reason && <span>{reason}</span>}
        </div>
      )}
      {reviews.map(task)}
      {error && <div role="status">{error}</div>}
    </div>
  )
}
