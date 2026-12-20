import { EventEmitter, once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chromium, type Page } from 'playwright-core'
import { PlaywrightBridge } from './playwright-bridge'
import { executePlaywrightAction } from './playwright-actions'
import { PlaywrightViewConnection } from './playwright-view-connection'

vi.mock('./browser-automation-mode', () => ({ onDemandAutomation: true }))

// Only the native transport is synthetic. Exercise the real grant, binding and action lifecycle.
function view(id: number) {
  const owner = new AbortController()
  const events = Object.assign(new EventEmitter(), {
    isClosed: () => false,
    url: () => 'https://example.test/same?secret=value',
    waitForEvent: vi.fn(async () => (await once(events, 'dialog'))[0]),
  })
  const page = events as unknown as Page
  const target = {
    contents: { id, isDestroyed: () => false } as Electron.WebContents,
    signal: owner.signal,
    taskId: 'task-' + id,
    isCurrent: () => !owner.signal.aborted,
  }
  vi.spyOn(PlaywrightViewConnection.prototype, 'acquire').mockResolvedValueOnce(page)
  vi.spyOn(PlaywrightViewConnection.prototype, 'current', 'get').mockReturnValue(true)
  return { owner, page, events, target }
}

describe('PlaywrightBridge granted views', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('never discovers a port or globally registers same-URL views or popups', async () => {
    const connect = vi.spyOn(chromium, 'connectOverCDP')
    const bridge = new PlaywrightBridge()
    await expect(bridge.connect(9333)).rejects.toThrow('不允许端口')
    await expect(bridge.ensureConnected()).rejects.toThrow('授权')
    const a = view(1)
    const b = view(2)
    await bridge.acquireView('a', a.target)
    await bridge.acquireView('b', b.target)
    expect(bridge.getGrantedViewBinding('a', a.owner.signal)?.page).toBe(a.page)
    expect(bridge.getGrantedViewBinding('a', b.owner.signal)).toBeNull()
    expect(bridge.getGrantedViewBinding('b', undefined)).toBeNull()
    await expect(bridge.acquireView('a', b.target)).rejects.toThrow('占用')
    expect(await bridge.listPages()).toEqual([])
    expect(bridge.getActiveTabId()).toBeNull()
    expect(await bridge.waitForClaimedPageId(b.page, 0)).toBeNull()
    expect((await bridge.getPageBindingDiagnostics('a')).playwrightUrl).toBe(
      'https://example.test/same',
    )
    expect(connect).not.toHaveBeenCalled()
    await bridge.disconnect()
    expect(bridge.getConnectionDiagnostics().pageCount).toBe(0)
  })

  it('shares a pending connection only within one grant and discards a revoked result', async () => {
    const bridge = new PlaywrightBridge()
    const a = view(1)
    let resolve!: (page: Page) => void
    const pending = new Promise<Page>((done) => {
      resolve = done
    })
    vi.mocked(PlaywrightViewConnection.prototype.acquire).mockReset().mockReturnValue(pending)
    const result = Promise.allSettled([
      bridge.acquireView('a', a.target),
      bridge.acquireView('a', a.target),
    ])
    const calls = vi.mocked(PlaywrightViewConnection.prototype.acquire).mock.instances
    expect(calls).toHaveLength(2)
    expect(calls[0]).toBe(calls[1])
    await expect(
      bridge.acquireView('a', {
        ...a.target,
        contents: { ...a.target.contents, id: 2 } as Electron.WebContents,
      }),
    ).rejects.toThrow('占用')
    a.owner.abort()
    resolve(a.page)
    expect(await result).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }])
    expect(a.events.listenerCount('dialog')).toBe(0)
    expect(bridge.getConnectionDiagnostics().pageCount).toBe(0)
    await bridge.disconnect()
  })

  it('keeps diagnostics separate for two grants at the same address and drops sensitive data', async () => {
    const bridge = new PlaywrightBridge()
    const a = view(1)
    const b = view(2)
    await bridge.acquireView('a', a.target)
    await bridge.acquireView('b', b.target)
    const request = { url: a.events.url, method: () => 'GET', resourceType: () => 'document' }
    a.events.emit('request', request)
    a.events.emit('response', { request: () => request, status: () => 403 })
    a.events.emit('console', { type: () => 'error', text: () => 'private text' })
    const actions = bridge.getViewActions(a.page)
    expect(actions.getNetworkLog()).toMatchObject([
      { url: 'https://example.test/same', status: 403 },
    ])
    expect(actions.getConsoleLogs()).toMatchObject([{ type: 'error' }])
    expect(JSON.stringify(actions.getConsoleLogs())).not.toContain('private text')
    expect(bridge.getViewActions(b.page).getConsoleLogs()).toEqual([])
    expect(bridge.getViewActions(b.page).getNetworkLog()).toEqual([])
    a.owner.abort()
    expect(() => actions.getNetworkLog()).toThrow()
    await bridge.disconnect()
  })

  it('rebinds only the surviving grant after a disconnect and rejects late events', async () => {
    const bridge = new PlaywrightBridge()
    const a = view(1)
    await bridge.acquireView('a', a.target)
    const first = bridge.getGrantedViewBinding('a', a.owner.signal)!
    bridge.getViewActions(a.page).setRouteHandler('**/test', { action: 'block' })
    a.events.emit('close')
    expect(bridge.getGrantedViewBinding('a', a.owner.signal)).toBeNull()
    const next = view(1)
    await bridge.acquireView('a', a.target)
    expect(bridge.getViewActions(next.page).getRouteHandler('**/test')).toBeUndefined()
    expect(bridge.getGrantedViewBinding('a', a.owner.signal)!.generation).toBeGreaterThan(
      first.generation,
    )
    a.owner.abort()
    const replacement = view(2)
    await bridge.acquireView('a', replacement.target)
    next.events.emit('close')
    expect(bridge.getGrantedViewBinding('a', replacement.owner.signal)?.page).toBe(replacement.page)
    await bridge.disconnect()
    await expect(bridge.acquireView('a', replacement.target)).rejects.toThrow('授权')
  })

  it.each(['paused', 'replaced', 'dismiss', 'timeout'])(
    'keeps explicit dialogs page-local (%s)',
    async (outcome) => {
      let running = true
      const bridge = new PlaywrightBridge(null, null, (id) => running || id === 'b')
      const a = view(1)
      const b = view(2)
      await bridge.acquireView('a', a.target)
      await bridge.acquireView('b', b.target)
      for (const source of [a, b]) bridge.getViewActions(source.page).setDialogAutoAction('accept')
      const dialog = {
        type: () => 'confirm',
        message: () => '',
        defaultValue: () => '',
        accept: vi.fn(async () => {}),
        dismiss: vi.fn(async () => {}),
      }
      if (outcome === 'timeout') a.events.waitForEvent.mockRejectedValueOnce(new Error('timeout'))
      const result = executePlaywrightAction(
        a.page,
        { type: 'handleDialog', action: 'dismiss' },
        bridge,
      )
      b.events.emit('dialog', dialog)
      expect(dialog.accept).toHaveBeenCalledOnce()
      dialog.accept.mockClear()
      if (outcome === 'timeout') await expect(result).rejects.toThrow('timeout')
      else {
        await expect(bridge.waitForDialog(a.page)).rejects.toThrow('已有工具')
        running = outcome !== 'paused'
        a.events.emit('dialog', dialog)
        if (outcome === 'replaced') a.owner.abort()
        if (outcome === 'dismiss') await expect(result).resolves.toMatchObject({ type: 'confirm' })
        else await expect(result).rejects.toThrow('交由用户处理')
      }
      expect(dialog.dismiss).toHaveBeenCalledTimes(outcome === 'dismiss' ? 1 : 0)
      expect(dialog.accept).not.toHaveBeenCalled()
      a.events.emit('dialog', dialog)
      expect(dialog.accept).toHaveBeenCalledTimes(running && !a.owner.signal.aborted ? 1 : 0)
      await bridge.disconnect()
    },
  )
})
