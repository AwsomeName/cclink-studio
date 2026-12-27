import { useUIStore } from '../../stores/ui-store'
import { useLayoutEffect, useState } from 'react'
import { manuscriptPath, platforms, type WritingTabRef } from '@shared/promotion-writing'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { registerAgentPanelSurface } from '../../components/agent-panel/agent-panel-surfaces'
import { useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { selectProjectConversation } from '../agent-conversations/project-conversations'
import { useWritingContext } from './writing-context'

export function useWritingAgent(
  ref: LocalWorkspaceRef,
  tabId: string,
  w: WritingTabRef,
  topic: string,
  conversationId: string,
) {
  const selected = useAgentStore((s) => s.activeConversationId)
  const archived = useAgentStore((s) => s.conversations[conversationId]?.archivedAt)
  const [error, setError] = useState('')
  const { mode, platformId } = w
  const folder = manuscriptPath(w)
  useLayoutEffect(() => {
    const target = captureActiveWorkspaceTarget()
    let live = true
    const current = () =>
      live &&
      isWorkspaceTargetCurrent(target) &&
      target.ref.kind === 'local' &&
      target.ref.path === ref.path &&
      useTabStore.getState().activeTabId === tabId
    const bind = async () => {
      if (!current()) return
      const agent = useAgentStore.getState()
      const chat = agent.conversations[conversationId]
      if (!chat) {
        agent.createConversation({
          id: conversationId,
          runtime: createConversationRuntimeForWorkspace(ref),
          activate: false,
        })
        agent.renameConversation(
          conversationId,
          (platforms[platformId].name + ' · ' + topic).slice(0, 80),
        )
      } else if (chat.archivedAt) {
        await agent.restoreArchivedConversation(conversationId, {
          archivedAt: chat.archivedAt,
          updatedAt: chat.updatedAt,
          activate: false,
        })
      }
      if (!current()) return
      if (!selectProjectConversation(ref, undefined, conversationId))
        throw Error('未能恢复此稿件的专属会话')
      setError('')
      useWritingContext.setState(
        { tabId, workspacePath: ref.path, conversationId, topic, platformId, mode, folder },
        true,
      )
    }
    void bind().catch((e) => {
      if (current()) setError(String(e))
    })
    return () => {
      live = false
      if (useWritingContext.getState()?.tabId === tabId) useWritingContext.setState(null, true)
    }
  }, [ref, tabId, conversationId, topic, platformId, mode, folder, selected, archived])
  return error
}

// Keep the previous composer inaccessible while a new folder or its history is loading.
registerAgentPanelSurface({
  id: 'promotion-writing',
  useClaim() {
    const tabId = useTabStore(
      (s) => s.tabs.find((t) => t.id === s.activeTabId && t.type === 'promotion' && t.writing)?.id,
    )
    const center = useUIStore((s) => s.agentPanelMode === 'center')
    const context = useWritingContext()
    const selected = useAgentStore((s) => s.activeConversationId)
    if (center || !tabId || (context?.tabId === tabId && context.conversationId === selected))
      return null
    return () => <p className="project-panel-empty">正在核对稿件专属会话…</p>
  },
})
