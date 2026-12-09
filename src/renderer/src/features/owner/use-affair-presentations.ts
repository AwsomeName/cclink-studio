import { useEffect, useReducer, useSyncExternalStore } from 'react'
import {
  deriveAffairPresentation,
  DELIVERY_WINDOW,
  deliveryAt,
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
import { hasDirectoryConflict, expireReadMarks, useOwners } from './owner-store'
import { useOwnerProfiles } from './owner-profiles-store'
import { subscribeWork, workSnapshot } from './research-work'
import { useHomeLocations } from './home-locations'

type Inputs = [
  Affair[],
  OwnerProfile[],
  Record<string, string>,
  ReturnType<typeof workSnapshot>,
  string,
  ToolConfirmationRequest[],
  Record<string, HomeLocation>,
  Record<string, number>,
  number,
]
let expiresAt = Infinity
let previous: Inputs | undefined
let presentations: Record<string, AffairPresentation> = {}

// Memoize the read model across the independent React surfaces. Streamed message text
// is not an input. Cached values remain valid up to the next proposal or delivery expiry.
function select(...inputs: Inputs) {
  const now = Date.now()
  if (now < expiresAt && previous && inputs.every((value, i) => previous![i] === value))
    return presentations
  const [items, profiles, deletedNames, work, loadingIds, permissions, homes, marks] = inputs
  expiresAt = Infinity
  const deadline = (at: number | undefined) => {
    if (at !== undefined && at > now) expiresAt = Math.min(expiresAt, at)
  }
  for (const a of items) {
    deadline(a.directory?.deskRevision?.expiresAt)
    const delivery = deliveryAt(a)
    if (delivery !== undefined) deadline(delivery + DELIVERY_WINDOW)
  }
  for (const at of Object.values(marks)) deadline(at + DELIVERY_WINDOW)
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
        viewedDeliveryAt: marks[a.id],
        runtimeBusy: work.busy.includes(a.id),
        runtimeQueued: work.queued.includes(a.id),
        answering: work.answering[a.id],
        workerLoading: workers.has(a.id),
        pendingPermissions: permissions,
        deletedOwnerName: a.ownerId ? deletedNames[a.ownerId] : undefined,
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
  const deletedNames = useOwnerProfiles((s) => s.deletedNames)
  const snapshot = useSyncExternalStore(subscribeWork, workSnapshot, workSnapshot)
  const loading = useAgentStore((s) =>
    Object.entries(s.conversations)
      .filter(([id, c]) => id.startsWith('owner-') && c.loading)
      .map(([id]) => id)
      .join('|'),
  )
  const permissions = useAgentStore((s) => s.pendingConfirmations)
  const homes = useHomeLocations()
  const marks = useOwners((s) => s.viewedDeliveryAt)
  const views = select(
    items,
    profiles,
    deletedNames,
    snapshot,
    loading,
    permissions,
    homes,
    marks,
    Math.floor(Date.now() / 60000),
  )
  const deadline = expiresAt
  const [, refresh] = useReducer((version: number) => version + 1, 0)
  useEffect(() => {
    if (!Number.isFinite(deadline)) return
    const timer = setTimeout(
      () => {
        expireReadMarks()
        refresh()
      },
      Math.max(0, deadline - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [deadline])
  return views
}
