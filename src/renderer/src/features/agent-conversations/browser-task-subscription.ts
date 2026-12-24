import { useBrowserDownloadStore } from '../../stores/browser-download-store'
import { useBrowserTaskStore } from '../../stores/browser-task-store'

// The last visible chat can be a pinned tab. Keep one listener set until it also closes.
let consumers = 0
let unsubscribe: (() => void) | undefined

export function observeConversationBrowserTasks(): () => void {
  unsubscribe ??= subscribe()
  consumers++
  let released = false
  return () => {
    if (released) return
    released = true
    if (--consumers) return
    unsubscribe?.()
    unsubscribe = undefined
  }
}

function subscribe() {
  const api = window.cclinkStudio.browser
  const tasks = useBrowserTaskStore.getState()
  const downloads = useBrowserDownloadStore.getState()
  const offTask = api.onTaskChanged(({ task }) => tasks.upsertTask(task))
  const offLog = api.onActionLogChanged(({ log }) => tasks.upsertActionLog(log))
  const offDownload = api.onDownloadChanged(({ download }) => downloads.upsertDownload(download))
  let lastIds: string | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  const syncDownloads = ({ tasks }: ReturnType<typeof useBrowserTaskStore.getState>) => {
    const ids = [...new Set(Object.values(tasks).flatMap((task) => task.downloadIds))].sort()
    const key = JSON.stringify(ids)
    if (key === lastIds) return
    lastIds = key
    clearTimeout(retry)
    const requestGeneration = ++generation
    const refresh = () => {
      void downloads.refresh(ids).catch(() => {
        if (requestGeneration === generation) retry = setTimeout(refresh, 5000)
      })
    }
    refresh()
  }
  const offStore = useBrowserTaskStore.subscribe((current, previous) => {
    if (current.tasks !== previous.tasks) syncDownloads(current)
  })
  syncDownloads(tasks)
  void tasks.refresh().catch((error) => console.warn('刷新会话浏览器任务失败', error))
  return () => {
    generation++
    clearTimeout(retry)
    offStore()
    offTask()
    offLog()
    offDownload()
  }
}
