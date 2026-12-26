import { TOUTIAO_MANAGEMENT_URL } from './platforms/toutiao/toutiao-publishing-adapter'
import { TOUTIAO_PUBLICATION_MANAGEMENT_URL } from './platforms/toutiao/toutiao-publication-review'
import { ToutiaoPlatformAdapter } from './platforms/toutiao/toutiao-adapter'
import { BILIBILI_EDITOR_URL } from './platforms/bilibili/bilibili-publishing-adapter'
import { withImageReaders } from './publishing-media'
import { BilibiliPlatformAdapter } from './platforms/bilibili/bilibili-adapter'
import { WeiboPlatformAdapter } from './platforms/weibo/weibo-adapter'
import { JIKE_EDITOR_URL } from './platforms/jike/jike-publishing-adapter'
import { JikePlatformAdapter } from './platforms/jike/jike-adapter'
import { XiaohongshuPublishingAdapter } from './xiaohongshu-publishing-adapter'
import { JuejinPlatformAdapter } from './platforms/juejin/juejin-adapter'
import type { ArticlePublishingState } from '../../shared/article-publishing/article-publishing-types'
import type { Page } from 'playwright-core'
import { CsdnPlatformAdapter } from './platforms/csdn/csdn-adapter'
import { ZHIHU_MANAGEMENT_URL } from './platforms/zhihu/zhihu-publishing-adapter'
import { ZhihuPlatformAdapter } from './platforms/zhihu/zhihu-adapter'
import { PublishingDocumentGenerationTracker } from './publishing-document-generation'
import {
  createUnsupportedDraftListProbe,
  createUnsupportedPageProbe,
  type PublishingDraftListProbe,
  type PublishingPageProbe,
  type PublishingPlatformId,
} from './publishing-page-types'
import {
  wrapSingleArmImageUploadSession,
  wrapSingleArmInitialDraftSaveSession,
  wrapSingleArmPublicationSession,
  type ComposerPreflightSnapshot,
  type DispatchPermit,
  type DraftLocateExpected,
  type FindPublicationCandidateInput,
  type FrozenPublicationInput,
  type ImageUploadSession,
  type InitialDraftSaveSession,
  type PlatformBodyVerifyResult,
  type PlatformBodyWriteInput,
  type PlatformControlSelectors,
  type PlatformFrameBodyWriteInput,
  type PlatformImageSource,
  type PlatformImageUploadInput,
  type PlatformPublishingAdapter,
  type PublicationCandidate,
  type PublicationHost,
  type PublicationReceipt,
  type PublicationReviewExpected,
  type PublicationReviewSnapshot,
  type PublicationSession,
} from './publishing-platform-contract'

export type PublishingBodyVerifyResult = PlatformBodyVerifyResult

export interface PublishingAdapterLike {
  snapshot?(): PublishingAdapterLike
  documentGeneration(page: Page): number
  isPlatformAvailable?(adapterId: PublishingPlatformId): boolean
  probe(
    page: Page,
    fields?: ArticlePublishingState['fields'],
    draftId?: string,
    assets?: readonly PlatformImageSource[],
    adapterId?: PublishingPlatformId,
  ): Promise<PublishingPageProbe>
  probeDraftList(page: Page, adapterId?: PublishingPlatformId): Promise<PublishingDraftListProbe>
  verifyBody(
    page: Page,
    html: string,
    assets?: readonly PlatformImageSource[],
    adapterId?: PublishingPlatformId,
  ): Promise<PublishingBodyVerifyResult>
  selectors?(adapterId: PublishingPlatformId): PlatformControlSelectors | undefined
  readComposerSnapshot?(
    adapterId: PublishingPlatformId,
    page: Page,
    assets?: readonly PlatformImageSource[],
  ): Promise<ComposerPreflightSnapshot | null>
  findPublicationCandidate?(
    adapterId: PublishingPlatformId,
    page: Page,
    input: FindPublicationCandidateInput,
  ): Promise<PublicationCandidate | null>
  readPublicationReview?(
    adapterId: PublishingPlatformId,
    page: Page,
    expected: PublicationReviewExpected,
  ): Promise<PublicationReviewSnapshot | null>
  openPublicationResult?(
    adapterId: PublishingPlatformId,
    page: Page,
    expected: PublicationReviewExpected,
    isCurrent: () => boolean,
    getAccountChildPageUrls?: () => string[],
  ): Promise<string | null>
  locateDraft?(
    page: Page,
    expected: DraftLocateExpected,
    assertCurrent: () => void,
    adapterId?: PublishingPlatformId,
  ): Promise<string | null>
  openPublicationSession?(
    adapterId: PublishingPlatformId,
    page: Page,
    frozen: FrozenPublicationInput,
    host: PublicationHost,
  ): Promise<PublicationSession<PublicationReceipt> | null>
  openImageUploadSession?(
    adapterId: PublishingPlatformId,
    page: Page,
  ): Promise<ImageUploadSession | null>
  openInitialDraftSaveSession?(
    adapterId: PublishingPlatformId,
    page: Page,
    expectedTitle: string,
  ): Promise<InitialDraftSaveSession | null>
  writeBody?(
    adapterId: PublishingPlatformId,
    page: Page,
    input: PlatformBodyWriteInput,
    permit: DispatchPermit,
  ): Promise<Record<string, unknown> | null>
  writeFrameBody?(
    adapterId: PublishingPlatformId,
    page: Page,
    input: PlatformFrameBodyWriteInput,
    permit: DispatchPermit,
  ): Promise<Record<string, unknown> | null>
  uploadImage?(
    adapterId: PublishingPlatformId,
    page: Page,
    input: PlatformImageUploadInput,
    permit: DispatchPermit,
  ): Promise<Record<string, unknown> | null>
}

