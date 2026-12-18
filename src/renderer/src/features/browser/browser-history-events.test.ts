import { afterEach, expect, it, vi } from 'vitest'
import { clearBrowserHistory, observeBrowserHistoryChanged } from './browser-history-events'

afterEach(() => vi.unstubAllGlobals())

it('coalesces concurrent requests and notifies only after a successful write', async () => {
  const clearHistory = vi
    .fn()
    .mockRejectedValueOnce(new Error('write failed'))
    .mockResolvedValue(undefined)
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), { cclinkStudio: { browser: { clearHistory } } }),
  )
  const notify = vi.fn()
  const stop = observeBrowserHistoryChanged(notify)
  const first = clearBrowserHistory()
  expect(clearBrowserHistory()).toBe(first)
  await expect(first).rejects.toThrow('write failed')
  expect(notify).not.toHaveBeenCalled()
  const retry = clearBrowserHistory()
  expect(notify).not.toHaveBeenCalled()
  await retry
  expect(clearHistory).toHaveBeenCalledTimes(2)
  expect(notify).toHaveBeenCalledOnce()
  stop()
  await clearBrowserHistory()
  expect(notify).toHaveBeenCalledOnce()
})
