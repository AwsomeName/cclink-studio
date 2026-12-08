import { useEffect, useSyncExternalStore } from 'react'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useOwners } from './owner-store'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { activeWork, subscribeWork } from './research-work'
import { groupOf, waitsForMe } from './owner-status'
import { homeMatches, homeOf } from './affair-home'
import { useHomeLocations } from './home-locations'
import { ownerDeskConversation, type OwnerProfile } from '@shared/owner/profile'
import { useAgentStore } from '../../stores/agent-store'
import { PAUSED_OWNER_DISABLED } from './owner-affair-actions'
import type { Affair } from './affair'

// The project Bot and 交办 entries share a count. The status bar aggregates across projects.

/** Delivered within this window still counts as news. */
export const RECENT_DELIVERY_MS = 2 * 24 * 3600 * 1000

/**
 * Pausing the Bot keeps unresolved decisions visible. User-paused affairs and
 * legacy affairs still waiting for a responsible Bot do not.
 */
export const blockedOnYou = (a: Affair, running: boolean): boolean =>
  !!a.ownerId && (!a.paused || a.paused.reason === PAUSED_OWNER_DISABLED) && waitsForMe(a, running)

/** Delivered recently: something to read when free. */
export const recentlyDelivered = (a: Affair, running: boolean, now = Date.now()): boolean =>
  !!a.ownerId && groupOf(a, running) === 'done' && now - a.updated < RECENT_DELIVERY_MS

const runtimeLabels = {
  disabled: '已停用',
  waiting: '等你处理',
  working: '忙碌中',
  paused: '已暂停',
  idle: '空闲',
} as const

export function deriveBotRuntimeState(
  profile: Pick<OwnerProfile, 'id' | 'status'>,
  affairs: Affair[],
  activeAffairIds: ReadonlySet<string>,
  deskRunning: boolean,
  pendingMemories: number,
) {
  const mine = affairs.filter((a) => a.ownerId === profile.id)
  const blocked = mine.filter((a) => blockedOnYou(a, activeAffairIds.has(a.id)))
  const waiting = blocked.sort((a, b) => b.updated - a.updated)[0]
  const running = deskRunning || mine.some((a) => activeAffairIds.has(a.id))
  const kind =
    profile.status === 'disabled'
      ? 'disabled'
      : waiting
        ? 'waiting'
        : running
          ? 'working'
          : mine.some((a) => a.paused)
            ? 'paused'
            : 'idle'
  return {
    kind,
    label: runtimeLabels[kind],
    red: blocked.length,
    gray: pendingMemories > 0,
    waiting,
  }
}

export function useBotRuntimeState(profile: OwnerProfile) {
  const affairs = useOwners((s) => s.items)
  const active = useSyncExternalStore(subscribeWork, activeWork, activeWork)
  const running = useAgentStore(
    (s) => !!s.conversations[ownerDeskConversation(profile.id)]?.loading,
  )
  const pending = useOwnerMemory((s) => pendingMemory(s.entries[profile.id]).length)
  return deriveBotRuntimeState(profile, affairs, active, running, pending)
}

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
