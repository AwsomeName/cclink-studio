import { workspaceRefKey } from '@shared/workspace-ref'
import {
  conversationSaveBucketKey,
  retryFailedConversationSaves,
  useAgentStore,
  useConversationSaveStatusStore,
} from '../../stores/agent-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useWorkspacePersistenceStore } from '../../utils/workspace-state'
import { conversationWorkspaceKey } from './conversation-workspace-state'
import './conversation-save-failure-banner.css'

export function formatConversationSaveFailureMessage(titles: readonly string[]): string {
  const shown = titles
    .slice(0, 2)
    .map((title) => `《${title}》`)
    .join('、')
  const summary = titles.length > 2 ? `${shown}等 ${titles.length} 个` : shown
  return `有会话没存上：${summary}。现在退出或更新会丢失最新内容。`
}

export function ConversationSaveFailureBanner(): React.ReactElement | null {
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const openProjectPaths = useOpenProjectsStore((state) => state.openProjectPaths)
  const openRemoteWorkspaceRefs = useOpenProjectsStore((state) => state.openRemoteWorkspaceRefs)
  const ownerKey = useWorkspacePersistenceStore((state) => state.ownerKey)
  const buckets = useConversationSaveStatusStore((state) => state.buckets)

  const visibleWorkspaceKeys = new Set<string | null>([workspaceRefKey(activeWorkspaceRef)])
  for (const path of openProjectPaths) visibleWorkspaceKeys.add(path)
  for (const ref of openRemoteWorkspaceRefs) visibleWorkspaceKeys.add(workspaceRefKey(ref))

  const failedIds = new Set<string>()
  let saving = false
  for (const workspaceKey of visibleWorkspaceKeys) {
    const status = buckets[conversationSaveBucketKey(workspaceKey, ownerKey)]
    if (!status || status.failedConversationIds.length === 0) continue
    if (status.savingCount > 0) saving = true
    for (const id of status.failedConversationIds) failedIds.add(id)
  }

  const serializedTitles = useAgentStore((state) => {
    if (failedIds.size === 0) return ''
    const titles: string[] = []
    const seen = new Set<string>()
    for (const id of state.conversationOrder) {
      if (!failedIds.has(id) || seen.has(id)) continue
      const conversation = state.conversations[id]
      if (!conversation || !visibleWorkspaceKeys.has(conversationWorkspaceKey(conversation))) {
        continue
      }
      seen.add(id)
      titles.push(conversation.title.trim() || '新会话')
    }
    for (const id of failedIds) {
      if (seen.has(id)) continue
      const conversation = state.conversations[id]
      if (!conversation || !visibleWorkspaceKeys.has(conversationWorkspaceKey(conversation))) {
        continue
      }
      seen.add(id)
      titles.push(conversation.title.trim() || '新会话')
    }
    return titles.length > 0 ? JSON.stringify(titles) : ''
  })

  if (!serializedTitles) return null
  const titles = JSON.parse(serializedTitles) as string[]

  return (
    <div className="conversation-save-failure" role="alert">
      <span>{formatConversationSaveFailureMessage(titles)}</span>
      <button
        type="button"
        disabled={saving}
        onClick={() => void retryFailedConversationSaves(visibleWorkspaceKeys)}
      >
        重试保存
      </button>
    </div>
  )
}