type RegisteredPlatformAdapter = PlatformPublishingAdapter<PublicationReceipt>

// Playwright dispatches uploads directly through registry.get(), bypassing the facade.
// Bind the path already checked by the browser policy before giving the pack control.
function withPasteImage(adapter: RegisteredPlatformAdapter): RegisteredPlatformAdapter {
  const upload = adapter.uploadImage
  if (!upload) return adapter
  const uploadImage: typeof upload = async (
    page,
    { selector, paths, size, modifiedAt },
    permit,
  ) => {
    const frozen = [...paths]
    if (frozen.length !== 1) throw new Error('每次只能粘贴一张冻结图片')
    return withImageReaders([{ sourcePath: frozen[0], size, modifiedAt }], ([image]) =>
      upload.call(
        adapter,
        page,
        { selector, paths: frozen, readImageBytes: image.readImageBytes },
        permit,
      ),
    )
  }
  // Keep the original receiver for pack methods. Never expose the host wrapper as their "this".
  // A pack can freeze its own adapter. Interpose on a host-owned object instead.
  return new Proxy(Object.create(adapter) as RegisteredPlatformAdapter, {
    get(_target, key) {
      if (key === 'uploadImage') return uploadImage
      const value = Reflect.get(adapter, key)
      return typeof value === 'function' ? value.bind(adapter) : value
    },
  })
}

function withPreviewSources<T>(
  id: PublishingPlatformId,
  assets: readonly PlatformImageSource[],
  use: (sources: readonly PlatformImageSource[]) => Promise<T>,
) {
  return id === 'bilibili' && assets.length ? withImageReaders(assets, use) : use(assets)
}

const RECOGNIZED_PLATFORM_ORIGINS: Readonly<Record<PublishingPlatformId, ReadonlySet<string>>> = {
  bilibili: new Set(['https://t.bilibili.com']),
  toutiao: new Set(['https://mp.toutiao.com', 'https://www.toutiao.com', 'https://toutiao.com']),
  weibo: new Set(['https://weibo.com']),
  jike: new Set(['https://web.okjike.com', 'https://m.okjike.com']),
  xiaohongshu: new Set(['https://creator.xiaohongshu.com', 'https://www.xiaohongshu.com']),
  juejin: new Set(['https://juejin.cn']),
  zhihu: new Set(['https://www.zhihu.com', 'https://zhuanlan.zhihu.com']),
  csdn: new Set([
    'https://csdn.net',
    'https://www.csdn.net',
    'https://mp.csdn.net',
    'https://app-blog.csdn.net',
    'https://editor.csdn.net',
    'https://blog.csdn.net',
  ]),
}

const PLATFORM_IDS = Object.keys(RECOGNIZED_PLATFORM_ORIGINS) as PublishingPlatformId[]

function safePageUrl(page: Page): string {
  try {
    return page.url()
  } catch {
    return ''
  }
}

function createUnsupportedBodyVerify(
  textEvidence = '当前页面不是受支持的平台页面，未核验正文',
): PublishingBodyVerifyResult {
  return {
    matches: false,
    textMatches: false,
    textEvidence,
    expectedImages: 0,
    actualImages: 0,
    images: [],
  }
}

