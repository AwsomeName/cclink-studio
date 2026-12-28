import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import { useCclinkStore } from '../../stores/cclink-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { notifyPromotionFiles } from './promotion-store'
import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import { bindRemote, storageKey } from './remote-session'
import { useLayoutEffect, useState } from 'react'
import { manuscriptPath, platforms, type WritingTabRef } from '@shared/promotion-writing'
import type { ProjectRef } from '@shared/workspace-ref'
import { useBoundTabAgent } from '../agent-conversations/use-bound-tab-agent'
import { useTabStore } from '../../stores/tab-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import { useWritingContext } from './writing-context'

export function useWritingAgent(
  ref: ProjectRef,
  tabId: string,
  w: WritingTabRef | undefined,
  topic: string,
  conversationId?: string,
) {
  const local = useBoundTabAgent({
    ref: w ? ref : undefined,
    tabId,
    id: conversationId,
    title: w ? (platforms[w.platformId].name + ' · ' + topic).slice(0, 80) : '',
  })
  const committing = useWorkspaceStore((s) => s.committing)
  const generation = useWorkspaceStore((s) => s.generation)
  const [error, setError] = useState('')
  const mode = w?.mode
  const platformId = w?.platformId
  const folder = w && manuscriptPath(w)
  useLayoutEffect(() => {
    if (committing || !conversationId || !mode || !platformId || !folder) return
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
      if (local?.phase !== 'ready' || local.conversationId !== conversationId) return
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
  }, [ref, tabId, conversationId, topic, platformId, mode, folder, local, committing, generation])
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
  return ref.kind === 'remote' ? error : (local?.error ?? '')
}
