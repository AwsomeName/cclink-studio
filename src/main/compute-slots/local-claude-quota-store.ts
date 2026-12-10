import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

export const claudeWindowTypes = [
  'five_hour',
  'seven_day',
  'seven_day_opus',
  'seven_day_sonnet',
] as const
type WindowType = (typeof claudeWindowTypes)[number]
const windowSchema = z.object({
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.string().datetime().nullable(),
  observedAt: z.number().int().nonnegative(),
})
type Snapshot = Partial<Record<WindowType, z.infer<typeof windowSchema>>>
const snapshotSchema = z.object(
  Object.fromEntries(claudeWindowTypes.map((key) => [key, windowSchema.optional()])),
)
const sampleSchema = z.object({
  utilization: z.number().min(0).max(1),
  resetsAt: z.unknown().optional(),
})
const eventSchema = z.object({
  rateLimitType: z.unknown().optional(),
  unifiedWindows: z.unknown().optional(),
})

export class LocalClaudeQuotaStore {
  private readonly file: string
  private windows: Snapshot = {}
  private readonly listeners = new Set<() => void>()

  constructor(directory: string) {
    this.file = join(directory, 'local-claude-quota.json')
    try {
      this.windows = snapshotSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')))
    } catch {
      // No snapshot until the CLI reports a valid subscription window.
    }
  }

  snapshot(): Snapshot {
    return structuredClone(this.windows)
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  record(info: unknown): void {
    const event = eventSchema.safeParse(info)
    if (!event.success) return
    const unified = z.record(z.string(), z.unknown()).safeParse(event.data.unifiedWindows)
    const observedAt = Date.now()
    let changed = false
    for (const key of claudeWindowTypes) {
      const candidates = [
        unified.success ? unified.data[key] : undefined,
        event.data.rateLimitType === key ? info : undefined,
      ]
      for (const candidate of candidates) {
        const parsed = sampleSchema.safeParse(candidate)
        if (!parsed.success) continue
        const { utilization, resetsAt } = parsed.data
        const date = typeof resetsAt === 'number' && resetsAt > 0 ? new Date(resetsAt * 1000) : null
        this.windows[key] = {
          usedPercent: Math.round(utilization * 1000) / 10,
          resetsAt: date && Number.isFinite(date.getTime()) ? date.toISOString() : null,
          observedAt,
        }
        changed = true
        break
      }
    }
    if (!changed) return
    try {
      writeFileSync(this.file + '.tmp', JSON.stringify(this.windows), { mode: 0o600 })
      renameSync(this.file + '.tmp', this.file)
    } catch {
      console.warn('[LocalClaudeQuota] 额度快照未能写入本地文件')
    }
    for (const listener of this.listeners) listener()
  }
}
