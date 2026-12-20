import { z } from 'zod'

const count = z.number().int().min(0).max(10000000)
export const qualityReport = z
  .strictObject({
    total: count.positive(),
    passed: count,
    failed: count,
    pending: count,
    blocked: count,
    skipped: count,
    na: count,
    p0Open: count,
    passRate: count.max(100),
  })
  .refine(
    (r) =>
      r.total === r.passed + r.failed + r.pending + r.blocked + r.skipped + r.na &&
      r.p0Open <= r.total - r.passed &&
      r.passRate === Math.round((r.passed / r.total) * 100),
  )
export const qualityResponse = z.union([
  z.strictObject({ error: z.enum(['waiting', 'no_batch', 'denied']) }),
  z.strictObject({ report: qualityReport }),
])
export type QualityRun = (
  revision: string,
  signal: AbortSignal,
  verify: () => Promise<void>,
) => Promise<
  { report: z.infer<typeof qualityReport> } | { error: 'no_batch' | 'denied' | 'timeout' }
>
