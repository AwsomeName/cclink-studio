import type { Tab } from '../../types'

/**
 * Editor groups (VS Code style): the main workbench can show its Tabs in two side-by-side groups. `useTabStore` stays the only owner of the Tab list,
 * their order and the focused Tab (`activeTabId`); a group layout only says which Tabs sit in the
 * right group, which Tab the unfocused group shows and how wide the groups are. The focused group is
 * always the one holding `activeTabId`, so every existing "current Tab" command keeps working.
 */
export type GroupSide = 'left' | 'right'

export interface GroupLayout {
  /** Tabs in the right group; their order comes from the Tab list. */
  right: string[]
  /** The Tab the unfocused group shows. */
  other: string | null
  /** Width of the left group, as a share of the workbench. */
  ratio: number
}

export const EMPTY_LAYOUT: GroupLayout = { right: [], other: null, ratio: 0.5 }
export const MIN_RATIO = 0.2
export const MAX_RATIO = 0.8

export interface ResolvedGroup {
  side: GroupSide
  tabs: Tab[]
  current: Tab | undefined
}

export type ResolvedGroups =
  | { split: false; tabs: Tab[] }
  | {
      split: true
      focused: GroupSide
      ratio: number
      left: ResolvedGroup
      right: ResolvedGroup
    }

/** Project home and pinned Tabs always stay in the left group. */
export function canLeaveLeftGroup(tab: Tab): boolean {
  return !tab.pinned && tab.type !== 'workspace-home'
}

export function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio))
}

export function resolveGroups(
  tabs: Tab[],
  activeTabId: string | null,
  layout: GroupLayout | undefined,
): ResolvedGroups {
  const rightIds = new Set(layout?.right ?? [])
  const right = tabs.filter((tab) => rightIds.has(tab.id) && canLeaveLeftGroup(tab))
  const left = tabs.filter((tab) => !right.includes(tab))
  if (!layout || right.length === 0 || left.length === 0) return { split: false, tabs }
  const focused: GroupSide = right.some((tab) => tab.id === activeTabId) ? 'right' : 'left'
  const pick = (group: Tab[], side: GroupSide): Tab | undefined =>
    (side === focused ? group.find((tab) => tab.id === activeTabId) : undefined) ??
    group.find((tab) => tab.id === layout.other) ??
    group[group.length - 1]
  return {
    split: true,
    focused,
    ratio: clampRatio(layout.ratio),
    left: { side: 'left', tabs: left, current: pick(left, 'left') },
    right: { side: 'right', tabs: right, current: pick(right, 'right') },
  }
}

export function groupOf(resolved: ResolvedGroups, tabId: string): GroupSide | null {
  if (!resolved.split) return resolved.tabs.some((tab) => tab.id === tabId) ? 'left' : null
  if (resolved.right.tabs.some((tab) => tab.id === tabId)) return 'right'
  return resolved.left.tabs.some((tab) => tab.id === tabId) ? 'left' : null
}

export interface GroupTransition {
  layout: GroupLayout
  activeTabId: string | null
}

/** The Tab a group shows once `tabId` leaves it: the one before it, else the one after it. */
function neighborAfterLeaving(group: Tab[], tabId: string): Tab | undefined {
  const index = group.findIndex((tab) => tab.id === tabId)
  const rest = group.filter((tab) => tab.id !== tabId)
  if (index < 0) return rest[rest.length - 1]
  return rest[Math.max(0, index - 1)]
}

/** The Tab a group shows once its current Tab is closed: the right neighbour, else the left one. */
function neighborAfterClosing(group: Tab[], tabId: string): Tab | undefined {
  const index = group.findIndex((tab) => tab.id === tabId)
  return group[index + 1] ?? group[index - 1]
}

/**
 * Move a Tab to a group (creating the right group if needed) and focus it there, as dragging a Tab
 * across in VS Code does. Returns null when the move is not allowed.
 */
