import { afterEach, describe, expect, it, vi } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { PlaywrightBridge } from './playwright-bridge'
import { executePlaywrightAction } from './playwright-actions'

function fakePage(url: string, title: string): Page {
  return {
    isClosed: () => false,
    url: () => url,
    title: async () => title,
    evaluate: async () => '登录页面',
    addInitScript: async () => undefined,
    on: () => undefined,
    removeListener: () => undefined,
  } as unknown as Page
}

// This suite exercises browser-wide discovery, port recovery and globally registered pages.
// The single-view path is exercised independently in playwright-bridge-view.test.ts.
vi.mock('./browser-automation-mode', () => ({ onDemandAutomation: false }))

describe('PlaywrightBridge port transport', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('keeps console and network diagnostics scoped to the requested page', async () => {
    const bridge = new PlaywrightBridge()
    const zhihuPage = fakePage('https://www.zhihu.com/signin', '知乎登录')
    const baiduPage = fakePage('https://www.baidu.com', '百度')
    const internals = bridge as unknown as {
      pages: Map<string, Page>
      consoleLogs: Array<{
        page: Page
        type: 'error'
        text: string
        timestamp: number
      }>
      networkLog: Array<{
        page: Page
        requestId: string
        method: string
        url: string
        status: number
        timestamp: number
      }>
    }

    internals.pages.set('zhihu-tab', zhihuPage)
    internals.pages.set('baidu-tab', baiduPage)
    internals.consoleLogs.push(
      { page: zhihuPage, type: 'error', text: 'zhihu failed', timestamp: 1 },
      { page: baiduPage, type: 'error', text: 'baidu failed', timestamp: 2 },
    )
    internals.networkLog.push(
      {
        page: zhihuPage,
        requestId: 'zhihu',
        method: 'GET',
        url: 'https://www.zhihu.com/api/login',
        status: 403,
        timestamp: 3,
      },
      {
        page: zhihuPage,
        requestId: 'zhihu-cdn',
        method: 'GET',
        url: 'https://static.zhihu.com/app.js?token=secret',
        status: 502,
        timestamp: 3,
      },
      {
        page: baiduPage,
        requestId: 'baidu',
        method: 'GET',
        url: 'https://www.baidu.com/api',
        status: 500,
        timestamp: 4,
      },
    )

    const diagnostics = await bridge.getPageDiagnostics('zhihu-tab')

    expect(diagnostics?.consoleErrors.map((entry) => entry.text)).toEqual(['zhihu failed'])
    expect(diagnostics?.networkIssues.map((entry) => entry.url)).toEqual([
      'https://www.zhihu.com/api/login',
      'https://static.zhihu.com/app.js',
    ])
  })

  it('keeps one binding when an unclaimed page is later claimed by a real tab id', async () => {
    const bridge = new PlaywrightBridge()
    const page = fakePage('https://example.com', 'Example')

    bridge.registerPage(page, 'temporary-page')
    bridge.registerPage(page, 'project-browser-tab')

    expect(await bridge.listPages()).toEqual([
      {
        tabId: 'project-browser-tab',
        url: 'https://example.com',
        title: 'Example',
      },
    ])
  })

  it('returns only BrowserManager-claimed IDs as stable popup IDs', async () => {
    const bridge = new PlaywrightBridge()
    const page = fakePage('https://example.com/popup', 'Popup')
    const internals = bridge as unknown as {
      claimedViewTabIds: Set<string>
    }

    bridge.registerPage(page, 'temporary-popup-id')
    expect(await bridge.waitForClaimedPageId(page, 0)).toBeNull()

    bridge.registerPage(page, 'browser-popup-stable')
    internals.claimedViewTabIds.add('browser-popup-stable')
    expect(await bridge.waitForClaimedPageId(page, 0)).toBe('browser-popup-stable')
  })

  it('claims a visible Page from a later BrowserContext and uses its Context when active', async () => {
    const bridge = new PlaywrightBridge()
    const emptyContext = { pages: () => [], on: vi.fn() }
    const targetContext = { pages: vi.fn(), on: vi.fn() }
    const page = {
      ...fakePage('https://ziyuan.baidu.com/', '百度搜索资源平台'),
      _guid: 'baidu-target',
      context: () => targetContext,
      bringToFront: vi.fn(),
    } as unknown as Page
    targetContext.pages.mockReturnValue([page])
    const electronSession = { on: vi.fn(), removeListener: vi.fn() }
    const webContents = {
      id: 84,
      session: electronSession,
      _targetId: 'baidu-target',
      isDestroyed: () => false,
    }
    const internals = bridge as unknown as {
      browser: { contexts: () => unknown[]; isConnected: () => boolean }
      context: unknown
    }
    internals.browser = {
      contexts: () => [emptyContext, targetContext],
      isConnected: () => true,
    }
    internals.context = emptyContext

    await expect(
      bridge.claimPageForView('baidu-tab', webContents as any, 'https://ziyuan.baidu.com/'),
    ).resolves.toBe(page)
    await bridge.switchToPage('baidu-tab')

    expect(bridge.getActiveTabId()).toBe('baidu-tab')
    expect(bridge.getPage()).toBe(page)
    expect(page.bringToFront).not.toHaveBeenCalled()
    expect(bridge.getContext()).toBe(targetContext)
    expect(emptyContext.on).toHaveBeenCalledWith('page', expect.any(Function))
    expect(targetContext.on).toHaveBeenCalledWith('page', expect.any(Function))
  })

  it('claims the only unbound Page when another View already owns the same URL', async () => {
    const bridge = new PlaywrightBridge()
    const detach = vi.fn().mockResolvedValue(undefined)
    const context = {
      pages: vi.fn(),
      on: vi.fn(),
      newCDPSession: async (page: Page) => ({
        send: async () => ({
          targetInfo: { targetId: page === existingPage ? 'existing-target' : 'new-target' },
        }),
        detach,
      }),
    }
    const existingPage = {
      ...fakePage('https://example.com/same', 'Existing'),
      _guid: 'existing-target',
      context: () => context,
    } as unknown as Page
    const newPage = {
      ...fakePage('https://example.com/same', 'New'),
      _guid: 'new-target',
      context: () => context,
    } as unknown as Page
    context.pages.mockReturnValue([existingPage, newPage])
    const electronSession = { on: vi.fn(), removeListener: vi.fn() }
    const existingWebContents = {
      id: 84,
      session: electronSession,
      getOrCreateDevToolsTargetId: () => 'existing-target',
      isDestroyed: () => false,
    }
    const newWebContents = {
      id: 85,
      session: electronSession,
      isDestroyed: () => false,
    }
    const internals = bridge as unknown as {
      browser: { contexts: () => unknown[]; isConnected: () => boolean }
      context: unknown
    }
    internals.browser = { contexts: () => [context], isConnected: () => true }
    internals.context = context

    await expect(
      bridge.claimPageForView(
        'existing-tab',
        existingWebContents as any,
        'https://example.com/same',
      ),
    ).resolves.toBe(existingPage)
    await expect(
      bridge.claimPageForView('new-tab', newWebContents as any, 'https://example.com/same'),
    ).resolves.toBe(newPage)
    expect(detach).toHaveBeenCalledTimes(2)
  })

  it('binds a popup by native target without opening a CDP session on the live opener', async () => {
    const bridge = new PlaywrightBridge()
    const url = 'https://example.com/same'
    const probe = vi.fn(async (page: Page) => ({
      send: async () => ({ targetInfo: { targetId: await page.title() } }),
      detach: vi.fn(async () => undefined),
    }))
    const pages: Page[] = []
    const context = { pages: () => pages, on: vi.fn(), newCDPSession: probe }
    Object.assign(bridge, { browser: { contexts: () => [context], isConnected: () => true } })
    const claim = async (id: number, name: string): Promise<Page> => {
      const page = { ...fakePage(url, name), context: () => context } as unknown as Page
      pages.push(page)
      const wc = { id, getOrCreateDevToolsTargetId: () => name, isDestroyed: () => false }
      expect(await bridge.claimPageForView(name, wc as never, url)).toBe(page)
      return page
    }
    const opener = await claim(1, 'opener')
    const popup = await claim(2, 'popup')
    const nested = await claim(3, 'nested')
    expect(probe.mock.calls.map(([page]) => page)).toEqual([opener, popup, nested])
    expect(bridge.getPageById('opener')).toBe(opener)
    expect(bridge.getPageById('popup')).toBe(popup)
  })

  it('never binds the only same-URL Page when its real target ID belongs to another View', async () => {
    vi.useFakeTimers()
    const bridge = new PlaywrightBridge()
    const detach = vi.fn().mockResolvedValue(undefined)
    const context = {
      pages: vi.fn(),
      on: vi.fn(),
      newCDPSession: async () => ({
        send: async () => ({ targetInfo: { targetId: 'another-native-view' } }),
        detach,
      }),
    }
    const page = {
      ...fakePage('https://example.com/same', 'Other account'),
      context: () => context,
    } as unknown as Page
    context.pages.mockReturnValue([page])
    const internals = bridge as unknown as { browser: unknown; context: unknown }
    internals.browser = { contexts: () => [context], isConnected: () => true }
    internals.context = context
    const wc = {
      id: 99,
      getOrCreateDevToolsTargetId: () => 'expected-native-view',
      isDestroyed: () => false,
      session: { on: vi.fn(), removeListener: vi.fn() },
    }
    const rejected = expect(
      bridge.claimPageForView('tab', wc as never, page.url()),
    ).rejects.toThrow('找不到匹配')
    await vi.advanceTimersByTimeAsync(1100)
    await rejected
    expect(detach).toHaveBeenCalledTimes(1)
    expect(bridge.getPageBindingIdentity('tab')).toBeNull()
  })

  it('uses one bounded native CDP connection for concurrent recovery requests', async () => {
    const browser = fakeBrowser([])
    const connect = vi
      .spyOn(chromium, 'connectOverCDP')
      .mockResolvedValue(browser as unknown as Browser)
    const beforeConnect = vi.fn()
    const bridge = new PlaywrightBridge(null, { beforeConnect, ready: vi.fn(), failed: vi.fn() })

    await Promise.all([bridge.connect(9333), bridge.ensureConnected('parallel_tool')])

    expect(connect).toHaveBeenCalledTimes(1)
    expect(beforeConnect).toHaveBeenCalledTimes(1)
    expect(beforeConnect).toHaveBeenCalledBefore(connect)
    expect(connect).toHaveBeenCalledWith('http://127.0.0.1:9333', {
      noDefaults: true,
      headers: { Connection: 'keep-alive' },
      timeout: 5_000,
    })
    expect(bridge.getConnectionGeneration()).toBe(1)
    await bridge.disconnect()
  })

  it('does not initialize blank views when a pending connection is stopped', async () => {
    const beforeConnect = vi.fn()
    const connect = vi.spyOn(chromium, 'connectOverCDP').mockResolvedValue(fakeBrowser([]))
    const bridge = new PlaywrightBridge(null, { beforeConnect, ready: vi.fn(), failed: vi.fn() })
    const connecting = bridge.connect(9333)
    const stopped = bridge.disconnect()
    await expect(connecting).rejects.toThrow('作废')
    await stopped
    expect(beforeConnect).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })

  it('reconnects from the disconnected event and clears stale route state', async () => {
    const firstBrowser = fakeBrowser([])
    const secondBrowser = fakeBrowser([])
    vi.spyOn(chromium, 'connectOverCDP')
      .mockResolvedValueOnce(firstBrowser)
      .mockResolvedValueOnce(secondBrowser)
    const bridge = new PlaywrightBridge()
    await bridge.connect(9334)
    bridge.setRouteHandler('**/api/**', { action: 'block' })

    firstBrowser.emitDisconnected()

    await vi.waitFor(() => expect(bridge.isConnected()).toBe(true))
    expect(bridge.getConnectionGeneration()).toBe(2)
    expect(bridge.getRoutePatterns()).toEqual([])
    await bridge.disconnect()
  })

  it('forces one reconnect when a live View continuously sees zero contexts', async () => {
    vi.useFakeTimers()
    const emptyBrowser = fakeBrowser([])
    const page = eventPage('https://example.com/', 'Example', 'target-a')
    const recoveredContext = fakeContext([page])
    const recoveredBrowser = fakeBrowser([recoveredContext])
    vi.spyOn(chromium, 'connectOverCDP')
      .mockResolvedValueOnce(emptyBrowser as unknown as Browser)
      .mockResolvedValueOnce(recoveredBrowser as unknown as Browser)
    const bridge = new PlaywrightBridge()
    await bridge.connect(9444)
    const webContents = {
      id: 77,
      _targetId: 'target-a',
      session: { on: vi.fn(), removeListener: vi.fn() },
      isDestroyed: () => false,
    }

    const claim = bridge.claimPageForView('live-tab', webContents as never, 'https://example.com/')
    await vi.advanceTimersByTimeAsync(1_100)

    await expect(claim).resolves.toBe(page)
    expect(bridge.getConnectionGeneration()).toBe(2)
    expect(bridge.getConnectionDiagnostics()).toMatchObject({
      forcedByEmptyContexts: true,
      contextCount: 1,
      pageCount: 1,
    })
    await bridge.disconnect()
  })

  it('leaves workbench dialogs to the native prompt instead of auto-dismissing them', async () => {
    const workbench = eventPage('http://localhost:5173/', 'CCLink Studio')
    const dialogListeners: Array<(value: unknown) => void> = []
    const originalOn = workbench.on.bind(workbench)
    ;(workbench as unknown as { on: (event: string, listener: never) => void }).on = (
      event,
      listener,
    ) => {
      if (event === 'dialog') dialogListeners.push(listener)
      originalOn(event as never, listener)
    }
    vi.spyOn(chromium, 'connectOverCDP').mockResolvedValue(
      fakeBrowser([fakeContext([workbench])]) as unknown as Browser,
    )
    const bridge = new PlaywrightBridge()
    await bridge.connect(9555)

    // Playwright only auto-dismisses dialogs on pages without a 'dialog' listener.
    expect(dialogListeners).toHaveLength(1)
    const dialog = { type: () => 'confirm', accept: vi.fn(), dismiss: vi.fn() }
    dialogListeners[0](dialog)
    expect(dialog.accept).not.toHaveBeenCalled()
    expect(dialog.dismiss).not.toHaveBeenCalled()
    await bridge.disconnect()
  })

  it.each(['paused', 'replaced', 'dismiss', 'timeout'])(
    'keeps a pending dialog action exclusive to its live task (%s)',
    async (outcome) => {
      let running = true
      const bridge = new PlaywrightBridge(null, null, (id) => running || id === 'other')
      const dialog = {
        type: () => 'confirm',
        message: () => '',
        defaultValue: () => '',
        accept: vi.fn(),
        dismiss: vi.fn(),
      }
      let resolve!: (value: typeof dialog) => void
      let reject!: (error: Error) => void
      const pending = new Promise<typeof dialog>((done, fail) => {
        resolve = done
        reject = fail
      })
      const create = (id: string) => {
        const listeners: Array<(value: unknown) => void> = []
        const page = {
          ...fakePage('https://example.com', id),
          on: (event: string, callback: (value: unknown) => void) => {
            if (event === 'dialog') listeners.push(callback)
          },
          waitForEvent: () => pending,
        } as unknown as Page
        bridge.registerPage(page, id)
        return { page, emit: () => listeners.forEach((listener) => listener(dialog)) }
      }
      const source = create('source')
      const result = executePlaywrightAction(
        source.page,
        { type: 'handleDialog', action: 'dismiss' },
        bridge,
        () => {
          if (outcome === 'replaced') throw new Error('网页任务已变化')
        },
      )
      await expect(bridge.waitForDialog(source.page)).rejects.toThrow('已有工具')
      running = outcome !== 'paused'
      create('other').emit()
      expect(dialog.accept).toHaveBeenCalledOnce()
      dialog.accept.mockClear()
      if (outcome === 'timeout') {
        reject(new Error('timeout'))
        await expect(result).rejects.toThrow('timeout')
      } else {
        source.emit()
        resolve(dialog)
        if (outcome === 'dismiss') await expect(result).resolves.toMatchObject({ type: 'confirm' })
        else await expect(result).rejects.toThrow(/交由用户处理|网页任务已变化/)
      }
      expect(dialog.accept).not.toHaveBeenCalled()
      expect(dialog.dismiss).toHaveBeenCalledTimes(outcome === 'dismiss' ? 1 : 0)
      source.emit()
      expect(dialog.accept).toHaveBeenCalledTimes(running ? 1 : 0)
    },
  )

  it('ignores a late close callback from an older generation', () => {
    const bridge = new PlaywrightBridge()
    const oldPage = eventPage('https://old.example/', 'Old')
    const newPage = eventPage('https://new.example/', 'New')
    bridge.registerPage(oldPage, 'stable-tab', 1, 42)
    ;(bridge as never as { connectionGeneration: number }).connectionGeneration = 2
    bridge.registerPage(newPage, 'stable-tab', 2, 42)

    oldPage.emit('close')

    expect(bridge.getPageById('stable-tab')).toBe(newPage)
  })

  it('does not unregister a newer binding when an older claim cleanup arrives late', () => {
    const bridge = new PlaywrightBridge()
    const oldPage = eventPage('https://old.example/', 'Old')
    const newPage = eventPage('https://new.example/', 'New')
    bridge.registerPage(oldPage, 'stable-tab', 1, 42)
    const oldBinding = bridge.getPageBindingIdentity('stable-tab')!
    bridge.registerPage(newPage, 'stable-tab', 2, 42)

    expect(bridge.unregisterPageIfMatches('stable-tab', oldBinding)).toBe(false)
    expect(bridge.getPageById('stable-tab')).toBe(newPage)
  })

  it('requires Page, generation and WebContents identity for conditional unregister', () => {
    const bridge = new PlaywrightBridge()
    const page = eventPage('https://example.com/', 'Current')
    bridge.registerPage(page, 'stable-tab', 3, 42)
    const binding = bridge.getPageBindingIdentity('stable-tab')!

    expect(bridge.unregisterPageIfMatches('stable-tab', { ...binding, generation: 2 })).toBe(false)
    expect(bridge.unregisterPageIfMatches('stable-tab', { ...binding, webContentsId: 99 })).toBe(
      false,
    )
    expect(bridge.unregisterPageIfMatches('stable-tab', binding)).toBe(true)
    expect(bridge.getPageById('stable-tab')).toBeNull()
  })
})

