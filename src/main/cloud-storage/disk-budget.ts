import { statfs, stat } from 'node:fs/promises'
import { DriveError } from './errors'

export const margin = 2_000_000_000n
async function available(path: string, volume: string) {
  const disk = await statfs(path, { bigint: true })
  const file = await stat(path, { bigint: true })
  if (String(file.dev) !== volume) throw new DriveError('volume_changed')
  if (disk.bsize <= 0n || disk.bavail < 0n) return
  return disk.bavail * disk.bsize
}
export class DiskBudget {
  private tails = new Map<string, Promise<void>>()
  private reservations = new Map<string, { volume: string; remaining: bigint }>()
  constructor(
    private capacity: (path: string, volume: string) => Promise<bigint | undefined> = available,
  ) {}
  release(id: string) {
    this.reservations.delete(id)
  }
  async reserve(
    id: string,
    path: string,
    volume: string,
    remaining: bigint,
    check: () => void = () => {},
  ) {
    const tail = this.tails.get(volume) ?? Promise.resolve()
    let unlock!: () => void
    const turn = new Promise<void>((resolve) => {
      unlock = resolve
    })
    this.tails.set(volume, turn)
    await tail
    try {
      check()
      const free = await this.capacity(path, volume).catch((e) => {
        if (e instanceof DriveError) throw e
        return undefined
      })
      check()
      let required = margin + remaining
      for (const [other, r] of this.reservations)
        if (id !== other && r.volume === volume) required += r.remaining
      if (free === undefined || free < 0n)
        throw new DriveError('capacity_unknown', undefined, undefined, {
          required: String(required),
        })
      if (free < required)
        throw new DriveError('no_space', undefined, undefined, {
          required: String(required),
          available: String(free),
          shortfall: String(required - free),
        })
      this.reservations.set(id, { volume, remaining })
    } finally {
      unlock()
      if (this.tails.get(volume) === turn) this.tails.delete(volume)
    }
  }
}
