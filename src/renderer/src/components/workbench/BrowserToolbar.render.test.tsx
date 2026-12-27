// @vitest-environment jsdom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserTabState } from '../../stores/browser-store'
import { useBrowserAddressBarStore } from '../../features/browser/browser-address-bar-store'
import { useBrowserFindStore } from '../../features/browser/browser-find-store'
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import { useSettingsStore } from '../../stores/settings-store'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import type { Tab } from '../../types'
import { BrowserToolbar } from './BrowserToolbar'

vi.mock('../common/FloatingSurface', () => ({
  FloatingSurface: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? children : null,
}))

function createBrowserState(patch: Partial<BrowserTabState> = {}): BrowserTabState {
  return {
    url: 'https://example.com/docs',
    urlInput: 'https://example.com/docs',
    title: 'Example Docs',
    faviconUrl: null,
    viewMode: 'desktop',
    zoomMode: 'manual',
    zoomFactor: 1,
    history: ['https://example.com/docs'],
    historyIndex: 0,
    ready: true,
    navigation: null,
    ...patch,
  }
}

function createBrowserTab(patch: Partial<Tab> = {}): Tab {
  return {
    id: 'web-1',
    type: 'browser',
    title: 'Example Docs',
    icon: '',
    browserProfile: null,
    ...patch,
  }
}

function expectEveryButtonLabelled(html: string): void {
  const buttons = html.match(/<button\b[^>]*>/g) ?? []
  expect(buttons.length).toBeGreaterThan(0)
  for (const tag of buttons) {
    expect(tag).toMatch(/\btitle="[^"]+"/)
    expect(tag).toMatch(/\baria-label="[^"]+"/)
  }
}

afterEach(() => {
  // Server rendering reads each store's initial state.
  Object.assign(useBrowserFindStore.getInitialState(), { sessions: {} })
  Object.assign(useBrowserAddressBarStore.getInitialState(), { pages: {} })
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS } })
  useBrowserTaskStore.setState({ tasks: {} })
  vi.unstubAllGlobals()
})

describe('BrowserToolbar PageBar mode', () => {
  it('renders PageBar at 100% zoom without zoom percentage button and orders right actions cleanly', () => {
    vi.stubGlobal('React', React)
    const html = renderToStaticMarkup(
      <BrowserToolbar
        tabId="web-1"
        tab={createBrowserTab()}
        browserState={createBrowserState({ zoomFactor: 1 })}
        onUrlInputChange={vi.fn()}
        onNavigate={vi.fn()}
        onOpenUrl={vi.fn()}
      />,
    )

    expect(html).toContain('role="toolbar" aria-label="本页栏"')
    expect(html).toContain('browser-page-bar')
    expect(html).not.toContain('browser-zoom-summary')

    const clearCacheIdx = html.indexOf('browser-clear-cache-button')
    const bookmarkIdx = html.indexOf('browser-bookmark-button')
    const downloadsIdx = html.indexOf('browser-downloads-button')
    const accountIdx = html.indexOf('browser-account-button')
    const moreIdx = html.indexOf('browser-more-button')
    expect(clearCacheIdx).toBe(-1)
    expect(html).toContain('复制当前网址')
    expect(bookmarkIdx).toBeGreaterThan(-1)
    expect(downloadsIdx).toBeGreaterThan(bookmarkIdx)
    expect(accountIdx).toBeGreaterThan(downloadsIdx)
    const moonIdx = html.indexOf('browser-night-mode-button')
    expect(moonIdx).toBeGreaterThan(accountIdx)
    expect(moreIdx).toBeGreaterThan(moonIdx)
    expect(html).toContain('aria-label="开启网页夜览" aria-pressed="false"')
    expectEveryButtonLabelled(html)
  })

  it('places zoom percentage before bookmark, downloads, account, and more when zoom is not 100%', () => {
    vi.stubGlobal('React', React)
    const html = renderToStaticMarkup(
      <BrowserToolbar
        tabId="web-1"
        tab={createBrowserTab()}
        browserState={createBrowserState({ zoomFactor: 1.25 })}
        onUrlInputChange={vi.fn()}
        onNavigate={vi.fn()}
        onOpenUrl={vi.fn()}
      />,
    )

    expect(html).toContain('125%')
    const zoomIdx = html.indexOf('browser-zoom-summary')
    const bookmarkIdx = html.indexOf('browser-bookmark-button')
    const downloadsIdx = html.indexOf('browser-downloads-button')
    const accountIdx = html.indexOf('browser-account-button')
    const moreIdx = html.indexOf('browser-more-button')
    expect(zoomIdx).toBeGreaterThan(-1)
    expect(bookmarkIdx).toBeGreaterThan(zoomIdx)
    expect(downloadsIdx).toBeGreaterThan(bookmarkIdx)
    expect(accountIdx).toBeGreaterThan(downloadsIdx)
    expect(moreIdx).toBeGreaterThan(accountIdx)
    expectEveryButtonLabelled(html)
  })

  it('always renders 保存账号 text in draft login mode and marks loading state on PageBar', () => {
    vi.stubGlobal('React', React)
    useBrowserAddressBarStore.getState().applyPageSignals('web-draft', { loading: true })
    Object.assign(useBrowserAddressBarStore.getInitialState(), {
      pages: useBrowserAddressBarStore.getState().pages,
    })
    const html = renderToStaticMarkup(
      <BrowserToolbar
        tabId="web-draft"
        tab={createBrowserTab({
          id: 'web-draft',
          browserProfile: 'draft-profile-1',
          webResourceDraftRef: { draftId: 'draft-1' },
        })}
        browserState={createBrowserState()}
        onUrlInputChange={vi.fn()}
        onNavigate={vi.fn()}
        onOpenUrl={vi.fn()}
      />,
    )

    expect(html).toContain('browser-page-bar is-loading')
    expect(html).toContain('停止加载网页')
    expect(html).toContain('data-mode="account-draft"')
    expect(html).toContain('<span>保存账号</span>')
    expectEveryButtonLabelled(html)
  })

  it.each(['running', 'paused', 'cancelled'] as const)(
    'shows only live task actions for %s',
    (status) => {
      vi.stubGlobal('React', React)
      useBrowserTaskStore.getState().upsertTask({
        id: 'run',
        tabId: 'web-1',
        goal: 'test',
        status,
        startedAt: 1,
        downloadIds: [],
      })
      const html = renderToStaticMarkup(
        <BrowserToolbar
          tabId="web-1"
          tab={createBrowserTab()}
          browserState={createBrowserState()}
          onUrlInputChange={vi.fn()}
          onNavigate={vi.fn()}
          onOpenUrl={vi.fn()}
        />,
      )
      expect(html.includes('终止网页任务')).toBe(status !== 'cancelled')
      expect(html.includes('继续任务')).toBe(status === 'paused')
      expect(html.includes('暂停任务')).toBe(status === 'running')
      expect(html.includes('复制当前网址')).toBe(status === 'cancelled')
      expectEveryButtonLabelled(html)
    },
  )

  it('replaces the address field in-place with the find bar when find session is open', () => {
    vi.stubGlobal('React', React)
    Object.assign(useBrowserFindStore.getInitialState(), {
      sessions: {
        'web-1': {
          open: true,
          query: '测试',
          activeMatchOrdinal: 1,
          matches: 3,
          requestToken: null,
          runtimeGeneration: null,
          error: null,
        },
      },
    })
    const html = renderToStaticMarkup(
      <BrowserToolbar
        tabId="web-1"
        tab={createBrowserTab()}
        browserState={createBrowserState()}
        onUrlInputChange={vi.fn()}
        onNavigate={vi.fn()}
        onOpenUrl={vi.fn()}
      />,
    )

    expect(html).toContain('browser-find-bar')
    expect(html).toContain('1/3')
    expect(html).not.toContain('browser-address-field')
    expectEveryButtonLabelled(html)
  })

  it('keeps compact=true shell empty when stripSlot is not mounted so single-row mode does not flash PageBar', () => {
    vi.stubGlobal('React', React)
    const html = renderToStaticMarkup(
      <BrowserToolbar
        tabId="web-1"
        tab={createBrowserTab()}
        browserState={createBrowserState()}
        compact
        stripSlot={null}
        onUrlInputChange={vi.fn()}
        onNavigate={vi.fn()}
        onOpenUrl={vi.fn()}
      />,
    )

    expect(html).toBe('<div class="browser-toolbar-shell compact"></div>')
  })
})