const UNAVAILABLE_PACK_MESSAGE = '官方文章发布适配包未安装或未通过校验'

function createUnavailablePlatformAdapter(
  platformId: PublishingPlatformId,
): RegisteredPlatformAdapter {
  return {
    platformId,
    probe: async (page) => ({
      ...createUnsupportedPageProbe(platformId, safePageUrl(page)),
      publicationBlocker: UNAVAILABLE_PACK_MESSAGE,
    }),
    probeDraftList: async () => createUnsupportedDraftListProbe(platformId),
    verifyBody: async () => createUnsupportedBodyVerify(UNAVAILABLE_PACK_MESSAGE),
  }
}

/**
 * Binds an adapter facade to a fixed task adapterId while still invoking the underlying
 * adapter's probe/probeDraftList/verifyBody methods so prototype spies and injected mocks work.
 */
export function bindPublishingAdapter(
  adapter: PublishingAdapterLike,
  adapterId: PublishingPlatformId,
): PublishingAdapterLike {
  return {
    documentGeneration: (page) => adapter.documentGeneration(page),
    isPlatformAvailable: adapter.isPlatformAvailable
      ? () => adapter.isPlatformAvailable!(adapterId)
      : undefined,
    probe: (page, fields, draftId, assets) =>
      adapter.probe(page, fields, draftId, assets, adapterId),
    probeDraftList: (page) => adapter.probeDraftList(page, adapterId),
    verifyBody: (page, html, assets) => adapter.verifyBody(page, html, assets, adapterId),
    locateDraft: adapter.locateDraft
      ? (page, expected, assertCurrent) =>
          adapter.locateDraft!(page, expected, assertCurrent, adapterId)
      : undefined,
  }
}

export interface PublishingAdapterRegistryOptions {
  /** Whether to fall back to in-repo built-in adapters when no external pack is active. Defaults to true. */
  readonly builtinFallback?: boolean
}

export class PublishingAdapterRegistry {
  private readonly builtinFallbackEnabled: boolean
  private readonly builtinAdapters: Readonly<
    Partial<Record<PublishingPlatformId, RegisteredPlatformAdapter>>
  >
  private readonly unavailableAdapters: Readonly<
    Record<PublishingPlatformId, RegisteredPlatformAdapter>
  >
  private readonly overrideAdapters: Readonly<
    Partial<Record<PublishingPlatformId, RegisteredPlatformAdapter>>
  >
  private externalPackAdapters: Readonly<
    Partial<Record<PublishingPlatformId, RegisteredPlatformAdapter>>
  > = {}

  constructor(
    overrides?: Partial<
      Record<
        PublishingPlatformId,
        Omit<RegisteredPlatformAdapter, 'platformId'> & { platformId?: PublishingPlatformId }
      >
    >,
    options: PublishingAdapterRegistryOptions = {},
  ) {
    this.builtinFallbackEnabled = options.builtinFallback ?? true
    this.unavailableAdapters = {
      bilibili: createUnavailablePlatformAdapter('bilibili'),
      toutiao: createUnavailablePlatformAdapter('toutiao'),
      weibo: createUnavailablePlatformAdapter('weibo'),
      jike: createUnavailablePlatformAdapter('jike'),
      xiaohongshu: createUnavailablePlatformAdapter('xiaohongshu'),
      juejin: createUnavailablePlatformAdapter('juejin'),
      zhihu: createUnavailablePlatformAdapter('zhihu'),
      csdn: createUnavailablePlatformAdapter('csdn'),
    }

    if (this.builtinFallbackEnabled) {
      const bilibili = new BilibiliPlatformAdapter()
      const toutiao = new ToutiaoPlatformAdapter()
      const weibo = new WeiboPlatformAdapter()
      const jike = new JikePlatformAdapter()
      const xiaohongshu = new XiaohongshuPublishingAdapter()
      const juejin = new JuejinPlatformAdapter()
      const csdn = new CsdnPlatformAdapter()
      const zhihu = new ZhihuPlatformAdapter()

      this.builtinAdapters = {
        bilibili,
        toutiao,
        weibo,
        jike,
        xiaohongshu: {
          platformId: 'xiaohongshu',
          probe: (page) => xiaohongshu.probe(page),
          probeDraftList: (page) => xiaohongshu.probeDraftList(page),
          verifyBody: (page, html) => xiaohongshu.verifyBody(page, html),
        },
        juejin: withPasteImage(juejin),
        zhihu,
        csdn,
      }
    } else {
      this.builtinAdapters = {}
    }

    const mappedOverrides: Partial<Record<PublishingPlatformId, RegisteredPlatformAdapter>> = {}
    if (overrides) {
      for (const id of PLATFORM_IDS) {
        const override = overrides[id]
        if (override) {
          const adapter = { ...override, platformId: override.platformId ?? id }
          mappedOverrides[id] = id === 'juejin' ? withPasteImage(adapter) : adapter
        }
      }
    }
    this.overrideAdapters = mappedOverrides
  }

