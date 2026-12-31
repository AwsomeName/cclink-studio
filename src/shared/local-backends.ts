import { z } from 'zod'

// Docker would need a process supervisor, not a Node-style runtime adapter.
export const localRuntimes = {
  node: 'available',
  python: 'planned',
  go: 'planned',
  java: 'planned',
  docker: 'planned',
} as const
const text = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\p{Cc}]+$/u)
const relative = text.refine((v) => !v.startsWith('/') && !v.split('/').includes('..'))
const path = text.regex(/^\/(?!\/)[^\\]*$/)
export const portNumber = z.number().int().min(1024).max(65535)
export const startSpec = z.strictObject({
  executable: text.regex(/^\/.*\/node$/),
  args: z.array(text).max(64),
  cwd: relative.default('.'),
  script: z
    .strictObject({
      name: z.string().regex(/^[\w:.-]{1,80}$/),
      manager: z.enum(['npm', 'pnpm', 'yarn']),
    })
    .optional(),
  env: z.strictObject({
    PORT: z
      .string()
      .regex(/^\d+$/)
      .refine((v) => portNumber.safeParse(Number(v)).success)
      .optional(),
    HOST: text.optional(),
    NODE_ENV: text.optional(),
  }),
})
export const revision = z.number().int().positive()
export const fingerprint = z.string().regex(/^[a-f0-9]{64}$/)
export const backendDraft = z.strictObject({
  name: text.trim().min(1).max(60),
  environment: z.enum(['staging', 'production']),
  runtime: z.literal('node'),
  runMode: z.literal('project'),
  autoStart: z.boolean().default(false),
  start: startSpec,
  port: portNumber.optional(),
  health: z.strictObject({ path }).optional(),
  open: z.strictObject({ mode: z.enum(['isolated', 'normal']), path }),
  dataDirs: z.array(relative).max(30),
  envFiles: z.array(relative).max(30),
})
export const backendConfig = backendDraft.extend({
  id: z.string().uuid(),
  revision,
  project: z.strictObject({ id: text, path: text }),
  approved: z
    .strictObject({ fingerprint, at: z.number(), command: z.string().max(65536).optional() })
    .optional(),
})
export const backendFile = z
  .strictObject({ version: z.literal(1), items: z.array(backendConfig) })
  .refine((f) => new Set(f.items.map((i) => i.id)).size === f.items.length)
export type LocalBackendConfig = z.infer<typeof backendConfig>
export type LocalBackendDraft = z.infer<typeof backendDraft>
export type StartSpec = LocalBackendDraft['start']
export type BackendDetection = {
  kind?: 'frontend' | 'backend'
  frontendBuild?: boolean
  draft: LocalBackendDraft
  sources: string[]
  ports: number[]
  keys: string[]
}
export const stateLabels = {
  stopped: '已停止',
  queued: '排队中',
  starting: '启动中',
  running: '运行中',
  unhealthy: '未就绪',
  backoff: '等待重试',
  failed: '已停止重试',
  stopping: '停止中',
  blocked: '启动受阻',
}
export type BackendState = keyof typeof stateLabels
export type BackendItem = LocalBackendConfig & {
  state: BackendState
  reason?: string
  code?: string
  pid?: number
  since?: number
  cpu?: number
  rss?: number
  healthStatus?: number
  crashes: number
  events: string[]
  command?: string
  fingerprint?: string
  keys?: string[]
  pending?: boolean
  nodeVersion?: string
  address?: string
}
export type BackendLine = { stream: 'out' | 'err'; at?: number; text: string }

/** 同一产品的进程互相独立。等待每项停止操作结束后，一次报告全部失败项。 */
export async function stopProductServices<T extends Pick<LocalBackendConfig, 'name'>>(
  services: T[],
  stop: (service: T) => Promise<unknown>,
) {
  const results = await Promise.allSettled(services.map(async (item) => stop(item)))
  const failures = results.flatMap((r, index) =>
    r.status === 'rejected'
      ? [
          services[index].name +
            '（' +
            (r.reason instanceof Error ? r.reason.message : String(r.reason)) +
            '）',
        ]
      : [],
  )
  if (failures.length) throw Error('停止失败 · ' + failures.join('、'))
}
