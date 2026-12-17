import { describe, expect, it } from 'vitest'
import {
  getBrowserEnvironmentLabel,
  inferWebResourceDisplayName,
  normalizeBrowserZoomPercent,
  shouldQueueBrowserAddressNavigation,
  shouldNavigateBrowserAddress,
  usesTwoRowBrowserToolbar,
} from './BrowserToolbar'

describe('shouldNavigateBrowserAddress', () => {
  it('submits an ordinary Enter key', () => {
    expect(
      shouldNavigateBrowserAddress({
        key: 'Enter',
        nativeIsComposing: false,
        compositionActive: false,
      }),
    ).toBe(true)
  })

  it('does not submit the Enter used to confirm an IME composition', () => {
    expect(
      shouldNavigateBrowserAddress({
        key: 'Enter',
        nativeIsComposing: true,
        compositionActive: true,
      }),
    ).toBe(false)
    expect(
      shouldQueueBrowserAddressNavigation({
        key: 'Enter',
        nativeIsComposing: true,
        compositionActive: true,
      }),
    ).toBe(true)
  })

  it('keeps the composition guard when Chromium reports a stale native flag', () => {
    expect(
      shouldNavigateBrowserAddress({
        key: 'Enter',
        nativeIsComposing: false,
        compositionActive: true,
      }),
    ).toBe(false)
  })

  it('ignores non-submit keys', () => {
    expect(
      shouldNavigateBrowserAddress({
        key: 'a',
        nativeIsComposing: false,
        compositionActive: false,
      }),
    ).toBe(false)
    expect(
      shouldQueueBrowserAddressNavigation({
        key: 'a',
        nativeIsComposing: true,
        compositionActive: true,
      }),
    ).toBe(false)
  })
})

describe('getBrowserEnvironmentLabel', () => {
  it('distinguishes ordinary browsing, new accounts, and saved accounts', () => {
    expect(getBrowserEnvironmentLabel({ title: '浏览器', browserProfile: null })).toBe(
      '当前页面暂不可保存账号',
    )
    expect(
      getBrowserEnvironmentLabel({
        title: '登录页',
        browserProfile: 'draft-profile',
        webResourceDraftRef: { draftId: 'draft-1' },
      }),
    ).toBe('普通浏览器 · 登录可保存')
    expect(
      getBrowserEnvironmentLabel({
        title: '百度资源平台',
        browserProfile: 'account-profile',
        webResourceRef: { accountId: 'account-1' },
      }),
    ).toBe('账号 · 百度资源平台')
    expect(
      getBrowserEnvironmentLabel(
        {
          title: '百度资源平台',
          browserProfile: 'account-profile',
          webResourceRef: { accountId: 'account-1' },
        },
        '运营账号 A',
      ),
    ).toBe('账号 · 运营账号 A')
    expect(
      getBrowserEnvironmentLabel({
        title: '坏状态',
        browserProfile: null,
        webResourceRef: { accountId: 'account-without-profile' },
      }),
    ).toBe('环境异常')
  })
})

describe('saving the current ordinary browser', () => {
  it('infers a useful account label without changing the current page', () => {
    expect(
      inferWebResourceDisplayName({
        title: '浏览器',
        url: 'https://www.example.com/account',
        urlInput: 'https://www.example.com/account',
      }),
    ).toBe('example.com')
  })
})

describe('normalizeBrowserZoomPercent', () => {
  it('accepts a plain percentage or a trailing percent sign', () => {
    expect(normalizeBrowserZoomPercent('125')).toBe(125)
    expect(normalizeBrowserZoomPercent(' 80% ')).toBe(80)
  })

  it('clamps manual zoom to the browser contract range', () => {
    expect(normalizeBrowserZoomPercent('10')).toBe(30)
    expect(normalizeBrowserZoomPercent('500')).toBe(300)
  })

  it('rejects empty and malformed input instead of changing zoom', () => {
    expect(normalizeBrowserZoomPercent('')).toBeNull()
    expect(normalizeBrowserZoomPercent('100px')).toBeNull()
  })
})

describe('browser toolbar placement', () => {
  it.each([
    [true, false, false],
    [false, false, true],
    [true, true, true],
    [false, true, true],
  ])('compact setting %s, split %s → twoRow %s', (autoHide, split, twoRow) => {
    expect(usesTwoRowBrowserToolbar(autoHide, split)).toBe(twoRow)
  })
})
