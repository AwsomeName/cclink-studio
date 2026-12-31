import { canCarryUnusedBilibiliRetry } from './bilibili-retry'
import { hasCsdnRetryAuthorization } from './csdn-retry'
import type { ArticlePublishingState } from './article-publishing-types'
import type { WorkspaceRef } from '../workspace-ref'
import { isMarkdownDocumentPath } from '../markdown-document'
import { isLongtermPath } from '../work-task/longterm-task-file'
import { isProjectAffairPath } from '../project-affair/project-affair'
import { isWorkTaskPath } from '../work-task/work-task-file'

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
    !isWorkTaskPath(path) &&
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

// Only this interrupted attempt can resume at the existing result-verification checkpoint.
// A missing attempt must never fall through to the fresh-attempt branch.
export function canVerifySubmissionOnly(
  publishing: ArticlePublishingState,
  attempt?: { id: string; status: string },
) {
  return (
    attempt?.status === 'interrupted' &&
    attempt.id === publishing.execution.currentAttemptId &&
    publishing.execution.status === 'result-unknown' &&
    publishing.publication.status === 'result-unknown' &&
    !canCarryUnusedBilibiliRetry(publishing) &&
    !hasCsdnRetryAuthorization(publishing)
  )
}
