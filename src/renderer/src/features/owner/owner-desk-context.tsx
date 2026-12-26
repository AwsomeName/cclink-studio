import { deskRuntimeBinding } from '@shared/owner/overrides'
import { useState } from 'react'
import { supportsContextUsageReporting, supportsManualCompaction } from '@shared/agent-runtime'
import { ownerDeskConversation } from '@shared/owner/profile'
import { useAgentStore } from '../../stores/agent-store'
import { conversationBusyStatus } from '../agent-conversations/conversation-state'
import {
  createConversationRunController,
  isConversationSendPending,
} from '../agent-conversations/conversation-run-controller'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { openOwnerDesk } from './owner-workbench'
import { isWorkspaceStateRestoring } from '../../utils/workspace-state'

export function OwnerDeskContext({ ownerId }: { ownerId: string }) {
  const id = ownerDeskConversation(ownerId)
  const chat = useAgentStore((s) => s.conversations[id])
  const pending = useAgentStore((s) => s.pendingConfirmations)
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const [error, setError] = useState('')
  const [resetting, setResetting] = useState(false)
  if (
    !chat ||
    workspace.kind !== 'local' ||
    chat.runtime.workspaceRef?.kind !== 'local' ||
    chat.runtime.workspaceRef.path !== workspace.path
  )
    return <button onClick={() => void openOwnerDesk(ownerId)}>打开主聊天</button>

  const busy =
    resetting ||
    !!chat.archivedAt ||
    !!conversationBusyStatus(chat, pending) ||
    chat.contextCompaction.status === 'compacting'
  const blocked = busy || !chat.sessionId
  async function act(reset: boolean) {
    const store = useAgentStore.getState()
    const target = store.conversations[id]
    const active = useWorkspaceStore.getState().activeWorkspaceRef
    if (
      active.kind !== 'local' ||
      !target?.sessionId ||
      target.runtime.workspaceRef?.kind !== 'local' ||
      target.runtime.workspaceRef.path !== active.path ||
      target.archivedAt ||
      conversationBusyStatus(target, store.pendingConfirmations) ||
      target.contextCompaction.status === 'compacting' ||
      isConversationSendPending(id) ||
      isWorkspaceStateRestoring()
    ) {
      setError('主聊天状态已变化，请在当前任务结束后重试。')
      return
    }
    setError('')
    try {
      if (reset) {
        setResetting(true)
        const slot = await window.cclinkStudio.ownerProfiles.deskRuntime(ownerId)
        await window.cclinkStudio.agent.resetSession(id)
        const latest = useAgentStore.getState().conversations[id]
        if (latest?.sessionId !== target.sessionId || latest.lastRunId !== target.lastRunId) return
        store.startOwnerDeskSegment(id, deskRuntimeBinding(slot))
        store.addSystemMessage('已开启新原生会话分段，之前的聊天记录保留在这里。', id)
      } else {
        const result = await createConversationRunController({ conversationId: id }).compact('')
        if (result.status === 'failed') setError(result.error)
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setResetting(false)
    }
  }
  const usage = chat.sessionId && chat.contextUsage
  return (
    <>
      <small>
        {usage
          ? '上下文 ' +
            Math.round(usage.percentage) +
            '% · ' +
            usage.totalTokens +
            ' / ' +
            usage.maxTokens +
            ' tokens'
          : chat.sessionId
            ? supportsContextUsageReporting(chat.runtimeBinding)
              ? '上下文用量尚未上报'
              : '当前运行环境暂不支持上下文统计'
            : '暂无原生会话上下文'}
      </small>
      <button
        disabled={blocked || !supportsManualCompaction(chat.runtimeBinding)}
        onClick={() => void act(false)}
      >
        {chat.contextCompaction.status === 'compacting' ? '正在压缩…' : '压缩当前上下文'}
      </button>
      <button disabled={blocked} onClick={() => void act(true)}>
        新开原生会话（保留历史）
      </button>
      {chat.sessionId && chat.contextCompaction.status === 'completed' && (
        <small role="status">上下文已压缩</small>
      )}
      {(error || chat.contextCompaction.status === 'failed') && (
        <small role="alert">{error || chat.contextCompaction.error || '上下文压缩失败'}</small>
      )}
    </>
  )
}
