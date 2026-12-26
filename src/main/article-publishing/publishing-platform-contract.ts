import type { Page } from 'playwright-core'
import type {
  ArticlePublishingDetailResult,
  ArticlePublishingState,
  BilibiliSubmissionObservation,
} from '../../shared/article-publishing/article-publishing-types'
import type {
  PublishingDraftListProbe,
  PublishingPageProbe,
  PublishingPlatformId,
} from './publishing-page-types'

/** Synchronous dispatch permit: caller must immediately invoke the page action without awaiting. */
export type DispatchPermit = () => void

export type PlatformActionErrorCode = 'definitely-rejected' | 'receipt-timeout'

export interface CodedPlatformActionError extends Error {
  readonly code: PlatformActionErrorCode
}

/**
 * Cross-package safe check for an explicit upload rejection (never use `instanceof` across packs).
 */
export function isDefinitelyRejectedUploadError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as Partial<CodedPlatformActionError>).code === 'definitely-rejected'
  )
}

export interface PublicationReceipt {
  readonly uid: string
  readonly id: string
  readonly url: string
}

export type SettleResult<R = PublicationReceipt> =
  | { kind: 'receipt'; receipt: R } // Bilibili, Weibo: durable post ID returned
  | { kind: 'accepted'; platformStatus: string } // Toutiao: accepted, management card verified
  | { kind: 'unknown'; code: 'receipt-timeout'; message: string }

export type SessionProgress =
  | { type: 'submission-facts'; facts: Omit<BilibiliSubmissionObservation, 'observedAt'> }
  | {
      type: 'step'
      result: Pick<ArticlePublishingDetailResult, 'id' | 'status' | 'evidence' | 'reason'>
    }

export interface FollowupDispatchRequest {
  readonly id: 'bilibili.confirm-terms'
  revalidate(): Promise<void>
  recheck(): Promise<void>
  markAttempted(): Promise<void>
}

export interface PublicationHost {
  /** True while the active page / runtime is still valid for step progress writes. */
  isCurrent(): boolean
  /** True while post-cancel receipt/observation persistence is still valid (receiptGuard). */
  isReceiptCurrent(): boolean
  /** Serialized durable persistence owned by host; rejects if write fails. */
  recordProgress(event: SessionProgress): Promise<void>
  /**
   * Authorizes at most one follow-up click within the same publication session (e.g. Bilibili terms).
   * Host runs: revalidate() -> recheck() -> markAttempted() -> returns synchronous DispatchPermit.
   */
  authorizeFollowupDispatch(input: FollowupDispatchRequest): Promise<DispatchPermit>
}

export interface PublicationSession<R = PublicationReceipt> {
  /** Host wrapper guarantees arm() runs at most once even if dispatch guard fires multiple times. */
  arm(): void
  /** receipt-only may only read already-dispatched receipts; never click, navigate or resend. */
  settle(mode: 'continue' | 'receipt-only'): Promise<SettleResult<R>>
  /** May flush final observation facts; host must await when returning a Promise. */
  dispose(): void | Promise<void>
}

/** Upload session has no failure-settle entry: if the action throws, host only calls dispose(). */
export interface ImageUploadSession {
  arm(): void
  /** Called only after the upload action returns successfully. */
  receiptAfterSuccess(): Promise<{ platformUrl?: string }>
  /** Called by host after locating the unique new image and before persisting. */
  assertUnique(): void
  dispose(): void | Promise<void>
}

/** Initial draft save session (e.g. CSDN first save observing server draftId assignment). */
export interface InitialDraftSaveSession {
  arm(): void
  readonly result: Promise<{ draftId?: string; error?: string }>
  dispose(): void | Promise<void>
}

export interface FrozenPublicationInput {
  readonly uid: string
  readonly title: string
  readonly text: string
  readonly images: readonly string[]
  /** Optional host-side pre-followup revalidation callback (e.g. re-reading frozen body/composer). */
  revalidate?(): Promise<void>
}

export interface PlatformBodyWriteInput {
  readonly selector: string
  readonly text: string
}

export interface PlatformFrameBodyWriteInput {
  readonly frameSelector: string
  readonly selector: string
  readonly value?: string
  readonly trustedHtml?: string
}

export interface PlatformImageUploadInput {
  readonly selector: string
  readonly paths: readonly string[]
  readonly size?: number
  readonly modifiedAt?: number
  /** One-shot read of the single host-authorized paste image. No path argument. */
  readonly readImageBytes?: () => Promise<Uint8Array>
}

export interface PlatformImageSource {
  readonly sourcePath: string
  readonly platformUrl?: string
  readonly kind?: 'local' | 'remote'
  readonly size?: number
  readonly modifiedAt?: number
  /** Only supplied for native preview matching, bound to this specific frozen asset. */
  readonly readImageBytes?: () => Promise<Uint8Array>
}

export interface PlatformControlSelectors {
  readonly bodyReady?: string
  readonly disableMusic?: string
}

export interface ComposerPreflightSnapshot {
  readonly recognized: boolean
  readonly url: string
  readonly uid?: string
  readonly title: string
  readonly text: string
  readonly saved?: boolean
  readonly hasPublishControl?: boolean
  readonly publishSelector?: string
  readonly visibilityPublic: boolean
  readonly bodyStructureValid?: boolean
  readonly immediatePublishPresent?: boolean
  readonly imageEnumerationComplete: boolean
  readonly images: Array<{ readonly src: string; readonly loaded: boolean }>
  readonly options?: Array<{ readonly label: string; readonly checked: boolean | null }>
}

export interface FindPublicationCandidateInput {
  readonly uid: string
  readonly imageIds: readonly string[]
  readonly articleHtml?: string
  readonly dispatchedAt?: string
}

