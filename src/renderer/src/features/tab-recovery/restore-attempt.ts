import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'

/** 同一条记录从登录核验到视图确认共用一个截止时间；IPC 返回后仍须核对有效性。 */
export function restoreAttempt(current: () => boolean, browser: boolean) {
  const abort = new AbortController()
  let pendingId: string | undefined
  const check = () => {
    if (!current()) abort.abort(Error('恢复期间项目已切换'))
    else if (pendingId && !useTabStore.getState().tabs.some((t) => t.id === pendingId))
      abort.abort(Error('恢复中的网页已关闭'))
  }
  const offWorkspace = useWorkspaceStore.subscribe(check)
  const offTabs = useTabStore.subscribe(check)
  const timer = browser
    ? setTimeout(() => abort.abort(Error('恢复网页超时，请重试')), 10000)
    : undefined
  const cancelled = new Promise<never>((_, reject) => {
    abort.signal.onabort = () => reject(abort.signal.reason)
  })
  return {
    current: () => !abort.signal.aborted && current(),
    watch(id: string) {
      pendingId = id
      check()
    },
    wait<T>(work: Promise<T>) {
      return Promise.race([work, cancelled])
    },
    dispose() {
      clearTimeout(timer)
      offWorkspace()
      offTabs()
    },
  }
}