it('toggles the global preference from the toolbar, narrow menu and display panel', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', {
    browser: { onDownloadChanged: () => vi.fn(), listDownloads: async () => [] },
  })
  let resize!: (width: number) => void
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
        resize = (width) => callback([{ contentRect: { width } }])
      }
      observe() {}
      disconnect() {}
    },
  )
  const updateSettings = vi.fn(async (partial: Partial<typeof DEFAULT_SETTINGS>) => {
    useSettingsStore.setState(({ settings }) => ({ settings: { ...settings, ...partial } }))
    return true
  })
  const original = useSettingsStore.getState().updateSettings
  useSettingsStore.setState({ updateSettings })
  const container = document.createElement('div')
  const root = createRoot(container)
  const button = (selector: string) => container.querySelector<HTMLButtonElement>(selector)
  const moon = () => button('.browser-page-bar .browser-night-mode-button')
  const click = async (node: HTMLButtonElement | null) => {
    expect(node).not.toBeNull()
    await React.act(async () => {
      node!.click()
    })
  }
  try {
    await React.act(async () =>
      root.render(
        <BrowserToolbar
          tabId="web-1"
          tab={createBrowserTab()}
          browserState={createBrowserState()}
          onUrlInputChange={vi.fn()}
          onNavigate={vi.fn()}
          onOpenUrl={vi.fn()}
        />,
      ),
    )
    await React.act(async () => resize(541))
    await click(moon())
    expect(updateSettings).toHaveBeenCalledWith({ browserNightMode: true })
    expect(moon()?.title).toBe('关闭网页夜览')
    expect(moon()?.getAttribute('aria-pressed')).toBe('true')
    expect(moon()?.classList.contains('active')).toBe(true)
    for (const width of [541, 540]) {
      await React.act(async () => resize(width))
      expect(!!moon()).toBe(width > 540)
      if (!button('.browser-options-panel')) await click(button('.browser-more-button'))
      const item = button('.browser-options-panel .browser-night-mode-button')
      expect(!!item).toBe(width <= 540)
      if (item) await click(item)
      await click(
        [...container.querySelectorAll('button')].find((b) =>
          b.textContent?.includes('显示与设备'),
        )!,
      )
      const display = button('.browser-options-panel .browser-night-mode-button')
      expect(display?.textContent).toContain('网页夜览')
      await click(display)
      await click(button('.browser-more-button'))
    }
    expect(updateSettings.mock.calls.map(([patch]) => patch.browserNightMode)).toEqual([
      true,
      false,
      true,
      false,
    ])
  } finally {
    await React.act(async () => root.unmount())
    useSettingsStore.setState({ updateSettings: original })
  }
})
