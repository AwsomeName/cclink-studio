// @vitest-environment jsdom
import type { WebContentsView } from 'electron'
import { createContext, runInContext, runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserNightMode, isLightPage } from './browser-night-mode'

const transparent = 'rgba(0, 0, 0, 0)'
const black = 'rgb(12, 14, 17)'
const white = 'rgb(255, 255, 255)'
const light = { samples: Array(49).fill(255), hasFilters: false }
const dark = { samples: Array(49).fill(20), hasFilters: false }

function layer(backgroundColor = transparent, backgroundImage = 'none') {
  return { backgroundColor, backgroundImage, colorScheme: 'normal', getPropertyValue: () => '' }
}

// Run the production isolated scripts together, including cancellation and debounce.
function page() {
  const harness = fixture()
  const html = layer()
  const root = layer()
  const app = layer()
  const first = { ...layer(), matches: () => false }
  const body = { ...layer(), firstElementChild: first }
  const elementsFromPoint = vi.fn((_x: number, _y: number) => [root, body, html])
  const media = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }
  const observe = vi.fn()
  const disconnect = vi.fn()
  let notify!: () => void
  const document = {
    contentType: 'text/html',
    documentElement: html,
    body,
    elementsFromPoint,
    getElementById: (id: string) => (id === 'root' ? root : app),
  }
  const world = createContext({
    document,
    innerWidth: 700,
    innerHeight: 700,
    getComputedStyle: (node: unknown) => node,
    matchMedia: () => media,
    setTimeout,
    clearTimeout,
    window: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
    MutationObserver: class {
      constructor(callback: () => void) {
        notify = callback
      }
      observe = observe
      disconnect = disconnect
    },
  })
  harness.wc.executeJavaScriptInIsolatedWorld.mockImplementation(async (_id, [{ code }]) =>
    runInContext(code, world),
  )
  return {
    ...harness,
    html,
    body,
    root,
    app,
    document,
    media,
    observe,
    disconnect,
    world,
    notify: () => notify(),
  }
}

function fixture(url = 'https://example.test/') {
  const wc = {
    getURL: vi.fn(() => url),
    isDestroyed: vi.fn(() => false),
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue(light),
    insertCSS: vi.fn().mockResolvedValueOnce('filters').mockResolvedValue('apply'),
    removeInsertedCSS: vi.fn().mockResolvedValue(undefined),
    reload: vi.fn(),
  }
  const debuggerAccess = vi.fn()
  Object.defineProperty(wc, 'debugger', { get: debuggerAccess })
  const view = { webContents: wc, setBackgroundColor: vi.fn() }
  const mode = new BrowserNightMode(view as unknown as WebContentsView)
  return { mode, wc, view, debuggerAccess }
}

