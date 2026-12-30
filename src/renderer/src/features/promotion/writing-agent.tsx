import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import { useCclinkStore } from '../../stores/cclink-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { notifyPromotionFiles } from './promotion-store'
import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import { useLayoutEffect } from 'react'
import { manuscriptPath, platforms, type WritingTabRef } from '@shared/promotion-writing'
import type { ProjectRef } from '@shared/workspace-ref'
import { useBoundTabAgent } from '../agent-conversations/use-bound-tab-agent'
import { useWritingContext } from './writing-context'

export function useWritingAgent(
  ref: ProjectRef,
  tabId: string,
  w: WritingTabRef | undefined,
  topic: string,
  conversationId?: string,
) {
  const mode = w?.mode
  const platformId = w?.platformId
  const folder = w && manuscriptPath(w)
  const binding = useBoundTabAgent({
    ref: w ? ref : undefined,
    tabId,
    folder,
    id: conversationId,
    pending: !conversationId,
    title: w ? (platforms[w.platformId].name + ' · ' + topic).slice(0, 80) : '',
  })
  useLayoutEffect(() => {
    if (
      !mode ||
      !platformId ||
      !folder ||
      binding?.phase !== 'ready' ||
      !binding.current() ||
      binding.conversationId === undefined
    )
      return
    useWritingContext.setState(
      {
        tabId,
        workspacePath: ref.path,
        conversationId: binding.conversationId,
        topic,
        platformId,
        mode,
        folder,
        ...(binding.remote && { remote: ref }),
      },
      true,
    )
    return () => {
      if (useWritingContext.getState()?.tabId === tabId) useWritingContext.setState(null, true)
    }
  }, [ref, tabId, topic, platformId, mode, folder, binding])
  // Ordinary edits typed into the bound remote chat have no button receipt.
  // Refresh from disk on a terminal event without inferring what the agent wrote.
  useLayoutEffect(() => {
    if (!folder || ref.kind !== 'remote') return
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
  }, [ref, tabId, folder])
  return binding?.error ?? ''
}
