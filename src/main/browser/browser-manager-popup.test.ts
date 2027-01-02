import { beforeEach, describe, expect, it, vi } from 'vitest'
import { onDemandAutomation } from '../playwright/browser-automation-mode'

const electronMocks = vi.hoisted(() => {
  type Listener = (...args: any[]) => void

  const makeSession = () => ({
    on: vi.fn(),
    removeListener: vi.fn(),
    cookies: {
      on: vi.fn(),
      flushStore: vi.fn().mockResolvedValue(undefined),
      set: vi.fn().mockResolvedValue(undefined),
      get: vi.fn().mockResolvedValue([]),
    },
    webRequest: {
      onBeforeSendHeaders: vi.fn(),
      onBeforeRedirect: vi.fn(),
      onCompleted: vi.fn(),
      onErrorOccurred: vi.fn(),
    },
    flushStorageData: vi.fn().mockResolvedValue(undefined),
    clearCache: vi.fn().mockResolvedValue(undefined),
    clearCodeCaches: vi.fn().mockResolvedValue(undefined),
    clearHostResolverCache: vi.fn().mockResolvedValue(undefined),
    clearStorageData: vi.fn().mockResolvedValue(undefined),
  })

  const defaultSession = makeSession()
  const sessions = new Map<string, ReturnType<typeof makeSession>>()

  const makeWebContents = (browserSession = defaultSession) => {
    const listeners = new Map<string, Listener[]>()
    const onceListeners = new Map<string, Listener[]>()
    const webContents = {
      session: browserSession,
      getBackgroundThrottling: vi.fn(() => true),
      setBackgroundThrottling: vi.fn(),
      executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue(800),
      insertCSS: vi.fn().mockResolvedValue('css'),
      removeInsertedCSS: vi.fn().mockResolvedValue(undefined),
      currentUrl: '',
      currentTitle: '',
      currentZoom: 1,
      userAgent: 'Mozilla/5.0 Chrome/150.0 Electron/43.1.1',
      windowOpenHandler: null as null | ((details: any) => any),
      on: vi.fn((event: string, listener: Listener) => {
        listeners.set(event, [...(listeners.get(event) ?? []), listener])
        return webContents
      }),
      once: vi.fn((event: string, listener: Listener) => {
        onceListeners.set(event, [...(onceListeners.get(event) ?? []), listener])
        return webContents
      }),
      emit(event: string, ...args: any[]) {
        for (const listener of listeners.get(event) ?? []) listener(...args)
        const pending = onceListeners.get(event) ?? []
        onceListeners.delete(event)
        for (const listener of pending) listener(...args)
      },
      setWindowOpenHandler: vi.fn((handler: (details: any) => any) => {
        webContents.windowOpenHandler = handler
      }),
      getUserAgent: vi.fn(() => webContents.userAgent),
      setUserAgent: vi.fn((value: string) => {
        webContents.userAgent = value
      }),
      getURL: vi.fn(() => webContents.currentUrl),
      isLoading: vi.fn(() => false),
      getTitle: vi.fn(() => webContents.currentTitle),
      isDestroyed: vi.fn(() => false),
      getZoomFactor: vi.fn(() => webContents.currentZoom),
      canGoBack: vi.fn(() => false),
      canGoForward: vi.fn(() => false),
      goBack: vi.fn(),
      goForward: vi.fn(),
      stop: vi.fn(),
      print: vi.fn(),
      reload: vi.fn(),
      reloadIgnoringCache: vi.fn(),
      undo: vi.fn(),
      redo: vi.fn(),
      cut: vi.fn(),
      copy: vi.fn(),
      paste: vi.fn(),
      delete: vi.fn(),
      selectAll: vi.fn(),
      focus: vi.fn(),
      isFocused: vi.fn(() => true),
      setZoomFactor: vi.fn((factor: number) => {
        webContents.currentZoom = factor
      }),
      setVisualZoomLevelLimits: vi.fn().mockResolvedValue(undefined),
      debugger: {
        attached: false,
        visualScale: 1,
        isAttached: vi.fn(() => webContents.debugger.attached),
        attach: vi.fn(() => {
          webContents.debugger.attached = true
        }),
        detach: vi.fn(() => {
          webContents.debugger.attached = false
        }),
        sendCommand: vi.fn(async (method: string, params?: { pageScaleFactor?: number }) => {
          if (method === 'Page.getLayoutMetrics')
            return { cssLayoutViewport: { clientWidth: 0, clientHeight: 0 } }
          if (method === 'Emulation.setDeviceMetricsOverride') return {}
          if (method === 'Runtime.evaluate') {
            return { result: { value: webContents.debugger.visualScale } }
          }
          if (method === 'Emulation.setPageScaleFactor') {
            webContents.debugger.visualScale = params?.pageScaleFactor ?? 1
            return {}
          }
          throw new Error(`unexpected debugger command: ${method}`)
        }),
      },
      executeJavaScript: vi.fn().mockResolvedValue(800),
      findInPage: vi.fn(() => 41),
      stopFindInPage: vi.fn(),
      sendInputEvent: vi.fn(),
      loadURL: vi.fn(async (url: string) => {
        webContents.currentUrl = url
      }),
      close: vi.fn(() => webContents.emit('destroyed')),
    }
    return webContents
  }

  const createdViews: Array<{
    webContents: ReturnType<typeof makeWebContents>
    focusOnNavigation?: boolean
    setBounds: ReturnType<typeof vi.fn>
    setVisible: ReturnType<typeof vi.fn>
  }> = []
  const builtMenuTemplates: any[][] = []

  class WebContentsView {
    webContents: ReturnType<typeof makeWebContents>
    focusOnNavigation?: boolean
    setBounds = vi.fn()
    setVisible = vi.fn()
    setBackgroundColor = vi.fn()

    constructor(options: {
      webContents?: ReturnType<typeof makeWebContents>
      webPreferences?: any
    }) {
      this.focusOnNavigation = options.webPreferences?.focusOnNavigation
      this.webContents =
        options?.webContents ?? makeWebContents(options?.webPreferences?.session ?? defaultSession)
      createdViews.push(this)
    }
  }

  const makeBrowserWindow = () => ({
    webContents: {
      send: vi.fn(),
      getZoomFactor: vi.fn(() => 1),
      isDestroyed: vi.fn(() => false),
    },
    contentView: {
      children: [] as WebContentsView[],
      addChildView: vi.fn(),
      removeChildView: vi.fn(),
    },
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    getContentBounds: vi.fn(() => ({ width: 1200, height: 800 })),
  })
  const mainWindow = makeBrowserWindow()
  const mainWebContents = mainWindow.webContents

  return {
    createdViews,
    builtMenuTemplates,
    defaultSession,
    mainWebContents,
    mainWindow,
    makeBrowserWindow,
    makeWebContents,
    WebContentsView,
    session: {
      fromPartition: vi.fn((partition: string) => {
        const existing = sessions.get(partition)
        if (existing) return existing
        const created = makeSession()
        sessions.set(partition, created)
        return created
      }),
    },
  }
})

vi.mock('electron', () => ({
  BrowserWindow: class {},
  WebContentsView: electronMocks.WebContentsView,
  session: electronMocks.session,
  clipboard: { writeText: vi.fn() },
  Menu: {
    buildFromTemplate: vi.fn((template: any[]) => {
      electronMocks.builtMenuTemplates.push(template)
      return { popup: vi.fn() }
    }),
  },
}))

import { browserIpcEvents, parseBrowserOpenTabRequest } from '../../shared/ipc/browser'
import { BrowserManager, FIT_WIDTH_MEASUREMENT_SCRIPT } from './browser-manager'
import { BrowserTaskRuntime } from './browser-task-runtime'
import { BrowserToolModule } from '../mcp/modules/browser'

const popupDetails = (overrides: Record<string, unknown> = {}) => ({
  url: 'https://mp.weixin.qq.com/cgi-bin/appmsg',
  frameName: '_blank',
  features: '',
  disposition: 'foreground-tab',
  referrer: { url: 'https://mp.weixin.qq.com/', policy: 'strict-origin-when-cross-origin' },
  ...overrides,
})

