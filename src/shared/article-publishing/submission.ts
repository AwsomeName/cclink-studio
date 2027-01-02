import { canCarryUnusedBilibiliRetry } from './bilibili-retry'
import { hasCsdnRetryAuthorization } from './csdn-retry'
import type { ArticlePublishingState } from './article-publishing-types'
import type { WorkspaceRef } from '../workspace-ref'
import { isMarkdownDocumentPath } from '../markdown-document'
import { isLongtermPath } from '../history/longterm-task-file'
import { isProjectAffairPath } from '../project-affair/project-affair'
import { isHistoryPath } from '../history/history-file'

export const submissionPlatforms = [
  'csdn',
  'zhihu',
  'xiaohongshu',
  'juejin',
  'bilibili',
  'weibo',
  'toutiao',
  'jike',
] as const
export type SubmissionPlatform = (typeof submissionPlatforms)[number]

// A manual destination can own a local tab and conversation without becoming a web adapter.
export const manuscriptPlatforms = [...submissionPlatforms, 'wechat'] as const
export type ManuscriptPlatform = (typeof manuscriptPlatforms)[number]

export function isManuscript(path: string) {
  return (
    isMarkdownDocumentPath(path) &&
    !isHistoryPath(path) &&
    !isLongtermPath(path) &&
    !isProjectAffairPath(path)
  )
}

export interface InspectManuscriptInput {
  workspaceRef: WorkspaceRef
  path: string
  platform: ManuscriptPlatform
}

/** Only an identity. The file list is re-read, and all execution facts belong to WebAffair. */
export interface SubmissionRef {
  key: string
  platform: ManuscriptPlatform
  path: string
  markdownPath: string
}

export interface Manuscript {
  ref: SubmissionRef
  files: {
    name: string
    path: string
    size: number
    kind: 'markdown' | 'image' | 'gif' | 'video' | 'file'
  }[]
}

export function publishingConversationId(affair: { id: string; submission?: SubmissionRef }) {
  return 'article-publishing-' + (affair.submission?.key ?? affair.id)
}

export function hasUnknownSubmissionResult(publishing: ArticlePublishingState) {
  return (
    publishing.execution.status === 'result-unknown' ||
    publishing.publication.status === 'result-unknown' ||
    publishing.checkpoints.some((step) => step.status === 'result-unknown') ||
    publishing.sideEffects.some((effect) => effect.status === 'result-unknown') ||
    publishing.assets.some((asset) => asset.status === 'result-unknown')
  )
}

export function platformReviewReasonCode(status?: string) {
  if (status === '审核中' || status === '正在审核中') return 'PLATFORM_REVIEW_BLOCKED'
  if (status === '未通过' || status === '审核未通过' || status === '审核不通过')
    return 'PLATFORM_REVIEW_REJECTED'
}

export function platformReviewLabel(publishing?: ArticlePublishingState) {
  if (
    !publishing ||
    publishing.execution.status !== 'waiting-human' ||
    !['csdn', 'toutiao'].includes(publishing.adapterId) ||
    !publishing.publication?.reviewEffectKey ||
    publishing.publication.status !== 'dispatched' ||
    publishing.execution.currentStepId !== 'verify-publication' ||
    !publishing.sideEffects.some(
      (effect) =>
        effect.key === publishing.publication.reviewEffectKey &&
        effect.attemptId === publishing.execution.currentAttemptId &&
        effect.kind === 'publish' &&
        effect.dispatchedAt &&
        effect.status === 'verified',
    )
  )
    return
  const code = publishing.checkpoints.find(
    (step) => step.stepId === 'verify-publication' && step.status === 'waiting-human',
  )?.error?.code
  if (code === 'PLATFORM_REVIEW_BLOCKED') return '等待平台审核'
  if (code === 'PLATFORM_REVIEW_REJECTED') return '平台审核未通过'
}

// Only the original interrupted or host-confirmed review attempt can resume verification.
// A missing attempt must never fall through to the fresh-attempt branch.
export function canVerifySubmissionOnly(
  publishing: ArticlePublishingState,
  attempt?: { id: string; status: string },
) {
  return (
    ((attempt?.status === 'waiting-human' && !!platformReviewLabel(publishing)) ||
      (attempt?.status === 'interrupted' &&
        publishing.execution.status === 'result-unknown' &&
        publishing.publication.status === 'result-unknown')) &&
    attempt.id === publishing.execution.currentAttemptId &&
    !canCarryUnusedBilibiliRetry(publishing) &&
    !hasCsdnRetryAuthorization(publishing)
  )
}
