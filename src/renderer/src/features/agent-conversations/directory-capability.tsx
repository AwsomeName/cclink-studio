import { useEffect, useState } from 'react'
import { editMessageBody } from '@shared/message-parts'
import { projectView } from '@shared/project-view'
import { localWorkspaceRef, sameWorkspaceIdentity, type ProjectRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useUIStore } from '../../stores/ui-store'
import { useAgentStore } from '../../stores/agent-store'
import type { Tab } from '../../types'
import { boundConversationId } from '../../utils/conversation-workspace'
import { boundTabFor } from './bound-tab-context'
import { useBoundTabAgent } from './use-bound-tab-agent'
import { showBoundChat } from './project-conversations'

export function updateDirectoryTab(
  id: string,
  patch: Pick<Tab, 'directoryGoal' | 'boardView' | 'designView'>,
) {
  useTabStore.setState((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }))
}
export function openDirectory(
  root: string,
  dir: string,
  type: 'production-board' | 'product-design',
  goal?: string,
  title?: string,
  expected?: ProjectRef,
) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (
    ref.kind === 'global' ||
    !projectView(ref, type).supported ||
    (ref.kind === 'remote' && (!expected || !sameWorkspaceIdentity(expected, ref))) ||
    ref.path !== root ||
    !(dir === root || dir.startsWith(root.replaceAll('\\', '/').replace(/\/+$/, '') + '/')) ||
    dir.split('/').some((p) => p === '..' || p === '.' || p.includes('\\'))
  )
    throw Error('请选择当前项目内的目录')
  useUIStore.getState().showPanel(type === 'product-design' ? 'product-shape' : 'production')
  const store = useTabStore.getState()
  store.openTab({
    type,
    workspaceRef: ref,
    title: title ?? dir.split('/').pop()!,
    filePath: dir,
    icon: type === 'product-design' ? '◇' : '▦',
  })
  const active = useTabStore.getState().getActiveTab()
  if (active?.type !== type || active.filePath !== dir) return
  if (projectView(ref, type).readOnly) return active.id
  if (goal) updateDirectoryTab(active.id, { directoryGoal: goal })
  showBoundChat()
  return active.id
}

export function DirectorySession({ tab, root, dir }: { tab: Tab; root: string; dir: string }) {
  const design = tab.type === 'product-design'
  const circuit = tab.type === 'file-preview'
  const [session, setSession] = useState<{ dir: string; id: string }>()
  useEffect(() => {
    let live = true
    void boundConversationId(
      localWorkspaceRef(root),
      circuit ? 'circuit' : design ? 'design' : 'board',
      dir,
    ).then((id) => {
      if (live) setSession({ dir, id })
    })
    return () => {
      live = false
    }
  }, [root, dir, design, circuit])
  const id = session?.dir === dir ? session.id : undefined
  const binding = useBoundTabAgent({
    ref: tab.workspaceRef,
    tabId: tab.id,
    id,
    pending: !id,
    title: circuit
      ? '电路设计 · ' + dir.split('/').pop()
      : (design ? '结构设计 · ' : '硬件生产 · ') + tab.title,
    manuscript: circuit ? tab.filePath : dir,
  })
  useEffect(() => {
    const goal = tab.directoryGoal
    if (
      !goal ||
      !id ||
      binding?.phase !== 'ready' ||
      binding !== boundTabFor(id) ||
      useTabStore.getState().getActiveTab()?.directoryGoal !== goal
    )
      return
    const store = useAgentStore.getState()
    const current = store.conversations[id]
    if (!current) return
    store.setInput(
      editMessageBody(current.input, (body) => [body, goal].filter(Boolean).join('\n')),
      id,
    )
    updateDirectoryTab(tab.id, { directoryGoal: undefined })
  }, [tab, id, binding])
  return null
}
