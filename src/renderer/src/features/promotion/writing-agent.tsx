import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import { useCclinkStore } from '../../stores/cclink-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { notifyPromotionFiles } from './promotion-store'
import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import { bindRemote, storageKey } from './remote-session'
import { useUIStore } from '../../stores/ui-store'
import { useLayoutEffect, useState } from 'react'
import { manuscriptPath, platforms, type WritingTabRef } from '@shared/promotion-writing'
import type { ProjectRef } from '@shared/workspace-ref'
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
  ref: ProjectRef,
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
      sameWorkspaceIdentity(target.ref, ref) &&
      useTabStore.getState().activeTabId === tabId
    const bind = async () => {
      if (!current()) return
      if (ref.kind === 'remote') {
        const id = await bindRemote(ref, folder, current)
        if (id === undefined || !current()) return
        useWritingContext.setState(
          {
            tabId,
            workspacePath: ref.path,
            remote: ref,
            conversationId: id,
            topic,
            platformId,
            mode,
            folder,
            binding: storageKey(ref, folder),
          },
          true,
        )
        setError('')
        return
      }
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
  // Ordinary edits typed into the bound remote chat have no button receipt.
  // Refresh from disk on a terminal event without inferring what the agent wrote.
  useLayoutEffect(() => {
    if (ref.kind !== 'remote') return
    const bound = () => {
      const context = useWritingContext.getState()
      if (context?.tabId === tabId && context.remote && sameWorkspaceIdentity(context.remote, ref))
        return context.conversationId
    }
    if (ref.transport === 'codexhost')
      return useCodexHostSessionStore.subscribe((s, previous) => {
        const id = bound()
        if (!id) return
        const turn = s.views[id]?.turns.at(-1)
        const old = previous.views[id]?.turns.at(-1)
        if (
          turn &&
          ['completed', 'failed', 'interrupted'].includes(turn.state) &&
          (old?.state !== turn.state || old.id !== turn.id)
        )
          notifyPromotionFiles()
      })
    return useCclinkStore.subscribe((s, previous) => {
      const id = bound()
      if (!id) return
      const key = remoteAgentComposerKey(ref, id)
      const queue = s.remoteMessageQueues[key]
      if (
        queue?.lastTerminal &&
        previous.remoteMessageQueues[key]?.lastTerminal !== queue.lastTerminal
      )
        notifyPromotionFiles()
    })
  }, [ref, tabId])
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
