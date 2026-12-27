import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { WorkspaceRef } from '@shared/workspace-ref'
import type { WebAffairProjectSnapshot } from '@shared/web-affairs/web-affair-types'

import type { ArticlePublishingState } from '@shared/article-publishing/article-publishing-types'
import type { SubmissionRef, SubmissionPlatform } from '@shared/article-publishing/submission'
import { articlePublishingPlatformLabel } from './launch-article-publishing'
import { runningAffairTab } from '../running-work/workspace-work'
import { phoneDeliveryStage, PHONE_STAGE_LABEL } from '../company-workspace/company-phone-model'

export interface PublishingRow {
  id: string
  title: string
  updatedAt: string
  accountId: string
  adapterId: SubmissionPlatform
  status: ArticlePublishingState['execution']['status'] | 'unverified'
  markdownPath?: string
  submission?: SubmissionRef
  url?: string
  phone?: string
}

export function isTerminal(row: PublishingRow) {
  return ['cancelled', 'published', 'failed', 'unverified'].includes(row.status)
}
export function needsAttention({ status }: PublishingRow) {
  return ['waiting-human', 'result-unknown', 'failed', 'interrupted'].includes(status)
}
export function publishingHistory(snapshot: WebAffairProjectSnapshot) {
  const tasks = snapshot.affairs
    .flatMap<PublishingRow>((affair) => {
      const { kind, articlePublishing: p, id, title, updatedAt, submission } = affair
      if (kind === 'article-publishing' && p) {
        const url =
          p.execution.status === 'published' && p.publication?.status === 'published'
            ? p.publication.url
            : undefined
        return [
          {
            id,
            title,
            updatedAt,
            submission,
            accountId: p.accountId,
            adapterId: p.adapterId ?? 'csdn',
            markdownPath: p.source?.markdownPath,
            status: p.execution.status,
            url,
          },
        ]
      }
      if (affair.phoneDelivery?.platform !== 'xiaohongshu') return []
      const stage = phoneDeliveryStage(affair)
      return [
        {
          id,
          title,
          updatedAt,
          submission,
          accountId: affair.accountIds[0],
          adapterId: 'xiaohongshu',
          markdownPath: affair.materials[0]?.path,
          phone: PHONE_STAGE_LABEL[stage],
          status:
            affair.status === 'failed' || affair.status === 'cancelled'
              ? affair.status
              : stage === 'awaiting-verification'
                ? 'unverified'
                : 'waiting-human',
        },
      ]
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return { tasks, pending: tasks.filter(needsAttention).length }
}

export function submissionTitle(ref: SubmissionRef) {
  return articlePublishingPlatformLabel(ref.platform) + ' · ' + ref.path.split(/[\\/]/u).at(-1)
}
export function publishingHistoryTab(workspaceRef: WorkspaceRef, row: PublishingRow) {
  const base = runningAffairTab(workspaceRef, {
    kind: 'article-publishing',
    id: row.id,
    title: row.title,
  })
  return {
    ...base,
    type: 'article-publishing' as const,
    title: row.submission
      ? submissionTitle(row.submission)
      : articlePublishingPlatformLabel(row.adapterId) + ' · ' + row.title,
    articlePublishing: {
      affairId: row.id,
      ...(row.submission && { submission: row.submission }),
      ...(row.phone && { phone: true }),
    },
  }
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
  const history = usePublishingSnapshot(workspaceRef)
  return <HistoryContext.Provider value={history}>{children}</HistoryContext.Provider>
}

// The workbench can stay mounted after the sidebar goes away. Only the records page
// retains the selected affair's evidence, the sidebar keeps lightweight projections.
export function usePublishingSnapshot(
  workspaceRef: WorkspaceRef | null,
  selectedId?: string,
): History & { selected?: WebAffairProjectSnapshot['affairs'][number] } {
  const [history, setHistory] = useState<
    History & { workspaceRef: WorkspaceRef; selected?: WebAffairProjectSnapshot['affairs'][number] }
  >()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    setHistory((old) =>
      old && old.workspaceRef === workspaceRef ? { ...old, selected: undefined } : undefined,
    )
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
        setHistory({
          workspaceRef,
          ...publishingHistory(result.data),
          selected: selectedId ? result.data.affairs.find((a) => a.id === selectedId) : undefined,
        })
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
  }, [workspaceRef, attempt, selectedId])
  return history && history.workspaceRef === workspaceRef ? history : {}
}
