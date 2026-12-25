export type PublishingPlatformId =
  | 'csdn'
  | 'zhihu'
  | 'juejin'
  | 'xiaohongshu'
  | 'weibo'
  | 'toutiao'
  | 'bilibili'
  | 'jike'

export interface PublishingPageImageProbe {
  src: string
  alt: string
  loaded?: boolean
}

export interface PublishingPageProbe {
  adapterId: PublishingPlatformId | 'unknown'
  adapterVersion: 1
  observedAt: string
  url: string
  platformAccountId?: string
  pageKind: 'editor' | 'published-article' | 'management' | 'unsupported'
  draftId?: string
  publishedArticleId?: string
  editor: {
    recognized: boolean
    bodySelector?: string
    bodyFrameSelector?: string
    bodyTextLength: number
    /** Current CKEditor is empty and below CSDN's automatic-save threshold. */
    initialDraftBodyEmpty?: boolean
    initialDraftBodyText?: string
    imageEnumerationComplete: boolean
    images: PublishingPageImageProbe[]
    /** Exact native upload receipts recovered from the live composer UI. */
    recoveredUploads?: Array<{
      platformUrl: string
      fileName: string
      size?: number
      lastModified?: number
    }>
    /** Jike's own unsent-draft payload, read before the user restores it into the composer. */
    pendingDraftRestore?: {
      content: string
      uploads: Array<{ platformUrl: string; fileName: string }>
      /** False only when the platform persisted duplicate attachment ids. */
      attachmentIdsUnique: boolean
    }
    fileInputSelector?: string
  }
  title: {
    selector?: string
    value: string
  }
  selectors: {
    openPublishSettings?: string
    openEditor?: string
    dismissAssistant?: string
    /** Toutiao: only a currently checked music label, never an enable action. */
    disableMusic?: string
    dismissTagEditor?: string
    /** CSDN's visible document outline can overlap platform fields. */
    dismissOutline?: string
    body?: string
    title?: string
    summary?: string
    tags?: string
    category?: string
    cover?: string
    imageOpen?: string
    /** Jike: restore the site's own persisted unsent composer before reconciliation. */
    restoreDraft?: string
    /** Jike: hover the first attachment while rebuilding a corrupted unsent gallery. */
    attachmentHover?: string
    /** Jike: remove the currently hovered attachment while rebuilding. */
    removeAttachment?: string
    fileInput?: string
    uploadConfirm?: string
    save?: string
    publish?: string
  }
  tagEditor?: { openSelector?: string; inputSelector?: string; pendingValue: string }
  categoryEditor?: { openSelector?: string; inputSelector?: string; pendingValue: string }
  fieldValues?: Partial<Record<'title' | 'summary' | 'tags' | 'category' | 'cover', string>>
  saveState: 'saved' | 'saving' | 'unknown'
  saveEvidence?: string
  toutiaoOptions?: Array<{ label: string; checked: boolean | null; reason?: string }>
  bilibiliVisibility?: 'public' | 'private' | 'unknown'
  publicationBlocker?: string
  submissionUnavailableReason?: string
  publishedLinks: Array<{ url: string; title: string }>
}

export interface PublishingDraftListCandidate {
  draftId: string
  url: string
  title: string
}

export interface PublishingDraftListProbe {
  adapterId: PublishingPlatformId | 'unknown'
  adapterVersion: 1
  observedAt: string
  platformAccountId?: string
  pageSupported: boolean
  draftSectionUrl?: string
  draftSectionTabName?: string
  candidates: PublishingDraftListCandidate[]
}

export function createUnsupportedPageProbe(
  adapterId: PublishingPlatformId | 'unknown',
  url: string,
  reason?: string,
): PublishingPageProbe {
  return {
    adapterId,
    adapterVersion: 1,
    observedAt: new Date().toISOString(),
    url,
    pageKind: 'unsupported',
    editor: {
      recognized: false,
      bodyTextLength: 0,
      imageEnumerationComplete: false,
      images: [],
    },
    title: { value: '' },
    selectors: {},
    saveState: 'unknown',
    ...(reason ? { publicationBlocker: reason } : {}),
    publishedLinks: [],
  }
}

export function createUnsupportedDraftListProbe(
  adapterId: PublishingPlatformId | 'unknown',
): PublishingDraftListProbe {
  return {
    adapterId,
    adapterVersion: 1,
    observedAt: new Date().toISOString(),
    pageSupported: false,
    candidates: [],
  }
}