  hasBuiltinFallback(): boolean {
    return this.builtinFallbackEnabled
  }

  isPlatformAvailable(adapterId: PublishingPlatformId): boolean {
    return Boolean(
      this.overrideAdapters[adapterId] ??
      this.externalPackAdapters[adapterId] ??
      this.builtinAdapters[adapterId],
    )
  }

  getAvailablePlatformIds(): PublishingPlatformId[] {
    return PLATFORM_IDS.filter((id) => this.isPlatformAvailable(id))
  }

  /** Atomically swaps in verified external official pack adapters (called only when idle). */
  setExternalPackAdapters(
    adapters: Readonly<Partial<Record<PublishingPlatformId, RegisteredPlatformAdapter>>>,
  ): void {
    this.externalPackAdapters = {
      ...adapters,
      ...(adapters.juejin ? { juejin: withPasteImage(adapters.juejin) } : {}),
    }
  }

  /** Clears external pack adapters, falling back to built-in adapters when enabled. */
  clearExternalPackAdapters(): void {
    this.externalPackAdapters = {}
  }

  get(adapterId: PublishingPlatformId): RegisteredPlatformAdapter {
    return (
      this.overrideAdapters[adapterId] ??
      this.externalPackAdapters[adapterId] ??
      this.builtinAdapters[adapterId] ??
      this.unavailableAdapters[adapterId]
    )
  }

  /**
   * Resolves a page URL only against explicitly recognized platform origins.
   * Returns null for login redirects, blank pages, or any unknown origin (no CSDN fallback).
   */
  resolvePlatformIdForPage(page: Page): PublishingPlatformId | null {
    const raw = safePageUrl(page)
    if (!raw) return null
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      return null
    }
    for (const id of PLATFORM_IDS) {
      if (RECOGNIZED_PLATFORM_ORIGINS[id].has(url.origin)) return id
    }
    return null
  }
}

let defaultRegistrySingleton: PublishingAdapterRegistry | null = null

export function getDefaultPublishingAdapterRegistry(): PublishingAdapterRegistry {
  defaultRegistrySingleton ??= new PublishingAdapterRegistry()
  return defaultRegistrySingleton
}

export class PublishingAdapter implements PublishingAdapterLike {
  constructor(
    private readonly registry: Pick<
      PublishingAdapterRegistry,
      'get' | 'isPlatformAvailable' | 'resolvePlatformIdForPage'
    > = new PublishingAdapterRegistry(),
    private readonly documentTracker = new PublishingDocumentGenerationTracker(),
  ) {}

  /** Pin the resolved instances, including unavailable platforms, without resetting page generations. */
  snapshot(): PublishingAdapter {
    const adapters = new Map(PLATFORM_IDS.map((id) => [id, this.registry.get(id)] as const))
    const available = new Set(PLATFORM_IDS.filter((id) => this.registry.isPlatformAvailable(id)))
    return new PublishingAdapter(
      {
        get: (id) => adapters.get(id)!,
        isPlatformAvailable: (id) => available.has(id),
        resolvePlatformIdForPage: (page) => this.registry.resolvePlatformIdForPage(page),
      },
      this.documentTracker,
    )
  }

  get(adapterId: PublishingPlatformId): RegisteredPlatformAdapter {
    return this.registry.get(adapterId)
  }

  documentGeneration(page: Page): number {
    return this.documentTracker.getGeneration(page)
  }

  isPlatformAvailable(adapterId: PublishingPlatformId): boolean {
    return this.registry.isPlatformAvailable(adapterId)
  }

