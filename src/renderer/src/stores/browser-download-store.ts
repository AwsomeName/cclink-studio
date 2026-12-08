import { create } from 'zustand'
import type { BrowserDownloadRecord } from '@shared/ipc/browser'

/** null 表示已向主进程核对过该 ID，undefined 表示尚未核对。 */
export type BrowserDownloadsById = Readonly<
  Record<string, BrowserDownloadRecord | null | undefined>
>

interface BrowserDownloadState {
  downloads: BrowserDownloadsById
  upsertDownload: (download: BrowserDownloadRecord) => void
  refresh: (referencedIds?: readonly string[]) => Promise<void>
}

export const useBrowserDownloadStore = create<BrowserDownloadState>((set, get) => {
  // 列表按请求顺序读取；读期间到达的 downloadChanged 优先于列表快照。
  let pending = Promise.resolve()
  return {
    downloads: {},
    upsertDownload: (download) =>
      set((state) => ({ downloads: { ...state.downloads, [download.id]: download } })),
    refresh: (referencedIds = []) => {
      const refresh = async (): Promise<void> => {
        const before = get().downloads
        const records = await window.cclinkStudio.browser.listDownloads()
        set(({ downloads }) => {
          const next: Record<string, BrowserDownloadRecord | null> = Object.fromEntries(
            referencedIds.map((id) => [id, null]),
          )
          for (const record of records) next[record.id] = record
          for (const [id, record] of Object.entries(downloads)) {
            if (record && record !== before[id]) next[id] = record
            else if (!(id in next)) next[id] = null
          }
          return { downloads: next }
        })
      }
      pending = pending.then(refresh, refresh)
      return pending
    },
  }
})
