import { randomUUID } from 'node:crypto'
import type { BoardViewReply } from '../../shared/ipc/eda'

/** One-use acknowledgements only. No document data or editing authority lives here. */
export class BoardViewSignals {
  private readonly pending = new Map<string, (reply: BoardViewReply) => boolean>()
  private readonly starts = new WeakMap<AbortSignal, Map<string, Promise<void>>>()

  respond(ticket: string, reply: BoardViewReply): boolean {
    return this.pending.get(ticket)?.(reply) ?? false
  }

  async start(
    path: string,
    session: AbortSignal,
    signal: AbortSignal,
    show: (ticket: string) => void,
  ) {
    session.throwIfAborted()
    let paths = this.starts.get(session)
    if (!paths) {
      paths = new Map()
      this.starts.set(session, paths)
    }
    const pending = paths.get(path)
    if (pending) return pending
    // A cancelled or expired request stays cancelled for this tool session.
    const permission = this.wait('start', signal, show).then((result) => {
      if (result !== 'start')
        throw new Error(
          result === 'cancel'
            ? '已取消绘制，请停止本次修改'
            : '等待开始绘制超时，未执行改动，请用户重新发起',
        )
    })
    paths.set(path, permission)
    return permission
  }

  wait(
    kind: 'start' | 'painted',
    signal: AbortSignal,
    show: (ticket: string) => void,
  ): Promise<BoardViewReply | null> {
    if (signal.aborted) return Promise.resolve(null)
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const finish = (reply: BoardViewReply | null) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        this.pending.delete(id)
        resolve(reply)
      }
      const abort = () => finish(null)
      // Failure to paint must never turn an already committed edit into a failed write.
      const timer = setTimeout(abort, kind === 'start' ? 55_000 : 30_000)
      signal.addEventListener('abort', abort, { once: true })
      this.pending.set(id, (reply) => {
        if (reply !== kind && reply !== (kind === 'start' ? 'cancel' : 'background')) return false
        finish(reply)
        return true
      })
      try {
        show(id)
      } catch (error) {
        reject(error)
        abort()
      }
    })
  }
}
