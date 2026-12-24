import type { ProductSnapshot } from '@shared/app-development'
import type { FsApiContract } from '@shared/ipc/fs'

/** One activation, one published snapshot. A notification is never a move instruction. */
export function observeProduct(
  fs: Pick<FsApiContract, 'watchDir' | 'scanProduct' | 'cancelProductScan'>,
  root: string,
  publish: (snapshot: ProductSnapshot | null, notice: string) => void,
  pending: () => void,
) {
  let closed = false
  let revision = 0
  let running: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let release: (() => void) | undefined
  let watchEpoch = 0
  const product = root.replace(/\/$/, '') + '/product'
  const schedule = (delay = 120) => {
    clearTimeout(timer)
    timer = setTimeout(() => void scan(), delay)
  }
  const refresh = () => {
    if (closed) return
    revision++
    pending()
    schedule()
  }
  async function scan() {
    if (running || closed) return
    running = crypto.randomUUID()
    const started = revision
    try {
      const result = await fs.scanProduct(root, running)
      if (result.workspacePath !== root) throw Error('扫描项目已切换')
      if (!closed && started === revision)
        publish(result, release ? '' : '监听不可用，聚焦或手动刷新时重新核对')
    } catch {
      if (!closed && started === revision) publish(null, '读取失败，请检查工作空间后重试')
    } finally {
      running = undefined
      if (!closed && started !== revision) schedule()
    }
  }
  async function subscribe() {
    const epoch = ++watchEpoch
    try {
      const stop = await fs.watchDir(root, (event) => {
        if (closed || epoch !== watchEpoch) return
        if (event.invalidated) {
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
    if (!closed && epoch === watchEpoch) {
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
      if (running) void fs.cancelProductScan(running).catch(() => {})
      clearTimeout(timer)
      clearTimeout(retry)
      release?.()
    },
  }
}
