import { create } from 'zustand'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { persistWorkspaceSection } from '../../utils/workspace-state'
import {
  appendClosedBatch,
  normalizeRecentlyClosedSection,
  removeClosedEntries,
  serializeRecentlyClosed,
  RECENTLY_CLOSED_SECTION,
  type ClosedTabBatch,
} from './recently-closed-model'

interface RecentlyClosedState {
  /** 当前记录所属项目；只保存本地项目的记录。 */
  workspaceKey: string | null
  /** 最新的批次在前。 */
  batches: ClosedTabBatch[]
  /** 有用户还没在下拉里看过的新记录。 */
  unseen: boolean
  hydrate: (value: unknown, workspaceKey: string | null) => void
  record: (batch: ClosedTabBatch, workspaceKey: string) => void
  remove: (batchId: string, entryIds?: string[]) => void
  clear: () => void
  markSeen: () => void
}

function persist(workspaceKey: string | null, batches: ClosedTabBatch[]): void {
  if (!workspaceKey) return
  persistWorkspaceSection(RECENTLY_CLOSED_SECTION, serializeRecentlyClosed(batches), workspaceKey)
}

/** 最近关闭记录的唯一所有者；随项目切换整体替换，写入项目工作台状态。 */
export const useRecentlyClosedStore = create<RecentlyClosedState>((set, get) => ({
  workspaceKey: null,
  batches: [],
  unseen: false,

  hydrate: (value, workspaceKey) =>
    set({ workspaceKey, batches: normalizeRecentlyClosedSection(value), unseen: false }),

  record: (batch, workspaceKey) => {
    const state = get()
    if (state.workspaceKey !== workspaceKey) return
    const batches = appendClosedBatch(state.batches, batch)
    if (batches === state.batches) return
    set({ batches, unseen: true })
    persist(workspaceKey, batches)
  },

  remove: (batchId, entryIds) => {
    const state = get()
    const batches = removeClosedEntries(state.batches, batchId, entryIds)
    set({ batches, unseen: state.unseen && batches.length > 0 })
    persist(state.workspaceKey, batches)
  },

  clear: () => {
    const { workspaceKey } = get()
    set({ batches: [], unseen: false })
    persist(workspaceKey, [])
  },

  markSeen: () => {
    if (get().unseen) set({ unseen: false })
  },
}))

/** 项目恢复时调用：只有本地项目保留最近关闭记录。 */
export function hydrateRecentlyClosedTabs(value: unknown, workspaceRef: WorkspaceRef): void {
  const local = workspaceRef.kind === 'local'
  useRecentlyClosedStore
    .getState()
    .hydrate(local ? value : null, local ? workspaceRefKey(workspaceRef) : null)
}
