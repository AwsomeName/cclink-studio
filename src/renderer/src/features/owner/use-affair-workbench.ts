import { useLayoutEffect } from 'react'
import { ownerDeskConversation } from '@shared/owner/profile'
import { useTabStore } from '../../stores/tab-store'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeMatches, homeOf } from './affair-home'
import { useOwners } from './owner-store'
import { useOwnerProfiles } from './owner-profiles-store'
import { followAffairDesk } from './owner-workbench'
import { useDeskDraft } from './use-desk-draft'

/** Only changes of the tab or its responsible Bot should take focus. */
export function useAffairWorkbench() {
  const id = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.ownerAffair?.affairId)
  const affair = useOwners((s) => (id ? s.items.find((a) => a.id === id) : undefined))
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const active = useAgentStore((s) => s.activeConversationId)
  const local =
    affair && workspace.kind === 'local' && homeMatches(homeOf(affair), workspace, spaces)
  const owner = useOwnerProfiles((s) => s.items.find((p) => p.id === affair?.ownerId))
  const ownerId =
    local && !affair.closedAt && !affair.directory?.error && owner?.status === 'active'
      ? owner.id
      : null
  useLayoutEffect(() => {
    if (!local || !id) return
    useUIStore.getState().showPanel('handoffs')
    if (ownerId) void followAffairDesk(id, ownerId)
  }, [local, id, ownerId])
  useDeskDraft(
    local && ownerId && active === ownerDeskConversation(ownerId) && affair.directory
      ? id
      : undefined,
  )
}
