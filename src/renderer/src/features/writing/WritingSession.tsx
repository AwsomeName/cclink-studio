import { useEditorStore } from '../../stores/editor-store'
import { useEffect } from 'react'
import { editMessageBody } from '@shared/message-parts'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { useAgentStore } from '../../stores/agent-store'
import { useBoundTabAgent } from '../agent-conversations/use-bound-tab-agent'
import { boundTabFor, useBoundTab } from '../agent-conversations/bound-tab-context'
import { useDocuments, noteWritingChange } from './documents'
import { openWriting, writingError } from './open-writing'

export function WritingEntry({ tab }: { tab: Tab }) {
  const root = tab.workspaceRef?.kind === 'local' ? tab.workspaceRef.path : ''
  const row = useDocuments(root).find((r) => !r.detached && r.path === tab.filePath)
  const bound = useBoundTab()
  if (!root || !row || (bound?.tabId === tab.id && bound?.phase !== 'left')) return null
  return (
    <button type="button" onClick={() => void openWriting(root, row.path).catch(writingError)}>
      写作会话
    </button>
  )
}
export function WritingSession({ tab }: { tab: Tab }) {
  const root = tab.workspaceRef?.kind === 'local' ? tab.workspaceRef.path : ''
  const row = useDocuments(root).find(
    (r) => !r.detached && r.id === tab.manuscriptId && r.path === tab.filePath,
  )
  const id = row?.id
  // CLI edits may have no structured write tool result. Compare the open file on disk.
  useEffect(() => {
    if (!row) return
    const { id, path } = row
    let before: string | undefined
    return useAgentStore.subscribe((s, prev) => {
      const chat = s.conversations[id]
      if (!chat || chat.activeRunId === prev.conversations[id]?.activeRunId) return
      if (chat.activeRunId) {
        const file = useEditorStore.getState().files[path]
        before = file && !file.dirty ? file.versionHash : undefined
        return
      }
      const initial = before
      before = undefined
      const last = chat.messages.findLast(
        (m) => m.role === 'user' || (m.role === 'assistant' && !!m.rawText),
      )
      if (!initial || last?.role !== 'assistant') return
      void window.cclinkStudio.fs
        .readTextDocument(path)
        .then((snapshot) => {
          noteWritingChange(root, row, last.id, initial, snapshot.hash)
        })
        .catch(() => {
          /* Moved or removed during the run. */
        })
    })
  }, [root, row])
  const binding = useBoundTabAgent({
    ref: root ? tab.workspaceRef : undefined,
    tabId: tab.id,
    id,
    title: '写作 · ' + tab.filePath?.split('/').pop(),
    manuscript: row?.path.slice(root.length + 1),
    error: !row ? '文稿位置已变化，请从写作列表重新指定文件' : undefined,
  })
  useEffect(() => {
    const goal = tab.manuscriptGoal
    if (
      !goal ||
      !id ||
      binding?.phase !== 'ready' ||
      binding !== boundTabFor(id) ||
      useTabStore.getState().getActiveTab()?.manuscriptGoal !== goal
    )
      return
    const store = useAgentStore.getState()
    const current = store.conversations[id]
    if (!current) return
    store.setInput(
      editMessageBody(current.input, (body) =>
        [body, '承接历史目标，请先核对当前正文，再决定是否需要重做。', goal]
          .filter(Boolean)
          .join('\n'),
      ),
      id,
    )
    useTabStore.setState((s) => ({
      tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, manuscriptGoal: undefined } : t)),
    }))
  }, [tab, id, binding])
  return null
}
