import type {
  InspectManuscriptInput,
  Manuscript,
  SubmissionPlatform,
  SubmissionRef,
} from './submission'
import type { WorkspaceRef } from '../workspace-ref'
import type { WebAffair, WebAffairOperationResult } from '../web-affairs/web-affair-types'

export type ArticlePublishingResumePolicy =
  | 'skip-if-verified'
  | 'reconcile-then-run'
  | 'manual-only'

export type ArticlePublishingCheckpointStatus =
  | 'pending'
  | 'running'
  | 'waiting-platform'
  | 'verifying'
  | 'completed'
  | 'retryable-failed'
  | 'result-unknown'
  | 'needs-reconcile'
  | 'waiting-human'
  | 'failed'

/** Latest verified result per bounded plan item, folded into its existing checkpoint.
 * No operation runs/history and no permission authority. */
export interface ArticlePublishingDetailResult {
  nextAction?: string
  recheck?: {
    status: string
    evidence: string
    reason?: string
    observedAt: string
    generation: number
  }
  id: string
  status: 'running' | 'verifying' | 'completed' | 'waiting' | 'failed' | 'unknown' | 'skipped'
  evidence: string
  reason?: string
  observedAt: string
  generation: number
}

export interface ArticlePublishingCheckpoint {
  stepId: string
  label: string
  adapterVersion: number
  status: ArticlePublishingCheckpointStatus
  resumePolicy: ArticlePublishingResumePolicy
  attemptCount: number
  startedAt?: string
  finishedAt?: string
  outputRefs?: Record<string, string>
  evidence: string[]
  details?: ArticlePublishingDetailResult[]
  error?: { code: string; message: string }
}

export type ArticleAssetUploadStatus =
  | 'pending'
  | 'uploading'
  | 'waiting-platform'
  | 'verifying'
  | 'uploaded'
  | 'retryable-failed'
  | 'result-unknown'
  | 'reconciling'
  | 'failed'

export interface ArticleAssetUploadAttempt {
  number: number
  status: Exclude<ArticleAssetUploadStatus, 'pending' | 'uploaded' | 'reconciling'> | 'succeeded'
  startedAt: string
  finishedAt?: string
  evidence: string[]
  error?: { code: string; message: string }
}

export interface ArticlePublishingAssetOccurrence {
  start: number
  end: number
  alt: string
}

export interface ArticlePublishingAsset {
  id: string
  kind: 'local' | 'remote'
  sourcePath: string
  displayPath: string
  mediaType?: string
  size?: number
  modifiedAt?: number
  occurrences: ArticlePublishingAssetOccurrence[]
  status: ArticleAssetUploadStatus
  platformUrl?: string
  verifiedAt?: string
  manualResolution?: {
    status: 'present' | 'missing'
    resolvedAt: string
  }
  uploadAttempts: ArticleAssetUploadAttempt[]
}

export interface ArticlePublishingRecoveryWritePermit {
  id: string
  recoveryOperationId: string
  executionGeneration: number
  draftId: string
  tabId: string
  browserViewRuntimeGeneration: number
  webContentsId: number
  playwrightConnectionGeneration: number
  playwrightPageBindingGeneration: number
  issuedAt: string
}

export interface ArticlePublishingDraftRecovery {
  operationId: string
  executionGeneration: number
  status: 'locating' | 'verified' | 'failed'
  expectedDraftId: string
  expectedTitle: string
  startedAt: string
  verifiedAt?: string
  platformAccountId?: string
  failureReason?: string
  writePermit?: ArticlePublishingRecoveryWritePermit
}

export interface ArticlePublishingFields {
  title: string
  summary: string
  tags: string[]
  category: string
  coverAssetId?: string
}

/** Observed facts only. None of these fields grants a retry after owner/runtime loss. */
export interface BilibiliSubmissionObservation {
  confirmationAttempted: boolean
  requestObserved: boolean
  observationEnded: boolean
  requestMatch?:
    | 'matched'
    | 'invalid-body'
    | 'text-mismatch'
    | 'image-mismatch'
    | 'multiple-requests'
  responseStatus?: number
  platformCode?: number
  /** Safe public identifier returned by B站 even when payload reconciliation fails. */
  postId?: string
  transportFailed?: boolean
  observedAt: string
}

/** Read-only reconciliation of a legacy unknown send against the complete public feed. */
export interface BilibiliPublicFeedAbsence {
  uid: string
  profileUrl: string
  observedItemCount: number
  reachedEnd: true
  titleAbsent: true
  observedAt: string
}

export interface ArticlePublishingSideEffect {
  key: string
  affairId: string
  attemptId: string
  executionGeneration: number
  kind: 'upload-asset' | 'save-draft' | 'publish'
  targetId: string
  status: 'reserved' | 'dispatched' | 'result-unknown' | 'verified' | 'rejected' | 'reconciled'
  reservedAt: string
  consumedAt?: string
  dispatchedAt?: string
  observedAt?: string
  browserTaskRunId?: string
  weiboRequestShape?: string
  bilibiliSubmission?: BilibiliSubmissionObservation
  bilibiliPublicFeedAbsence?: BilibiliPublicFeedAbsence
}

