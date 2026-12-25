import { create } from 'zustand'
import { HOST_SCOPE_PREFIX } from '@shared/hosts'
import { workspaceRefKey } from '@shared/workspace-ref'
import { inTabScope, useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { isDetachedFromMain, useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import type { Tab } from '../../types'
import { copyAltiumView } from '../../components/workbench/altium-view-memory'
import {
  EMPTY_LAYOUT,
  clampRatio,
  focusGroup,
  followTabListChange,
  moveTabToGroup,
  resolveGroups,
  type GroupLayout,
  type GroupSide,
  type GroupTransition,
  type ResolvedGroups,
} from './editor-groups'

const STORAGE_KEY = 'cclink.workbench.editorGroups.v1'
/** A file dragged from the file tree (its path), so the workbench can open it where it is dropped. */
export const FILE_TREE_DRAG_TYPE = 'application/x-cclink-file-path'

interface EditorGroupsState {
  /** One layout per project (workspace key); a project without one shows a single group. */
  layouts: Record<string, GroupLayout>
  /** Last picture of a web page shown in the unfocused group (a native view shows only once). */
  snapshots: Record<string, string>
}

function loadLayouts(): Record<string, GroupLayout> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown
    if (!raw || typeof raw !== 'object') return {}
    const layouts: Record<string, GroupLayout> = {}
    for (const [key, value] of Object.entries(raw as Record<string, Partial<GroupLayout>>)) {
      if (!value || !Array.isArray(value.right)) continue
      layouts[key] = {
        right: value.right.filter((id): id is string => typeof id === 'string'),
        other: typeof value.other === 'string' ? value.other : null,
        ratio: clampRatio(Number(value.ratio)),
      }
    }
    return layouts
  } catch {
    return {}
  }
}

export const useEditorGroupsStore = create<EditorGroupsState>(() => ({
  layouts: typeof window === 'undefined' ? {} : loadLayouts(),
  snapshots: {},
}))

useEditorGroupsStore.subscribe((state, prev) => {
  if (state.layouts === prev.layouts) return
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(
        Object.fromEntries(
          Object.entries(state.layouts).filter(
            ([key]) => !key.startsWith('hub:') && !key.startsWith(HOST_SCOPE_PREFIX),
          ),
        ),
      ),
    )
  } catch {
    // The layout just won't survive a restart.
  }
})

function currentKey(): string {
  // workspaceRefKey only returns null for a missing ref.
  return (
    useTabStore.getState().tabScope ??
    workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) ??
    'global'
  )
}

/** Tabs shown in the main window (Tabs moved to their own window are not in any group). */
export function mainWindowTabs(tabs: Tab[]): Tab[] {
  const placements = useWorkbenchWindowStore.getState().placements
  const { tabScope } = useTabStore.getState()
  return tabs.filter((tab) => inTabScope(tab, tabScope) && !isDetachedFromMain(placements[tab.id]))
}

function setLayout(key: string, layout: GroupLayout): void {
  useEditorGroupsStore.setState((state) => ({
    layouts: { ...state.layouts, [key]: layout },
  }))
}

function apply(key: string, transition: GroupTransition | null): boolean {
  if (!transition) return false
  setLayout(key, transition.layout)
  if (transition.activeTabId !== useTabStore.getState().activeTabId)
    useTabStore.getState().activateTab(transition.activeTabId)
  return true
}

function snapshot(): {
  key: string
  tabs: Tab[]
  activeTabId: string | null
  layout?: GroupLayout
} {
  const key = currentKey()
  const { tabs, activeTabId } = useTabStore.getState()
  return {
    key,
    tabs: mainWindowTabs(tabs),
    activeTabId,
    layout: useEditorGroupsStore.getState().layouts[key],
  }
}

export function resolveCurrentGroups(): ResolvedGroups {
  const { tabs, activeTabId, layout } = snapshot()
  return resolveGroups(tabs, activeTabId, layout)
}

/** Read-only previews can be shown twice (each copy keeps its own zoom); other Tabs move. */
export function canDuplicateIntoGroup(tab: Tab): boolean {
  return tab.type === 'file-preview' && Boolean(tab.filePath)
}

export function moveTab(tabId: string, side: GroupSide): boolean {
  const { key, tabs, activeTabId, layout } = snapshot()
  return apply(key, moveTabToGroup(tabs, activeTabId, layout, tabId, side))
}

