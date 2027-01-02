import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react'
import type { WorkspaceRef } from '@shared/workspace-ref'
import type { WebAffairProjectSnapshot } from '@shared/web-affairs/web-affair-types'

import type { ArticlePublishingState } from '@shared/article-publishing/article-publishing-types'
import {
  platformReviewLabel,
  type SubmissionRef,
  type SubmissionPlatform,
} from '@shared/article-publishing/submission'
import { articlePublishingPlatformLabel } from './launch-article-publishing'
import { runningAffairTab } from '../running-work/workspace-work'
import { phoneDeliveryStage, PHONE_STAGE_LABEL } from '../company-workspace/company-phone-model'

export const STATUS_LABELS = {
  unverified: '凭据未核验',
  draft: '草稿',
  preparing: '正在启动',
  running: '执行中',
  'checking-runtime': '待核验',
  'waiting-human': '待处理',
  interrupted: '已中断',
  cancelled: '已终止',
  failed: '失败',
  published: '已发布',
  'result-unknown': '结果未知',
} as const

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
  reviewLabel?: string
  phone?: string
}

export const recordStatuses = ['published', 'failed', 'cancelled', 'unverified'] as const
export function isTerminal(row: PublishingRow) {
  return recordStatuses.some((status) => status === row.status)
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
            reviewLabel: platformReviewLabel(p),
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
  return articlePublishingPlatformLabel(ref.platform) + '投稿 · ' + ref.path.split(/[\\/]/u).at(-1)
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

/** The submission list and the badge observe the same WebAffair snapshot. */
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

// The workbench and sidebar are separate React subtrees. Share one immutable
// projection per activation, and discard it when the last reader leaves.
type Projection = History & { snapshot?: WebAffairProjectSnapshot }
function historySource(workspaceRef: WorkspaceRef | null) {
  const listeners = new Set<() => void>()
  let state: Projection = {}
  let unsubscribe: (() => void) | undefined
  let request = 0
  const publish = (next: Projection) => {
    state = next
    for (const notify of listeners) notify()
  }
  const refresh = async () => {
    if (!listeners.size || !workspaceRef || workspaceRef.kind === 'global') return
    const ticket = ++request
    try {
      unsubscribe ??= window.cclinkStudio.webAffairs.onChanged(refresh)
      if (workspaceRef.kind === 'remote') {
        const { snapshot } = await window.cclinkStudio.promotionTopics.history(workspaceRef)
        if (ticket === request) publish({ ...publishingHistory(snapshot), snapshot })
        return
      }
      const result = await window.cclinkStudio.webAffairs.getSnapshot({ workspaceRef })
      if (ticket !== request) return
      if (!result.success) throw Error(result.error.message)
      publish({ ...publishingHistory(result.data), snapshot: result.data })
    } catch (error) {
      if (ticket === request)
        publish({ error: error instanceof Error ? error.message : String(error), retry: refresh })
    }
  }
  return {
    get: () => state,
    subscribe(notify: () => void) {
      listeners.add(notify)
      if (listeners.size === 1) void refresh()
      return () => {
        listeners.delete(notify)
        if (!listeners.size) {
          request++
          unsubscribe?.()
          unsubscribe = undefined
          state = {}
        }
      }
    },
  }
}
const sources = new WeakMap<WorkspaceRef, ReturnType<typeof historySource>>()
const empty = historySource(null)
export function usePublishingSnapshot(
  workspaceRef: WorkspaceRef | null,
  selectedId?: string,
): History & { selected?: WebAffairProjectSnapshot['affairs'][number] } {
  let source = workspaceRef ? sources.get(workspaceRef) : empty
  if (!source && workspaceRef) {
    source = historySource(workspaceRef)
    sources.set(workspaceRef, source)
  }
  const { subscribe, get } = source ?? empty
  const { snapshot, ...history } = useSyncExternalStore(subscribe, get)
  return {
    ...history,
    selected: selectedId ? snapshot?.affairs.find((a) => a.id === selectedId) : undefined,
  }
}
