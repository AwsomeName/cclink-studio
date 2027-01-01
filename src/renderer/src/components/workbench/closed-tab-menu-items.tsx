import { useEffect, useMemo, useState } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useRecentlyClosedStore } from '../../features/tab-recovery/recently-closed-store'
import type {
  ClosedTabBatch,
  ClosedTabEntry,
} from '../../features/tab-recovery/recently-closed-model'
import { TabTypeIcon } from '../../features/tab-identity/TabIdentityIcon'
import { IconFile, IconGlobe } from '../common/Icons'
import { restoreClosedBatch } from '../../features/tab-recovery/tab-recovery'
import { useToastStore } from '../common/Toast'

export function formatClosedTime(timestamp: number, now = Date.now(), compact = false): string {
  const date = new Date(timestamp)
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const dayStart = new Date(timestamp)
  dayStart.setHours(0, 0, 0, 0)
  const days = Math.round((today.getTime() - dayStart.getTime()) / 86_400_000)
  if (days <= 0) return time
  if (days === 1) return compact ? '昨天' : `昨天 ${time}`
  if (compact) return `${date.getMonth() + 1}/${date.getDate()}`
  return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`
}

export function EntryIcon({ entry }: { entry: ClosedTabEntry }): React.ReactElement {
  if (entry.snapshot) {
    return (
      <span className="recently-closed-entry-icon">
        <TabTypeIcon
          tab={{ id: entry.id, type: entry.tabType, title: entry.title, icon: entry.icon }}
        />
      </span>
    )
  }
  return entry.tabType === 'browser' && !entry.filePath ? (
    <IconGlobe size={13} />
  ) : (
    <IconFile size={12} />
  )
}

/** 引用文件的 Tab：网页之外按 filePath 打开的，恢复前检查文件是否还在。 */
export function entryFilePath(entry: ClosedTabEntry): string | undefined {
  if (entry.tabType === 'browser') return undefined
  return entry.filePath ?? entry.snapshot?.filePath
}

const empty: ClosedTabBatch[] = []
export function useClosedBatches(open: boolean, limit?: number) {
  const activeKey = useWorkspaceStore((s) => workspaceRefKey(s.activeWorkspaceRef))
  const matches = useRecentlyClosedStore((s) => s.workspaceKey === activeKey)
  const batches = useRecentlyClosedStore((s) => (matches ? s.batches : empty))
  const visibleBatches = useMemo(
    () => (limit ? batches.slice(0, limit) : batches),
    [batches, limit],
  )
  const [missingFiles, setMissingFiles] = useState<Set<string>>(new Set())
  const restoring = useRecentlyClosedStore((s) => s.restoring)
  useEffect(() => {
    if (!open) return
    let cancelled = false
    const files = visibleBatches.flatMap((batch) =>
      batch.entries.flatMap((entry) => {
        const filePath = entryFilePath(entry)
        return filePath ? [filePath] : []
      }),
    )
    void Promise.all(
      [...new Set(files)].map(async (filePath) => {
        try {
          await window.cclinkStudio.fs.stat(filePath)
          return null
        } catch {
          return filePath
        }
      }),
    ).then((results) => {
      if (!cancelled) setMissingFiles(new Set(results.filter((item): item is string => !!item)))
    })
    return () => {
      cancelled = true
    }
  }, [open, visibleBatches])

  return { visibleBatches, missingFiles, restoring, matches, total: batches.length }
}

export function restoreBatch(batch: ClosedTabBatch, entryIds?: string[]) {
  void (entryIds ? restoreClosedBatch(batch.id, entryIds) : restoreClosedBatch(batch.id)).catch(
    (error: unknown) =>
      useToastStore
        .getState()
        .show(error instanceof Error ? error.message : String(error), 'error'),
  )
}
