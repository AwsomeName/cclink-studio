import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import type { AgentMountedResource } from '../../types'
import { findAgentComposer } from '../markdown/markdown-navigation'
import { referenceLimit } from '../agent-conversations/payload'
import { insertIntoDraft } from './insert-composer-reference'

export function insertLocalSelection(
  chat: AgentConversationState,
  item: AgentMountedResource,
  onInsert?: (id: string) => void,
) {
  return insertIntoDraft(
    {
      scope: chat.id,
      onInsert,
      editor: findAgentComposer((id) => id === chat.id),
      value: chat.input,
      write: (value) => useAgentStore.getState().setInput(value, chat.id),
      validate: (value) => referenceLimit(value, chat.mountedResources, item.ref.workspaceKey),
    },
    item,
  )
}
