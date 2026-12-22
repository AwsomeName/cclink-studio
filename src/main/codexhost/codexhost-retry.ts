/** One instance per watched machine. A hello alone is not evidence of stability. */
export class CodexHostRetry {
  private step = 0
  private shortDrops: number[] = []
  private slow = false

  constructor(private readonly random: () => number = Math.random) {}

  get flapping(): boolean {
    return this.slow
  }

  stable(): void {
    this.shortDrops = []
    this.step = 0
    this.slow = false
  }

  delay(now: number, shortDrop: boolean): number {
    if (shortDrop) {
      this.shortDrops = this.shortDrops.filter((time) => now - time <= 120_000)
      this.shortDrops.push(now)
    }
    const floor = !this.slow && this.shortDrops.length >= 3
    this.slow ||= floor
    const seconds = [1, 2, 4, 8, 16, 30, 60]
    if (floor) this.step = Math.max(5, this.step)
    const base = seconds[Math.min(this.step++, seconds.length - 1)]!
    const delay = Math.round(base * (800 + 400 * this.random()))
    return Math.min(60_000, Math.max(this.slow ? 30_000 : 0, delay))
  }
}
