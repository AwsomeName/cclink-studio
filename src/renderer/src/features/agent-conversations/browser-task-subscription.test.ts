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
