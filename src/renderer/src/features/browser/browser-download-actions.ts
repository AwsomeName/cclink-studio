import type { BrowserDownloadRecord } from '@shared/ipc/browser'
import { useBrowserDownloadStore } from '../../stores/browser-download-store'

export type BrowserDownloadActionId = 'open' | 'reveal' | 'keep' | 'save-as' | 'discard' | 'cancel'

export interface BrowserDownloadActionDescriptor {
  id: BrowserDownloadActionId
  label: string
  tone?: 'default' | 'danger'
}

export function isActionableAgentTemp(download: BrowserDownloadRecord): boolean {
  return (
    download.trigger === 'agent' &&
    download.retention === 'temporary' &&
    download.status === 'completed' &&
    !download.fileMissing
  )
}

export function getBrowserDownloadActions(
  download: BrowserDownloadRecord,
): BrowserDownloadActionDescriptor[] {
  if (download.retention === 'discarded') return []
  if (download.status === 'downloading') {
    return download.cancellable ? [{ id: 'cancel', label: '取消' }] : []
  }
  if (download.status !== 'completed' || download.fileMissing) return []
  if (isActionableAgentTemp(download)) {
    return [
      { id: 'open', label: '打开' },
      { id: 'reveal', label: '定位' },
      { id: 'keep', label: '保留' },
      { id: 'save-as', label: '另存为' },
      { id: 'discard', label: '丢弃', tone: 'danger' },
    ]
  }
  return [
    { id: 'open', label: '打开' },
    { id: 'reveal', label: '定位' },
    { id: 'save-as', label: '另存为' },
  ]
}

export async function invokeBrowserDownloadAction(
  downloadId: string,
  actionId: BrowserDownloadActionId,
): Promise<void> {
  const api = window.cclinkStudio.browser
  const store = useBrowserDownloadStore.getState()
  let result: BrowserDownloadRecord | null
  switch (actionId) {
    case 'open':
      return api.openDownload(downloadId)
    case 'reveal':
      return api.revealDownload(downloadId)
    case 'keep':
      result = await api.keepDownloadToWorkspace(downloadId)
      break
    case 'save-as':
      result = await api.saveDownloadAs(downloadId)
      break
    case 'discard':
      result = await api.discardDownload(downloadId)
      break
    case 'cancel':
      await api.cancelDownload(downloadId)
      return
  }
  // The change event may be routed to a detached Tab. Project the IPC result in the
  // initiating window too, unless a newer event has already arrived there.
  if (
    result &&
    useBrowserDownloadStore.getState().downloads[downloadId] === store.downloads[downloadId]
  ) {
    store.upsertDownload(result)
  }
}
