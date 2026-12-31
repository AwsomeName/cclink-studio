import { describe, it, expect, beforeEach } from 'vitest'
import { persistedBrowserTab, useBrowserStore, type BrowserTabState } from './browser-store'

function browserTab(url = 'https://www.baidu.com'): BrowserTabState {
  return {
    url,
    urlInput: url,
    title: null,
    faviconUrl: null,
    viewMode: 'desktop',
    zoomMode: 'fit',
    zoomFactor: 1,
    history: [url],
    historyIndex: 0,
    ready: false,
  }
}

beforeEach(() => {
  useBrowserStore.setState({
    // 重置为单种子浏览器 Tab
    tabs: { browser: browserTab() },
    bookmarks: [],
  })
})

describe('useBrowserStore', () => {
  describe('ensureTab', () => {
    it('已存在则返回现有状态，不覆盖', () => {
      const existing = useBrowserStore.getState().ensureTab('browser')
      expect(existing.url).toBe('https://www.baidu.com')
    })

    it('keeps an about:blank tab address empty for immediate paste', () => {
      const tab = useBrowserStore.getState().ensureTab('blank-browser', 'about:blank')

      expect(tab.url).toBe('about:blank')
      expect(tab.urlInput).toBe('')

      useBrowserStore.getState().setUrl('blank-browser', 'about:blank')
      expect(useBrowserStore.getState().tabs['blank-browser'].urlInput).toBe('')
    })

    it('不存在则用默认值创建（指定 initialUrl）', () => {
      const tab = useBrowserStore.getState().ensureTab('tab-2', 'https://github.com')
      expect(tab.url).toBe('https://github.com')
      expect(tab.viewMode).toBe('desktop')
      expect(tab.ready).toBe(false)
      expect(useBrowserStore.getState().tabs['tab-2'].url).toBe('https://github.com')
    })
  })

  describe('setUrl', () => {
    it('同时更新 url 和 urlInput', () => {
      useBrowserStore.getState().setUrl('browser', 'https://google.com')
      const tab = useBrowserStore.getState().tabs['browser']
      expect(tab.url).toBe('https://google.com')
      expect(tab.urlInput).toBe('https://google.com')
    })

    it('同步导航栈', () => {
      useBrowserStore.getState().setUrl('browser', 'https://github.com', {
        history: ['https://a.com', 'https://github.com'],
        historyIndex: 1,
      })
      const tab = useBrowserStore.getState().tabs['browser']
      expect(tab.history).toEqual(['https://a.com', 'https://github.com'])
      expect(tab.historyIndex).toBe(1)
    })
  })

  describe('setUrlInput', () => {
    it('只更新 urlInput，不影响 url', () => {
      useBrowserStore.getState().setUrlInput('browser', 'https://google.com/search')
      const tab = useBrowserStore.getState().tabs['browser']
      expect(tab.urlInput).toBe('https://google.com/search')
      expect(tab.url).toBe('https://www.baidu.com')
    })
  })

  describe('address being typed', () => {
    it('同一页面重复上报网址时不冲掉正在输入的内容', () => {
      const store = useBrowserStore.getState()
      store.setUrlInput('browser', 'https://typing.example')
      store.setUrl('browser', 'https://www.baidu.com')
      expect(useBrowserStore.getState().tabs.browser.urlInput).toBe('https://typing.example')
    })

    it('页面真的跳到新网址、或网址已提交后，地址栏照常刷新', () => {
      const store = useBrowserStore.getState()
      store.setUrlInput('browser', 'https://typing.example')
      store.setUrl('browser', 'https://moved.example/')
      expect(useBrowserStore.getState().tabs.browser.urlInput).toBe('https://moved.example/')

      store.setUrlInput('browser', 'https://redirects-back.example')
      store.beginNavigation('browser', 'https://redirects-back.example')
      store.setUrl('browser', 'https://moved.example/')
      expect(useBrowserStore.getState().tabs.browser.urlInput).toBe('https://moved.example/')
    })
  })

  describe('address navigation feedback', () => {
    it('keeps the submitted address pending until the matching navigation completes', () => {
      useBrowserStore.getState().beginNavigation('browser', 'https://example.com')
      expect(useBrowserStore.getState().tabs.browser.navigation).toEqual({
        targetUrl: 'https://example.com',
        status: 'loading',
        error: null,
      })

      useBrowserStore.getState().setUrl('browser', 'https://example.com')
      expect(useBrowserStore.getState().tabs.browser.navigation?.status).toBe('loading')

      useBrowserStore.getState().completeNavigation('browser', 'https://example.com')
      expect(useBrowserStore.getState().tabs.browser.navigation).toBeNull()
    })

    it('preserves a failure that arrives after the matching URL event', () => {
      useBrowserStore.getState().beginNavigation('browser', 'https://invalid.example')
      useBrowserStore.getState().setUrl('browser', 'https://invalid.example')
      useBrowserStore
        .getState()
        .failNavigation('browser', 'https://invalid.example', 'ERR_NAME_NOT_RESOLVED')

      expect(useBrowserStore.getState().tabs.browser.navigation).toEqual({
        targetUrl: 'https://invalid.example',
        status: 'failed',
        error: 'ERR_NAME_NOT_RESOLVED',
      })
    })

    it('keeps a failed target retryable and can return to the last real URL', () => {
      useBrowserStore.getState().beginNavigation('browser', 'https://invalid.example')
      useBrowserStore
        .getState()
        .failNavigation('browser', 'https://invalid.example', 'ERR_NAME_NOT_RESOLVED')
      expect(useBrowserStore.getState().tabs.browser.navigation).toMatchObject({
        status: 'failed',
        error: 'ERR_NAME_NOT_RESOLVED',
      })

      useBrowserStore.getState().clearNavigation('browser')
      expect(useBrowserStore.getState().tabs.browser.navigation).toBeNull()
      expect(useBrowserStore.getState().tabs.browser.urlInput).toBe('https://www.baidu.com')
    })

    it('ignores a stale failure from a superseded navigation', () => {
      useBrowserStore.getState().beginNavigation('browser', 'https://second.example')
      useBrowserStore.getState().failNavigation('browser', 'https://first.example', 'stale failure')

      expect(useBrowserStore.getState().tabs.browser.navigation?.targetUrl).toBe(
        'https://second.example',
      )
      expect(useBrowserStore.getState().tabs.browser.navigation?.status).toBe('loading')
    })

    it('ignores a stale completion from a superseded navigation', () => {
      useBrowserStore.getState().beginNavigation('browser', 'https://second.example')
      useBrowserStore.getState().completeNavigation('browser', 'https://first.example')

      expect(useBrowserStore.getState().tabs.browser.navigation?.targetUrl).toBe(
        'https://second.example',
      )
      useBrowserStore.getState().completeNavigation('browser', 'https://second.example')
      expect(useBrowserStore.getState().tabs.browser.navigation).toBeNull()
    })
  })

  describe('setViewState', () => {
    it('同步指定 Tab 的视图状态', () => {
      useBrowserStore.getState().setViewState('browser', {
        viewMode: 'mobile',
        zoomMode: 'manual',
        zoomFactor: 0.75,
      })
      const tab = useBrowserStore.getState().tabs['browser']
      expect(tab.viewMode).toBe('mobile')
      expect(tab.zoomMode).toBe('manual')
      expect(tab.zoomFactor).toBe(0.75)
    })
  })

  describe('page metadata', () => {
    it('同步指定页面的标题和 favicon', () => {
      useBrowserStore.getState().setPageMeta('browser', {
        title: '百度一下',
        faviconUrl: 'https://www.baidu.com/favicon.ico',
      })

      expect(useBrowserStore.getState().tabs.browser.title).toBe('百度一下')
      expect(useBrowserStore.getState().tabs.browser.faviconUrl).toBe(
        'https://www.baidu.com/favicon.ico',
      )
    })
  })

  describe('project bookmarks', () => {
    it('收藏按 URL 去重，并可移除', () => {
      const bookmark = {
        url: 'https://example.com',
        title: 'Example',
        faviconUrl: 'https://example.com/favicon.ico',
      }
      useBrowserStore.getState().addBookmark(bookmark)
      useBrowserStore.getState().addBookmark({ ...bookmark, title: 'Updated' })

      const [saved] = useBrowserStore.getState().bookmarks
      expect(useBrowserStore.getState().bookmarks).toHaveLength(1)
      expect(saved.title).toBe('Updated')

      useBrowserStore.getState().removeBookmark(saved.id)
      expect(useBrowserStore.getState().bookmarks).toEqual([])
    })

    it('恢复空项目时清空上一项目收藏和浏览器状态', () => {
      useBrowserStore.getState().addBookmark({
        url: 'https://project-a.example',
        title: 'Project A',
        faviconUrl: null,
      })

      useBrowserStore.getState().hydrateFromWorkspaceState({ tabs: {}, bookmarks: [] })

      expect(useBrowserStore.getState().tabs).toEqual({})
      expect(useBrowserStore.getState().bookmarks).toEqual([])
    })
  })

  describe('removeTab', () => {
    it('移除指定 Tab 状态', () => {
      useBrowserStore.getState().ensureTab('tab-2', 'https://github.com')
      useBrowserStore.getState().removeTab('tab-2')
      expect(useBrowserStore.getState().tabs['tab-2']).toBeUndefined()
    })
  })

  describe('setReady', () => {
    it('标记视图已创建', () => {
      useBrowserStore.getState().setReady('browser')
      expect(useBrowserStore.getState().tabs['browser'].ready).toBe(true)
    })
  })

  describe('hydrateFromWorkspaceState', () => {
    it('从工作台快照恢复多个浏览器实例和导航栈', () => {
      useBrowserStore.getState().hydrateFromWorkspaceState({
        tabs: {
          browser: browserTab('https://example.com'),
          'browser-2': {
            ...browserTab('https://cclink.studio'),
            viewMode: 'mobile',
            zoomMode: 'manual',
            zoomFactor: 0.8,
            history: ['https://a.test', 'https://cclink.studio'],
            historyIndex: 1,
            ready: true,
          },
        },
        bookmarks: [
          {
            id: 'saved-example',
            url: 'https://example.com',
            title: 'Example',
            faviconUrl: null,
            createdAt: 42,
          },
        ],
      })

      const state = useBrowserStore.getState()
      expect(Object.keys(state.tabs)).toEqual(['browser', 'browser-2'])
      expect(state.tabs['browser-2'].viewMode).toBe('mobile')
      expect(state.tabs['browser-2'].zoomMode).toBe('manual')
      expect(state.tabs['browser-2'].zoomFactor).toBe(0.8)
      expect(state.tabs['browser-2'].history).toEqual(['https://a.test', 'https://cclink.studio'])
      expect(state.tabs['browser-2'].historyIndex).toBe(1)
      expect(state.tabs['browser-2'].ready).toBe(false)
      expect(state.bookmarks).toEqual([
        {
          id: 'saved-example',
          url: 'https://example.com',
          title: 'Example',
          faviconUrl: null,
          createdAt: 42,
        },
      ])
    })

    it('恢复时钳制越界 historyIndex', () => {
      useBrowserStore.getState().hydrateFromWorkspaceState({
        tabs: {
          browser: {
            ...browserTab('https://example.com'),
            history: ['https://a.test', 'https://b.test'],
            historyIndex: 99,
          },
        },
      })

      expect(useBrowserStore.getState().tabs.browser.historyIndex).toBe(1)
    })
  })
})

it('工作空间切换与平时保存均不持久化导航确认和地址栏草稿', () => {
  const saved = browserTab()
  expect(
    persistedBrowserTab({
      ...saved,
      ready: true,
      addressDraft: true,
      urlConfirmed: true,
      navigation: null,
    }),
  ).toEqual(saved)
})
