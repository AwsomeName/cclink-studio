export const BROWSER_HISTORY_CHANGED_EVENT = 'cclink:browser-history-changed'

let pendingClear: Promise<void> | undefined

/** 同一窗口的多个入口共用正在进行的请求，避免重复删除期间的新访问。 */
export function clearBrowserHistory(): Promise<void> {
  pendingClear ??= window.cclinkStudio.browser
    .clearHistory()
    .then(() => {
      window.dispatchEvent(new Event(BROWSER_HISTORY_CHANGED_EVENT))
    })
    .finally(() => {
      pendingClear = undefined
    })
  return pendingClear
}

export function observeBrowserHistoryChanged(listener: () => void): () => void {
  window.addEventListener(BROWSER_HISTORY_CHANGED_EVENT, listener)
  return () => window.removeEventListener(BROWSER_HISTORY_CHANGED_EVENT, listener)
}
