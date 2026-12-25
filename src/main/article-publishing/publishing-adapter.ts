import { ToutiaoPublishingAdapter, TOUTIAO_MANAGEMENT_URL } from './toutiao-publishing-adapter'
import {
  BilibiliPublishingAdapter,
  BILIBILI_EDITOR_URL,
  type BilibiliImageSource,
} from './bilibili-publishing-adapter'
import { WeiboPublishingAdapter } from './weibo-publishing-adapter'
import { JikePublishingAdapter, JIKE_EDITOR_URL } from './jike-publishing-adapter'
import { XiaohongshuPublishingAdapter } from './xiaohongshu-publishing-adapter'
import { JuejinPublishingAdapter } from './juejin-publishing-adapter'
import type { ArticlePublishingState } from '../../shared/article-publishing/article-publishing-types'
import type { Page } from 'playwright-core'
import { CsdnPublishingAdapter } from './csdn-publishing-adapter'
import { ZhihuPublishingAdapter, ZHIHU_MANAGEMENT_URL } from './zhihu-publishing-adapter'
import { PublishingDocumentGenerationTracker } from './publishing-document-generation'
import type {
  PublishingDraftListProbe,
  PublishingPageProbe,
  PublishingPlatformId,
} from './publishing-page-types'

export type PublishingBodyVerifyResult = Awaited<ReturnType<CsdnPublishingAdapter['verifyBody']>>

export interface PublishingAdapterLike {
  documentGeneration(page: Page): number
  probe(
    page: Page,
    fields?: ArticlePublishingState['fields'],
    draftId?: string,
    assets?: readonly BilibiliImageSource[],
  ): Promise<PublishingPageProbe>
  probeDraftList(page: Page): Promise<PublishingDraftListProbe>
  verifyBody(
    page: Page,
    html: string,
    assets?: readonly BilibiliImageSource[],
  ): Promise<PublishingBodyVerifyResult>
}

interface RegisteredPlatformAdapter {
  probe(
    page: Page,
    fields?: ArticlePublishingState['fields'],
    draftId?: string,
    assets?: readonly BilibiliImageSource[],
  ): Promise<PublishingPageProbe>
  probeDraftList(page: Page): Promise<PublishingDraftListProbe>
  verifyBody(
    page: Page,
    html: string,
    assets?: readonly BilibiliImageSource[],
  ): Promise<PublishingBodyVerifyResult>
}

export class PublishingAdapterRegistry {
  private readonly adapters: Readonly<Record<PublishingPlatformId, RegisteredPlatformAdapter>>

  constructor(overrides?: Partial<Record<PublishingPlatformId, RegisteredPlatformAdapter>>) {
    const bilibili = new BilibiliPublishingAdapter()
    const toutiao = new ToutiaoPublishingAdapter()
    const weibo = new WeiboPublishingAdapter()
    const jike = new JikePublishingAdapter()
    const xiaohongshu = new XiaohongshuPublishingAdapter()
    const juejin = new JuejinPublishingAdapter()
    const csdn = new CsdnPublishingAdapter()
    const zhihu = new ZhihuPublishingAdapter()

    this.adapters = {
      bilibili: overrides?.bilibili ?? {
        probe: (page, _fields, _draftId, assets = []) => bilibili.probe(page, assets),
        probeDraftList: (page) => bilibili.probeDraftList(page),
        verifyBody: (page, html, assets = []) => bilibili.verifyBody(page, html, assets),
      },
      toutiao: overrides?.toutiao ?? {
        probe: (page, fields) => toutiao.probe(page, fields),
        probeDraftList: (page) => toutiao.probeDraftList(page),
        verifyBody: (page, html) => toutiao.verifyBody(page, html),
      },
      weibo: overrides?.weibo ?? {
        probe: (page) => weibo.probe(page),
        probeDraftList: (page) => weibo.probeDraftList(page),
        verifyBody: (page, html) => weibo.verifyBody(page, html),
      },
      jike: overrides?.jike ?? {
        probe: (page) => jike.probe(page),
        probeDraftList: (page) => jike.probeDraftList(page),
        verifyBody: (page, html) => jike.verifyBody(page, html),
      },
      xiaohongshu: overrides?.xiaohongshu ?? {
        probe: (page) => xiaohongshu.probe(page),
        probeDraftList: (page) => xiaohongshu.probeDraftList(page),
        verifyBody: (page, html) => xiaohongshu.verifyBody(page, html),
      },
      juejin: overrides?.juejin ?? {
        probe: (page, fields, draftId) => juejin.probe(page, fields, draftId),
        probeDraftList: (page) => juejin.probeDraftList(page),
        verifyBody: (page, html) => juejin.verifyBody(page, html),
      },
      zhihu: overrides?.zhihu ?? {
        probe: (page) => zhihu.probe(page),
        probeDraftList: (page) => zhihu.probeDraftList(page),
        verifyBody: (page, html) => zhihu.verifyBody(page, html),
      },
      csdn: overrides?.csdn ?? {
        probe: (page) => csdn.probe(page),
        probeDraftList: (page) => csdn.probeDraftList(page),
        verifyBody: (page, html) => csdn.verifyBody(page, html),
      },
    }
  }

  get(adapterId: PublishingPlatformId): RegisteredPlatformAdapter {
    return this.adapters[adapterId]
  }

  /** Step 1a preserves legacy URL fallback to CSDN; Step 1b removes implicit fallback. */
  resolvePlatformIdForPage(page: Page): PublishingPlatformId {
    const url = new URL(page.url())
    if (url.origin === 'https://t.bilibili.com') return 'bilibili'
    if (
      ['https://mp.toutiao.com', 'https://www.toutiao.com', 'https://toutiao.com'].includes(
        url.origin,
      )
    )
      return 'toutiao'
    if (url.origin === 'https://weibo.com') return 'weibo'
    if (url.origin === 'https://web.okjike.com') return 'jike'
    if (['creator.xiaohongshu.com', 'www.xiaohongshu.com'].includes(url.hostname))
      return 'xiaohongshu'
    if (url.hostname === 'juejin.cn') return 'juejin'
    return url.hostname.endsWith('.zhihu.com') ? 'zhihu' : 'csdn'
  }

  forPage(page: Page): RegisteredPlatformAdapter {
    return this.get(this.resolvePlatformIdForPage(page))
  }
}

export class PublishingAdapter implements PublishingAdapterLike {
  private readonly documentTracker = new PublishingDocumentGenerationTracker()

  constructor(private readonly registry = new PublishingAdapterRegistry()) {}

  get(adapterId: PublishingPlatformId): RegisteredPlatformAdapter {
    return this.registry.get(adapterId)
  }

  documentGeneration(page: Page): number {
    return this.documentTracker.getGeneration(page)
  }

  probe(
    page: Page,
    fields?: ArticlePublishingState['fields'],
    draftId?: string,
    assets: readonly BilibiliImageSource[] = [],
  ): Promise<PublishingPageProbe> {
    return this.registry.forPage(page).probe(page, fields, draftId, assets)
  }

  probeDraftList(page: Page): Promise<PublishingDraftListProbe> {
    return this.registry.forPage(page).probeDraftList(page)
  }

  verifyBody(
    page: Page,
    html: string,
    assets: readonly BilibiliImageSource[] = [],
  ): Promise<PublishingBodyVerifyResult> {
    return this.registry.forPage(page).verifyBody(page, html, assets)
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
