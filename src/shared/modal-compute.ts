import { z } from 'zod'

export const MODAL_HOST = 'cloud:modal'
export const MODAL_TITLE = 'Modal GPU'
export const modalGpuRates = { T4: 0.00015, L4: 0.000206, 'A100-80GB': 0.000747 }
export type ModalGpu = keyof typeof modalGpuRates
export function estimateModalGpu(gpu: ModalGpu, minutes: number) {
  return Number((modalGpuRates[gpu] * minutes * 60).toFixed(6))
}

export const modalPath = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine(
    (p) =>
      !p.startsWith('-') &&
      !/[\x00-\x1f:\\<>]/.test(p) &&
      p.split('/').every((part) => part && !part.startsWith('.') && part.trim() === part),
    '请选择项目内相对路径，不能含隐藏文件或上级目录',
  )
export const modalId = z.string().regex(/^studio-[0-9a-f]{24}$/)
const target = {
  profile: z.string().min(1).max(128),
  workspaceId: z.string().min(1).max(512).optional(),
}
export const modalRun = z.strictObject({
  action: z.literal('run'),
  ...target,
  gpu: z.enum(['T4', 'L4', 'A100-80GB']),
  minutes: z.number().int().min(1).max(60),
  script: modalPath.refine((p) => p.endsWith('.py')),
  uploads: z.array(modalPath).max(64).optional(),
  output: modalPath, // local directory; remote script writes to STUDIO_OUTPUT
  cache: modalId.optional(), // existing cache id
  keepCache: z.boolean().optional(), // STUDIO_CACHE
  budgetUsd: z.number().positive().max(100).optional(), // GPU-only estimate
})
export const modalRequest = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('snapshot'),
    profile: target.profile.optional(),
    workspaceId: target.workspaceId,
  }),
  z.strictObject({
    action: z.literal('refresh'),
    workspaceId: target.workspaceId,
    profile: target.profile.optional(),
  }),
  modalRun.extend({
    accountRevision: z
      .string()
      .regex(/^[0-9a-f]{24}$/)
      .optional(),
  }),
  ...(['stop', 'fetch', 'clean'] as const).map((action) =>
    z.strictObject({ action: z.literal(action), ...target, id: modalId }),
  ),
])
export type ModalRequest = z.infer<typeof modalRequest>
export type ModalRun = z.infer<typeof modalRun>
export interface ModalJob extends ModalRun {
  id: string
  startedAt: number
  endedAt?: number
  status: 'submitting' | 'running' | 'succeeded' | 'failed' | 'stopped' | 'interrupted' | 'unknown'
  unsubmitted?: boolean
  released: boolean
  fetched: boolean
  logs: string
  error?: string
  files: string[]
  // job.id identifies its retained cache, usable when cacheReady
  cacheReady: boolean
  cleaned?: boolean
}
export interface ModalSnapshot {
  profiles: string[]
  profile?: string
  account?: string
  accountRevision?: string
  environment?: string
  ready: boolean
  diagnostic?: string
  jobs: ModalJob[]
}
export type ModalResponse =
  | { ok: true; snapshot: ModalSnapshot }
  | { ok: false; error: string; snapshot: ModalSnapshot }