  probe(
    page: Page,
    fields?: ArticlePublishingState['fields'],
    draftId?: string,
    assets: readonly PlatformImageSource[] = [],
    adapterId?: PublishingPlatformId,
  ): Promise<PublishingPageProbe> {
    const pagePlatform = this.registry.resolvePlatformIdForPage(page)
    if (!pagePlatform || (adapterId && pagePlatform !== adapterId)) {
      return Promise.resolve(
        createUnsupportedPageProbe(pagePlatform ?? adapterId ?? 'unknown', safePageUrl(page)),
      )
    }
    const adapter = this.registry.get(pagePlatform)
    return withPreviewSources(pagePlatform, assets, (sources) =>
      adapter.probe(page, fields, draftId, sources),
    )
  }

  probeDraftList(page: Page, adapterId?: PublishingPlatformId): Promise<PublishingDraftListProbe> {
    const pagePlatform = this.registry.resolvePlatformIdForPage(page)
    if (adapterId) {
      if (pagePlatform === adapterId) {
        return this.registry.get(adapterId).probeDraftList(page)
      }
      return Promise.resolve(createUnsupportedDraftListProbe(pagePlatform ?? adapterId))
    }
    if (!pagePlatform) {
      return Promise.resolve(createUnsupportedDraftListProbe('unknown'))
    }
    return this.registry.get(pagePlatform).probeDraftList(page)
  }

  verifyBody(
    page: Page,
    html: string,
    assets: readonly PlatformImageSource[] = [],
    adapterId?: PublishingPlatformId,
  ): Promise<PublishingBodyVerifyResult> {
    const pagePlatform = this.registry.resolvePlatformIdForPage(page)
    if (!pagePlatform || (adapterId && pagePlatform !== adapterId)) {
      return Promise.resolve(createUnsupportedBodyVerify())
    }
    const adapter = this.registry.get(pagePlatform)
    return withPreviewSources(pagePlatform, assets, (sources) =>
      adapter.verifyBody(page, html, sources),
    )
  }

  selectors(adapterId: PublishingPlatformId): PlatformControlSelectors | undefined {
    return this.registry.get(adapterId).selectors
  }

  async readComposerSnapshot(
    adapterId: PublishingPlatformId,
    page: Page,
    assets: readonly PlatformImageSource[] = [],
  ): Promise<ComposerPreflightSnapshot | null> {
    const adapter = this.registry.get(adapterId)
    if (!adapter.readComposerSnapshot) return null
    return await withPreviewSources(adapterId, assets, (sources) =>
      adapter.readComposerSnapshot!(page, sources),
    )
  }

  async findPublicationCandidate(
    adapterId: PublishingPlatformId,
    page: Page,
    input: FindPublicationCandidateInput,
  ): Promise<PublicationCandidate | null> {
    const adapter = this.registry.get(adapterId)
    if (!adapter.findPublicationCandidate) return null
    return await adapter.findPublicationCandidate(page, input)
  }

  async readPublicationReview(
    adapterId: PublishingPlatformId,
    page: Page,
    expected: PublicationReviewExpected,
  ): Promise<PublicationReviewSnapshot | null> {
    const adapter = this.registry.get(adapterId)
    if (!adapter.readPublicationReview) return null
    return await adapter.readPublicationReview(page, expected)
  }

  async openPublicationResult(
    adapterId: PublishingPlatformId,
    page: Page,
    expected: PublicationReviewExpected,
    isCurrent: () => boolean,
    getAccountChildPageUrls?: () => string[],
  ): Promise<string | null> {
    const adapter = this.registry.get(adapterId)
    if (!adapter.openPublicationResult) return null
    return await adapter.openPublicationResult(page, expected, isCurrent, getAccountChildPageUrls)
  }

  async locateDraft(
    page: Page,
    expected: DraftLocateExpected,
    assertCurrent: () => void,
    adapterId?: PublishingPlatformId,
  ): Promise<string | null> {
    const targetId = adapterId ?? this.registry.resolvePlatformIdForPage(page)
    if (!targetId) return null
    const adapter = this.registry.get(targetId)
    if (!adapter.locateDraft) return null
    return await adapter.locateDraft(page, expected, assertCurrent)
  }

  async openPublicationSession(
    adapterId: PublishingPlatformId,
    page: Page,
    frozen: FrozenPublicationInput,
    host: PublicationHost,
  ): Promise<PublicationSession<PublicationReceipt> | null> {
    const adapter = this.registry.get(adapterId)
    if (!adapter.openPublicationSession) return null
    const session = await adapter.openPublicationSession(page, frozen, host)
    return wrapSingleArmPublicationSession(session)
  }

