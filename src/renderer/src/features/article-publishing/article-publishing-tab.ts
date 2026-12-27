import {
  isManuscript,
  publishingConversationId,
  manuscriptPlatforms,
  type SubmissionRef,
} from '@shared/article-publishing/submission'
import { parsePlatformDraftAnchor } from '@shared/article-publishing/platform-draft-anchor'
import { articlePublishingDetailDefinitions } from '@shared/article-publishing/article-publishing-plan'
import type { WorkspaceRef } from '@shared/workspace-ref'
import type { OpenDialogOptions } from '@shared/ipc/dialog'
import type { WebAffair } from '@shared/web-affairs/web-affair-types'
import { isWorkspaceFile } from '@shared/tab-workspace'
import type { Tab } from '../../types'

export const CHECKPOINT_LABELS: Record<string, string> = {
  pending: '等待',
  running: '执行中',
  'waiting-platform': '等待平台',
  verifying: '核验中',
  completed: '已完成',
  'retryable-failed': '可重试失败',
  'result-unknown': '结果未知',
  'needs-reconcile': '待对账',
  'waiting-human': '待人工',
  failed: '失败',
}

export function createArticleMarkdownOpenDialogOptions(
  workspaceRef: Extract<WorkspaceRef, { kind: 'local' }>,
): OpenDialogOptions {
  return {
    title: '选择要发布的 Markdown',
    defaultPath: workspaceRef.path,
    filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
  }
}

export function formatArticlePublishingAccountOption(
  accountLabel: string,
  platformLabel = 'CSDN',
): string {
  return `${platformLabel} · ${accountLabel.trim()}`
}

export function getArticlePublishingRuntimeBinding(affair: WebAffair | null): {
  attemptId: string
  conversationId: string
} | null {
  const attemptId = affair?.articlePublishing?.execution.currentAttemptId
  const attempt = affair?.attempts.find((candidate) => candidate.id === attemptId)
  return attempt && affair
    ? {
        attemptId: attempt.id,
        conversationId: attempt.conversationId ?? publishingConversationId(affair),
      }
    : null
}

export interface ArticlePublishingFileDetails {
  fileName: string
  workspaceRelativePath: string | null
  absolutePath: string
}

type ArticlePublishingAgentStartResult =
  | { status: 'accepted' }
  | { status: 'ignored'; reason: string }
  | { status: 'failed'; error: string }

export function getArticlePublishingAgentStartError(
  result: ArticlePublishingAgentStartResult,
): string | null {
  if (result.status === 'accepted') return null
  if (result.status === 'failed') return result.error
  return `Agent 未接收发布任务（${result.reason}）`
}

export function getArticlePublishingFileDetails(
  filePath: string,
  workspacePath: string,
): ArticlePublishingFileDetails {
  const normalizedFilePath = filePath.replaceAll('\\', '/')
  const normalizedWorkspacePath = workspacePath.replaceAll('\\', '/').replace(/\/+$/u, '')
  const fileName = normalizedFilePath.split('/').filter(Boolean).at(-1) ?? filePath
  const comparisonFilePath = /^[A-Za-z]:\//u.test(normalizedFilePath)
    ? normalizedFilePath.toLowerCase()
    : normalizedFilePath
  const comparisonWorkspacePath = /^[A-Za-z]:\//u.test(normalizedWorkspacePath)
    ? normalizedWorkspacePath.toLowerCase()
    : normalizedWorkspacePath
  const workspacePrefix = `${comparisonWorkspacePath}/`
  const workspaceRelativePath = comparisonFilePath.startsWith(workspacePrefix)
    ? normalizedFilePath.slice(normalizedWorkspacePath.length + 1)
    : comparisonFilePath === comparisonWorkspacePath
      ? fileName
      : null

  return { fileName, workspaceRelativePath, absolutePath: filePath }
}

export function createArticlePublishingDraftTab(workspaceRef: WorkspaceRef): {
  type: 'article-publishing'
  title: string
  icon: string
  workspaceRef: WorkspaceRef
  articlePublishing: NonNullable<Tab['articlePublishing']>
} {
  return {
    type: 'article-publishing',
    title: '新建文章发布',
    icon: '📰',
    workspaceRef,
    articlePublishing: { affairId: null, draftKey: crypto.randomUUID() },
  }
}

/** New publishing page with Company 宣发 choices pre-filled; confirmation stays on that page. */
export function createArticlePublishingPrefillTab(
  workspaceRef: WorkspaceRef,
  prefill: NonNullable<NonNullable<Tab['articlePublishing']>['prefill']>,
): ReturnType<typeof createArticlePublishingDraftTab> {
  const tab = createArticlePublishingDraftTab(workspaceRef)
  const name = prefill.markdownPath.replaceAll('\\', '/').split('/').at(-1) ?? ''
  return {
    ...tab,
    title: '发布 · ' + name,
    articlePublishing: { ...tab.articlePublishing, prefill },
  }
}

/** Preview definitions only; an entered anchor does not assert that recovery has succeeded. */
export function articlePublishingPreviewDefinitions(
  input: Parameters<typeof articlePublishingDetailDefinitions>[0] & {
    existingDraftUrl: string
    localDraftId?: string
  },
) {
  const anchor = parsePlatformDraftAnchor(input.existingDraftUrl, input.localDraftId)
  return articlePublishingDetailDefinitions({
    ...input,
    draft:
      input.draft ??
      (anchor && anchor.adapterId === input.adapterId
        ? { platformDraftId: anchor.draftId, url: anchor.url }
        : undefined),
  })
}

type PublishingTab = NonNullable<Tab['articlePublishing']>

export function restorablePublishingTab(tab: Tab) {
  if (tab.type !== 'article-publishing') return true
  const binding = tab.articlePublishing
  if (!binding) return false
  const ref = binding.submission
  if (!ref) return typeof binding.affairId === 'string' && Boolean(binding.affairId)
  return (
    tab.workspaceRef?.kind === 'local' &&
    manuscriptPlatforms.includes(ref.platform) &&
    /^submission-[0-9a-f]{64}$/u.test(ref.key) &&
    typeof ref.path === 'string' &&
    typeof ref.markdownPath === 'string' &&
    isManuscript(ref.markdownPath) &&
    isWorkspaceFile(ref.path, tab.workspaceRef.path) &&
    (ref.path === ref.markdownPath || isWorkspaceFile(ref.markdownPath, ref.path))
  )
}

export function sameSubmission(ref: SubmissionRef, other: SubmissionRef) {
  return (
    ref.platform === other.platform &&
    (ref.key === other.key || ref.markdownPath === other.markdownPath)
  )
}

export function matchesPublishingTab(current: PublishingTab, target: PublishingTab) {
  if (target.affairId && current.affairId === target.affairId) return true
  if (target.submission && current.submission)
    return sameSubmission(target.submission, current.submission)
  return (
    !target.submission &&
    !current.submission &&
    !target.affairId &&
    !current.affairId &&
    target.fromPromotion === current.fromPromotion
  )
}

export function publishingTabConversation(binding: PublishingTab) {
  return binding.affairId || binding.submission
    ? publishingConversationId({ id: binding.affairId ?? '', submission: binding.submission })
    : null
}
