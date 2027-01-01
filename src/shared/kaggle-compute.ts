import { z } from 'zod'
export const KAGGLE_HOST = 'cloud:kaggle'
export const KAGGLE_TITLE = 'Kaggle GPU'
export const kaggleId = z.string().regex(/^studio-kg-[a-f0-9]{24}$/)
export const kaggleOwner = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/)
export const kagglePath = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (p) =>
      !/[\x00-\x1f\x7f:\\<>%]/.test(p) &&
      p
        .split('/')
        .every(
          (s) =>
            s && s.trim() === s && !s.startsWith('.') && new TextEncoder().encode(s).length <= 255,
        ),
    '请选择项目内相对路径，不能含隐藏段或上级目录',
  )
export const sensitive =
  /(?:^|\/)(?:kaggle\.json|access_token[^/]*|.*(?:credentials|secret).*|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|p12|key|pfx|kdbx))(?:\/|$)/i
const upload = kagglePath.refine((p) => !sensitive.test(p), '请从上传清单移除敏感文件')
export const kaggleRun = z.strictObject({
  script: upload.refine((p) => p.endsWith('.py'), '入口须为 .py 文件'),
  uploads: z.array(upload).max(63).optional(),
  output: kagglePath,
  gpu: z.enum(['NvidiaTeslaT4', 'CPU']),
  minutes: z.number().int().min(1).max(720),
  dataset: z
    .string()
    .regex(/^[a-zA-Z0-9][\w-]{0,99}\/[a-zA-Z0-9][\w-]{0,99}$/, '数据集须为 owner/slug')
    .optional(),
  resumeFrom: kaggleId.optional(),
  keepCheckpoint: z.boolean().optional(),
  enableInternet: z.boolean().optional(),
})
export type KaggleRun = z.infer<typeof kaggleRun>
export const kagglePrivate = z.strictObject({
  is_private: z.literal(true),
  public: z.literal(false),
})
export const kaggleManage = z.strictObject({ action: z.enum(['pull', 'cleanup']), id: kaggleId })
const accountKey = z.string().regex(/^[a-f0-9]{64}$/)
const workspaceId = z.string().min(1).max(4096)
export const kaggleRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['snapshot', 'refresh']) }),
  kaggleRun.extend({ action: z.literal('create'), accountKey, workspaceId }),
  kaggleManage.extend({ accountKey, jobRevision: z.number().int().positive() }),
  z.strictObject({
    action: z.literal('logs'),
    id: kaggleId,
    mode: z.enum(['snapshot', 'follow', 'stop', 'read']),
  }),
  z.strictObject({
    action: z.literal('open-url'),
    page: z.enum(['settings', 'events', 'job']),
    id: kaggleId.optional(),
  }),
])
export type KaggleRequest = z.infer<typeof kaggleRequest>
export const cloudStatus = z.enum([
  'QUEUED',
  'RUNNING',
  'COMPLETE',
  'ERROR',
  'CANCEL_REQUESTED',
  'CANCEL_ACKNOWLEDGED',
])
export function terminal(status?: z.infer<typeof cloudStatus>) {
  return status === 'COMPLETE' || status === 'ERROR' || status === 'CANCEL_ACKNOWLEDGED'
}
const seconds = z.number().nonnegative().nullable()
const budget = z
  .strictObject({
    usedSec: seconds,
    reservedSec: seconds,
    totalSec: seconds,
    remainingSec: seconds,
  })
  .nullable()
export const kaggleQuota = z.strictObject({
  gpu: budget,
  tpu: budget,
  refreshAt: z.string().nullable(),
})
export const kaggleLog = z.strictObject({
  text: z.string().max(65536),
  truncated: z.boolean(),
  untrusted: z.literal(true),
})
export type KaggleLog = z.infer<typeof kaggleLog>
export const kaggleJob = kaggleRun.extend({
  id: kaggleId,
  jobRevision: z.number().int().positive(),
  startedAt: z.number(),
  endedAt: z.number().optional(),
  checkedAt: z.number().optional(),
  phase: z.enum([
    'PACKAGING',
    'UPLOADING',
    'DATASET_WAIT',
    'DATASET_UNKNOWN',
    'PUSHING',
    'SUBMIT_UNKNOWN',
    'TRACKING',
    'TERMINAL',
    'LOCAL_FAILED',
  ]),
  status: cloudStatus.optional(),
  error: z.string().max(500).optional(),
  checkpoint: z.boolean(),
  outputs: z.number().int().nonnegative().optional(),
  pull: z.enum(['idle', 'downloading', 'publishing', 'fetched', 'failed']),
  cleanup: z.enum(['retained', 'deleting', 'partial', 'cleaned']),
  kernelDeleted: z.boolean(),
  datasetDeleted: z.boolean(),
})
export type KaggleJob = z.infer<typeof kaggleJob> & {
  workspaceId: string
  projectId?: string
  projectKey: string
  open: boolean
  temporary?: string
  lock?: string
}
export type KaggleSnapshot = {
  revision: number
  accountKey?: string
  health: 'idle' | 'ready' | 'missing' | 'auth' | 'failed'
  diagnostic?: string
  version?: string
  sdk?: string
  auth?: string
  maskedUser?: string
  quota?: z.infer<typeof kaggleQuota>
  checkedAt?: number
  jobs: KaggleJob[]
}
export type KaggleResponse = {
  snapshot: KaggleSnapshot
  receipt?: Pick<
    KaggleJob,
    'phase' | 'status' | 'pull' | 'cleanup' | 'kernelDeleted' | 'datasetDeleted'
  >
} & (
  | { ok: true; id?: string; log?: KaggleLog }
  | { ok: false; code: string; error: string; id?: string }
)