export interface PublicationCandidate {
  readonly uid: string
  readonly id: string
  readonly url: string
}

export interface PublicationReviewExpected {
  readonly uid: string
  readonly title: string
  readonly images: readonly string[]
}

export interface PublicationReviewCandidate {
  readonly status: string
  readonly images: Array<{ readonly src: string; readonly loaded: boolean }>
  urls: string[]
  readonly region: string
  readonly titleSelector: string
}

export interface PublicationReviewSnapshot {
  readonly current: boolean
  readonly candidates: PublicationReviewCandidate[]
  readonly diagnostics: string[]
}

export interface DraftLocateExpected {
  readonly draftId: string
  readonly uid: string
  readonly title: string
}

export interface PlatformBodyVerifyResult {
  readonly matches: boolean
  readonly textMatches: boolean
  readonly textEvidence: string
  readonly expectedImages: number
  readonly actualImages: number
  readonly images: Array<{
    index: number
    src: string
    alt: string
    matches: boolean
    actualSrc: string
    precedingCharacters: number
  }>
}

export interface PlatformPublishingAdapter<R = PublicationReceipt> {
  readonly platformId: PublishingPlatformId
  readonly selectors?: PlatformControlSelectors
  probe(
    page: Page,
    fields?: ArticlePublishingState['fields'],
    draftId?: string,
    assets?: readonly PlatformImageSource[],
  ): Promise<PublishingPageProbe>
  probeDraftList(page: Page): Promise<PublishingDraftListProbe>
  verifyBody(
    page: Page,
    html: string,
    assets?: readonly PlatformImageSource[],
  ): Promise<PlatformBodyVerifyResult>
  readComposerSnapshot?(
    page: Page,
    assets?: readonly PlatformImageSource[],
  ): Promise<ComposerPreflightSnapshot>
  findPublicationCandidate?(
    page: Page,
    input: FindPublicationCandidateInput,
  ): Promise<PublicationCandidate | null>
  readPublicationReview?(
    page: Page,
    expected: PublicationReviewExpected,
  ): Promise<PublicationReviewSnapshot>
  openPublicationResult?(
    page: Page,
    expected: PublicationReviewExpected,
    isCurrent: () => boolean,
    getAccountChildPageUrls?: () => string[],
  ): Promise<string>
  locateDraft?(
    page: Page,
    expected: DraftLocateExpected,
    assertCurrent: () => void,
  ): Promise<string>
  writeBody?(
    page: Page,
    input: PlatformBodyWriteInput,
    permit: DispatchPermit,
  ): Promise<Record<string, unknown>>
  writeFrameBody?(
    page: Page,
    input: PlatformFrameBodyWriteInput,
    permit: DispatchPermit,
  ): Promise<Record<string, unknown>>
  uploadImage?(
    page: Page,
    input: PlatformImageUploadInput,
    permit: DispatchPermit,
  ): Promise<Record<string, unknown>>
  openPublicationSession?(
    page: Page,
    frozen: FrozenPublicationInput,
    host: PublicationHost,
  ): Promise<PublicationSession<R>>
  openImageUploadSession?(page: Page): ImageUploadSession | Promise<ImageUploadSession>
  openInitialDraftSaveSession?(
    page: Page,
    expectedTitle: string,
  ): InitialDraftSaveSession | Promise<InitialDraftSaveSession>
}

/**
 * Host wrapper guaranteeing arm() executes at most once and dispose() is idempotent.
 * Adapters like Bilibili throw if arm() is invoked twice, whereas host dispatch guards
 * may fire multiple times during a single guarded action.
 */
export function wrapSingleArmPublicationSession<R>(
  session: PublicationSession<R>,
): PublicationSession<R> {
  let armed = false
  let disposePromise: Promise<void> | undefined
  return {
    arm: () => {
      if (armed) return
      armed = true
      session.arm()
    },
    settle: (mode) => session.settle(mode),
    dispose: () => {
      if (!disposePromise) {
        disposePromise = Promise.resolve(session.dispose())
      }
      return disposePromise
    },
  }
}

export function wrapSingleArmImageUploadSession(session: ImageUploadSession): ImageUploadSession {
  let armed = false
  let disposePromise: Promise<void> | undefined
  return {
    arm: () => {
      if (armed) return
      armed = true
      session.arm()
    },
    receiptAfterSuccess: () => session.receiptAfterSuccess(),
    assertUnique: () => session.assertUnique(),
    dispose: () => {
      if (!disposePromise) {
        disposePromise = Promise.resolve(session.dispose())
      }
      return disposePromise
    },
  }
}

export function wrapSingleArmInitialDraftSaveSession(
  session: InitialDraftSaveSession,
): InitialDraftSaveSession {
  let armed = false
  let disposePromise: Promise<void> | undefined
  return {
    arm: () => {
      if (armed) return
      armed = true
      session.arm()
    },
    result: session.result,
    dispose: () => {
      if (!disposePromise) {
        disposePromise = Promise.resolve(session.dispose())
      }
      return disposePromise
    },
  }
}

/**
 * Host helper enforcing at-most-once authorizeFollowupDispatch per PublicationSession.
 */
export function createSingleFollowupAuthorizer(
  assertCurrent: () => void,
): PublicationHost['authorizeFollowupDispatch'] {
  let used = false
  return async (input) => {
    if (used) {
      throw new Error(`同一次发布会话内禁止重复授权后续派发（${input.id}）`)
    }
    used = true
    assertCurrent()
    await input.revalidate()
    assertCurrent()
    await input.recheck()
    assertCurrent()
    await input.markAttempted()
    return () => {
      assertCurrent()
    }
  }
}
