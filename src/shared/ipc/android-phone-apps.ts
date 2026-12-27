/**
 * 手机投递支持的 App 目录：平台 id ↔ Android 包名 ↔ 中文名。
 *
 * 只列出包名已查证的官方客户端。主进程用它判断「已安装的受支持 App」、
 * 核对 App 与账号网站属于同一平台，并作为进入设备 shell 的包名白名单。
 */
export const PHONE_DELIVERY_MAX_FILES = 20
export const PHONE_DELIVERY_MAX_BYTES = 50 * 1024 * 1024

export const PHONE_APP_CATALOG = [
  {
    platform: 'zhihu',
    packageName: 'com.zhihu.android',
    label: '知乎',
    aliases: [],
    domains: ['zhihu.com'],
  },
  {
    platform: 'csdn',
    packageName: 'net.csdn.csdnplus',
    label: 'CSDN',
    aliases: [],
    domains: ['csdn.net'],
  },
  {
    platform: 'juejin',
    packageName: 'com.daimajia.gold',
    label: '掘金',
    aliases: ['稀土掘金'],
    domains: ['juejin.cn'],
  },
  {
    platform: 'weibo',
    packageName: 'com.sina.weibo',
    label: '微博',
    aliases: ['新浪微博'],
    domains: ['weibo.com', 'weibo.cn'],
  },
  {
    platform: 'toutiao',
    packageName: 'com.ss.android.article.news',
    label: '今日头条',
    aliases: ['头条'],
    domains: ['toutiao.com'],
  },
  {
    platform: 'bilibili',
    packageName: 'tv.danmaku.bili',
    label: '哔哩哔哩',
    aliases: ['B站', 'bilibili'],
    domains: ['bilibili.com'],
  },
  {
    platform: 'jike',
    packageName: 'com.ruguoapp.jike',
    label: '即刻',
    aliases: [],
    domains: ['okjike.com'],
  },
  {
    platform: 'xiaohongshu',
    packageName: 'com.xingin.xhs',
    label: '小红书',
    aliases: [],
    domains: ['xiaohongshu.com'],
    /** Studio 禁止小红书自动化投稿：只允许传送素材、打开 App 和本人操作。 */
    manualOnly: true,
  },
  {
    platform: 'douyin',
    packageName: 'com.ss.android.ugc.aweme',
    label: '抖音',
    aliases: [],
    domains: ['douyin.com'],
  },
] as const

export type PhoneAppEntry = (typeof PHONE_APP_CATALOG)[number]
export type PhoneAppPlatform = PhoneAppEntry['platform']
export type PhoneAppPackage = PhoneAppEntry['packageName']

export const PHONE_APP_PLATFORMS = PHONE_APP_CATALOG.map((item) => item.platform) as [
  PhoneAppPlatform,
  ...PhoneAppPlatform[],
]
export const PHONE_APP_PACKAGES = PHONE_APP_CATALOG.map((item) => item.packageName) as [
  PhoneAppPackage,
  ...PhoneAppPackage[],
]

export function phoneAppByPackage(packageName: string): PhoneAppEntry | null {
  return PHONE_APP_CATALOG.find((item) => item.packageName === packageName) ?? null
}

export function phoneAppByPlatform(platform: string): PhoneAppEntry | null {
  return PHONE_APP_CATALOG.find((item) => item.platform === platform) ?? null
}

export function isPhoneAppManualOnly(app: PhoneAppEntry): boolean {
  return 'manualOnly' in app && app.manualOnly === true
}

/** 账号网站 origin → 平台；按域名后缀精确判断，识别不了返回 null。 */
export function phonePlatformForOrigin(origin: string): PhoneAppPlatform | null {
  let host = ''
  try {
    host = new URL(origin).hostname.toLowerCase()
  } catch {
    return null
  }
  const app = PHONE_APP_CATALOG.find((item) =>
    item.domains.some((domain) => host === domain || host.endsWith('.' + domain)),
  )
  return app?.platform ?? null
}

/**
 * 旧版自由文本 App 名称迁移：只接受与中文名、常用别名或包名完全一致的名称，
 * 不做模糊匹配；匹配不到由用户重新选择。
 */
export function phoneAppForLegacyName(name: string): PhoneAppEntry | null {
  const value = name.trim().toLowerCase()
  if (!value) return null
  return (
    PHONE_APP_CATALOG.find(
      (item) =>
        item.label.toLowerCase() === value ||
        item.packageName === value ||
        (item.aliases as readonly string[]).some((alias) => alias.toLowerCase() === value),
    ) ?? null
  )
}

export function isPhoneDeliveryImage(path: string) {
  return /\.(png|jpe?g|gif|webp|bmp|heic)$/iu.test(path)
}
