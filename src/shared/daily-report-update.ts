import { z } from 'zod'
import { hubRepo } from './project-hub'
import { anyRemoteWorkspaceRefSchema } from './ipc/remote-workspace-ref-schema'
import { boundedTextSchema } from './ipc/bounded-text-schema'

export const binding = z
  .object({
    version: z.literal(1),
    repo: hubRepo,
    projectId: z.string().regex(/^[a-z][a-z0-9-]{0,99}$/),
    enabled: z.boolean(),
  })
  .strict()
export type Binding = z.infer<typeof binding>
export const dailyErrorLimit = 4096
export const dailyNoticeLimit = 1024
const progress = z
  .object({
    action: z.enum(['enable', 'disable', 'take', 'run']),
    step: z.number().int().positive().max(16),
    total: z.number().int().positive().max(16),
    label: z.string().min(1).max(256),
    // A running report retains its own step until the queued close takes over.
    disableQueued: z.literal(true).optional(),
    // A pending binding is not a verified configuration.
    target: binding.optional(),
  })
  .strict()
  .refine((p) => p.step <= p.total)
export type DailyProgress = z.infer<typeof progress>
export const dailyUpdate = z
  .object({
    // Preload only consumes events. Command paths are checked in the main process.
    ref: z.union([
      z.object({ kind: z.literal('local'), path: boundedTextSchema(32768).min(1) }).strict(),
      anyRemoteWorkspaceRefSchema,
    ]),
    config: binding.optional(),
    // Retry input only. Never grants ownership or enables scheduling.
    failedTarget: binding.pick({ repo: true, projectId: true }).optional(),
    disablePending: z.boolean().optional(),
    owned: z.boolean().optional(),
    sessionId: z.string().max(1024).optional(),
    notice: z.string().max(dailyNoticeLimit).optional(),
    status: z.string().max(128).optional(),
    error: z.string().max(dailyErrorLimit).optional(),
    reportedAt: z.string().max(128).optional(),
    progress: progress.optional(),
  })
  .strict()
export type DailyUpdate = z.infer<typeof dailyUpdate>