describe('web page night mode', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    [white, transparent, 'normal', false, true],
    [transparent, transparent, 'normal', true, true],
    [transparent, transparent, 'light', true, true],
    [transparent, transparent, 'only dark', false, false],
    [transparent, transparent, 'light dark', true, false],
    [transparent, transparent, 'light dark', false, true],
    [black, transparent, 'normal', false, false],
    [white, black, 'normal', false, false],
    [white, white, 'dark', false, true],
    [transparent, 'rgba(0, 0, 0, 0.35)', 'light', false, true],
  ] as const)(
    'samples html %s and body %s with scheme %s (dark preference %s)',
    async (root, body, scheme, prefersDark, expected) => {
      const h = page()
      h.html.backgroundColor = root
      h.html.colorScheme = scheme
      h.body.backgroundColor = body
      h.media.matches = prefersDark
      h.mode.setEnabled(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(h.wc.insertCSS).toHaveBeenCalledTimes(expected ? 2 : 0)
      h.mode.dispose()
    },
  )

  it('requires a strict majority of light samples', () => {
    expect(isLightPage({ ...light, samples: [127, 128] })).toBe(false)
    expect(isLightPage({ ...light, samples: [0, 128, 255] })).toBe(true)
  })

  it.each([
    ['dark root', transparent, [layer(black)], false],
    [
      'stacked translucent layers',
      white,
      [layer('rgba(0, 0, 0, 0.4)'), layer('rgba(0, 0, 0, 0.4)')],
      false,
    ],
    ['opaque card above dark layer', white, [layer(white), layer(black)], true],
    [
      'dark gradient',
      white,
      [layer(white, 'linear-gradient(rgb(11, 23, 32), rgb(32, 38, 50))')],
      false,
    ],
    [
      'radial gradient',
      white,
      [layer(transparent, 'radial-gradient(rgb(4, 5, 6), rgb(22, 23, 24))')],
      false,
    ],
    [
      'light gradient',
      black,
      [layer(black, 'linear-gradient(rgb(210, 210, 210), rgb(255, 255, 255))')],
      true,
    ],
    ['unknown image', white, [layer(white, 'url("image.png")')], false],
  ] as const)('composites %s top down', async (_name, body, layers, expected) => {
    const h = page()
    h.body.backgroundColor = body
    h.document.elementsFromPoint.mockReturnValue([...layers, h.body, h.html])
    h.mode.setEnabled(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.wc.insertCSS).toHaveBeenCalledTimes(expected ? 2 : 0)
    h.mode.dispose()
  })

  it.each([
    ['oklch(0.985 0 0)', 'none', [250, 250, 250, 255], true],
    ['oklch(0.2 0 0)', 'none', [22, 22, 22, 255], false],
    ['oklab(0 0 0 / 0)', 'none', [0, 0, 0, 0], true],
    [
      transparent,
      'linear-gradient(in oklab, oklch(0.2 0 0), oklch(0.2 0 0))',
      [22, 22, 22, 255],
      false,
    ],
  ] as const)('converts modern color %s with image %s', async (css, image, data, expected) => {
    const h = page()
    const context = {
      fillStyle: '',
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      getImageData: () => ({ data }),
    }
    Object.assign(h.world, {
      OffscreenCanvas: class {
        getContext = () => context
      },
    })
    h.body.backgroundColor = white
    h.document.elementsFromPoint.mockReturnValue([layer(css, image), h.body, h.html])
    h.mode.setEnabled(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(context.fillStyle).toMatch(/^okl/)
    expect(h.wc.insertCSS).toHaveBeenCalledTimes(expected ? 2 : 0)
    h.mode.dispose()
  })

  const viewport = { left: 0, top: 0, right: 700, bottom: 700 }
  const mask = 'rgba(0, 0, 0, 0.5)'
  it.each([
    [white, mask, '1', viewport, true],
    ['rgb(245, 245, 245)', mask, '1', viewport, true],
    [white, 'rgb(0, 0, 0)', '0.5', viewport, true],
    [white, black, '1', viewport, false],
    [white, mask, '1', { ...viewport, bottom: 600 }, false],
    [white, mask, '1', { left: 0.4, top: 0.4, right: 699.6, bottom: 699.6 }, true],
    [white, mask, '1', { ...viewport, right: 686 }, true],
  ] as const)(
    'rechecks %s under fixed %s at opacity %s and bounds %j (keeps night mode: %s)',
    async (background, color, opacity, bounds, keep) => {
      const h = page()
      h.body.backgroundColor = background
      h.mode.setEnabled(true)
      await vi.advanceTimersByTimeAsync(2000)
      expect(h.wc.insertCSS).toHaveBeenCalledTimes(2)
      const overlay = {
        ...layer(color),
        position: 'fixed',
        opacity,
        getBoundingClientRect: () => bounds,
      }
      h.document.elementsFromPoint.mockImplementation((x, y) =>
        x < bounds.right && y < bounds.bottom ? [overlay, h.body, h.html] : [h.body, h.html],
      )
      h.notify()
      await vi.advanceTimersByTimeAsync(1000)
      expect(h.wc.removeInsertedCSS).toHaveBeenCalledTimes(keep ? 0 : 2)
      expect(h.view.setBackgroundColor).toHaveBeenLastCalledWith(keep ? '#141414' : '#ffffff')
      h.mode.dispose()
    },
  )

  it('samples a centered 7 by 7 grid and accepts a dark header over a light page', async () => {
    const h = page()
    h.document.elementsFromPoint.mockImplementation((_x, y) =>
      y < 200 ? [layer(black), h.body, h.html] : [h.html],
    )
    h.mode.setEnabled(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.document.elementsFromPoint).toHaveBeenCalledTimes(49)
    expect(h.document.elementsFromPoint).toHaveBeenNthCalledWith(1, 50, 50)
    expect(h.document.elementsFromPoint).toHaveBeenLastCalledWith(650, 650)
    expect(h.wc.insertCSS).toHaveBeenCalledTimes(2)
    h.mode.dispose()
  })

  it.each([
    'about:blank',
    'devtools://devtools/bundled',
    'file:///local',
    'https://site.test/a.PDF?q=x',
  ])('skips %s', async (url) => {
    const { mode, wc, view } = fixture(url)
    mode.setEnabled(true)
    expect(view.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
    await vi.runAllTimersAsync()
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    expect(wc.insertCSS).not.toHaveBeenCalled()
  })

  it.each(['image/png', 'image/svg+xml', 'application/pdf', 'text/plain'])(
    'skips extensionless %s documents in the isolated probe',
    async (contentType) => {
      const { mode, wc, view } = fixture()
      wc.executeJavaScriptInIsolatedWorld.mockImplementation(async (_world, [{ code }]) =>
        runInNewContext(code, { document: { contentType } }),
      )
      mode.setEnabled(true)
      await vi.runAllTimersAsync()
      expect(view.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
      expect(view.setBackgroundColor).not.toHaveBeenCalledWith('#141414')
      expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(10_140, expect.any(Array))
      expect(wc.insertCSS).not.toHaveBeenCalled()
    },
  )

  it('applies once without reload or debugger, restores media once and removes both keys', async () => {
    const { mode, wc, view, debuggerAccess } = fixture()
    mode.setEnabled(true)
    await vi.runAllTimersAsync()
    mode.sync()
    await vi.runAllTimersAsync()
    expect(wc.insertCSS).toHaveBeenCalledTimes(2)
    expect(wc.insertCSS).toHaveBeenCalledWith(
      expect.stringContaining('invert(0.92) hue-rotate(180deg) !important'),
      {
        cssOrigin: 'user',
      },
    )
    expect(wc.insertCSS.mock.calls[0][0]).toContain(
      'invert(1) hue-rotate(180deg) contrast(1.19) !important',
    )
    const css = wc.insertCSS.mock.calls[1][0]
    expect(css).toContain('img, video, canvas, iframe, svg image')
    expect(css).toContain('iframe { background-color: #ffffff !important; }')
    expect(css).not.toContain('picture')
    expect(view.setBackgroundColor).toHaveBeenCalledWith('#141414')
    mode.setEnabled(false)
    expect(view.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
    expect(wc.removeInsertedCSS.mock.calls).toEqual([['apply'], ['filters']])
    expect(wc.reload).not.toHaveBeenCalled()
    expect(debuggerAccess).not.toHaveBeenCalled()
  })

  it('detects delayed SPA dark and light themes, reusing inert Electron user styles', async () => {
    const { mode, wc } = fixture()
    mode.setEnabled(true)
    await vi.advanceTimersByTimeAsync(0)
    wc.executeJavaScriptInIsolatedWorld.mockResolvedValue(dark)
    await vi.runAllTimersAsync()
    expect(wc.removeInsertedCSS).toHaveBeenCalledWith('apply')
    mode.sync()
    await vi.advanceTimersByTimeAsync(0)
    wc.executeJavaScriptInIsolatedWorld.mockResolvedValue({ ...light, hasFilters: true })
    await vi.runAllTimersAsync()
    expect(wc.insertCSS).toHaveBeenCalledTimes(3)
    mode.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rearms after debounced app theme and system preference changes long after hydration', async () => {
    const h = page()
    h.mode.setEnabled(true)
    await vi.advanceTimersByTimeAsync(1500)
    const options = { attributes: true, childList: true }
    for (const node of [h.html, h.body, h.root, h.app, h.body.firstElementChild]) {
      expect(h.observe).toHaveBeenCalledWith(node, options)
    }
    expect(h.disconnect).toHaveBeenCalledTimes(1)
    h.root.backgroundColor = black
    h.notify()
    await vi.advanceTimersByTimeAsync(100)
    h.notify()
    await vi.advanceTimersByTimeAsync(100)
    expect(h.wc.removeInsertedCSS).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(50)
    expect(h.wc.removeInsertedCSS).toHaveBeenCalledWith('apply')
    expect(h.view.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
    expect(h.document.elementsFromPoint).toHaveBeenCalledTimes(49 * 3)
    h.root.backgroundColor = transparent
    h.html.colorScheme = 'light dark'
    h.media.matches = false
    h.html.getPropertyValue = () => 'invert(0.92)'
    h.media.addEventListener.mock.calls.at(-1)![1]()
    await vi.advanceTimersByTimeAsync(150)
    expect(h.wc.insertCSS).toHaveBeenCalledTimes(3)
    expect(h.view.setBackgroundColor).toHaveBeenLastCalledWith('#141414')
    expect(h.wc.executeJavaScriptInIsolatedWorld.mock.calls.every(([id]) => id === 10_140)).toBe(
      true,
    )
    h.mode.dispose()
  })

  it.each(['childList', 'data-bs-theme', 'custom-theme'])(
    'rechecks a late #root change via the DOM observer (%s)',
    async (change) => {
      const h = page()
      const doc = document.implementation.createHTMLDocument()
      const root = doc.createElement('div')
      root.id = 'root'
      doc.body.append(root)
      const child = doc.createElement('main')
      doc.elementsFromPoint = () => [root.firstElementChild ?? root, doc.body, doc.documentElement]
      Object.assign(h.world, {
        document: doc,
        MutationObserver,
        getComputedStyle: (node: Element) =>
          layer(node === child || node.getAttribute(change) === 'dark' ? black : transparent),
      })
      h.mode.setEnabled(true)
      await vi.advanceTimersByTimeAsync(2000)
      expect(h.wc.insertCSS).toHaveBeenCalledTimes(2)
      if (change === 'childList') root.append(child)
      else root.setAttribute(change, 'dark')
      await vi.advanceTimersByTimeAsync(200)
      expect(h.wc.removeInsertedCSS).toHaveBeenCalledWith('apply')
      expect(h.view.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
      h.mode.dispose()
    },
  )

  it('checks again when a theme transition is still light at the debounce boundary', async () => {
    const h = page()
    h.mode.setEnabled(true)
    await vi.advanceTimersByTimeAsync(1500)
    h.root.backgroundColor = 'rgb(185, 186, 190)'
    h.notify()
    await vi.advanceTimersByTimeAsync(500)
    expect(h.wc.removeInsertedCSS).not.toHaveBeenCalled()
    h.root.backgroundColor = black
    await vi.advanceTimersByTimeAsync(500)
    expect(h.wc.removeInsertedCSS).toHaveBeenCalledWith('apply')
    expect(h.view.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
    expect(vi.getTimerCount()).toBe(0)
    h.mode.dispose()
  })

  it.each(['disable', 'dispose', 'navigation', 'skipped URL'] as const)(
    'cancels the isolated observer and pending debounce on %s',
    async (action) => {
      const h = page()
      h.mode.setEnabled(true)
      await vi.advanceTimersByTimeAsync(1500)
      h.notify()
      const listener = h.media.addEventListener.mock.calls.at(-1)![1]
      if (action === 'disable') h.mode.setEnabled(false)
      if (action === 'dispose') h.mode.dispose()
      if (action === 'navigation') {
        h.document.contentType = 'text/plain'
        h.mode.sync(true)
      }
      if (action === 'skipped URL') {
        h.wc.getURL.mockReturnValue('about:blank')
        h.mode.sync()
      }
      expect(h.view.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
      await vi.runAllTimersAsync()
      expect(h.disconnect).toHaveBeenCalledTimes(2)
      expect(h.media.removeEventListener).toHaveBeenLastCalledWith('change', listener)
      expect(h.world.__cclinkNightModeStop).toBeUndefined()
      expect(h.document.elementsFromPoint).toHaveBeenCalledTimes(98)
      expect(h.wc.insertCSS).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it('discards a queued theme signal from an old document', async () => {
    const { wc, mode } = fixture()
    let signal!: (changed: boolean) => void
    wc.executeJavaScriptInIsolatedWorld
      .mockResolvedValueOnce(dark)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          signal = resolve
        }),
      )
      .mockResolvedValue(null)
    mode.setEnabled(true)
    await vi.advanceTimersByTimeAsync(0)
    mode.sync(true)
    signal(true)
    await vi.runAllTimersAsync()
    expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(5)
    expect(wc.insertCSS).not.toHaveBeenCalled()
  })

  it('never darkens the view for a stale author sheet or failed insertion', async () => {
    const { wc, view, mode } = fixture()
    let finish!: (key: string) => void
    wc.insertCSS.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    mode.setEnabled(true)
    await vi.advanceTimersByTimeAsync(0)
    mode.setEnabled(false)
    finish('late-author')
    await vi.runAllTimersAsync()
    expect(wc.removeInsertedCSS).toHaveBeenCalledWith('late-author')
    wc.insertCSS.mockRejectedValue(new Error('gone'))
    mode.setEnabled(true)
    await vi.runAllTimersAsync()
    expect(view.setBackgroundColor).not.toHaveBeenCalledWith('#141414')
    expect(view.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
  })

  it('ignores a late probe from the previous document and survives probe failure', async () => {
    const { mode, wc } = fixture()
    let resolve!: (result: typeof light) => void
    wc.executeJavaScriptInIsolatedWorld
      .mockReturnValueOnce(
        new Promise((r) => {
          resolve = r
        }),
      )
      .mockRejectedValueOnce(new Error('navigated'))
      .mockResolvedValue(dark)
    mode.setEnabled(true)
    mode.sync(true)
    resolve(light)
    await vi.runAllTimersAsync()
    expect(wc.insertCSS).not.toHaveBeenCalled()
  })

  it.each(['disable', 'dispose', 'destroy'] as const)(
    'handles %s during insertion',
    async (action) => {
      const { mode, wc } = fixture()
      let resolve!: (key: string) => void
      wc.insertCSS.mockReturnValueOnce(
        new Promise((r) => {
          resolve = r
        }),
      )
      mode.setEnabled(true)
      await vi.advanceTimersByTimeAsync(0)
      if (action === 'destroy') wc.isDestroyed.mockReturnValue(true)
      if (action === 'disable') mode.setEnabled(false)
      else mode.dispose()
      resolve('late')
      await vi.runAllTimersAsync()
      if (action === 'destroy') expect(wc.removeInsertedCSS).not.toHaveBeenCalled()
      else expect(wc.removeInsertedCSS).toHaveBeenCalledWith('late')
      expect(vi.getTimerCount()).toBe(0)
    },
  )
})
