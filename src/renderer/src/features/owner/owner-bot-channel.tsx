import { isOwnerConversationId } from '@shared/owner/profile'
import { useAgentStore } from '../../stores/agent-store'
import { registerAgentPanelChannel } from '../../components/agent-panel/agent-panel-channels'
import { useOwnerShared } from './owner-view-store'
import { useOwnerProfiles } from './owner-profiles-store'
import { useBotRedTotal } from './owner-signals'
import { openOwnerDesk } from './owner-workbench'
import { BotChannelList } from './owner-contacts'

// The right panel's Bot channel (docs/design/right-channel-switch-2026-12-05): a Bot's main chat and
// its affairs' conversations, next to the project's own 会话. The list is 我的 Bot; 新建会话 in the
// top bar always starts a project conversation, so a Bot is only created from this list.

function useClaimsActive(): boolean {
  const activeId = useAgentStore((s) => s.activeConversationId)
  const focus = useOwnerShared((s) => s.focus)
  return isOwnerConversationId(activeId) || (!!focus && focus.whileConversation === activeId)
}

function openDefault(): boolean {
  const first = useOwnerProfiles.getState().items.find((p) => p.status === 'active')
  if (!first) return false
  openOwnerDesk(first.id)
  return true
}

registerAgentPanelChannel({
  id: 'bot',
  label: 'Bot',
  owns: isOwnerConversationId,
  useClaimsActive,
  useBadge: useBotRedTotal,
  openDefault,
  // An affair shown over a project conversation (no Bot chat yet) must not stay over 会话.
  leave: () => useOwnerShared.getState().setFocus(null),
  List: BotChannelList,
})
