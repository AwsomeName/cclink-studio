// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
const button = (text: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!
const click = async (text: string) => {
  await act(async () => button(text).click())
}

import { BrowserSettings } from './BrowserSettings'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import { BROWSER_SEARCH_ENGINES } from '@shared/settings-constants'
it('搜索引擎随设置重绘，读取接管方式失败可重试，保存失败解锁', async () => {
  const read = vi.fn().mockRejectedValueOnce(Error('未就绪')).mockResolvedValue('legacy-cdp')
  vi.stubGlobal('cclinkStudio', {
    settings: {
      getActiveBrowserAutomationMode: read,
      getDownloadLocationStatus: async () => ({ mode: 'system' }),
    },
  })
  const update = vi.fn().mockRejectedValue(Error('写入失败'))
  for (const engine of BROWSER_SEARCH_ENGINES) {
    await act(async () =>
      root.render(
        <BrowserSettings
          settings={{ ...DEFAULT_SETTINGS, browserSearchEngine: engine }}
          onReset={vi.fn()}
          update={update}
        />,
      ),
    )
    expect(
      host.querySelector<HTMLSelectElement>('[data-setting-key=browserSearchEngine] select')?.value,
    ).toBe(engine)
  }
  await click('重试读取')
  expect(host.textContent).toContain('当前使用旧版 CDP')
  const select = host.querySelector<HTMLSelectElement>(
    '[data-setting-key=browserSearchEngine] select',
  )!
  await act(async () => {
    select.value = 'google'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(host.textContent).toContain('写入失败')
  expect(select.matches(':disabled')).toBe(false)
})

import { useSettingsStore } from '../../stores/settings-store'
it('选择文件夹后离开页面也能同步目录，保留其他刚更新的设置', async () => {
  let finish!: () => void
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, downloadLocationMode: 'system' } })
  vi.stubGlobal('cclinkStudio', {
    settings: {
      getActiveBrowserAutomationMode: async () => 'on-demand',
      getDownloadLocationStatus: async () => ({ mode: 'system' }),
      chooseDownloadDirectory: () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              success: true,
              settings: {
                ...DEFAULT_SETTINGS,
                customDownloadDirectory: '/new',
                downloadLocationMode: 'custom',
              },
            })
        }),
    },
  })
  function Current() {
    const settings = useSettingsStore((s) => s.settings)
    return (
      <p>
        {settings.customDownloadDirectory} · {settings.browserSearchEngine}
      </p>
    )
  }
  await act(async () =>
    root.render(<BrowserSettings settings={DEFAULT_SETTINGS} update={vi.fn()} onReset={vi.fn()} />),
  )
  await click('选择自定义文件夹…')
  await act(async () => root.render(<Current />))
  act(() =>
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, browserSearchEngine: 'google' } }),
  )
  await act(async () => finish())
  expect(host.textContent).toBe('/new · google')
})

it('下载目录同步后不会将旧目录显示为已验证，浏览器单项重置失败留在原卡片', async () => {
  const settings = {
    ...DEFAULT_SETTINGS,
    downloadLocationMode: 'custom' as const,
    customDownloadDirectory: '/old',
    browserAddressBarAutoHide: !DEFAULT_SETTINGS.browserAddressBarAutoHide,
  }
  useSettingsStore.setState({ settings })
  const getDownloadLocationStatus = vi
    .fn()
    .mockResolvedValueOnce({ mode: 'custom', customDirectoryLabel: '/old' })
    .mockImplementation(() => new Promise(() => {}))
  vi.stubGlobal('cclinkStudio', {
    settings: {
      getActiveBrowserAutomationMode: async () => 'on-demand',
      getDownloadLocationStatus,
      resetKey: async () => ({ success: false, error: '地址栏恢复失败' }),
    },
  })
  await act(async () =>
    root.render(<BrowserSettings settings={settings} update={vi.fn()} onReset={vi.fn()} />),
  )
  expect(host.textContent).toContain('/old')
  act(() =>
    useSettingsStore.setState({ settings: { ...settings, customDownloadDirectory: '/new' } }),
  )
  expect(host.textContent).not.toContain('/old')
  expect(button('在 Finder 中打开').disabled).toBe(true)
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[data-setting-key=browserAddressBarAutoHide] .settings-reset-setting',
      )!
      .click(),
  )
  expect(host.querySelector('[role=alert]')?.textContent).toContain('地址栏恢复失败')
})