  async openImageUploadSession(
    adapterId: PublishingPlatformId,
    page: Page,
  ): Promise<ImageUploadSession | null> {
    const adapter = this.registry.get(adapterId)
    if (!adapter.openImageUploadSession) return null
    const session = await adapter.openImageUploadSession(page)
    return wrapSingleArmImageUploadSession(session)
  }

  async openInitialDraftSaveSession(
    adapterId: PublishingPlatformId,
    page: Page,
    expectedTitle: string,
  ): Promise<InitialDraftSaveSession | null> {
    const adapter = this.registry.get(adapterId)
    if (!adapter.openInitialDraftSaveSession) return null
    const session = await adapter.openInitialDraftSaveSession(page, expectedTitle)
    return wrapSingleArmInitialDraftSaveSession(session)
  }

  async writeBody(
    adapterId: PublishingPlatformId,
    page: Page,
    input: PlatformBodyWriteInput,
    permit: DispatchPermit,
  ): Promise<Record<string, unknown> | null> {
    const adapter = this.registry.get(adapterId)
    if (!adapter.writeBody) return null
    return await adapter.writeBody(page, input, permit)
  }

  async writeFrameBody(
    adapterId: PublishingPlatformId,
    page: Page,
    input: PlatformFrameBodyWriteInput,
    permit: DispatchPermit,
  ): Promise<Record<string, unknown> | null> {
    const adapter = this.registry.get(adapterId)
    if (!adapter.writeFrameBody) return null
    return await adapter.writeFrameBody(page, input, permit)
  }

  async uploadImage(
    adapterId: PublishingPlatformId,
    page: Page,
    input: PlatformImageUploadInput,
    permit: DispatchPermit,
  ): Promise<Record<string, unknown> | null> {
    const adapter = this.registry.get(adapterId)
    if (!adapter.uploadImage) return null
    return await adapter.uploadImage(page, input, permit)
  }
}

export function publishingPlatform(id: PublishingPlatformId) {
  if (id === 'bilibili')
    return {
      label: 'B站动态',
      editorUrl: BILIBILI_EDITOR_URL,
      managementUrl: BILIBILI_EDITOR_URL,
      origins: ['https://t.bilibili.com', 'https://space.bilibili.com'],
    }
  if (id === 'toutiao')
    return {
      label: '头条微头条',
      editorUrl: 'https://mp.toutiao.com/profile_v4/weitoutiao/publish',
      managementUrl: TOUTIAO_MANAGEMENT_URL,
      publicationManagementUrl: TOUTIAO_PUBLICATION_MANAGEMENT_URL,
      origins: ['https://mp.toutiao.com', 'https://www.toutiao.com', 'https://toutiao.com'],
    }
  if (id === 'weibo')
    return {
      label: '微博',
      editorUrl: 'https://weibo.com/',
      managementUrl: 'https://weibo.com/',
      origins: ['https://weibo.com'],
    }
  if (id === 'jike')
    return {
      label: '即刻',
      editorUrl: JIKE_EDITOR_URL,
      managementUrl: JIKE_EDITOR_URL,
      origins: ['https://web.okjike.com'],
    }
  if (id === 'xiaohongshu')
    return {
      label: '小红书',
      editorUrl: 'https://creator.xiaohongshu.com/publish/publish?target=image',
      managementUrl: 'https://creator.xiaohongshu.com/publish/publish?target=image',
      origins: ['https://creator.xiaohongshu.com', 'https://www.xiaohongshu.com'],
    }
  if (id === 'juejin')
    return {
      label: '掘金',
      editorUrl: 'https://juejin.cn/editor/drafts/new?v=2',
      managementUrl: 'https://juejin.cn/editor/drafts',
      origins: ['https://juejin.cn'],
    }
  return id === 'zhihu'
    ? {
        label: '知乎',
        editorUrl: 'https://zhuanlan.zhihu.com/write',
        managementUrl: ZHIHU_MANAGEMENT_URL,
        origins: ['https://www.zhihu.com', 'https://zhuanlan.zhihu.com'],
      }
    : {
        label: 'CSDN',
        editorUrl: 'https://mp.csdn.net/mp_blog/creation/editor',
        managementUrl: 'https://mp.csdn.net/mp_blog/manage/article',
        origins: [
          'https://csdn.net',
          'https://www.csdn.net',
          'https://mp.csdn.net',
          'https://app-blog.csdn.net',
          'https://editor.csdn.net',
          'https://blog.csdn.net',
        ],
      }
}
