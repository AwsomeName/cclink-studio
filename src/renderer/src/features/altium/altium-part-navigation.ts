import { workspaceRefKey } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { mainWindowTabs, resolveCurrentGroups } from '../editor-groups/editor-groups-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { Tab } from '../../types'
import { invalidateAltiumIndexedFile, requestAltiumRootsIndex } from './altium-part-index'
import type { PartCandidate } from './altium-part-matcher'

export const PENDING_LOCATE_TTL_MS = 10_000

export interface PendingAltiumLocateIntent {
  requestId: number
  workspaceKey: string
  filePath: string
  designator: string
  partId?: number
  candidates: PartCandidate[]
  createdAt: number
}

export interface ActiveAltiumLocatedPart {
  requestId: number
  workspaceKey: string
  filePath: string
  designator: string
  candidates: PartCandidate[]
}

let nextLocateRequestId = 1
let navigationRevision = 0
let pendingIntent: PendingAltiumLocateIntent | null = null
let activeLocated: ActiveAltiumLocatedPart | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function subscribeAltiumPartNavigation(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getPendingAltiumLocateIntent(now = Date.now()): PendingAltiumLocateIntent | null {
  if (!pendingIntent) return null
  if (now - pendingIntent.createdAt > PENDING_LOCATE_TTL_MS) {
    pendingIntent = null
    return null
  }
  return pendingIntent
}

export function getActiveAltiumLocatedPart(): ActiveAltiumLocatedPart | null {
  return activeLocated
}

export function clearActiveAltiumLocatedPart(matchingPath?: string): void {
  if (!activeLocated) return
  if (matchingPath && activeLocated.filePath !== matchingPath) return
  activeLocated = null
  emit()
}

export function setActiveAltiumLocatedPart(next: ActiveAltiumLocatedPart | null): void {
  activeLocated = next
  emit()
}

export function cancelPendingAltiumLocateIntent(reason?: { filePath?: string }): void {
  if (!pendingIntent) return
  if (reason?.filePath && pendingIntent.filePath !== reason.filePath) return
  pendingIntent = null
  emit()
}

/**
 * Atomically consumes a matching pending locate intent if it belongs to this drawing and has not expired.
 */
export function consumePendingAltiumLocateIntent(
  filePath: string,
  workspaceKey: string | null,
  now = Date.now(),
): PendingAltiumLocateIntent | null {
  const current = getPendingAltiumLocateIntent(now)
  if (!current) return null
  if (current.filePath !== filePath) return null
  if (workspaceKey && current.workspaceKey !== workspaceKey) return null
  pendingIntent = null
  emit()
  return current
}

function findBestExistingTabForPath(filePath: string, workspaceKey: string): Tab | undefined {
  const allMainTabs = mainWindowTabs(useTabStore.getState().tabs).filter(
    (tab) =>
      tab.type === 'file-preview' &&
      tab.filePath === filePath &&
      (!tab.workspaceRef || workspaceRefKey(tab.workspaceRef) === workspaceKey),
  )
  if (allMainTabs.length <= 1) return allMainTabs[0]
  // When split editor groups show two copies of the same drawing, prefer the focused group's copy.
  const groups = resolveCurrentGroups()
  if (!groups.split) return allMainTabs[0]
  const activeGroupTabs = groups.focused === 'right' ? groups.right.tabs : groups.left.tabs
  return (
    allMainTabs.find((tab) => activeGroupTabs.some((candidate) => candidate.id === tab.id)) ??
    allMainTabs[0]
  )
}

function currentWorkspaceKey(): string | null {
  return workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)
}

/**
 * Synchronously stages a pending locate intent (used by unit tests and `navigateToAltiumPart`).
 */
export function stagePendingAltiumLocateIntent(input: {
  workspaceKey: string
  filePath: string
  designator: string
  partId?: number
  candidates: PartCandidate[]
  now?: number
}): PendingAltiumLocateIntent {
  const intent: PendingAltiumLocateIntent = {
    requestId: nextLocateRequestId++,
    workspaceKey: input.workspaceKey,
    filePath: input.filePath,
    designator: input.designator,
    ...(input.partId !== undefined ? { partId: input.partId } : {}),
    candidates: input.candidates,
    createdAt: input.now ?? Date.now(),
  }
  pendingIntent = intent
  emit()
  return intent
}

/**
 * Activates or opens the target Altium drawing tab via the single TabStore owner and schedules
 * a race-free pending locate intent for `AltiumPreview` to consume once mounted and ready.
 */
