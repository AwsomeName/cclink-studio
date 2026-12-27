import { createStore, useStore } from 'zustand'
import { createPromotionProjection } from './promotion-store'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import type {
  Manuscript,
  SubmissionRef,
  ManuscriptPlatform,
} from '@shared/article-publishing/submission'
import { useUIStore } from '../../stores/ui-store'
import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../../components/common/Toast'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { openLocalFile } from '../local-browse/open-local-path'
import { manuscriptPath, manuscriptRoot, writingFiles } from '@shared/promotion-writing'
import { openManuscript } from './writing-store'
import {
  getArticlePublishingFileDetails,
  sameSubmission,
} from '../article-publishing/article-publishing-tab'
import {
  publishingHistoryTab,
  submissionTitle,
  type PublishingRow,
} from '../article-publishing/publishing-history'

// The summary and the records table share filters only. WebAffair owns all execution facts.
const useFilters = createPromotionProjection(() =>
  createStore<{
    platform: string
    status: string
    keyword: string
  }>(() => ({ platform: '', status: '', keyword: '' })),
)
export function useRecordFilters(workspaceRef: LocalWorkspaceRef) {
  const { store } = useFilters(workspaceRef)
  return { ...useStore(store), change: store.setState }
}

export function openRecords(workspaceRef: LocalWorkspaceRef) {
  useTabStore.getState().openTab({
    type: 'promotion',
    promotionStage: 'publish',
    workspaceRef,
    title: '全部投稿记录',
    icon: '◷',
  })
}

export function matchingRow(rows: PublishingRow[], ref: SubmissionRef) {
  return rows.find((row) =>
    row.submission
      ? sameSubmission(ref, row.submission)
      : row.adapterId === ref.platform && row.markdownPath === ref.markdownPath,
  )
}

export function openSubmission(
  workspaceRef: LocalWorkspaceRef,
  target: PublishingRow | SubmissionRef,
) {
  const tab =
    'id' in target
      ? publishingHistoryTab(workspaceRef, target)
      : {
          type: 'article-publishing' as const,
          workspaceRef,
          icon: '📰',
          title: submissionTitle(target),
          articlePublishing: { affairId: null, submission: target },
        }
  useTabStore.getState().openTab({
    ...tab,
    articlePublishing: {
      ...tab.articlePublishing,
      ...(!tab.articlePublishing.submission && { fromPromotion: true as const }),
    },
  })
  useUIStore.getState().setAgentPanelMode('right')
  useUIStore.getState().showAgentChat()
}

export async function readManuscript(
  workspaceRef: LocalWorkspaceRef,
  path: string,
  platform: ManuscriptPlatform,
): Promise<Manuscript> {
  const result = await window.cclinkStudio.articlePublishing.inspectManuscript({
    workspaceRef,
    path,
    platform,
  })
  if (!result.success) throw Error(result.error.message)
  return result.data
}

export async function openOriginal(
  workspaceRef: LocalWorkspaceRef,
  markdownPath: string,
  platform: ManuscriptPlatform,
) {
  const intent = captureWorkbenchIntent(workspaceRef)
  try {
    const { ref } = await readManuscript(workspaceRef, markdownPath, platform)
    if (!intent.current()) return
    const { workspaceRelativePath } = getArticlePublishingFileDetails(
      ref.markdownPath,
      workspaceRef.path,
    )
    if (
      workspaceRelativePath?.startsWith(manuscriptRoot + '/') &&
      workspaceRelativePath.endsWith('/' + writingFiles.body)
    ) {
      // Only a folder registered by S03 owns a writing tab. Arbitrary Markdown still opens normally.
      const result = await window.cclinkStudio.fs.promotionWriting({
        workspacePath: workspaceRef.path,
        command: { action: 'scan' },
      })
      if (!intent.current()) return
      if (result.success) {
        const draft = result.index.drafts.find(
          (d) => manuscriptPath(d) + '/' + writingFiles.body === workspaceRelativePath,
        )
        const topic = draft && result.index.topics.find((t) => t.id === draft.topicId)
        if (draft && topic) return openManuscript(workspaceRef, draft, topic.title)
      }
    }
    await openLocalFile(ref.markdownPath, { workspaceOnly: true })
  } catch (error) {
    if (intent.current()) useToastStore.getState().show(String(error), 'error')
  }
}
