import { z } from 'zod'

export const COLAB_HOST = 'cloud:colab'
export const COLAB_TITLE = 'Google Colab GPU'
export const colabId = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,199}$/)
export const colabTerminalId = z.string().regex(/^colab:[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,199}$/)
export function colabEndpoint(id?: string) {
  return id?.startsWith('colab:') ? id.slice(6) : undefined
}
export const accelerators = ['CPU', 'T4', 'L4', 'G4', 'A100', 'H100'] as const
export const highMemory = (gpu: string) => ['CPU', 'T4', 'A100'].includes(gpu)
export const idleMinutes = [5, 10, 30, 60] as const
export const colabPolicy = z.strictObject({ enabled: z.boolean(), minutes: z.literal(idleMinutes) })
export const gpuOptions = { gpu: z.enum(accelerators), highMem: z.boolean().optional() }
export const colabCreate = z.strictObject({
  action: z.literal('create'),
  name: colabId,
  ...gpuOptions,
})
const path = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^-\0\r\n][^\0\r\n]*$/)
const transfer = z.strictObject({ local: path, remote: path })
export const jobInput = z
  .strictObject({
    ...gpuOptions,
    script: path,
    // run extracts --env even after the option terminator. exec -f accepts no script args.
    args: z
      .array(
        z
          .string()
          .max(4096)
          .regex(/^(?!--env(?:=|$))[^\0]*$/),
      )
      .max(128)
      .optional(),
    uploads: z.array(transfer).max(64).optional(),
    downloads: z.array(transfer).max(64).optional(),
    autoDestroy: z.literal(true).optional(),
  })
  .refine(
    (input) => !input.args?.length || (!input.uploads?.length && !input.downloads?.length),
    '仅单脚本 run 支持 args',
  )
export const stopAll = z.strictObject({ action: z.literal('stop_all') })
export const sessionInput = z.discriminatedUnion('action', [
  colabCreate,
  stopAll,
  z.strictObject({ action: z.literal('stop'), name: colabId }),
  z.strictObject({ action: z.literal('exec'), name: colabId, script: path }),
  z.strictObject({ action: z.literal('upload'), name: colabId, ...transfer.shape }),
  z.strictObject({ action: z.literal('download'), name: colabId, ...transfer.shape }),
])
export type ColabJob = z.infer<typeof jobInput>
export type ColabSessionAction = z.infer<typeof sessionInput>
export const auditId = z.string().regex(/^studio-[0-9a-f]{24}$/)
export const colabState = z.strictObject({
  version: z.literal(1),
  policy: colabPolicy,
  jobs: z
    .array(
      z.strictObject({
        id: auditId,
        owner: z.string().regex(/^[0-9a-f]{64}$/),
        gpu: gpuOptions.gpu,
        script: z
          .string()
          .min(1)
          .max(4096)
          .regex(/^[^/\\\0\r\n]+$/)
          .optional(),
        startedAt: z.number(),
        endedAt: z.number().optional(),
        status: z.enum(['running', 'succeeded', 'failed', 'cancelled', 'cleanup_failed']),
        outcome: z.enum(['succeeded', 'failed', 'cancelled']).optional(),
        agent: z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/),
      }),
    )
    .max(100),
})
export type ColabState = z.infer<typeof colabState>
export interface ColabUsage {
  balance: number
  rate: number
  assignments: number
}
export interface ColabSession {
  name: string
  endpoint: string
  hardware: string
  shape: string
  variant: string
  status?: string
  orphan: boolean
}
export interface ColabInstance extends ColabSession {
  observedAt: number
  lastActivity: number
  managed: boolean
}
export interface ColabSnapshot extends Omit<ColabState, 'jobs'> {
  jobs: Omit<ColabState['jobs'][number], 'owner'>[]
  probe: 'checking' | 'CLI_UNAVAILABLE' | 'AUTH_REQUIRED' | 'PROBE_FAILED' | 'ready'
  unverified?: boolean
  cliVersion?: string
  account?: string
  accountRevision?: number
  diagnostic?: string
  usage?: ColabUsage
  instances: ColabInstance[]
  warning?: string
}
export const isGpu = (s: ColabSession) =>
  s.variant.toUpperCase() === 'GPU' ||
  accelerators.slice(1).some((g) => s.hardware.toUpperCase().includes(g))
