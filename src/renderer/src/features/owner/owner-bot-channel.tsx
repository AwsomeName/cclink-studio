import { isOwnerConversationId } from '@shared/owner/profile'
import { useAgentStore } from '../../stores/agent-store'
import { registerAgentPanelChannel } from '../../components/agent-panel/agent-panel-channels'
import { useOwnerShared } from './owner-view-store'
import { useOwnerProfiles } from './owner-profiles-store'
import { useBotRedTotal } from './owner-signals'
import { openOwnerDesk } from './owner-workbench'
import { BotChannelList, createBotAndOpen } from './owner-contacts'
import { useToastStore } from '../../components/common/Toast'

// The right panel's Bot channel (docs/design/right-channel-switch-2026-12-05): a Bot's main chat and
// its affairs' conversations, next to the project's own 会话. The list is 我的 Bot, and the top
// bar's 新建 here creates a Bot and opens its main chat.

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
  create: {
    label: '新建 Bot',
    run: async () => {
      try {
        await createBotAndOpen()
      } catch (e) {
        useToastStore.getState().show(e instanceof Error ? e.message : String(e), 'error')
      }
    },
  },
  // An affair shown over a project conversation (no Bot chat yet) must not stay over 会话.
  leave: () => useOwnerShared.getState().setFocus(null),
  List: BotChannelList,
})