/**
 * ◫ / ⌘\: show the Tab in a group to the right as well. A read-only preview gets a copy that
 * starts at the same zoom and position; anything else moves over (two live editors or terminals
 * of one file are not supported).
 */
export function splitRight(tabId?: string | null): boolean {
  const { key, tabs, activeTabId, layout } = snapshot()
  const id = tabId ?? activeTabId
  const tab = tabs.find((item) => item.id === id)
  if (!tab) return false
  const resolved = resolveGroups(tabs, activeTabId, layout)
  const fromRight = resolved.split && resolved.right.tabs.some((item) => item.id === tab.id)
  if (fromRight) return false
  if (!canDuplicateIntoGroup(tab)) return moveTab(tab.id, 'right')
  const leftShows = resolved.split ? resolved.left.current : tab
  useTabStore.getState().openTab({
    type: tab.type,
    title: tab.title,
    icon: tab.icon,
    filePath: tab.filePath,
    workspaceRef: tab.workspaceRef,
    forceNew: true,
  })
  const copy = useTabStore.getState().activeTabId
  if (!copy || copy === tab.id) return false
  copyAltiumView(tab.id, copy)
  const liveRight = resolved.split ? resolved.right.tabs.map((item) => item.id) : []
  setLayout(key, {
    ...(layout ?? EMPTY_LAYOUT),
    right: [...liveRight, copy],
    other: (leftShows ?? tab).id,
  })
  return true
}

export function focusSide(side: GroupSide): boolean {
  const { key, tabs, activeTabId, layout } = snapshot()
  return apply(key, focusGroup(tabs, activeTabId, layout, side))
}

export function setRatio(ratio: number): void {
  const key = currentKey()
  const layout = useEditorGroupsStore.getState().layouts[key]
  if (layout) setLayout(key, { ...layout, ratio: clampRatio(ratio) })
}

/** Bring every Tab back into one group; duplicate preview copies from the right are closed. */
export function joinGroups(): string[] {
  const { key, tabs, activeTabId, layout } = snapshot()
  const resolved = resolveGroups(tabs, activeTabId, layout)
  if (!resolved.split) return []
  const duplicates = resolved.right.tabs
    .filter(
      (tab) =>
        canDuplicateIntoGroup(tab) &&
        resolved.left.tabs.some((left) => left.type === tab.type && left.filePath === tab.filePath),
    )
    .map((tab) => tab.id)
  setLayout(key, { ...EMPTY_LAYOUT, ratio: layout?.ratio ?? 0.5 })
  return duplicates
}

/** Open whatever `open` opens in the right group (⌘-click / drag a file to the right half). */
export async function openToSide(open: () => Promise<string | undefined>): Promise<void> {
  const before = useTabStore.getState().activeTabId
  const after = await open()
  if (
    !after ||
    useTabStore.getState().activeTabId !== after ||
    isDetachedFromMain(useWorkbenchWindowStore.getState().placements[after])
  )
    return
  if (after !== before) moveTab(after, 'right')
  else splitRight(after)
}

export function setSnapshot(tabId: string, dataUrl: string): void {
  useEditorGroupsStore.setState((state) => ({
    snapshots: { ...state.snapshots, [tabId]: dataUrl },
  }))
}

// Follow Tab changes made anywhere else (open, close, activate, project switch).
let following = false
useTabStore.subscribe((state, prev) => {
  if (
    state.tabScope !== prev.tabScope ||
    following ||
    (state.tabs === prev.tabs && state.activeTabId === prev.activeTabId)
  )
    return
  const key = currentKey()
  const layout = useEditorGroupsStore.getState().layouts[key]
  if (!layout || layout.right.length === 0) return
  following = true
  try {
    apply(
      key,
      followTabListChange(layout, {
        prevTabs: mainWindowTabs(prev.tabs),
        prevActiveTabId: prev.activeTabId,
        nextTabs: mainWindowTabs(state.tabs),
        nextActiveTabId: state.activeTabId,
      }),
    )
  } finally {
    following = false
  }
  // Closed Tabs drop their page pictures.
  const ids = new Set(state.tabs.map((tab) => tab.id))
  const snapshots = useEditorGroupsStore.getState().snapshots
  if (Object.keys(snapshots).some((id) => !ids.has(id)))
    useEditorGroupsStore.setState({
      snapshots: Object.fromEntries(Object.entries(snapshots).filter(([id]) => ids.has(id))),
    })
})