export function moveTabToGroup(
  tabs: Tab[],
  activeTabId: string | null,
  layout: GroupLayout | undefined,
  tabId: string,
  side: GroupSide,
): GroupTransition | null {
  const tab = tabs.find((item) => item.id === tabId)
  if (!tab) return null
  const current = layout ?? EMPTY_LAYOUT
  const resolved = resolveGroups(tabs, activeTabId, current)
  const source = groupOf(resolved, tabId)
  if (source === side) return { layout: current, activeTabId: tabId }
  if (side === 'right' && !canLeaveLeftGroup(tab)) return null
  const sourceTabs = resolved.split ? resolved[source ?? 'left'].tabs : resolved.tabs
  const sourceCurrent = resolved.split
    ? resolved[source ?? 'left'].current
    : tabs.find((item) => item.id === activeTabId)
  const sourceShows =
    sourceCurrent && sourceCurrent.id !== tabId
      ? sourceCurrent
      : neighborAfterLeaving(sourceTabs, tabId)
  const liveRight = resolved.split ? resolved.right.tabs.map((item) => item.id) : []
  const right = side === 'right' ? [...liveRight, tabId] : liveRight.filter((id) => id !== tabId)
  const next: GroupLayout = { ...current, right, other: sourceShows?.id ?? null }
  // The group it left is empty: back to one group.
  if (!sourceShows || right.length === 0)
    return { layout: { ...EMPTY_LAYOUT, ratio: current.ratio }, activeTabId: tabId }
  return { layout: next, activeTabId: tabId }
}

/** Focus a group: show its current Tab as the active one; the other group keeps what it shows. */
export function focusGroup(
  tabs: Tab[],
  activeTabId: string | null,
  layout: GroupLayout | undefined,
  side: GroupSide,
): GroupTransition | null {
  const resolved = resolveGroups(tabs, activeTabId, layout)
  if (!resolved.split || !layout) return null
  if (resolved.focused === side) return null
  const target = resolved[side].current
  if (!target) return null
  return {
    layout: { ...layout, other: resolved[resolved.focused].current?.id ?? null },
    activeTabId: target.id,
  }
}

export interface TabListChange {
  prevTabs: Tab[]
  prevActiveTabId: string | null
  nextTabs: Tab[]
  nextActiveTabId: string | null
}

/**
 * Keep groups consistent when the Tab list or the active Tab changes elsewhere:
 * - a Tab opened while the right group had focus joins the right group;
 * - closing the focused Tab shows its neighbour in the same group instead of jumping groups;
 * - activating a Tab of the other group moves focus there and leaves the old Tab showing.
 */
export function followTabListChange(
  layout: GroupLayout | undefined,
  change: TabListChange,
): GroupTransition | null {
  if (!layout || layout.right.length === 0) return null
  const { prevTabs, prevActiveTabId, nextTabs, nextActiveTabId } = change
  const before = resolveGroups(prevTabs, prevActiveTabId, layout)
  if (!before.split) return null
  let next: GroupLayout = layout
  let activeTabId = nextActiveTabId
  const prevIds = new Set(prevTabs.map((tab) => tab.id))
  const nextIds = new Set(nextTabs.map((tab) => tab.id))
  const added = nextTabs.filter((tab) => !prevIds.has(tab.id))
  const removed = prevTabs.filter((tab) => !nextIds.has(tab.id))

  // A single newly opened Tab goes to the group that had focus (a project switch adds many).
  if (
    added.length === 1 &&
    nextActiveTabId === added[0].id &&
    before.focused === 'right' &&
    canLeaveLeftGroup(added[0])
  ) {
    next = { ...next, right: [...next.right, added[0].id] }
  }

  // One Tab closed: forget it; if it was the focused one, stay in its group.
  if (removed.length === 1) {
    const gone = removed[0]
    next = {
      ...next,
      right: next.right.filter((id) => id !== gone.id),
      other: next.other === gone.id ? null : next.other,
    }
    if (gone.id === prevActiveTabId) {
      const side = groupOf(before, gone.id)
      const stay = side ? neighborAfterClosing(before[side].tabs, gone.id) : undefined
      if (stay && nextIds.has(stay.id)) activeTabId = stay.id
      else if (layout.other && nextIds.has(layout.other)) {
        // Its group is now empty: the other group takes focus and becomes the only one.
        activeTabId = layout.other
        next = { ...next, other: null }
      }
    }
  }

  // Focus moved across groups: the group it left keeps showing its Tab.
  if (
    prevActiveTabId &&
    activeTabId &&
    prevActiveTabId !== activeTabId &&
    nextIds.has(prevActiveTabId)
  ) {
    const after = resolveGroups(nextTabs, activeTabId, next)
    if (after.split && groupOf(after, prevActiveTabId) !== after.focused) {
      next = { ...next, other: prevActiveTabId }
    }
  }

  if (next === layout && activeTabId === nextActiveTabId) return null
  return { layout: next, activeTabId }
}
