import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useOwners } from './owner-store'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { useAffairPresentations } from './use-affair-presentations'
import type { AffairPresentation } from '@shared/owner/affair-presentation'
import { homeMatches, homeOf } from './affair-home'
import { useHomeLocations } from './home-locations'
import { ownerDeskConversation, type OwnerProfile } from '@shared/owner/profile'
import { useAgentStore } from '../../stores/agent-store'
import type { Affair } from './affair'

// The project Bot and 交办 entries share a count. The status bar aggregates across projects.

/** Permissions have a short response window. Other asks are newest first. */
export function askOrder(a: Affair, b: Affair, views: Record<string, AffairPresentation>) {
  return (
    Number(views[b.id].primaryAction.kind === 'allow') -
      Number(views[a.id].primaryAction.kind === 'allow') || b.updated - a.updated
  )
}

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
  views: Record<string, AffairPresentation>,
  deskRunning: boolean,
  pendingMemories: number,
) {
  const mine = affairs.filter((a) => a.ownerId === profile.id)
  const blocked = mine.filter((a) => views[a.id].blockedOnYou)
  const waiting = blocked.sort((a, b) => askOrder(a, b, views))[0]
  const running = deskRunning || mine.some((a) => views[a.id].tone === 'run')
  const kind =
    profile.status === 'disabled'
      ? 'disabled'
      : waiting
        ? 'waiting'
        : running
          ? 'working'
          : mine.some((a) => views[a.id].group === 'paused')
            ? 'paused'
            : 'idle'
  return {
    kind,
    label:
      kind === 'waiting' && waiting && views[waiting.id].primaryAction.kind === 'allow'
        ? views[waiting.id].label
        : runtimeLabels[kind],
    red: blocked.length,
    gray: pendingMemories > 0,
    waiting,
  }
}

export function useBotRuntimeState(profile: OwnerProfile) {
  const affairs = useOwners((s) => s.items)
  const views = useAffairPresentations()
  const running = useAgentStore(
    (s) => !!s.conversations[ownerDeskConversation(profile.id)]?.loading,
  )
  const pending = useOwnerMemory((s) => pendingMemory(s.entries[profile.id]).length)
  return deriveBotRuntimeState(profile, affairs, views, running, pending)
}

/** Red count of the project open in the top bar. */
export function useProjectBlockers() {
  const views = useAffairPresentations()
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const items = useOwners((s) => s.items)
  const at = useHomeLocations()
  const profiles = useOwnerProfiles((s) => s.items)
  const blocked = items.filter(
    (a) => views[a.id].blockedOnYou && homeMatches(homeOf(a), workspace, spaces, at[a.id]),
  )
  const quiet = new Set(profiles.filter((p) => p.doNotDisturb).map((p) => p.id))
  return {
    total: blocked.length,
    urgent: blocked.filter((a) => !a.ownerId || !quiet.has(a.ownerId)).length,
  }
}
