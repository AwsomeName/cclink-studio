import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserDownloadRecord } from '@shared/ipc/browser'
import { useBrowserDownloadStore } from './browser-download-store'

afterEach(() => {
  useBrowserDownloadStore.setState({ downloads: {} })
  vi.unstubAllGlobals()
})

it('confirms only observed ids after a successful list and preserves newer events', async () => {
  let finish!: (records: BrowserDownloadRecord[]) => void
  const listDownloads = vi.fn(
    () =>
      new Promise<BrowserDownloadRecord[]>((resolve) => {
        finish = resolve
      }),
  )
  vi.stubGlobal('window', { cclinkStudio: { browser: { listDownloads } } })
  const store = useBrowserDownloadStore.getState()
  const pending = store.refresh(['gone', 'live'])
  await vi.waitFor(() => expect(listDownloads).toHaveBeenCalledOnce())
  expect(useBrowserDownloadStore.getState().downloads.gone).toBeUndefined()
  const live = { id: 'live', status: 'completed' } as BrowserDownloadRecord
  store.upsertDownload(live)
  finish([{ ...live, status: 'downloading' }])
  await pending
  expect(useBrowserDownloadStore.getState().downloads).toEqual({ live, gone: null })
  listDownloads.mockRejectedValueOnce(new Error('offline'))
  await expect(store.refresh(['new'])).rejects.toThrow('offline')
  expect(useBrowserDownloadStore.getState().downloads.new).toBeUndefined()
  store.upsertDownload({ ...live, id: 'gone' })
  expect(useBrowserDownloadStore.getState().downloads.gone?.id).toBe('gone')
})
