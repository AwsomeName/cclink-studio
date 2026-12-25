import { describe, expect, it } from 'vitest'
import {
  isPhoneAppManualOnly,
  phoneAppByPackage,
  phoneAppForLegacyName,
  phonePlatformForOrigin,
  PHONE_APP_CATALOG,
} from './android-phone-apps'

describe('phone App catalog', () => {
  it('has unique platforms and package names', () => {
    const platforms = PHONE_APP_CATALOG.map((item) => item.platform)
    const packages = PHONE_APP_CATALOG.map((item) => item.packageName)
    expect(new Set(platforms).size).toBe(platforms.length)
    expect(new Set(packages).size).toBe(packages.length)
  })

  it('maps account websites to the same platform as the App', () => {
    expect(phonePlatformForOrigin('https://www.zhihu.com')).toBe('zhihu')
    expect(phonePlatformForOrigin('https://editor.csdn.net')).toBe('csdn')
    expect(phonePlatformForOrigin('https://www.bilibili.com')).toBe('bilibili')
    expect(phonePlatformForOrigin('https://m.weibo.cn')).toBe('weibo')
    expect(phonePlatformForOrigin('https://creator.douyin.com')).toBe('douyin')
    expect(phonePlatformForOrigin('https://web.okjike.com')).toBe('jike')
    expect(phonePlatformForOrigin('https://notzhihu.com')).toBeNull()
    expect(phonePlatformForOrigin('https://zhihu.com.evil.example')).toBeNull()
    expect(phonePlatformForOrigin('not a url')).toBeNull()
  })

  it('migrates legacy names only on exact matches', () => {
    expect(phoneAppForLegacyName(' 知乎 ')?.packageName).toBe('com.zhihu.android')
    expect(phoneAppForLegacyName('B站')?.platform).toBe('bilibili')
    expect(phoneAppForLegacyName('csdn')?.platform).toBe('csdn')
    expect(phoneAppForLegacyName('com.xingin.xhs')?.label).toBe('小红书')
    expect(phoneAppForLegacyName('知乎 App')).toBeNull()
    expect(phoneAppForLegacyName('小红')).toBeNull()
    expect(phoneAppForLegacyName('')).toBeNull()
  })

  it('marks Xiaohongshu as manual only', () => {
    expect(isPhoneAppManualOnly(phoneAppByPackage('com.xingin.xhs')!)).toBe(true)
    expect(isPhoneAppManualOnly(phoneAppByPackage('com.zhihu.android')!)).toBe(false)
  })
})
