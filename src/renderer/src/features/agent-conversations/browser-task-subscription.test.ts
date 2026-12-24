import type { BrowserTaskRun } from '@shared/ipc/browser'
import { expect, it, vi } from 'vitest'
import { observeConversationBrowserTasks } from './browser-task-subscription'
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import { useBrowserDownloadStore } from '../../stores/browser-download-store'

it.each([true, false])(
  'shares browser events while either chat remains open (close side first: %s)',
  async (sideFirst) => {
    const off = vi.fn()
    const subscribe = vi.fn(() => off)
    const listDownloads = vi.fn().mockResolvedValue([])
    const listTasks = vi.fn().mockResolvedValue([])
    vi.stubGlobal('window', {
      cclinkStudio: {
        browser: {
          listTasks,
          listDownloads,
          onActionLogChanged: subscribe,
          onTaskChanged: subscribe,
          onDownloadChanged: subscribe,
        },
      },
    })
    const side = observeConversationBrowserTasks()
    const tab = observeConversationBrowserTasks()
    try {
      expect(listTasks).toHaveBeenCalledTimes(1)
      expect(subscribe).toHaveBeenCalledTimes(3)
      await vi.waitFor(() => expect(listDownloads).toHaveBeenCalledTimes(1))
      const [first, last] = sideFirst ? [side, tab] : [tab, side]
      first()
      expect(off).not.toHaveBeenCalled()
      const task = { id: 'fixture', downloadIds: ['d1'] }
      useBrowserTaskStore.getState().upsertTask(task as BrowserTaskRun)
      await vi.waitFor(() => expect(listDownloads).toHaveBeenCalledTimes(2))
      last()
      expect(off).toHaveBeenCalledTimes(3)
    } finally {
      side()
      tab()
      useBrowserTaskStore.setState(useBrowserTaskStore.getInitialState(), true)
      useBrowserDownloadStore.setState(useBrowserDownloadStore.getInitialState(), true)
      vi.unstubAllGlobals()
    }
  },
)

it.each(['current', 'replaced', 'released'] as const)(
  'retries a failed download refresh only for the current subscription (%s)',
  async (request) => {
    vi.useFakeTimers()
    let fail!: (error: Error) => void
    const listDownloads = vi
      .fn()
      .mockResolvedValue([])
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            fail = reject
          }),
      )
    const subscribe = () => () => {}
    vi.stubGlobal('window', {
      cclinkStudio: {
        browser: {
          listDownloads,
          listTasks: async () => [],
          onActionLogChanged: subscribe,
          onTaskChanged: subscribe,
          onDownloadChanged: subscribe,
        },
      },
    })
    const release = observeConversationBrowserTasks()
    try {
      await vi.advanceTimersByTimeAsync(0)
      if (request === 'replaced') {
        // The original request and the latest request have identical IDs.
        const task = { id: 'fixture', downloadIds: ['d1'] } as BrowserTaskRun
        useBrowserTaskStore.getState().upsertTask(task)
        useBrowserTaskStore.getState().upsertTask({ ...task, downloadIds: [] })
      }
      if (request === 'released') release()
      fail(new Error('download refresh failed'))
      await vi.advanceTimersByTimeAsync(0)
      const expected = request === 'replaced' ? 3 : 1
      expect(listDownloads).toHaveBeenCalledTimes(expected)
      await vi.advanceTimersByTimeAsync(5000)
      expect(listDownloads).toHaveBeenCalledTimes(request === 'current' ? 2 : expected)
    } finally {
      release()
      useBrowserTaskStore.setState(useBrowserTaskStore.getInitialState(), true)
      useBrowserDownloadStore.setState(useBrowserDownloadStore.getInitialState(), true)
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  },
)