function fakeContext(pages: Page[]): BrowserContext {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  return {
    pages: () => pages,
    on: (event: string, listener: (...args: unknown[]) => void) => {
      const current = listeners.get(event) ?? new Set()
      current.add(listener)
      listeners.set(event, current)
      return undefined as never
    },
    removeListener: (event: string, listener: (...args: unknown[]) => void) => {
      listeners.get(event)?.delete(listener)
      return undefined as never
    },
  } as unknown as BrowserContext
}

function fakeBrowser(contexts: BrowserContext[]): Browser & { emitDisconnected(): void } {
  let connected = true
  const disconnected = new Set<() => void>()
  const browser = {
    contexts: () => contexts,
    isConnected: () => connected,
    on: (event: string, listener: () => void) => {
      if (event === 'disconnected') disconnected.add(listener)
    },
    removeListener: (event: string, listener: () => void) => {
      if (event === 'disconnected') disconnected.delete(listener)
    },
    emitDisconnected: () => {
      connected = false
      for (const listener of disconnected) listener()
    },
    close: async () => browser.emitDisconnected(),
  }
  return browser as unknown as Browser & { emitDisconnected(): void }
}

function eventPage(
  url: string,
  title: string,
  targetId?: string,
): Page & { emit(event: string): void } {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  return {
    _target: targetId ? { _targetId: targetId } : undefined,
    isClosed: () => false,
    url: () => url,
    title: async () => title,
    context: () => fakeContext([]),
    bringToFront: async () => undefined,
    on: (event: string, listener: (...args: unknown[]) => void) => {
      const current = listeners.get(event) ?? new Set()
      current.add(listener)
      listeners.set(event, current)
    },
    removeListener: (event: string, listener: (...args: unknown[]) => void) => {
      listeners.get(event)?.delete(listener)
    },
    emit: (event: string) => {
      for (const listener of listeners.get(event) ?? []) listener()
    },
  } as unknown as Page & { emit(event: string): void }
}
