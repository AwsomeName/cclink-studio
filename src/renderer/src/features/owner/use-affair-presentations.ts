import { useSyncExternalStore } from 'react'
import {
  deriveAffairPresentation,
  type AffairPresentation,
} from '@shared/owner/affair-presentation'
import {
  parseOwnerConversation,
  ownerDeskConversation,
  type OwnerProfile,
} from '@shared/owner/profile'
import { sameHome, type Affair, type HomeLocation } from '@shared/owner/affair'
import type { ToolConfirmationRequest } from '@shared/agent-protocol'
import { useAgentStore } from '../../stores/agent-store'
import { hasDirectoryConflict, useOwners } from './owner-store'
import { useOwnerProfiles } from './owner-profiles-store'
import { subscribeWork, workSnapshot } from './research-work'
import { useHomeLocations } from './home-locations'

type Inputs = [
  Affair[],
  OwnerProfile[],
  ReturnType<typeof workSnapshot>,
  string,
  ToolConfirmationRequest[],
  Record<string, HomeLocation>,
  number,
]
let previous: Inputs | undefined
let presentations: Record<string, AffairPresentation> = {}

// Memoize the read model across the independent React surfaces. Streamed message text
// is not an input. The clock only formats updated when a surface renders.
function select(...inputs: Inputs) {
  if (previous && inputs.every((value, i) => previous![i] === value)) return presentations
  const [items, profiles, work, loadingIds, permissions, homes] = inputs
  const now = Date.now()
  const loading = new Set(loadingIds.split('|'))
  const workers = new Set(
    [...loading].flatMap((id) => {
      const parsed = parseOwnerConversation(id)
      return parsed && /^[a-z]$/.test(parsed.mode) ? [parsed.affairId] : []
    }),
  )
  const busy = new Set([...work.busy, ...work.queued, ...Object.keys(work.answering), ...workers])
  const workingOwners = new Set(items.filter((a) => busy.has(a.id)).map((a) => a.ownerId))
  presentations = Object.fromEntries(
    items.map((a) => [
      a.id,
      deriveAffairPresentation(a, {
        now,
        runtimeBusy: work.busy.includes(a.id),
        runtimeQueued: work.queued.includes(a.id),
        answering: work.answering[a.id],
        workerLoading: workers.has(a.id),
        pendingPermissions: permissions,
        owner: profiles.find((p) => p.id === a.ownerId),
        homeLocation: homes[a.id],
        directoryConflict: hasDirectoryConflict(a.id),
        ownerBusyElsewhere:
          !!a.ownerId &&
          (workingOwners.has(a.ownerId) || loading.has(ownerDeskConversation(a.ownerId))),
        canReassign: profiles.some(
          (p) =>
            p.id !== a.ownerId &&
            p.status === 'active' &&
            sameHome(a.workspaceHome, p.workspaceHome),
        ),
      }),
    ]),
  )
  previous = inputs
  return presentations
}

export function useAffairPresentations() {
  const items = useOwners((s) => s.items)
  const profiles = useOwnerProfiles((s) => s.items)
  const snapshot = useSyncExternalStore(subscribeWork, workSnapshot, workSnapshot)
  const loading = useAgentStore((s) =>
    Object.entries(s.conversations)
      .filter(([id, c]) => id.startsWith('owner-') && c.loading)
      .map(([id]) => id)
      .join('|'),
  )
  const permissions = useAgentStore((s) => s.pendingConfirmations)
  const homes = useHomeLocations()
  return select(
    items,
    profiles,
    snapshot,
    loading,
    permissions,
    homes,
    Math.floor(Date.now() / 60000),
  )
}
