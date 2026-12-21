/** Process lifetime, independent of window rebuilds. Only the trusted handshake consumes paths. */
export class ExternalOpenQueue {
  private batches: string[][] = []
  private incoming: string[] = []
  private merging?: Promise<void>
  private sent = new Map<string, number>()

  enqueue(path: string, wake: () => void) {
    this.incoming.push(path)
    if (this.merging) return
    this.merging = new Promise<void>((resolve) => {
      setTimeout(() => {
        this.batches.push(this.incoming)
        this.incoming = []
        this.merging = undefined
        resolve()
        wake()
      }, 80)
    })
  }

  async startupBatch() {
    if (!this.batches.length) await this.merging
    return this.batches[0] ?? []
  }

  takeReadyBatches() {
    return this.batches.splice(0)
  }

  recordSystemOpen(path: string) {
    const now = Date.now()
    for (const [key, expiry] of this.sent) if (expiry <= now) this.sent.delete(key)
    this.sent.set(path.normalize('NFC'), now + 3000)
  }

  isReturning(path: string) {
    return (this.sent.get(path.normalize('NFC')) ?? 0) > Date.now()
  }
}

export const externalOpenQueue = new ExternalOpenQueue()
