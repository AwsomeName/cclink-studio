import type { FsApiContract } from '@shared/ipc/fs'
import type { ProjectRef } from '@shared/workspace-ref'

export function observeProject<T>(
  fs: Pick<FsApiContract, 'watchDir'>,
  ref: ProjectRef,
  folder: string,
  load: (id: string) => Promise<T>,
  cancel: (id: string) => Promise<unknown>,
  publish: (snapshot: T | null, notice: string) => void,
  pending: () => void,
) {
  let closed = false
  let revision = 0
  let offlineRevision = -1
  let running: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setTimeout> | undefined
  let release: (() => void) | undefined
  let watchEpoch = 0
  const root = ref.path
  const product = root.replace(/\/$/, '') + '/' + folder
  const schedule = (delay = 120) => {
    clearTimeout(timer)
    clearTimeout(poll)
    timer = setTimeout(() => void scan(), delay)
  }
  const refresh = () => {
    if (closed) return
    revision++
    pending()
    schedule()
  }
  // Neither provider guarantees external filesystem notifications. Keep at
  // most one verification in flight, and only while the view is mounted.
  function schedulePoll() {
    clearTimeout(poll)
    if (!closed && ref.kind === 'remote') poll = setTimeout(() => void scan(), 60000)
  }
  async function scan() {
    if (running || closed) return
    running = crypto.randomUUID()
    const started = revision
    try {
      const result = await load(running)
      if (closed || started !== revision) return
      publish(result, release ? '' : '监听不可用，聚焦或手动刷新时重新核对')
    } catch (error) {
      if (!closed && started === revision)
        publish(null, (error instanceof Error && error.message) || '读取失败，请检查工作空间后重试')
    } finally {
      running = undefined
      if (!closed && started !== revision && revision !== offlineRevision) schedule()
      else schedulePoll()
    }
  }
  async function subscribe() {
    const epoch = ++watchEpoch
    try {
      const stop = await fs.watchDir(ref, (event) => {
        if (closed || epoch !== watchEpoch) return
        if (event.offline) {
          offlineRevision = ++revision
          clearTimeout(timer)
          if (running) void cancel(running).catch(() => {})
          publish(null, '远程项目已离线，请重新连接后重试')
          schedulePoll()
        } else if (event.invalidated) {
          release?.()
          release = undefined
          refresh()
          void subscribe()
        } else if (
          event.filePath === root ||
          event.filePath === product ||
          event.filePath.startsWith(product + '/')
        )
          refresh()
      })
      if (closed || epoch !== watchEpoch) return stop()
      release = stop
    } catch {
      if (closed || epoch !== watchEpoch) return
      retry = setTimeout(() => void subscribe(), 5000)
    }
    if (!closed && epoch === watchEpoch && (release || epoch === 1)) {
      revision++
      schedule(0)
    }
  }
  void subscribe()
  return {
    refresh,
    stop() {
      if (closed) return
      closed = true
      if (running) void cancel(running).catch(() => {})
      clearTimeout(timer)
      clearTimeout(retry)
      clearTimeout(poll)
      release?.()
    },
  }
}
