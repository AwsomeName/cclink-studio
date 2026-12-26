import type { PublishingPlatformId } from '../publishing-page-types'
import type { PlatformPublishingAdapter, PublicationReceipt } from '../publishing-platform-contract'
import { BilibiliPlatformAdapter } from './bilibili/bilibili-adapter'
import { CsdnPlatformAdapter } from './csdn/csdn-adapter'
import { JikePlatformAdapter } from './jike/jike-adapter'
import { JuejinPlatformAdapter } from './juejin/juejin-adapter'
import { ToutiaoPlatformAdapter } from './toutiao/toutiao-adapter'
import { WeiboPlatformAdapter } from './weibo/weibo-adapter'
import { ZhihuPlatformAdapter } from './zhihu/zhihu-adapter'

export const PACK_API_VERSION = 1 as const

export const ACTIVE_PACK_PLATFORM_IDS: readonly PublishingPlatformId[] = [
  'bilibili',
  'toutiao',
  'weibo',
  'jike',
  'juejin',
  'zhihu',
  'csdn',
] as const

export interface PlatformAdapterPackExports {
  readonly apiVersion: typeof PACK_API_VERSION
  readonly platforms: readonly PublishingPlatformId[]
  readonly adapters: Partial<
    Record<PublishingPlatformId, PlatformPublishingAdapter<PublicationReceipt>>
  >
}

export function createPlatformAdapterPack(): PlatformAdapterPackExports {
  return {
    apiVersion: PACK_API_VERSION,
    platforms: ACTIVE_PACK_PLATFORM_IDS,
    adapters: {
      bilibili: new BilibiliPlatformAdapter(),
      toutiao: new ToutiaoPlatformAdapter(),
      weibo: new WeiboPlatformAdapter(),
      jike: new JikePlatformAdapter(),
      juejin: new JuejinPlatformAdapter(),
      zhihu: new ZhihuPlatformAdapter(),
      csdn: new CsdnPlatformAdapter(),
    },
  }
}