describe('BrowserManager popup adoption', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    electronMocks.createdViews.length = 0
    electronMocks.builtMenuTemplates.length = 0
  })

  async function createSource(): Promise<{
    manager: BrowserManager
    source: ReturnType<typeof electronMocks.makeWebContents>
  }> {
    const manager = new BrowserManager(electronMocks.mainWindow as never)
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: null,
    })
    await manager.createView('source-tab', 'https://mp.weixin.qq.com/', {
      workspaceKey: '/workspace/a',
      profileId: 'wechat',
    })
    return { manager, source: electronMocks.createdViews[0].webContents }
  }

  it('reports a background project page that plays sound and keeps its mute across silence', async () => {
    vi.useFakeTimers()
    try {
      const { manager, source } = await createSource()
      const setAudioMuted = vi.fn()
      Object.assign(source, { setAudioMuted })
      manager.reconcileViews({ workspaceKey: '/workspace/b', views: [], activeTabId: null })
      source.emit('audio-state-changed', { audible: true })
      vi.advanceTimersByTime(400)
      expect(electronMocks.mainWebContents.send).toHaveBeenLastCalledWith(
        browserIpcEvents.audioTabsChanged,
        {
          tabs: [
            expect.objectContaining({
              tabId: 'source-tab',
              workspaceKey: '/workspace/a',
              playing: true,
              muted: false,
              detached: false,
            }),
          ],
        },
      )
      expect(manager.setTabMuted('source-tab', true)).toBe(true)
      expect(setAudioMuted).toHaveBeenCalledWith(true)
      expect(manager.listAudioTabs()).toMatchObject([{ playing: true, muted: true }])
      source.emit('audio-state-changed', { audible: false })
      vi.advanceTimersByTime(2_000)
      expect(manager.listAudioTabs()).toMatchObject([{ playing: false, muted: true }])
      expect(manager.setTabMuted('missing', true)).toBe(false)
      manager.destroyView('source-tab')
      expect(electronMocks.mainWebContents.send).toHaveBeenLastCalledWith(
        browserIpcEvents.audioTabsChanged,
        { tabs: [] },
      )
      manager.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not label a warm background project as the current project in CPU diagnostics', async () => {
    const { manager, source } = await createSource()
    Object.assign(source, { id: 27, getOSProcessId: () => 104 })
    const read = () => manager.diagnosticViews(() => 2)
    expect(read()).toMatchObject([
      { pid: 104, tab: { view: 27, otherWorkspace: false, position: 2 } },
    ])
    manager.reconcileViews({ workspaceKey: '/workspace/b', views: [], activeTabId: null })
    const rows = read()
    expect(rows).toMatchObject([
      { pid: 104, tab: { view: 27, otherWorkspace: true, active: false } },
    ])
    expect(JSON.stringify(rows)).not.toMatch(/workspace\/a|source-tab|wechat|weixin/)
    manager.destroy()
  })

  it('only allows an explicit new tab from an unloaded, declared page of this run and workspace', async () => {
    const manager = new BrowserManager(electronMocks.mainWindow as never)
    const runtime = new BrowserTaskRuntime(electronMocks.mainWindow as never)
    const tools = new BrowserToolModule({} as never, runtime, manager)
    const context = { conversationId: 'chat', agentRunId: 'run', workspaceKey: '/workspace/a' }
    const start = () =>
      runtime.startTask({
        tabId: 'restored',
        goal: '打开新网页',
        correlation: { ...context, agentSessionRef: null, profileId: null },
      })
    const task = start()
    const url = 'https://example.test/'
    const open = vi.spyOn(manager, 'openWorkspaceTab').mockResolvedValue('fresh')
    const request = () => tools.execute('browser_new_tab', { url }, context)
    const declare = (workspaceKey: string) =>
      manager.reconcileViews({
        workspaceKey,
        views: [{ tabId: 'restored', profileId: 'draft' }],
        activeTabId: null,
      })
    await expect(request()).rejects.toThrow('绑定已失效')
    declare('/workspace/b')
    await expect(request()).rejects.toThrow('绑定已失效')
    declare(context.workspaceKey)
    await expect(tools.execute('browser_extract', {}, context)).rejects.toThrow('绑定已失效')
    await expect(tools.execute('browser_navigate', { url }, context)).rejects.toThrow('绑定已失效')
    await expect(
      tools.execute('browser_new_tab', { url }, { ...context, agentRunId: 'other' }),
    ).rejects.toThrow('过期操作')
    runtime.pauseTask(task.id)
    await expect(request()).rejects.toThrow('已暂停')
    runtime.cancelTasksForTab('restored')
    await expect(request()).rejects.toThrow('已中断')
    expect(open).not.toHaveBeenCalled()
    context.agentRunId = 'next'
    const previous = start()
    await expect(request()).resolves.toMatchObject({ tabId: 'fresh' })
    expect(open).toHaveBeenCalledExactlyOnceWith(context.workspaceKey, url, undefined)
    expect(runtime.getTask(previous.id)?.status).toBe('completed')
    expect(runtime.getActiveTaskForConversation('chat')?.tabId).toBe('fresh')
    manager.destroy()
  })

  it('only stops the requested host page and leaves its zoom intact', async () => {
    const { manager, source } = await createSource()
    source.currentUrl = 'https://example.test/committed'
    source.emit('did-start-loading')
    expect(manager.getState('source-tab')?.loading).toBe(true)
    await expect(manager.pageAction(source as never, 'source-tab', 'stop')).rejects.toThrow(
      '当前窗口',
    )
    expect(source.stop).not.toHaveBeenCalled()
    await manager.pageAction(electronMocks.mainWebContents as never, 'source-tab', 'stop')
    expect(source.stop).toHaveBeenCalledOnce()
    expect(manager.getState('source-tab')?.loading).toBe(false)
    expect(manager.getCurrentURL('source-tab')).toBe(source.currentUrl)
    expect(source.setZoomFactor).not.toHaveBeenCalled()
    expect(source.reload).not.toHaveBeenCalled()
  })

  it('requires an interactive print dialog and ignores user cancellation', async () => {
    const { manager, source } = await createSource()
    source.currentUrl = 'https://example.test/'
    source.print.mockImplementation((options, done) => done(false, 'Print job canceled'))
    await manager.pageAction(electronMocks.mainWebContents as never, 'source-tab', 'print')
    expect(source.print).toHaveBeenCalledWith({ silent: false }, expect.any(Function))
  })

  it('keeps native navigation availability in the view signals', async () => {
    const { manager, source } = await createSource()
    source.canGoForward.mockReturnValue(true)
    expect(manager.getState('source-tab')).toMatchObject({ canGoBack: false, canGoForward: true })
  })

  it('loads only the exact declared task tab without attaching it or replacing the current view', async () => {
    const { manager } = await createSource()
    const workspaceKey = '/workspace/a'
    const url = 'https://example.test/'
    await expect(manager.openWorkspaceTab(workspaceKey, 'file:///tmp/example')).rejects.toThrow(
      'HTTP',
    )
    const opened = manager.openWorkspaceTab(workspaceKey, url)
    const request = electronMocks.mainWindow.webContents.send.mock.calls.find(
      ([channel]) => channel === browserIpcEvents.requestOpenTab,
    )
    const parsed = parseBrowserOpenTabRequest(request?.[1])
    expect(parsed).toMatchObject({ forceNew: true, workspaceKey, initialUrl: url })
    const id = parsed!.newTabId!
    expect(id).toMatch(/^browser-request-/)
    manager.reconcileViews({
      workspaceKey,
      views: [
        { tabId: 'source-tab', profileId: 'wechat' },
        { tabId: id, profileId: 'draft-profile' },
      ],
      activeTabId: 'source-tab',
    })
    await expect(opened).resolves.toBe(id)
    expect(manager.getViewProfileId(id)).toBe('draft-profile')
    expect(manager.getActiveViewId()).toBe('source-tab')
    const background = electronMocks.createdViews[1]
    expect(background.webContents.loadURL.mock.calls).toEqual([[url]])
    expect(background.webContents.focus).not.toHaveBeenCalled()
    expect(electronMocks.mainWindow.contentView.addChildView).not.toHaveBeenCalledWith(background)
    if (onDemandAutomation) {
      expect(background.webContents.debugger.attach).not.toHaveBeenCalled()
      expect(background.webContents.debugger.sendCommand).not.toHaveBeenCalled()
    } else {
      expect(background.webContents.debugger.sendCommand).toHaveBeenCalledWith(
        'Emulation.setDeviceMetricsOverride',
        expect.objectContaining({ width: expect.any(Number), height: expect.any(Number) }),
      )
    }
    manager.setRendererProjectionActive(id)
    if (!onDemandAutomation) expect(background.webContents.debugger.detach).toHaveBeenCalled()
    expect(background.webContents.loadURL).toHaveBeenCalledTimes(1)
    manager.destroy()
  })

  it('shows and reattaches a browser tab without taking keyboard focus from the workbench', async () => {
    const { manager, source } = await createSource()
    manager.setRendererProjectionActive('source-tab')
    manager.setRendererProjectionActive(null)
    manager.setRendererProjectionActive('source-tab')
    expect(manager.getActiveViewId()).toBe('source-tab')
    expect(electronMocks.createdViews[0].setVisible).toHaveBeenLastCalledWith(true)
    expect(electronMocks.createdViews[0].focusOnNavigation).toBe(false)
    expect(source.focus).not.toHaveBeenCalled()
    manager.destroy()
  })

  it('loads the first navigation only once when the blank tab becomes visible', async () => {
    const manager = new BrowserManager(electronMocks.mainWindow as never)
    const workspaceKey = '/workspace/a'
    const url = 'https://example.test/editor'
    await manager.createView('blank', 'about:blank', { workspaceKey, profileId: 'draft' })
    await manager.navigate('blank', url)
    manager.setRendererProjectionActive('blank')
    expect(electronMocks.createdViews[0].webContents.loadURL.mock.calls).toEqual([[url]])
    manager.destroy()
  })

  it('prepares only untouched blank views once before port discovery of page targets', async () => {
    const manager = new BrowserManager(electronMocks.mainWindow as never)
    const url = 'https://example.test/editor'
    for (const id of ['first', 'second', 'loaded', 'loading', 'closed']) {
      await manager.createView(id, 'about:blank')
    }
    await manager.createView('deferred', url)
    const [first, second, loaded, loading, closed, deferred] = electronMocks.createdViews.map(
      (view) => view.webContents,
    )
    loaded.currentUrl = 'about:blank'
    loading.isLoading.mockReturnValue(true)
    closed.isDestroyed.mockReturnValue(true)
    manager.prepareBlankViewsForCdp()
    manager.prepareBlankViewsForCdp()
    for (const wc of [first, second]) {
      expect(wc.loadURL.mock.calls).toEqual(onDemandAutomation ? [] : [['about:blank']])
      expect(wc.focus).not.toHaveBeenCalled()
    }
    for (const wc of [loaded, loading, closed, deferred]) expect(wc.loadURL).not.toHaveBeenCalled()
    await manager.navigate('first', url)
    manager.setRendererProjectionActive('first')
    manager.prepareBlankViewsForCdp()
    expect(first.loadURL.mock.calls).toEqual(
      onDemandAutomation ? [[url]] : [['about:blank'], [url]],
    )
    manager.destroy()
  })

  it('binds manual downloads as soon as a view exists and releases the last shared session without CDP', async () => {
    const manager = new BrowserManager(electronMocks.mainWindow as never)
    manager.attachDownloads({} as never, {} as never)
    await manager.createView('first', 'https://example.test/')
    await manager.createView('second', 'https://example.test/')
    const session = electronMocks.createdViews[0].webContents.session
    expect(session.on.mock.calls.filter(([event]) => event === 'will-download')).toHaveLength(1)
    manager.destroyView('first')
    expect(session.removeListener).not.toHaveBeenCalled()
    manager.destroy()
    expect(session.removeListener).toHaveBeenCalledWith('will-download', expect.any(Function))
  })

  it('clears only re-downloadable data of the tab session, then reloads without cache', async () => {
    const { manager, source } = await createSource()
    source.currentUrl = 'https://mp.weixin.qq.com/cgi-bin/home'

    await manager.clearCacheAndReload('source-tab')

    expect(source.session).not.toBe(electronMocks.defaultSession)
    expect(source.session.clearCache).toHaveBeenCalledTimes(1)
    expect(electronMocks.defaultSession.clearCache).not.toHaveBeenCalled()
    // 登录状态所在的 cookies / localstorage / indexdb 不得出现在清理范围内。
    expect(source.session.clearStorageData.mock.calls).toEqual([
      [{ origin: 'https://mp.weixin.qq.com', storages: ['serviceworkers', 'cachestorage'] }],
    ])
    expect(source.reloadIgnoringCache).toHaveBeenCalledTimes(1)
  })

  it('does not reload a tab closed while its cache was being cleared', async () => {
    const { manager, source } = await createSource()
    source.session.clearCache.mockImplementationOnce(async () => manager.destroyView('source-tab'))

    await manager.clearCacheAndReload('source-tab')

    expect(source.reloadIgnoringCache).not.toHaveBeenCalled()
    await expect(manager.clearCacheAndReload('source-tab')).rejects.toThrow('尚未就绪')
  })

  it('does not silently select a different login when an account Tab is active', async () => {
    const manager = new BrowserManager(electronMocks.mainWindow as never)
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [
        { tabId: 'ordinary-tab', profileId: 'draft-profile' },
        { tabId: 'account-tab', profileId: 'account-profile', accountId: 'account-a' },
      ],
      activeTabId: null,
    })
    await manager.createView('ordinary-tab', 'https://example.com/default', {
      workspaceKey: '/workspace/a',
      profileId: 'draft-profile',
    })
    await manager.createView('account-tab', 'https://example.com/account', {
      workspaceKey: '/workspace/a',
      profileId: 'account-profile',
    })
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [
        { tabId: 'ordinary-tab', profileId: 'draft-profile' },
        { tabId: 'account-tab', profileId: 'account-profile', accountId: 'account-a' },
      ],
      activeTabId: 'account-tab',
    })

    expect(manager.getActiveViewIdForWorkspace('/workspace/a')).toBe('account-tab')
    expect(manager.getViewIdForWorkspace('/workspace/a')).toBeNull()
    manager.destroy()
  })

  it('never guesses between multiple background drafts by creation order', async () => {
    const { manager } = await createSource()
    const workspaceKey = '/workspace/a'
    expect(manager.getViewIdForWorkspace(workspaceKey)).toBe('source-tab')
    await manager.createView('second', 'https://example.test/', {
      workspaceKey,
      profileId: 'second-profile',
    })
    expect(manager.getViewIdForWorkspace(workspaceKey)).toBeNull()
    manager.reconcileViews({
      workspaceKey,
      views: [
        { tabId: 'source-tab', profileId: 'wechat' },
        { tabId: 'second', profileId: 'second-profile' },
      ],
      activeTabId: 'second',
    })
    expect(manager.getViewIdForWorkspace(workspaceKey)).toBe('second')
    manager.destroy()
  })

  it('does not treat an account environment as an ordinary Agent target', async () => {
    const manager = new BrowserManager(electronMocks.mainWindow as never)
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'account-tab', profileId: 'account-profile', accountId: 'account-a' }],
      activeTabId: null,
    })
    await manager.createView('account-tab', 'https://example.com/account', {
      workspaceKey: '/workspace/a',
      profileId: 'account-profile',
    })
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'account-tab', profileId: 'account-profile', accountId: 'account-a' }],
      activeTabId: 'account-tab',
    })

    expect(manager.getActiveViewIdForWorkspace('/workspace/a')).toBe('account-tab')
    expect(manager.getViewIdForWorkspace('/workspace/a')).toBeNull()
  })

  it('claims a background Playwright page without attaching it over a non-browser renderer tab', async () => {
    const { manager } = await createSource()
    const claimViewPage = vi
      .spyOn(manager as never, 'claimViewPage')
      .mockResolvedValue(undefined as never)
    ;(manager as unknown as { playwrightBridge: object }).playwrightBridge = {}
    electronMocks.mainWindow.contentView.addChildView.mockClear()

    await manager.ensurePlaywrightPage('source-tab')

    expect(claimViewPage).toHaveBeenCalledWith(
      'source-tab',
      expect.objectContaining({ workspaceKey: '/workspace/a' }),
    )
    expect(manager.getActiveViewId()).toBeNull()
    expect(electronMocks.mainWindow.contentView.addChildView).not.toHaveBeenCalled()
    expect(electronMocks.createdViews[0].setVisible).toHaveBeenLastCalledWith(false)
  })

  it('publishes the exact current Page identity only after a View claim succeeds', async () => {
    const { manager, source } = await createSource()
    const webContentsId = 91
    ;(source as unknown as { id: number }).id = webContentsId
    const page = { url: () => 'https://mp.weixin.qq.com/' }
    const bridge = {
      claimPageForView: vi.fn(async () => page),
      getPageBindingIdentity: vi.fn(() => ({
        page,
        generation: 9,
        connectionGeneration: 4,
        webContentsId,
      })),
    }
    ;(manager as unknown as { playwrightBridge: object }).playwrightBridge = bridge
    const observed = vi.fn()
    const dispose = manager.onPageRuntimeBound(observed)

    await manager.ensurePlaywrightPage('source-tab')

    expect(observed).toHaveBeenCalledOnce()
    expect(observed).toHaveBeenCalledWith({
      tabId: 'source-tab',
      browserViewRuntimeGeneration: expect.any(Number),
      webContentsId,
      playwrightConnectionGeneration: 4,
      playwrightPageBindingGeneration: 9,
    })
    dispose()
  })

  it('does not pull a live bound publishing page to the front after a user switches away', async () => {
    const { manager } = await createSource()
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat', accountId: 'account-a' }],
      activeTabId: null,
    })
    electronMocks.mainWebContents.send.mockClear()
    await expect(
      manager.waitForAccountView(
        '/workspace/a',
        'wechat',
        'account-a',
        'https://mp.weixin.qq.com/',
        30,
        'source-tab',
      ),
    ).resolves.toBeNull()
    expect(electronMocks.mainWebContents.send).not.toHaveBeenCalledWith(
      browserIpcEvents.requestOpenTab,
      expect.anything(),
    )
    manager.destroy()
  })

  it('requires renderer activation before reusing an existing account View for publishing', async () => {
    const { manager } = await createSource()
    electronMocks.mainWebContents.send.mockClear()

    const pending = manager.waitForAccountView(
      '/workspace/a',
      'wechat',
      'account-a',
      'https://mp.weixin.qq.com/',
      1_000,
    )
    await vi.waitFor(() =>
      expect(electronMocks.mainWebContents.send).toHaveBeenCalledWith(
        browserIpcEvents.requestOpenTab,
        expect.objectContaining({
          workspaceKey: '/workspace/a',
          profileId: 'wechat',
          accountId: 'account-a',
        }),
      ),
    )
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat', accountId: 'account-a' }],
      activeTabId: 'source-tab',
    })

    await expect(pending).resolves.toBe('source-tab')
  })

  it("asks renderer to restore the publishing Attempt's previously bound Tab", async () => {
    const { manager } = await createSource()
    let mounted = false
    const visible = vi
      .spyOn(manager, 'isViewVisible')
      .mockImplementation((id) => mounted && id === 'editor-tab')
    electronMocks.mainWebContents.send.mockClear()

    const pending = manager.waitForAccountView(
      '/workspace/a',
      'wechat',
      'account-a',
      'https://mp.weixin.qq.com/editor/123',
      1_000,
      'editor-tab',
    )
    await vi.waitFor(() =>
      expect(electronMocks.mainWebContents.send).toHaveBeenCalledWith(
        browserIpcEvents.requestOpenTab,
        expect.objectContaining({ sourceTabId: 'editor-tab' }),
      ),
    )
    await manager.createView('editor-tab', 'https://mp.weixin.qq.com/editor/123', {
      workspaceKey: '/workspace/a',
      profileId: 'wechat',
    })
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'editor-tab', profileId: 'wechat', accountId: 'account-a' }],
      activeTabId: 'editor-tab',
    })
    await vi.waitFor(() => expect(visible).toHaveBeenCalledWith('editor-tab'))
    mounted = true
    await expect(pending).resolves.toBe('editor-tab')
  })

  it('binds publishing to the active account View when the same Profile has multiple Tabs', async () => {
    const { manager } = await createSource()
    await manager.createView('editor-tab', 'https://mp.weixin.qq.com/editor/123', {
      workspaceKey: '/workspace/a',
      profileId: 'wechat',
    })
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [
        { tabId: 'source-tab', profileId: 'wechat', accountId: 'account-a' },
        { tabId: 'editor-tab', profileId: 'wechat', accountId: 'account-a' },
      ],
      activeTabId: 'editor-tab',
    })

    await expect(
      manager.waitForAccountView(
        '/workspace/a',
        'wechat',
        'account-a',
        'https://mp.weixin.qq.com/editor/123',
        100,
      ),
    ).resolves.toBe('editor-tab')
    // A popup from this same account must not satisfy an exact original-Tab request.
    await expect(
      manager.waitForAccountView(
        '/workspace/a',
        'wechat',
        'account-a',
        'https://mp.weixin.qq.com/',
        20,
        'source-tab',
      ),
    ).resolves.toBeNull()
    // The original native View may instead be visible in an auxiliary host.
    vi.spyOn(manager, 'isViewVisible').mockImplementation((id) => id === 'source-tab')
    await expect(
      manager.waitForAccountView(
        '/workspace/a',
        'wechat',
        'account-a',
        'https://mp.weixin.qq.com/',
        100,
        'source-tab',
      ),
    ).resolves.toBe('source-tab')
  })

  it('does not bind an active same-profile View owned by another account record', async () => {
    const { manager } = await createSource()
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat', accountId: 'account-b' }],
      activeTabId: 'source-tab',
    })

    await expect(
      manager.waitForAccountView(
        '/workspace/a',
        'wechat',
        'account-a',
        'https://mp.weixin.qq.com/editor/123',
        20,
      ),
    ).resolves.toBeNull()
  })

  it('rebuilds a View instead of changing its registered account ownership in place', async () => {
    const { manager } = await createSource()
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat', accountId: 'account-a' }],
      activeTabId: 'source-tab',
    })

    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat', accountId: 'account-b' }],
      activeTabId: 'source-tab',
    })

    expect(manager.getViewWorkspaceKey('source-tab')).toBeUndefined()
  })

  it('rejects an unusable automatic 30% result and recovers after the pane widens', async () => {
    vi.useFakeTimers()
    try {
      const { manager, source } = await createSource()
      manager.updateBounds({ x: 0, y: 72, width: 300, height: 600 })
      source.executeJavaScriptInIsolatedWorld.mockImplementation(async () =>
        source.currentZoom === 1 ? 1_000 : 3_000,
      )

      manager.reconcileViews({
        workspaceKey: '/workspace/a',
        views: [{ tabId: 'source-tab', profileId: 'wechat' }],
        activeTabId: 'source-tab',
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(manager.getState('source-tab')?.zoomFactor).toBe(1)
      await expect(manager.getRuntimeDiagnostics('source-tab')).resolves.toMatchObject({
        fitWidth: {
          status: 'rejected',
          rejectionReason: 'auto-fit-too-small',
          rawFactor: 0.3,
          appliedFactor: 1,
        },
      })
      source.setZoomFactor.mockClear()

      manager.updateBounds({ x: 0, y: 72, width: 900, height: 600 })
      await vi.advanceTimersByTimeAsync(120)

      expect(manager.getState('source-tab')?.zoomFactor).toBe(0.9)
      expect(source.setZoomFactor.mock.calls).toEqual([[1], [0.9]])
      expect(source.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2)
      expect(source.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(expect.any(Number), [
        { code: FIT_WIDTH_MEASUREMENT_SCRIPT },
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a transient first width and accepts only the stable tail samples', async () => {
    const { manager, source } = await createSource()
    manager.updateBounds({ x: 0, y: 72, width: 600, height: 600 })
    source.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce([
      { offsetMs: 0, viewportWidth: 600, rootWidth: 4_000, bodyWidth: 4_000 },
      { offsetMs: 250, viewportWidth: 600, rootWidth: 1_000, bodyWidth: 1_000 },
      { offsetMs: 750, viewportWidth: 600, rootWidth: 1_000, bodyWidth: 1_000 },
    ])

    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })

    await vi.waitFor(() => expect(manager.getState('source-tab')?.zoomFactor).toBe(0.6))
    await expect(manager.getRuntimeDiagnostics('source-tab')).resolves.toMatchObject({
      fitWidth: {
        status: 'accepted',
        contentWidth: 1_000,
        rawFactor: 0.6,
        appliedFactor: 0.6,
      },
    })
    manager.destroy()
  })

  it('keeps 100% and refuses to cache an unstable page width', async () => {
    vi.useFakeTimers()
    try {
      const { manager, source } = await createSource()
      manager.updateBounds({ x: 0, y: 72, width: 600, height: 600 })
      source.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce([
        { offsetMs: 0, viewportWidth: 600, rootWidth: 4_000, bodyWidth: 4_000 },
        { offsetMs: 250, viewportWidth: 600, rootWidth: 3_000, bodyWidth: 3_000 },
        { offsetMs: 750, viewportWidth: 600, rootWidth: 1_000, bodyWidth: 1_000 },
      ])

      manager.reconcileViews({
        workspaceKey: '/workspace/a',
        views: [{ tabId: 'source-tab', profileId: 'wechat' }],
        activeTabId: 'source-tab',
      })
      await vi.advanceTimersByTimeAsync(0)

      expect(manager.getState('source-tab')?.zoomFactor).toBe(1)
      await expect(manager.getRuntimeDiagnostics('source-tab')).resolves.toMatchObject({
        fitWidth: {
          status: 'rejected',
          rejectionReason: 'unstable-content-width',
          appliedFactor: 1,
        },
      })
      manager.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('invalidates fit width and remeasures after a main-frame in-page navigation', async () => {
    const { manager, source } = await createSource()
    manager.updateBounds({ x: 0, y: 72, width: 900, height: 600 })
    source.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce(800).mockResolvedValueOnce(1_000)
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })
    await vi.waitFor(() => expect(manager.getState('source-tab')?.zoomFactor).toBe(1))

    source.emit('did-navigate-in-page', {}, 'https://mp.weixin.qq.com/#next', true)

    await vi.waitFor(() => expect(manager.getState('source-tab')?.zoomFactor).toBe(0.9))
    expect(source.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2)
    await expect(manager.getRuntimeDiagnostics('source-tab')).resolves.toMatchObject({
      fitWidth: {
        trigger: 'did-navigate-in-page',
        status: 'accepted',
        documentGeneration: 1,
      },
    })
    manager.destroy()
  })

  it('never projects an AI iframe navigation as the article tab URL or document generation', async () => {
    const { manager, source } = await createSource()
    const before = manager.getViewRuntimeIdentity('source-tab')
    const url = manager.getCurrentURL('source-tab')
    source.emit(
      'did-navigate-in-page',
      {},
      'https://app-blog.csdn.net/csdn/aiChatNew?articleId=164148817',
      false,
    )
    expect(manager.getCurrentURL('source-tab')).toBe(url)
    expect(manager.getViewRuntimeIdentity('source-tab')).toEqual(before)
    manager.destroy()
  })

  it('does not touch the native view again when stabilized bounds are unchanged', async () => {
    const { manager } = await createSource()
    manager.updateBounds({ x: 0, y: 72, width: 600, height: 600 })
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })
    const view = electronMocks.createdViews[0]
    view.setBounds.mockClear()

    manager.updateBounds({ x: 0, y: 72, width: 600, height: 600 })
    expect(view.setBounds).not.toHaveBeenCalled()

    manager.updateBounds({ x: 0, y: 72, width: 620, height: 600 })
    expect(view.setBounds).toHaveBeenCalledOnce()
    expect(view.setBounds).toHaveBeenCalledWith({ x: 0, y: 72, width: 620, height: 600 })
  })

  it('remeasures at unit zoom when a previously fitting pane becomes narrower', async () => {
    vi.useFakeTimers()
    try {
      const { manager, source } = await createSource()
      manager.updateBounds({ x: 0, y: 72, width: 900, height: 600 })
      source.executeJavaScriptInIsolatedWorld
        .mockResolvedValueOnce(800)
        .mockResolvedValueOnce(1_000)

      manager.reconcileViews({
        workspaceKey: '/workspace/a',
        views: [{ tabId: 'source-tab', profileId: 'wechat' }],
        activeTabId: 'source-tab',
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(manager.getState('source-tab')?.zoomFactor).toBe(1)

      manager.updateBounds({ x: 0, y: 72, width: 600, height: 600 })
      await vi.advanceTimersByTimeAsync(120)

      expect(manager.getState('source-tab')?.zoomFactor).toBe(0.6)
      expect(source.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not let an older fit-width measurement overwrite a newer manual zoom', async () => {
    let resolveMeasurement!: (width: number) => void
    const measurement = new Promise<number>((resolve) => {
      resolveMeasurement = resolve
    })
    const { manager, source } = await createSource()
    manager.updateBounds({ x: 0, y: 72, width: 600, height: 600 })
    source.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(measurement)

    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })
    manager.setZoom('source-tab', 1.2)
    expect(manager.getState('source-tab')?.zoomFactor).toBe(1.2)

    resolveMeasurement(1_200)
    await measurement
    await vi.waitFor(() => expect(source.currentZoom).toBe(1.2))

    expect(manager.getState('source-tab')).toMatchObject({
      zoomMode: 'manual',
      zoomFactor: 1.2,
    })
    expect(source.currentZoom).toBe(1.2)
  })

  it('syncs existing and newly adopted popup views without reloading on a settings change', async () => {
    const { manager, source } = await createSource()
    const child = electronMocks.makeWebContents(source.session)
    source.currentUrl = 'https://mp.weixin.qq.com/'
    child.currentUrl = popupDetails().url
    for (const wc of [source, child]) {
      wc.executeJavaScriptInIsolatedWorld.mockResolvedValue({
        samples: Array(49).fill(255),
        hasFilters: false,
      })
    }
    try {
      manager.setBrowserNightMode(true)
      source.windowOpenHandler?.(popupDetails()).createWindow({ webContents: child })
      child.emit('dom-ready')
      await vi.waitFor(() => {
        expect(source.insertCSS).toHaveBeenCalledTimes(2)
        expect(child.insertCSS).toHaveBeenCalledTimes(2)
      })
      manager.setBrowserNightMode(false)
      for (const wc of [source, child]) {
        expect(wc.removeInsertedCSS).toHaveBeenCalled()
        expect(wc.reload).not.toHaveBeenCalled()
      }
    } finally {
      manager.destroy()
    }
  })

  it('creates a WebContentsView runtime and requests a workbench tab instead of a BrowserWindow', async () => {
    const { manager, source } = await createSource()
    const response = source.windowOpenHandler?.(popupDetails())

    expect(response).toMatchObject({
      action: 'allow',
      outlivesOpener: true,
      overrideBrowserWindowOptions: { webPreferences: { focusOnNavigation: false } },
    })
    const popupWebContents = electronMocks.makeWebContents(source.session)
    const returned = response.createWindow({ webContents: popupWebContents })

    expect(returned).toBe(popupWebContents)
    const popupEvent = electronMocks.mainWebContents.send.mock.calls.find(
      ([channel]) => channel === browserIpcEvents.popupCreated,
    )
    expect(popupEvent?.[1]).toMatchObject({
      sourceTabId: 'source-tab',
      url: 'https://mp.weixin.qq.com/cgi-bin/appmsg',
      workspaceKey: '/workspace/a',
      profileId: 'wechat',
      disposition: 'foreground-tab',
      activate: true,
    })
    expect(manager.listViewsForWorkspace('/workspace/a')).toHaveLength(2)

    const popupTabId = popupEvent?.[1].tabId as string
    manager.acceptPopup(popupTabId)
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [
        { tabId: 'source-tab', profileId: 'wechat' },
        { tabId: popupTabId, profileId: 'wechat' },
      ],
      activeTabId: popupTabId,
    })
    expect(manager.getActiveViewId()).toBe(popupTabId)
  })

  it('skips startup, navigation, popup, activation and reconnect claims in the isolated build', async () => {
    const { manager, source } = await createSource()
    const bridge = {
      onDemand: true,
      onReconnected: vi.fn(),
      switchToPage: vi.fn(),
      claimPageForView: vi.fn(),
      unregisterPage: vi.fn(),
      acquireView: vi.fn(),
    }
    manager.attachPlaywright(bridge as never)
    manager.setRendererProjectionActive('source-tab')
    source.emit('did-finish-load')
    const child = electronMocks.makeWebContents(source.session)
    source.windowOpenHandler?.(popupDetails()).createWindow({ webContents: child })
    child.emit('did-navigate', {}, popupDetails().url, 200)
    const blank = electronMocks.makeWebContents(source.session)
    source
      .windowOpenHandler?.(popupDetails({ url: 'about:blank' }))
      .createWindow({ webContents: blank })
    await expect(manager.ensurePlaywrightPage('source-tab')).rejects.toThrow('授权')
    expect(bridge.onReconnected).not.toHaveBeenCalled()
    expect(bridge.switchToPage).not.toHaveBeenCalled()
    expect(bridge.claimPageForView).not.toHaveBeenCalled()
    expect(bridge.acquireView).not.toHaveBeenCalled()
    manager.destroy()
    expect(bridge.unregisterPage).toHaveBeenCalledTimes(3)
  })

  it('waits for a popup document before claiming, except for script-written blank windows', async () => {
    const { manager, source } = await createSource()
    const claim = vi.spyOn(manager as never, 'claimViewPage').mockResolvedValue(undefined as never)
    ;(manager as unknown as { playwrightBridge: object }).playwrightBridge = {}
    const child = electronMocks.makeWebContents(source.session)
    source.windowOpenHandler?.(popupDetails()).createWindow({ webContents: child })
    // Downloads never commit a document, even when the URL has no file extension.
    expect(claim).not.toHaveBeenCalled()
    child.emit('did-navigate', {}, popupDetails().url, 200)
    expect(claim).toHaveBeenCalledTimes(1)
    const blank = electronMocks.makeWebContents(source.session)
    source
      .windowOpenHandler?.(popupDetails({ url: 'about:blank' }))
      .createWindow({ webContents: blank })
    expect(claim).toHaveBeenCalledTimes(2)
    manager.prepareBlankViewsForCdp()
    expect(blank.loadURL).not.toHaveBeenCalled()
    expect(child.loadURL).not.toHaveBeenCalled()
  })

  it('reads only adopted child URLs from the same live account source', async () => {
    const { manager, source } = await createSource()
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat', accountId: 'account-a' }],
      activeTabId: 'source-tab',
    })
    const response = source.windowOpenHandler?.(popupDetails())
    const child = electronMocks.makeWebContents(source.session)
    child.currentUrl = 'https://mp.weixin.qq.com/draft?id=123'
    response.createWindow({ webContents: child })
    const popupId = electronMocks.mainWebContents.send.mock.calls.find(
      ([channel]) => channel === browserIpcEvents.popupCreated,
    )![1].tabId
    expect(manager.getAccountChildPageUrls('source-tab')).toEqual([])
    manager.acceptPopup(popupId)
    expect(manager.getAccountChildPageUrls('source-tab')).toEqual([child.currentUrl])
    expect(manager.getAccountChildPageUrls('other-source')).toEqual([])
    child.isDestroyed.mockReturnValueOnce(true)
    expect(manager.getAccountChildPageUrls('source-tab')).toEqual([])
    source.emit('did-navigate-in-page', {}, 'https://mp.weixin.qq.com/other', true)
    expect(manager.getAccountChildPageUrls('source-tab')).toEqual([])
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat', accountId: 'account-b' }],
      activeTabId: 'source-tab',
    })
    expect(manager.getAccountChildPageUrls('source-tab')).toEqual([])
  })

  it('installs bounded page interaction fallbacks in isolated worlds after load', async () => {
    const { source } = await createSource()

    source.emit('did-finish-load')
    await vi.waitFor(() => {
      expect(source.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(expect.any(Number), [
        expect.objectContaining({ code: expect.stringContaining('urlAtPoint') }),
      ])
      expect(source.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(expect.any(Number), [
        expect.objectContaining({
          code: expect.stringContaining('__cclinkHorizontalPanInstalled'),
        }),
      ])
    })
  })

  it('allows bounded native pinch requests before routing them through BrowserManager', async () => {
    const { source } = await createSource()

    expect(source.setVisualZoomLevelLimits).toHaveBeenCalledWith(1, 3)
  })

  it('routes native zoom requests back through the manager-owned zoom state', async () => {
    const { manager, source } = await createSource()
    manager.updateBounds({ x: 0, y: 72, width: 600, height: 600 })
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })
    source.debugger.visualScale = 0.3

    source.emit('zoom-changed', {}, 'out')

    expect(manager.getState('source-tab')).toMatchObject({
      zoomMode: 'manual',
      zoomFactor: 0.9,
    })
    await vi.waitFor(() => {
      expect(source.currentZoom).toBe(0.9)
      expect(source.debugger.visualScale).toBe(1)
    })
  })

  it('resets independent Chromium visual zoom when fit width is applied', async () => {
    const { manager, source } = await createSource()
    manager.updateBounds({ x: 0, y: 72, width: 600, height: 600 })
    source.debugger.visualScale = 0.3
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })

    await vi.waitFor(() => expect(source.debugger.visualScale).toBe(1))
    await expect(manager.getRuntimeDiagnostics('source-tab')).resolves.toMatchObject({
      fitWidth: {
        visualScaleBeforeReset: 0.3,
        actualVisualScale: 1,
      },
    })
  })

  it('does not surface a superseded ERR_ABORTED navigation as a page failure', async () => {
    const { manager, source } = await createSource()
    source.loadURL.mockImplementationOnce(async () => {
      source.currentUrl = 'https://www.baidu.com/'
      throw Object.assign(new Error("ERR_ABORTED (-3) loading 'https://www.baidu.com/'"), {
        code: 'ERR_ABORTED',
        errno: -3,
      })
    })

    await expect(manager.navigate('source-tab', 'https://www.baidu.com/')).resolves.toBeUndefined()
  })

  it('still surfaces ERR_ABORTED when the WebContents never reached the requested URL', async () => {
    const { manager, source } = await createSource()
    source.currentUrl = 'about:blank'
    source.loadURL.mockRejectedValueOnce(
      Object.assign(new Error("ERR_ABORTED (-3) loading 'https://www.baidu.com/'"), {
        code: 'ERR_ABORTED',
        errno: -3,
      }),
    )

    await expect(manager.navigate('source-tab', 'https://www.baidu.com/')).rejects.toMatchObject({
      code: 'ERR_ABORTED',
    })
  })

  it('still surfaces a real navigation failure', async () => {
    const { manager, source } = await createSource()
    source.loadURL.mockRejectedValueOnce(
      Object.assign(new Error("ERR_NAME_NOT_RESOLVED loading 'https://invalid.example/'"), {
        code: 'ERR_NAME_NOT_RESOLVED',
        errno: -105,
      }),
    )

    await expect(manager.navigate('source-tab', 'https://invalid.example/')).rejects.toMatchObject({
      code: 'ERR_NAME_NOT_RESOLVED',
    })
  })

  describe('Agent navigation on a page that never stops loading', () => {
    const url = 'https://lightning.ai/pricing'
    const hang = async () => {
      const { manager, source } = await createSource()
      const stop = vi.fn()
      Object.assign(source, { stop, removeListener: vi.fn() })
      source.loadURL.mockImplementationOnce(() => new Promise<never>(() => {}))
      return { manager, source, stop }
    }
    const loading = (source: ReturnType<typeof electronMocks.makeWebContents>) =>
      vi.waitFor(() => expect(source.loadURL).toHaveBeenLastCalledWith(url))

    it('ends the wait at once when the run is stopped', async () => {
      const { manager, source, stop } = await hang()
      const run = new AbortController()
      const result = manager.navigate('source-tab', url, { signal: run.signal, timeoutMs: 30_000 })
      const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' })
      await loading(source)
      run.abort()
      await rejected
      expect(stop).toHaveBeenCalledOnce()
    })

    it('returns an opened page as still loading and leaves it running', async () => {
      const { manager, source, stop } = await hang()
      const result = manager.navigate('source-tab', url, { timeoutMs: 50 })
      await loading(source)
      source.currentUrl = url
      source.emit('did-navigate', {}, url, 200, 'OK')
      await expect(result).resolves.toBe('loading')
      expect(stop).not.toHaveBeenCalled()
    })

    it('stops and reports a page that never opened', async () => {
      const { manager, stop } = await hang()
      await expect(manager.navigate('source-tab', url, { timeoutMs: 50 })).rejects.toThrow(
        '没有打开',
      )
      expect(stop).toHaveBeenCalledOnce()
    })
  })

  it('does not report navigation success when the target view is missing', async () => {
    const { manager } = await createSource()

    await expect(manager.navigate('missing-tab', 'https://example.com/')).rejects.toThrow(
      '浏览器视图尚未就绪',
    )
  })

  it.each([
    [true, true, 'close-requested'],
    [true, false, 'unexpected-destroy'],
    [false, false, 'adoption-failed'],
  ] as const)(
    'classifies a lost popup (adopted=%s, close=%s) as %s',
    async (adopted, requested, reason) => {
      const { manager, source } = await createSource()
      const response = source.windowOpenHandler?.(popupDetails())
      const popupWebContents = electronMocks.makeWebContents(source.session)
      response.createWindow({ webContents: popupWebContents })
      const popupEvent = electronMocks.mainWebContents.send.mock.calls.find(
        ([channel]) => channel === browserIpcEvents.popupCreated,
      )
      const popupTabId = popupEvent?.[1].tabId as string
      if (adopted) manager.acceptPopup(popupTabId)
      if (requested) popupWebContents.emit('close')
      popupWebContents.emit('destroyed')

      expect(manager.listViewsForWorkspace('/workspace/a')).toEqual([
        expect.objectContaining({ tabId: 'source-tab' }),
      ])
      expect(electronMocks.mainWebContents.send).toHaveBeenCalledWith(
        browserIpcEvents.runtimeTabClosed,
        { tabId: popupTabId, workspaceKey: '/workspace/a', reason },
      )
    },
  )

  it('does not report a second close when Studio releases a view itself', async () => {
    const { manager } = await createSource()
    manager.destroyView('source-tab')
    expect(electronMocks.mainWebContents.send).not.toHaveBeenCalledWith(
      browserIpcEvents.runtimeTabClosed,
      expect.anything(),
    )
  })

  it('denies file and unsupported protocol popups before creating a view', async () => {
    const { source } = await createSource()

    expect(source.windowOpenHandler?.(popupDetails({ url: 'file:///tmp/private.html' }))).toEqual({
      action: 'deny',
    })
    expect(source.windowOpenHandler?.(popupDetails({ url: 'javascript:alert(1)' }))).toEqual({
      action: 'deny',
    })
    expect(electronMocks.createdViews).toHaveLength(1)
  })

  it.each([
    ['Period', '.', 'workspace.nextProject'],
    ['Period', '>', 'workspace.prevProject'],
    ['Slash', '/', 'tab.nextTab'],
    ['Slash', '?', 'tab.prevTab'],
  ] as const)('forwards %s (%s) only from the focused page', async (code, key, commandId) => {
    const { manager, source } = await createSource()
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })
    const reverse = commandId === 'tab.prevTab' || commandId === 'workspace.prevProject'
    manager.syncFindShortcut({
      configVersion: 8,
      bindings: [],
      pageBindings: [
        {
          commandId,
          bindings: [{ code, modifiers: reverse ? ['primary', 'shift'] : ['primary'] }],
        },
      ],
    })
    const preventDefault = vi.fn()
    const input = {
      type: 'keyDown',
      key,
      code,
      shift: key === '?' || key === '>',
      meta: process.platform === 'darwin',
      control: process.platform !== 'darwin',
    }
    source.isFocused.mockReturnValueOnce(false)
    source.emit('before-input-event', { preventDefault }, input)
    expect(preventDefault).not.toHaveBeenCalled()
    source.emit('before-input-event', { preventDefault }, input)
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(electronMocks.mainWebContents.send).toHaveBeenCalledWith(
      browserIpcEvents.findShortcutTriggered,
      expect.objectContaining({ commandId, tabId: 'source-tab', workspaceKey: '/workspace/a' }),
    )
  })

  it('forwards only the synced find chord and correlates native find results', async () => {
    const { manager, source } = await createSource()
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })
    expect(
      manager.syncFindShortcut({
        configVersion: 7,
        bindings: [{ code: 'KeyF', modifiers: ['primary'] }],
      }),
    ).toEqual({ appliedConfigVersion: 7 })

    const preventDefault = vi.fn()
    source.emit(
      'before-input-event',
      { preventDefault },
      {
        type: 'keyDown',
        key: 'f',
        code: 'KeyF',
        isAutoRepeat: false,
        isComposing: false,
        shift: false,
        control: process.platform !== 'darwin',
        alt: false,
        meta: process.platform === 'darwin',
        location: 0,
        modifiers: [],
      },
    )
    expect(preventDefault).toHaveBeenCalledOnce()
    const shortcutEvent = electronMocks.mainWebContents.send.mock.calls.find(
      ([channel]) => channel === browserIpcEvents.findShortcutTriggered,
    )
    expect(shortcutEvent?.[1]).toMatchObject({
      commandId: 'workbench.find',
      configVersion: 7,
      tabId: 'source-tab',
      workspaceKey: '/workspace/a',
    })

    manager.syncFindShortcut({
      configVersion: 8,
      bindings: [],
      pageBindings: [
        { commandId: 'browser.reload', bindings: [{ code: 'KeyR', modifiers: ['primary'] }] },
      ],
    })
    const reload = {
      type: 'keyDown',
      code: 'KeyR',
      key: 'r',
      meta: process.platform === 'darwin',
      control: process.platform !== 'darwin',
    }
    source.isFocused.mockReturnValueOnce(false)
    source.emit('before-input-event', { preventDefault }, reload)
    source.emit('before-input-event', { preventDefault }, { ...reload, isComposing: true })
    source.emit('before-input-event', { preventDefault }, { ...reload, isAutoRepeat: true })
    expect(preventDefault).toHaveBeenCalledOnce()
    source.emit('before-input-event', { preventDefault }, reload)
    expect(preventDefault).toHaveBeenCalledTimes(2)
    expect(electronMocks.mainWebContents.send).toHaveBeenCalledWith(
      browserIpcEvents.findShortcutTriggered,
      expect.objectContaining({
        commandId: 'browser.reload',
        configVersion: 8,
        tabId: 'source-tab',
      }),
    )

    const identity = manager.getRuntimeIdentity('source-tab')!
    manager.findInPage({
      ...identity,
      requestToken: 'request-1',
      query: 'needle',
      forward: true,
      findNext: false,
    })
    source.emit(
      'found-in-page',
      {},
      {
        requestId: 41,
        matches: 3,
        activeMatchOrdinal: 1,
        finalUpdate: true,
      },
    )
    expect(electronMocks.mainWebContents.send).toHaveBeenCalledWith(
      browserIpcEvents.findResult,
      expect.objectContaining({ requestToken: 'request-1', matches: 3 }),
    )
  })

  it('rejects find requests from an earlier runtime generation', async () => {
    const { manager } = await createSource()
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })
    const staleIdentity = manager.getRuntimeIdentity('source-tab')!
    manager.destroyView('source-tab')
    await manager.createView('source-tab', 'https://example.com', {
      workspaceKey: '/workspace/a',
      profileId: 'wechat',
    })
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })

    expect(() =>
      manager.findInPage({
        ...staleIdentity,
        requestToken: 'stale-request',
        query: 'needle',
        forward: true,
        findNext: false,
      }),
    ).toThrow('目标已失效')
  })

  it('rejects a main-owned fixed script when the visible View identity was replaced', async () => {
    const { manager, source } = await createSource()
    const identity = manager.getViewRuntimeIdentity('source-tab')!

    source.executeJavaScript.mockResolvedValueOnce({ pageType: 'search-results' })
    await expect(
      manager.executeJavaScriptInView('source-tab', 'fixed-inspection-script', {
        userGesture: false,
        expectedRuntimeGeneration: identity.browserViewRuntimeGeneration,
        expectedWebContentsId: identity.webContentsId,
      }),
    ).resolves.toEqual({ pageType: 'search-results' })

    manager.destroyView('source-tab')
    await manager.createView('source-tab', 'https://example.com', {
      workspaceKey: '/workspace/a',
      profileId: 'wechat',
    })

    await expect(
      manager.executeJavaScriptInView('source-tab', 'fixed-inspection-script', {
        expectedRuntimeGeneration: identity.browserViewRuntimeGeneration,
        expectedWebContentsId: identity.webContentsId,
      }),
    ).rejects.toThrow('不存在或已经销毁')
  })

  it('returns a count-only fallback when Electron omits found-in-page', async () => {
    vi.useFakeTimers()
    try {
      const { manager, source } = await createSource()
      manager.reconcileViews({
        workspaceKey: '/workspace/a',
        views: [{ tabId: 'source-tab', profileId: 'wechat' }],
        activeTabId: 'source-tab',
      })
      source.executeJavaScript.mockResolvedValueOnce(3)

      const identity = manager.getRuntimeIdentity('source-tab')!
      manager.findInPage({
        ...identity,
        requestToken: 'fallback-request',
        query: 'needle',
        forward: true,
        findNext: false,
      })
      await vi.advanceTimersByTimeAsync(300)

      expect(source.findInPage).toHaveBeenCalledWith('needle', {
        forward: true,
        findNext: false,
      })
      expect(electronMocks.mainWebContents.send).toHaveBeenCalledWith(
        browserIpcEvents.findResult,
        expect.objectContaining({
          requestToken: 'fallback-request',
          matches: 3,
          activeMatchOrdinal: 1,
          finalUpdate: true,
        }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects smoke-only native shortcut injection outside isolated test data', async () => {
    const previousTestUserData = process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH
    delete process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH
    try {
      const { manager } = await createSource()
      expect(() => manager.dispatchFindShortcutForSmoke('source-tab')).toThrow('隔离测试环境')
    } finally {
      if (previousTestUserData === undefined) {
        delete process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH
      } else {
        process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH = previousTestUserData
      }
    }
  })

  it('preserves background POST body, content type and referrer without stealing focus', async () => {
    const { source } = await createSource()
    const postData = [{ type: 'rawData', bytes: Buffer.from('title=hello') }]
    const referrer = {
      url: 'https://example.com/source',
      policy: 'strict-origin-when-cross-origin',
    }
    const response = source.windowOpenHandler?.(
      popupDetails({
        url: 'https://example.com/submit',
        disposition: 'background-tab',
        referrer,
        postBody: {
          contentType: 'multipart/form-data',
          boundary: 'popup-boundary',
          data: postData,
        },
      }),
    )

    const returned = response.createWindow({ webPreferences: {} })
    const popupView = electronMocks.createdViews.at(-1)!

    expect(returned).toBe(popupView.webContents)
    expect(popupView.focusOnNavigation).toBe(false)
    expect(popupView.webContents.loadURL).toHaveBeenCalledWith('https://example.com/submit', {
      httpReferrer: referrer,
      postData,
      extraHeaders: 'Content-Type: multipart/form-data; boundary=popup-boundary\n',
    })
    expect(electronMocks.mainWebContents.send).toHaveBeenCalledWith(
      browserIpcEvents.popupCreated,
      expect.objectContaining({ disposition: 'background-tab', activate: false }),
    )
  })

  it('closes an unadopted popup after the bounded handshake timeout', async () => {
    vi.useFakeTimers()
    try {
      const { manager, source } = await createSource()
      const response = source.windowOpenHandler?.(popupDetails())
      const popupWebContents = electronMocks.makeWebContents(source.session)
      response.createWindow({ webContents: popupWebContents })
      const popupEvent = electronMocks.mainWebContents.send.mock.calls.find(
        ([channel]) => channel === browserIpcEvents.popupCreated,
      )
      const popupTabId = popupEvent?.[1].tabId as string

      vi.advanceTimersByTime(10_000)

      expect(popupWebContents.close).toHaveBeenCalledOnce()
      expect(manager.listViewsForWorkspace('/workspace/a')).toEqual([
        expect.objectContaining({ tabId: 'source-tab' }),
      ])
      expect(electronMocks.mainWebContents.send).toHaveBeenCalledWith(
        browserIpcEvents.runtimeTabClosed,
        { tabId: popupTabId, workspaceKey: '/workspace/a', reason: 'adoption-failed' },
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a claimed popup alive beyond ten seconds while workspace adoption is running', async () => {
    vi.useFakeTimers()
    try {
      const { manager, source } = await createSource()
      const response = source.windowOpenHandler?.(popupDetails())
      const popupWebContents = electronMocks.makeWebContents(source.session)
      response.createWindow({ webContents: popupWebContents })
      const popupEvent = electronMocks.mainWebContents.send.mock.calls.find(
        ([channel]) => channel === browserIpcEvents.popupCreated,
      )
      const popupTabId = popupEvent?.[1].tabId as string

      manager.beginPopupAdoption(popupTabId)
      vi.advanceTimersByTime(60_000)

      expect(popupWebContents.close).not.toHaveBeenCalled()
      await expect(manager.getRuntimeDiagnostics(popupTabId)).resolves.toMatchObject({
        popup: { adoptionState: 'adopting' },
      })

      manager.acceptPopup(popupTabId)
      vi.advanceTimersByTime(5 * 60_000)
      expect(popupWebContents.close).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('still closes a claimed popup when renderer never completes adoption', async () => {
    vi.useFakeTimers()
    try {
      const { manager, source } = await createSource()
      const response = source.windowOpenHandler?.(popupDetails())
      const popupWebContents = electronMocks.makeWebContents(source.session)
      response.createWindow({ webContents: popupWebContents })
      const popupEvent = electronMocks.mainWebContents.send.mock.calls.find(
        ([channel]) => channel === browserIpcEvents.popupCreated,
      )
      const popupTabId = popupEvent?.[1].tabId as string

      manager.beginPopupAdoption(popupTabId)
      vi.advanceTimersByTime(4 * 60_000)
      manager.beginPopupAdoption(popupTabId)
      vi.advanceTimersByTime(60_000)

      expect(popupWebContents.close).toHaveBeenCalledOnce()
      expect(manager.listViewsForWorkspace('/workspace/a')).toEqual([
        expect.objectContaining({ tabId: 'source-tab' }),
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('moves the same runtime between native hosts and routes events only to its owner', async () => {
    const { manager, source } = await createSource()
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })
    const view = electronMocks.createdViews[0]
    const identityBefore = manager.getRuntimeIdentity('source-tab')
    const auxiliaryWindow = electronMocks.makeBrowserWindow()
    manager.registerHost('aux-1', auxiliaryWindow as never, '/workspace/a')
    manager.updateBoundsForWindow('aux-1', { x: 0, y: 72, width: 900, height: 600 })

    manager.transferViewToHost('source-tab', 'main', 'aux-1')

    expect(manager.getViewOwnerWindowId('source-tab')).toBe('aux-1')
    expect(manager.getRuntimeIdentity('source-tab')).toEqual(identityBefore)
    expect(auxiliaryWindow.contentView.addChildView).toHaveBeenCalledWith(view)
    expect(view.setVisible).toHaveBeenLastCalledWith(true)
    expect(source.close).not.toHaveBeenCalled()
    const loadCountAfterMove = source.loadURL.mock.calls.length

    electronMocks.mainWebContents.send.mockClear()
    source.emit('page-title-updated', {}, 'Moved page')
    expect(auxiliaryWindow.webContents.send).toHaveBeenCalledWith(
      browserIpcEvents.pageMetaChanged,
      expect.objectContaining({ tabId: 'source-tab', title: 'Moved page' }),
    )
    expect(electronMocks.mainWebContents.send).not.toHaveBeenCalled()

    manager.reconcileViews({ workspaceKey: '/workspace/a', views: [], activeTabId: null })
    expect(manager.getViewOwnerWindowId('source-tab')).toBe('aux-1')
    expect(source.close).not.toHaveBeenCalled()

    manager.transferViewToHost('source-tab', 'aux-1', 'main')
    expect(manager.getViewOwnerWindowId('source-tab')).toBe('main')
    expect(manager.getRuntimeIdentity('source-tab')).toEqual(identityBefore)
    expect(source.loadURL).toHaveBeenCalledTimes(loadCountAfterMove)
  })

  it('routes a detached window native-menu new Tab request to the main Tab owner', async () => {
    const { manager, source } = await createSource()
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })
    const auxiliaryWindow = electronMocks.makeBrowserWindow()
    manager.registerHost('aux-context-menu', auxiliaryWindow as never, '/workspace/a')
    manager.transferViewToHost('source-tab', 'main', 'aux-context-menu')
    electronMocks.mainWebContents.send.mockClear()
    auxiliaryWindow.webContents.send.mockClear()

    source.emit(
      'context-menu',
      {},
      {
        selectionText: '',
        linkURL: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=detached',
        srcURL: '',
        isEditable: false,
        mediaType: 'none',
        editFlags: {},
      },
    )
    const openLink = electronMocks.builtMenuTemplates
      .at(-1)
      ?.find((item) => item.id === 'open-link')
    expect(openLink).toBeDefined()

    openLink.click({}, auxiliaryWindow, {})

    expect(electronMocks.mainWebContents.send).toHaveBeenCalledWith(
      browserIpcEvents.requestOpenTab,
      {
        initialUrl: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=detached',
        workspaceKey: '/workspace/a',
        profileId: 'wechat',
        sourceTabId: 'source-tab',
        forceNew: true,
      },
    )
    expect(auxiliaryWindow.webContents.send).not.toHaveBeenCalledWith(
      browserIpcEvents.requestOpenTab,
      expect.anything(),
    )
    expect(electronMocks.mainWindow.show).toHaveBeenCalledOnce()
    expect(electronMocks.mainWindow.focus).toHaveBeenCalledOnce()
  })

  it('rolls a failed target attach back to the source host', async () => {
    const { manager, source } = await createSource()
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })
    const view = electronMocks.createdViews[0]
    const auxiliaryWindow = electronMocks.makeBrowserWindow()
    auxiliaryWindow.contentView.addChildView.mockImplementationOnce(() => {
      throw new Error('target attach failed')
    })
    manager.registerHost('aux-failing', auxiliaryWindow as never, '/workspace/a')

    expect(() => manager.transferViewToHost('source-tab', 'main', 'aux-failing')).toThrow(
      'target attach failed',
    )
    expect(manager.getViewOwnerWindowId('source-tab')).toBe('main')
    expect(electronMocks.mainWindow.contentView.addChildView).toHaveBeenCalledWith(view)
    expect(source.close).not.toHaveBeenCalled()
  })

  it('adopts a popup from a single-tab auxiliary host into the main host projection', async () => {
    const { manager, source } = await createSource()
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'source-tab', profileId: 'wechat' }],
      activeTabId: 'source-tab',
    })
    const auxiliaryWindow = electronMocks.makeBrowserWindow()
    manager.registerHost('aux-popup', auxiliaryWindow as never, '/workspace/a')
    manager.transferViewToHost('source-tab', 'main', 'aux-popup')
    electronMocks.mainWebContents.send.mockClear()
    auxiliaryWindow.webContents.send.mockClear()

    const response = source.windowOpenHandler?.(popupDetails())
    response.createWindow({ webContents: electronMocks.makeWebContents(source.session) })
    const popupEvent = electronMocks.mainWebContents.send.mock.calls.find(
      ([channel]) => channel === browserIpcEvents.popupCreated,
    )

    expect(popupEvent?.[1]).toMatchObject({ workspaceKey: '/workspace/a' })
    expect(auxiliaryWindow.webContents.send).not.toHaveBeenCalledWith(
      browserIpcEvents.popupCreated,
      expect.anything(),
    )
    const popupTabId = popupEvent?.[1].tabId as string
    expect(manager.getViewOwnerWindowId(popupTabId)).toBe('main')

    manager.acceptPopup(popupTabId)

    expect(electronMocks.mainWindow.show).toHaveBeenCalledOnce()
    expect(electronMocks.mainWindow.focus).toHaveBeenCalledOnce()
    expect(auxiliaryWindow.show).not.toHaveBeenCalled()
  })

  it('routes a top-level Basic Auth challenge and marks a successful navigation authenticated', async () => {
    const { manager, source } = await createSource()
    let complete: ((username?: string, password?: string) => void) | undefined
    let request:
      | Parameters<Parameters<BrowserManager['attachBrowserHttpAuthRequestHandler']>[0]>[0]
      | undefined
    manager.attachBrowserHttpAuthRequestHandler((nextRequest, callback) => {
      request = nextRequest
      complete = callback
      manager.recordHttpAuthOutcome(nextRequest, 'prompted', 1)
    })
    const preventDefault = vi.fn()
    const electronCallback = vi.fn()

    source.emit('did-start-navigation', {}, 'http://frp.example:7500/dashboard', false, true)
    source.emit(
      'login',
      { preventDefault },
      { url: 'http://frp.example:7500/dashboard' },
      { scheme: 'basic', isProxy: false, realm: 'Restricted' },
      electronCallback,
    )

    expect(preventDefault).toHaveBeenCalledOnce()
    expect(request).toMatchObject({
      tabId: 'source-tab',
      origin: 'http://frp.example:7500',
      realm: 'Restricted',
      transport: 'insecure-http',
    })
    manager.recordHttpAuthOutcome(request!, 'submitted', 1)
    complete?.('admin', 'secret')
    expect(electronCallback).toHaveBeenCalledWith('admin', 'secret')

    source.emit('did-navigate', {}, 'http://frp.example:7500/dashboard', 200, 'OK')
    await expect(manager.getRuntimeDiagnostics('source-tab')).resolves.toMatchObject({
      httpAuth: {
        origin: 'http://frp.example:7500',
        realm: 'Restricted',
        outcome: 'authenticated',
      },
    })
    manager.destroy()
  })

  it.each([401, 403, 500, -1])(
    'does not label HTTP %s navigation authenticated',
    async (status) => {
      const { manager, source } = await createSource()
      const url = 'https://frp.example/dashboard'
      manager.attachBrowserHttpAuthRequestHandler((request, callback) => {
        manager.recordHttpAuthOutcome(request, 'submitted', 1)
        callback('user', 'fixture-secret')
      })
      source.emit('did-start-navigation', {}, url, false, true)
      source.emit(
        'login',
        { preventDefault: vi.fn() },
        { url },
        { scheme: 'basic', isProxy: false, realm: 'Restricted' },
        vi.fn(),
      )
      source.emit('did-navigate', {}, url, status, '')
      expect((await manager.getRuntimeDiagnostics('source-tab')).httpAuth?.outcome).not.toBe(
        'authenticated',
      )
      manager.destroy()
    },
  )

  it('does not intercept proxy, unsupported, or cross-origin authentication challenges', async () => {
    const { manager, source } = await createSource()
    const handler = vi.fn()
    manager.attachBrowserHttpAuthRequestHandler(handler)
    source.emit('did-start-navigation', {}, 'https://frp.example/', false, true)

    for (const [url, scheme, isProxy] of [
      ['https://frp.example/', 'basic', true],
      ['https://frp.example/', 'digest', false],
      ['https://attacker.example/', 'basic', false],
    ] as const) {
      const preventDefault = vi.fn()
      source.emit(
        'login',
        { preventDefault },
        { url },
        { scheme, isProxy, realm: 'Restricted' },
        vi.fn(),
      )
      expect(preventDefault).not.toHaveBeenCalled()
    }

    expect(handler).not.toHaveBeenCalled()
    manager.destroy()
  })

  it('cancels a Basic Auth callback when the target Browser runtime is gone', async () => {
    const { manager, source } = await createSource()
    let complete: ((username?: string, password?: string) => void) | undefined
    manager.attachBrowserHttpAuthRequestHandler((_request, callback) => {
      complete = callback
    })
    const electronCallback = vi.fn()
    source.emit('did-start-navigation', {}, 'https://frp.example/', false, true)
    source.emit(
      'login',
      { preventDefault: vi.fn() },
      { url: 'https://frp.example/' },
      { scheme: 'basic', isProxy: false, realm: 'Restricted' },
      electronCallback,
    )

    manager.destroyView('source-tab')
    complete?.('admin', 'must-not-be-forwarded')

    expect(electronCallback).toHaveBeenCalledOnce()
    expect(electronCallback).toHaveBeenCalledWith()
    manager.destroy()
  })
})

describe('BrowserManager isolated BigModel login', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    electronMocks.createdViews.length = 0
  })

  async function createLogin(active = true) {
    const manager = new BrowserManager(electronMocks.mainWindow as never)
    const open = vi.fn()
    manager.attachBrowserAuthRequestHandler(open)
    manager.reconcileViews({
      workspaceKey: '/workspace/a',
      views: [{ tabId: 'login-tab', profileId: 'web-account-a' }],
      activeTabId: null,
    })
    await manager.createView('login-tab', 'https://bigmodel.cn/coding-plan/personal/usage', {
      profileId: 'web-account-a',
      workspaceKey: '/workspace/a',
    })
    const view = electronMocks.createdViews[0]
    Object.defineProperty(electronMocks.mainWindow.contentView, 'children', {
      configurable: true,
      get: () => (active ? [view] : []),
    })
    manager.setRendererProjectionActive('login-tab')
    if (!active) manager.setRendererProjectionActive(null)
    view.webContents.currentUrl = 'https://bigmodel.cn/login?redirect=%2Fconsole'
    return { manager, open, source: view.webContents }
  }

  const authCookie = {
    name: 'bigmodel_token_production',
    value: 'test-login-state',
    domain: '.bigmodel.cn',
    path: '/',
    secure: true,
    httpOnly: false,
    session: false,
    sameSite: 'no_restriction' as const,
    expirationDate: Date.now() / 1000 + 3600,
  }

  it('keeps a background Agent login paused until the user opens its own tab', async () => {
    const { manager, source, open } = await createLogin(false)
    const task = { id: 'task', status: 'running', correlation: { conversationId: 'chat' } }
    const pauseForTakeover = vi.fn(() => {
      task.status = 'paused'
    })
    manager.attachTaskRuntime({ getActiveTaskForTab: () => task, pauseForTakeover } as never)
    source.emit('did-navigate-in-page', {}, source.currentUrl, true)
    expect(open).not.toHaveBeenCalled()
    expect(pauseForTakeover).toHaveBeenCalledWith('task', expect.stringContaining('登录'))
    Object.defineProperty(electronMocks.mainWindow.contentView, 'children', {
      configurable: true,
      get: () => [electronMocks.createdViews[0]],
    })
    manager.setRendererProjectionActive('login-tab')
    expect(open).toHaveBeenCalledOnce()
    expect(task.status).toBe('paused')
    manager.destroy()
  })

  it('routes both full and SPA login navigation without starting duplicate windows', async () => {
    const { manager, source, open } = await createLogin()
    source.emit('did-navigate', {}, source.currentUrl)
    source.emit('did-navigate-in-page', {}, source.currentUrl, true)
    expect(open).toHaveBeenCalledTimes(2)
    expect(open.mock.calls[1][0]).toBe(open.mock.calls[0][0])
    expect(open.mock.calls[0][0]).toMatchObject({
      provider: 'bigmodel',
      profileId: 'web-account-a',
      tabId: 'login-tab',
    })
    manager.destroy()
  })

  it('defers a background login window until its original tab is activated', async () => {
    const { manager, source, open } = await createLogin(false)
    source.emit('did-navigate-in-page', {}, source.currentUrl, true)
    expect(open).not.toHaveBeenCalled()
    const view = electronMocks.createdViews[0]
    Object.defineProperty(electronMocks.mainWindow.contentView, 'children', {
      configurable: true,
      get: () => [view],
    })
    manager.setRendererProjectionActive('login-tab')
    expect(open).toHaveBeenCalledOnce()
    const request = open.mock.calls[0][0]
    manager.cancelBrowserAuth(request)
    manager.setRendererProjectionActive('login-tab')
    expect(open).toHaveBeenCalledOnce()
    manager.destroy()
  })

  it('returns login state to the same profile and loads the authenticated page', async () => {
    const { manager, source, open } = await createLogin()
    source.emit('did-navigate-in-page', {}, source.currentUrl, true)
    const request = open.mock.calls[0][0]
    const originalSession = source.session
    await manager.completeBrowserAuth({
      ...request,
      type: 'browser-auth-complete',
      returnUrl: 'https://bigmodel.cn/console',
      cookies: [authCookie],
    })
    expect(source.session).toBe(originalSession)
    expect(manager.getViewProfileId('login-tab')).toBe('web-account-a')
    expect(originalSession.cookies.set).toHaveBeenCalledWith(
      expect.objectContaining({
        name: authCookie.name,
        value: authCookie.value,
        url: 'https://bigmodel.cn/',
      }),
    )
    expect(originalSession.cookies.flushStore).toHaveBeenCalled()
    expect(source.loadURL).toHaveBeenLastCalledWith('https://bigmodel.cn/console')
    expect(manager.isBrowserAuthCurrent(request)).toBe(false)
    manager.destroy()
  })

  it('rejects expired tokens and completions from a closed or recreated tab', async () => {
    const { manager, source, open } = await createLogin()
    source.emit('did-navigate-in-page', {}, source.currentUrl, true)
    const request = open.mock.calls[0][0]
    const complete = {
      ...request,
      type: 'browser-auth-complete' as const,
      returnUrl: 'https://bigmodel.cn/console',
      cookies: [authCookie],
    }
    await expect(
      manager.completeBrowserAuth({ ...complete, cookies: [{ ...authCookie, expirationDate: 1 }] }),
    ).rejects.toThrow('有效')
    manager.destroyView('login-tab')
    await manager.createView('login-tab', 'https://bigmodel.cn/', {
      profileId: 'web-account-a',
      workspaceKey: '/workspace/a',
    })
    await expect(manager.completeBrowserAuth(complete)).rejects.toThrow('失效')
    manager.destroy()
  })
})
