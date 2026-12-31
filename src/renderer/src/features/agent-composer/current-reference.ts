import { workspaceRefKey } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { AgentMountedResource } from '../../types'
import {
  revealAgentChatAndFocus,
  selectedProjectConversation,
} from '../agent-conversations/project-conversations'
import { overlaps, overlapNotice } from '../agent-conversations/payload'
import { insertLocalSelection } from './local-selection'
import { insertRemoteSelection, remoteSelectionTarget } from './remote-selection'

/** Current-draft gestures never switch projects or fall back to a different host. */
export function insertCurrentReference(
  resource: AgentMountedResource,
  onInsert?: (id: string) => void,
  expectedRemote?: string,
) {
  const { activeWorkspaceRef: workspace, committing } = useWorkspaceStore.getState()
  if (committing || workspaceRefKey(workspace) !== resource.ref.workspaceKey)
    throw Error('此引用属于其他工作空间')
  let mounted: AgentMountedResource[]
  if (workspace.kind === 'remote') {
    mounted = remoteSelectionTarget(workspace).mounted
    if (!insertRemoteSelection(workspace, resource, expectedRemote, !!expectedRemote)) return false
    revealAgentChatAndFocus()
  } else {
    const chat = selectedProjectConversation(useAgentStore.getState(), workspace)
    if (!chat || chat.runtime.location !== 'local') throw Error('请先打开当前项目的可编辑会话')
    mounted = chat.mountedResources
    if (!insertLocalSelection(chat, resource, onInsert)) return false
    revealAgentChatAndFocus({ conversationId: chat.id })
  }
  if (overlaps(resource, mounted)) {
    useToastStore.getState().show(overlapNotice, 'info')
    return 'overlap' as const
  }
  return true
}

export function showInserted(note?: string) {
  useToastStore.getState().show(note ? '已添加到输入框，' + note : '已添加到输入框', 'success')
}
