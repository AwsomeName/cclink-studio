import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { WorkspaceRef } from '@shared/workspace-ref'
import type { WebAffairProjectSnapshot } from '@shared/web-affairs/web-affair-types'

// Keep only the fields displayed in the sidebar, not the article, attempts or evidence.
function publishingHistory(snapshot: WebAffairProjectSnapshot) {
  const tasks = snapshot.affairs
    .flatMap(({ kind, articlePublishing, id, title, updatedAt }) => {
      if (kind !== 'article-publishing' || !articlePublishing) return []
      const { accountId, adapterId, execution } = articlePublishing
      return [{ kind, id, title, updatedAt, accountId, adapterId, status: execution.status }]
    })
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  const pending = tasks.filter(({ status }) =>
    ['waiting-human', 'result-unknown', 'failed', 'interrupted'].includes(status),
  ).length
  return { tasks, pending }
}

type History = Partial<ReturnType<typeof publishingHistory>> & {
  error?: string
  retry?: () => void
}
const HistoryContext = createContext<History>({})

export function usePublishingHistory() {
  return useContext(HistoryContext)
}

/** Both sidebar entries and the badge observe the same WebAffair snapshot. */
export function PublishingHistoryProvider({
  workspaceRef,
  children,
}: {
  workspaceRef: WorkspaceRef | null
  children: ReactNode
}) {
  const [history, setHistory] = useState<History & { workspaceRef: WorkspaceRef }>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    setHistory(undefined)
    if (workspaceRef?.kind !== 'local') return
    let request = 0
    const failed = (error: unknown) =>
      setHistory({
        workspaceRef,
        error: error instanceof Error ? error.message : String(error),
        retry: () => retry((n) => n + 1),
      })
    const refresh = async () => {
      const current = ++request
      try {
        const result = await window.cclinkStudio.webAffairs.getSnapshot({ workspaceRef })
        if (current !== request) return
        if (!result.success) throw new Error(result.error.message)
        setHistory({ workspaceRef, ...publishingHistory(result.data) })
      } catch (error) {
        if (current === request) failed(error)
      }
    }
    try {
      const unsubscribe = window.cclinkStudio.webAffairs.onChanged(refresh)
      void refresh()
      return () => {
        request++
        unsubscribe()
      }
    } catch (error) {
      failed(error)
    }
  }, [workspaceRef, attempt])

  return (
    <HistoryContext.Provider value={history?.workspaceRef === workspaceRef ? history : {}}>
      {children}
    </HistoryContext.Provider>
  )
}
