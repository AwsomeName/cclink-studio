// One serial queue also covers the time between starting and closing a scrcpy server.
export class MirrorLeases {
  private readonly owners = new Set<string>()
  private tail = Promise.resolve()
  private serial?: string
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly open: (serial: string) => Promise<void>,
    private readonly close: () => Promise<void>,
    private readonly replay: (owner: string) => void,
  ) {}

  forEachView(send: (leaseId: string) => void) {
    for (const owner of this.owners) if (owner.startsWith('view:')) send(owner.slice(5))
  }

  private enqueue(work: () => Promise<void>) {
    const result = this.tail.then(work)
    this.tail = result.catch(() => {})
    return result
  }

  acquire(serial: string, owner: string) {
    return this.enqueue(async () => {
      if (this.serial && this.serial !== serial) throw Error('当前投屏设备已变化')
      clearTimeout(this.timer)
      if (!this.serial) {
        try {
          await this.open(serial)
          this.serial = serial
        } catch (error) {
          await this.close()
          throw error
        }
      }
      if (!this.owners.has(owner)) {
        this.replay(owner)
        this.owners.add(owner)
      }
    })
  }

  release(owner: string) {
    return this.enqueue(async () => {
      if (!this.owners.delete(owner) || this.owners.size) return
      // Bridge a renderer unmount/remount without restarting the server.
      this.timer = setTimeout(() => {
        void this.enqueue(async () => {
          if (!this.owners.size && this.serial) await this.reset()
        })
      }, 1000)
      this.timer.unref?.()
    })
  }

  private async reset() {
    clearTimeout(this.timer)
    this.owners.clear()
    this.serial = undefined
    await this.close()
  }

  disconnect() {
    return this.enqueue(() => this.reset())
  }
}