export type ArticlePublishingOperationDefinitionId =
  | 'recovery.restore-exact-draft'
  | 'runtime.prepare-first-inspect'
  | 'page.first-inspect'

export type ArticlePublishingOperationStatus =
  | 'ready'
  | 'running'
  | 'verifying'
  | 'waiting-human'
  | 'interrupted'
  | 'result-unknown'
  | 'failed'

export interface ArticlePublishingRuntimeSnapshot {
  tabId: string
  browserViewRuntimeGeneration: number
  webContentsId: number
  playwrightConnectionGeneration: number
  playwrightPageBindingGeneration: number
  agentRunId?: string
  browserTaskRunId?: string
}

export function areArticlePublishingRuntimeSnapshotsEqual(
  left: ArticlePublishingRuntimeSnapshot,
  right: ArticlePublishingRuntimeSnapshot,
): boolean {
  return (
    left.tabId === right.tabId &&
    left.browserViewRuntimeGeneration === right.browserViewRuntimeGeneration &&
    left.webContentsId === right.webContentsId &&
    left.playwrightConnectionGeneration === right.playwrightConnectionGeneration &&
    left.playwrightPageBindingGeneration === right.playwrightPageBindingGeneration &&
    left.agentRunId === right.agentRunId &&
    left.browserTaskRunId === right.browserTaskRunId
  )
}

export interface ArticlePublishingOperationFailure {
  category:
    | 'studio-state'
    | 'studio-runtime'
    | 'agent-runtime'
    | 'platform-page'
    | 'human-required'
    | 'side-effect-unknown'
  code: string
  message: string
  mismatches?: Array<{
    field: string
    expected: string | number | null
    actual: string | number | null
  }>
}

export interface ArticlePublishingCurrentOperation {
  operationRunId: string
  revision: number
  definitionId: ArticlePublishingOperationDefinitionId
  checkpointId: string
  status: ArticlePublishingOperationStatus
  owner: 'studio' | 'agent' | 'adapter' | 'human'
  attemptId: string
  executionGeneration: number
  launchOperationId: string
  startSummary: string
  goalSummary: string
  startedAt?: string
  lastTransitionAt: string
  runtime?: ArticlePublishingRuntimeSnapshot
  failure?: ArticlePublishingOperationFailure
}

export interface ArticlePublishingOperationTransition {
  id: string
  operationRunId: string
  kind:
    | 'recovery-started'
    | 'draft-restored'
    | 'runtime-prepare-started'
    | 'page-identity-sampled'
    | 'page-identity-changed'
    | 'draft-reverified'
    | 'lease-transferred'
    | 'binding-committed'
    | 'cached-identity-replayed'
    | 'runtime-ready'
    | 'first-inspect-started'
    | 'first-inspect-completed'
    | 'operation-failed'
    | 'operation-interrupted'
  occurredAt: string
  summary: string
  previousRuntime?: ArticlePublishingRuntimeSnapshot
  currentRuntime?: ArticlePublishingRuntimeSnapshot
  failure?: ArticlePublishingOperationFailure
}

export interface ArticlePublishingExecutionProtocol {
  version: 1
  current?: ArticlePublishingCurrentOperation
  recentTransitions: ArticlePublishingOperationTransition[]
}

export interface ArticlePublishingComposer {
  platformAccountId: string
  allowPublish: boolean
}

export interface ArticlePublishingState {
  /**
   * 历史工作（ADR 0035）创建的任务只做到保存草稿：持有期间主进程拒绝任何发布动作，
   * 发布步骤只能报告等待用户授权。
   */
  publishHold?: { heldAt: string }
  csdnRetry?: {
    attemptId: string
    executionGeneration: number
    previousEffectKey: string
    draftId: string
    authorizedAt: string
  }
  bilibiliRetry?: {
    attemptId: string
    executionGeneration: number
    previousEffectKey: string
    authorizedAt: string
  }
  composer?: ArticlePublishingComposer
  adapterId: SubmissionPlatform
  adapterVersion: 1
  source: {
    markdownPath: string
    hash?: string
    modifiedAt: number
    size: number
  }
  accountId: string
  websiteId: string
  fields: ArticlePublishingFields
  assets: ArticlePublishingAsset[]
  checkpoints: ArticlePublishingCheckpoint[]
  sideEffects: ArticlePublishingSideEffect[]
  executionProtocol: ArticlePublishingExecutionProtocol
  execution: {
    status:
      | 'draft'
      | 'preparing'
      | 'running'
      | 'checking-runtime'
      | 'waiting-human'
      | 'interrupted'
      | 'cancelled'
      | 'failed'
      | 'published'
      | 'result-unknown'
    currentAttemptId?: string
    currentGeneration: number
    currentLaunchOperationId?: string
    currentStepId?: string
    lastAgentRunId?: string
    lastBrowserTaskRunId?: string
    runtimeCheck?: {
      reasonCode: string
      reason: string
      suspectedAt: string
      lastOwnerAt?: string
      lastProgressAt?: string
      probeDeadline: string
      ownerResponsive?: boolean
      probeAttempts: number
    }
  }
  draft?: {
    platformDraftId?: string
    platformAccountId?: string
    url?: string
    normalizedTitle?: string
    lastVerifiedAt?: string
    recovery?: ArticlePublishingDraftRecovery
  }
  publication: {
    /** Only host-verified review evidence can bind a dispatch to this checkpoint. */
    reviewEffectKey?: string
    status: 'not-started' | 'dispatched' | 'verifying' | 'published' | 'result-unknown'
    url?: string
    observedAt?: string
  }
}

