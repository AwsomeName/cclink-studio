import { useEffect, useSyncExternalStore } from 'react'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useOwners } from './owner-store'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { activeWork, subscribeWork } from './research-work'
import { groupOf, waitsForMe } from './owner-status'
import { homeMatches, homeOf } from './affair-home'
import { useHomeLocations } from './home-locations'
import type { Affair } from './affair'

// One count for every entry (ADR 0042 §3): the top bar's「Bot」, the status bar, a project's
// 交办 and each Bot's row all filter the same affairs. Red is blocked on you; gray is news to read
// when free.

/** Delivered within this window still counts as news. */
export const RECENT_DELIVERY_MS = 2 * 24 * 3600 * 1000

/**
 * Blocked on you: needs your decision and is not paused. Affairs of a disabled Bot still count;
 * legacy affairs still waiting for a responsible Bot do not.
 */
export const blockedOnYou = (a: Affair, running: boolean): boolean =>
  !!a.ownerId && !a.paused && waitsForMe(a, running)

/** Delivered recently: something to read when free. */
export const recentlyDelivered = (a: Affair, running: boolean, now = Date.now()): boolean =>
  !!a.ownerId && groupOf(a, running) === 'done' && now - a.updated < RECENT_DELIVERY_MS

/** Red count across every project, including closed ones. */
export function useBotRedTotal(): number {
  const active = useSyncExternalStore(subscribeWork, activeWork, activeWork)
  return useOwners((s) => s.items.filter((a) => blockedOnYou(a, active.has(a.id))).length)
}

/** Red count of the project open in the top bar. */
export function useProjectRedTotal(): number {
  const active = useSyncExternalStore(subscribeWork, activeWork, activeWork)
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const items = useOwners((s) => s.items)
  const at = useHomeLocations()
  return items.filter(
    (a) => blockedOnYou(a, active.has(a.id)) && homeMatches(homeOf(a), workspace, spaces, at[a.id]),
  ).length
}

/** Gray count: memories waiting for confirmation (active Bots) and recent deliveries. */
export function useBotGrayTotal(): number {
  const active = useSyncExternalStore(subscribeWork, activeWork, activeWork)
  const profiles = useOwnerProfiles((s) => s.items)
  const memory = useOwnerMemory((s) => s.entries)
  const delivered = useOwners(
    (s) => s.items.filter((a) => recentlyDelivered(a, active.has(a.id))).length,
  )
  useEffect(() => {
    for (const p of profiles) if (!memory[p.id]) void useOwnerMemory.getState().load(p.id)
  }, [profiles, memory])
  return (
    delivered +
    profiles
      .filter((p) => p.status === 'active')
      .reduce((n, p) => n + pendingMemory(memory[p.id]).length, 0)
  )
}