export async function navigateToAltiumPart(
  target: PartCandidate,
  allCandidates: PartCandidate[] = [target],
): Promise<boolean> {
  const revision = ++navigationRevision
  const workspaceKey = currentWorkspaceKey()
  if (!workspaceKey) {
    useToastStore.getState().show('当前没有激活的本地工作空间，无法定位图纸器件', 'error')
    return false
  }

  const existingTab = findBestExistingTabForPath(target.path, workspaceKey)
  if (!existingTab) {
    // Verify file still exists & stays authorized before opening a new Tab (AC-6: never open a broken blank Tab).
    const fsApi = (
      window as unknown as {
        cclinkStudio?: { fs?: { stat?: typeof window.cclinkStudio.fs.stat } }
      }
    ).cclinkStudio?.fs
    if (typeof fsApi?.stat === 'function') {
      try {
        const info = await fsApi.stat(target.path)
        if (info.type !== 'file') throw new Error('not a file')
      } catch {
        if (revision !== navigationRevision) return false
        cancelPendingAltiumLocateIntent({ filePath: target.path })
        invalidateAltiumIndexedFile(target.path)
        useToastStore
          .getState()
          .show(`图纸文件已移动或删除，无法定位（${target.fileName}）`, 'error')
        return false
      }
      // Guard against workspace switch during async stat.
      if (revision !== navigationRevision || currentWorkspaceKey() !== workspaceKey) return false
    }
  }

  // Stage intent BEFORE activating/opening the tab so synchronous mount from `altium-view-memory` sees it immediately.
  const intent = stagePendingAltiumLocateIntent({
    workspaceKey,
    filePath: target.path,
    designator: target.designator,
    partId: target.partId,
    candidates: allCandidates,
  })

  if (existingTab) {
    if (useTabStore.getState().activeTabId !== existingTab.id) {
      useTabStore.getState().activateTab(existingTab.id)
    }
  } else {
    useTabStore.getState().openTab({
      type: 'file-preview',
      icon: '▧',
      title: target.fileName,
      filePath: target.path,
    })
  }

  // Verify the newly active tab actually points to target.path; if rejected, clean up symmetrically.
  const afterActiveId = useTabStore.getState().activeTabId
  const afterTab = useTabStore.getState().tabs.find((tab) => tab.id === afterActiveId)
  if (!afterTab || afterTab.filePath !== target.path) {
    if (pendingIntent?.requestId === intent.requestId) {
      pendingIntent = null
      emit()
    }
    return false
  }

  return true
}

export function reportAltiumPartNotFoundOnDrawing(input: {
  workspaceKey: string | null
  filePath: string
  fileName: string
  designator: string
}): void {
  useToastStore
    .getState()
    .show(
      `在 ${input.fileName} 中未找到器件 ${input.designator}（可能位于其他页或图纸已更新）`,
      'error',
      {
        action: {
          label: '重新扫描图纸',
          run: () => {
            if (input.workspaceKey) {
              void requestAltiumRootsIndex(input.workspaceKey, [input.filePath], true)
            }
          },
        },
      },
    )
}

// Symmetric cancellation when the user switches workspace, switches away to another Tab, or closes the target Tab.
useWorkspaceStore.subscribe((next, prev) => {
  const nextKey = workspaceRefKey(next.activeWorkspaceRef)
  const prevKey = workspaceRefKey(prev.activeWorkspaceRef)
  if (nextKey !== prevKey) {
    navigationRevision++
    if (pendingIntent || activeLocated) {
      pendingIntent = null
      activeLocated = null
      emit()
    }
  }
})

useTabStore.subscribe((next, prev) => {
  if (next.activeTabId !== prev.activeTabId) navigationRevision++
  if (next.tabs === prev.tabs && next.activeTabId === prev.activeTabId) return

  if (pendingIntent) {
    const activeTab = next.tabs.find((tab) => tab.id === next.activeTabId)
    const stillHasTargetTab = next.tabs.some((tab) => tab.filePath === pendingIntent?.filePath)
    // If the target tab was closed, or the user actively switched to a different tab while cold-loading, drop the pending intent!
    if (!stillHasTargetTab || (activeTab && activeTab.filePath !== pendingIntent.filePath)) {
      pendingIntent = null
      emit()
    }
  }

  if (activeLocated) {
    const stillOpen = next.tabs.some((tab) => tab.filePath === activeLocated?.filePath)
    if (!stillOpen) {
      activeLocated = null
      emit()
    }
  }
})

export function resetAltiumPartNavigationForTests(): void {
  pendingIntent = null
  activeLocated = null
  emit()
}
