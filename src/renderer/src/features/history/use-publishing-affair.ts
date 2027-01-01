import { useEffect, useState } from 'react'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { usePublishingSnapshot, type PublishingRow } from '../article-publishing/publishing-history'

type Link = {
  path: string
  tasks: PublishingRow[]
  id?: string
  error?: string
}

/** Use the same WebAffair snapshot as the publishing history. A legacy link
 * is valid only for the file and snapshot against which it was checked. */
export function usePublishingAffair(path: string, workspaceRef: WorkspaceRef, enabled: boolean) {
  const [link, setLink] = useState<Link>()
  const { tasks, selected, error } = usePublishingSnapshot(
    enabled && workspaceRef.kind === 'local' ? workspaceRef : null,
    link?.id,
  )
  useEffect(() => {
    if (!tasks) return
    let live = true
    async function resolve(rows: PublishingRow[]) {
      try {
        const result = await window.cclinkStudio.historyFiles.getAffair({ path })
        if (!result.success) throw Error(result.error)
        if (!result.data) throw Error('本机未找到关联的发布任务，发布状态待核对')
        if (live) setLink({ path, tasks: rows, id: result.data })
      } catch (e) {
        if (live) setLink({ path, tasks: rows, error: e instanceof Error ? e.message : String(e) })
      }
    }
    void resolve(tasks)
    return () => {
      live = false
    }
  }, [path, tasks])

  if (!link || link.path !== path || link.tasks !== tasks) return { affair: null, error }
  if (!selected?.articlePublishing || selected.kind !== 'article-publishing')
    return {
      affair: null,
      error: link.error ?? '发布进度在另一台电脑上，或发布任务已被删除，这台电脑不能继续',
    }
  return { affair: selected, error: null }
}