export interface ArticlePublishingSourcePreview {
  phoneImagePaths?: string[]
  phoneMaterialsHash?: string
  platformFields?: Partial<Record<'csdn' | 'zhihu', import('./final-draft').FinalDraftFields>>
  source: ArticlePublishingState['source']
  title: string
  summary: string
  assets: ArticlePublishingAsset[]
  blockers: string[]
  warnings: string[]
}

export interface InspectArticlePublishingSourceInput {
  submission?: SubmissionRef
  workspaceRef: WorkspaceRef
  markdownPath: string
}

export interface CreateArticlePublishingTaskInput extends InspectArticlePublishingSourceInput {
  expectedSourceHash?: string
  composer?: ArticlePublishingComposer
  /** 只做到保存草稿，公开发布需要用户另行授权。 */
  holdPublish?: true
  existingDraft?: { url: string; platformAccountId: string }
  reviseDraftFromAffairId?: string
  accountId: string
  fields: ArticlePublishingFields
}

export interface StartArticlePublishingTaskInput {
  /** Apply project confirmation to an older task opened from promotion. */
  fromPromotion?: true
  csdnRetry?: {
    previousEffectKey: string
    observedGeneration: number
    acceptPossibleDuplicate: true
  }
  bilibiliRetry?: {
    previousEffectKey: string
    observedGeneration: number
    acceptPossibleDuplicate: true
  }
  workspaceRef: WorkspaceRef
  affairId: string
}

export type StartArticlePublishingTaskResult = {
  affair: WebAffair
  attemptId: string
  resumed: boolean
  executionGeneration: number
  launchOperationId: string
  conversationId: string
  browserTabId: string
} & (
  | { reviewOnly: true; agentRunId?: never; browserTaskRunId?: never; agentPrompt?: never }
  | { reviewOnly?: false; agentRunId: string; browserTaskRunId: string; agentPrompt: string }
)

export interface ManageArticlePublishingRuntimeInput {
  workspaceRef: WorkspaceRef
  affairId: string
  attemptId: string
  executionGeneration: number
  launchOperationId: string
}

export interface ResolveArticlePublishingAssetInput {
  workspaceRef: WorkspaceRef
  affairId: string
  assetId: string
  resolution: 'present' | 'missing'
}

export interface ReportArticlePublishingCheckpointInput {
  workspaceRef: WorkspaceRef
  affairId: string
  attemptId: string
  stepId: string
  status: ArticlePublishingCheckpointStatus
  evidence?: string
  error?: { code: string; message: string }
  outputRefs?: Record<string, string>
}

export interface ReportArticlePublishingAssetInput {
  workspaceRef: WorkspaceRef
  affairId: string
  attemptId: string
  assetId: string
  status: ArticleAssetUploadStatus
  platformUrl?: string
  evidence?: string
  error?: { code: string; message: string }
}

export interface ReduceArticlePublishingTagsInput extends ManageArticlePublishingRuntimeInput {
  expectedTags: string[]
  tags: string[]
}

export interface ArticlePublishingApiContract {
  inspectManuscript(input: InspectManuscriptInput): Promise<WebAffairOperationResult<Manuscript>>
  reduceTags(input: ReduceArticlePublishingTagsInput): Promise<WebAffairOperationResult<WebAffair>>
  verifyPublishedResult(
    input: ManageArticlePublishingRuntimeInput,
  ): Promise<WebAffairOperationResult<WebAffair>>
  inspectSource(
    input: InspectArticlePublishingSourceInput,
  ): Promise<WebAffairOperationResult<ArticlePublishingSourcePreview>>
  createTask(input: CreateArticlePublishingTaskInput): Promise<WebAffairOperationResult<WebAffair>>
  startTask(
    input: StartArticlePublishingTaskInput,
  ): Promise<WebAffairOperationResult<StartArticlePublishingTaskResult>>
  checkRuntime(
    input: ManageArticlePublishingRuntimeInput,
  ): Promise<WebAffairOperationResult<WebAffair>>
  continueRuntime(
    input: ManageArticlePublishingRuntimeInput,
  ): Promise<WebAffairOperationResult<WebAffair>>
  terminateRuntime(
    input: ManageArticlePublishingRuntimeInput,
  ): Promise<WebAffairOperationResult<WebAffair>>
  resolveAsset(
    input: ResolveArticlePublishingAssetInput,
  ): Promise<WebAffairOperationResult<WebAffair>>
}
