import { randomUUID } from 'node:crypto'
import type { WebFrameMain, Video } from 'electron'

/** One slot per workbench. The permission check peeks, only the display handler consumes. */
export class CaptureTicket {
  private pending?: {
    token: string
    id: number
    frame: WebFrameMain
    video: Video
    expires: number
  }
  private peek() {
    if (this.pending && this.pending.expires <= Date.now()) this.clear()
    return this.pending
  }
  issue(id: number, frame: WebFrameMain, video: Video) {
    if (this.peek()) return null
    const token = randomUUID()
    this.pending = { id, frame, video, token, expires: Date.now() + 10000 }
    return token
  }
  allowed(id: number) {
    return this.peek()?.id === id
  }
  consume(frame: WebFrameMain) {
    const pending = this.peek()
    if (!pending || pending.frame !== frame) return null
    this.clear()
    return pending.video
  }
  cancel(token: string) {
    if (this.pending?.token === token) this.clear()
  }
  clear() {
    this.pending = undefined
  }
}
