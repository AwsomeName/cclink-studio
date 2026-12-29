import { create } from 'zustand'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { persistWorkspaceSection } from '../../utils/workspace-state'
import { droppedDrafts, releaseUnusedDrafts } from './deferred-draft-cleanup'
import {
  appendClosedBatch,
  isNonLocalBatchAllowed,
  normalizeRecentlyClosedSection,
  removeClosedEntries,
  serializeRecentlyClosed,
  RECENTLY_CLOSED_SECTION,
  type ClosedTabBatch,
} from './recently-closed-model'

interface RecentlyClosedState {
  /** 恢复过程仅在本窗口有效，不写入历史。 */
  restoring: ReadonlySet<string>
  /** 当前记录所属项目；远程和未归档仅保存本机外部标签。 */
  workspaceKey: string | null
  /** 最新的批次在前。 */
  batches: ClosedTabBatch[]
  /** 有用户还没在下拉里看过的新记录。 */
  unseen: boolean
  hydrate: (value: unknown, workspaceKey: string | null) => void
  /** 返回是否已记录；未记录时调用方负责释放这些 Tab 的登录环境。 */
  record: (batch: ClosedTabBatch, workspaceKey: string | null) => boolean
  remove: (batchId: string, entryIds?: string[]) => void
  clear: () => void
  markSeen: () => void
}

function persist(workspaceKey: string | null, batches: ClosedTabBatch[]): void {
  persistWorkspaceSection(RECENTLY_CLOSED_SECTION, serializeRecentlyClosed(batches), workspaceKey)
}

/** 记录移出（恢复、清空、超出上限）后，清理已无人使用的未保存登录环境。 */
function release(
  before: ClosedTabBatch[],
  after: ClosedTabBatch[],
  workspaceKey: string | null,
): void {
  const { dropped, remaining } = droppedDrafts(before, after)
  if (dropped.size > 0) releaseUnusedDrafts(dropped, remaining, workspaceKey)
}

/** 最近关闭记录的唯一所有者；随项目切换整体替换，写入项目工作台状态。 */
export const useRecentlyClosedStore = create<RecentlyClosedState>((set, get) => ({
  restoring: new Set(),
  workspaceKey: null,
  batches: [],
  unseen: false,

  hydrate: (value, workspaceKey) =>
    set({ workspaceKey, batches: normalizeRecentlyClosedSection(value), unseen: false }),

  record: (batch, workspaceKey) => {
    const state = get()
    if (state.workspaceKey !== workspaceKey) return false
    const batches = appendClosedBatch(state.batches, batch)
    if (batches === state.batches) return false
    set({ batches, unseen: true })
    persist(workspaceKey, batches)
    release(state.batches, batches, workspaceKey)
    return true
  },

  remove: (batchId, entryIds) => {
    const state = get()
    const batches = removeClosedEntries(state.batches, batchId, entryIds)
    set({ batches, unseen: state.unseen && batches.length > 0 })
    persist(state.workspaceKey, batches)
    release(state.batches, batches, state.workspaceKey)
  },

  clear: () => {
    const { workspaceKey, batches: previous } = get()
    set({ batches: [], unseen: false })
    persist(workspaceKey, [])
    release(previous, [], workspaceKey)
  },

  markSeen: () => {
    if (get().unseen) set({ unseen: false })
  },
}))

/** Non-project surfaces must never import ordinary local project descriptors. */
export function hydrateRecentlyClosedTabs(value: unknown, workspaceRef: WorkspaceRef): void {
  const filtered =
    workspaceRef.kind === 'local'
      ? value
      : serializeRecentlyClosed(
          normalizeRecentlyClosedSection(value).filter((batch) =>
            isNonLocalBatchAllowed(batch, workspaceRef.kind === 'remote'),
          ),
        )
  useRecentlyClosedStore.getState().hydrate(filtered, workspaceRefKey(workspaceRef))
}
