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
import { sameSubmission } from '../article-publishing/article-publishing-tab'
import {
  publishingHistoryTab,
  submissionTitle,
  type PublishingRow,
} from '../article-publishing/publishing-history'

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
    if (intent.current()) await openLocalFile(ref.markdownPath, { workspaceOnly: true })
  } catch (error) {
    if (intent.current()) useToastStore.getState().show(String(error), 'error')
  }
}
