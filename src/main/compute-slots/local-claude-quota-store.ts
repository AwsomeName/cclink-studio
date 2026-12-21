import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { probeLocalClaudeUsage } from './local-claude-probe'
import type { ComputeSlotErrorCode } from '../../shared/compute-slots'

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
type Snapshot = Partial<Record<WindowType, z.infer<typeof windowSchema> & { retained?: true }>>
const snapshotSchema = z.object(
  Object.fromEntries(claudeWindowTypes.map((key) => [key, windowSchema.optional()])),
)
// get_usage reports percentages and ISO times. Conversation events use fractions and epoch seconds.
const usageSchema = z.object({
  rate_limits_available: z.literal(true),
  rate_limits: z.record(z.string(), z.unknown()),
})
const usageWindowSchema = z.object({
  utilization: z.number().min(0).max(100),
  resets_at: z.string().datetime({ offset: true }).nullish(),
})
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

  private failure: { errorCode: ComputeSlotErrorCode; detail: string } | null = null

  constructor(
    directory: string,
    private readonly probe = probeLocalClaudeUsage,
  ) {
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

  lastFailure() {
    return this.failure
  }

  /** Stage the result until the whole node has passed its cancellation check. */
  async prepareRefresh(signal: AbortSignal): Promise<() => void> {
    const before = { ...this.windows }
    const result = await this.probe(signal).catch(() => ({
      errorCode: 'UNKNOWN' as const,
      detail: '本机 Claude 额度查询失败',
    }))
    return () => {
      if (signal.aborted) return
      const response = 'usage' in result ? usageSchema.safeParse(result.usage) : null
      const observedAt = Date.now()
      const fresh: Snapshot = {}
      for (const key of claudeWindowTypes) {
        if (!response?.success) break
        const parsed = usageWindowSchema.safeParse(response.data.rate_limits[key])
        if (!parsed.success) continue
        const { utilization, resets_at } = parsed.data
        fresh[key] = {
          usedPercent: utilization,
          resetsAt: resets_at ? new Date(resets_at).toISOString() : null,
          observedAt,
        }
      }
      const success = Object.keys(fresh).length > 0
      let receivedEvent = false
      for (const key of claudeWindowTypes) {
        // A conversation can update just one window while get_usage is in flight.
        if (before[key] !== this.windows[key]) {
          receivedEvent = true
          continue
        }
        // A valid usage response replaces the set of windows, including removed model limits.
        if (fresh[key]) this.windows[key] = fresh[key]
        else if (success) delete this.windows[key]
        else if (before[key]) this.windows[key] = { ...before[key], retained: true }
      }
      if (success || receivedEvent) this.publish()
      else {
        this.failure =
          'errorCode' in result
            ? result
            : {
                errorCode: 'PROBE_PARSE_FAILED',
                detail: '未取得本机 Claude 订阅额度，请检查 Claude Code 的订阅登录或稍后重试',
              }
      }
    }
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
    if (changed) this.publish()
  }

  private publish(): void {
    this.failure = null
    try {
      // Do not promote a retained window to a fresh one on the next launch.
      const current = Object.fromEntries(
        Object.entries(this.windows).filter(([, w]) => !w.retained),
      )
      writeFileSync(this.file + '.tmp', JSON.stringify(current), { mode: 0o600 })
      renameSync(this.file + '.tmp', this.file)
    } catch {
      console.warn('[LocalClaudeQuota] 额度快照未能写入本地文件')
    }
    for (const listener of this.listeners) listener()
  }
}
