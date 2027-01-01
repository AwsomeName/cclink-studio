import { z } from 'zod'
export const driveId = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/)
export const bytes = z.string().regex(/^\d{1,24}$/)
export const client = z.strictObject({
  clientId: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .regex(/^[\w.-]+$/),
  clientSecret: z.string().trim().min(1).max(2048),
})
const label = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^/\x00-\x1f]+$/)
const target = { connectionId: z.literal('default'), revision: z.number().int().nonnegative() }
const settings = { ...target, alias: label, rootName: label, client: client.optional() }
export const connectionInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('configure'), ...settings }),
  z.strictObject({ action: z.literal('authorize'), ...settings }),
  ...(['cancelAuth', 'verify', 'disconnect'] as const).map((action) =>
    z.strictObject({ action: z.literal(action), ...target }),
  ),
])
export const statusInput = z.strictObject({ action: z.literal('status') })
export const driveView = z.strictObject({
  scope: z.enum(['workspace', 'studio', 'drive']),
  folderId: driveId.optional(),
})
export type DriveView = z.infer<typeof driveView>
const browse = {
  scope: driveView.shape.scope.optional(),
  folderId: driveId.optional(),
  cursor: z.uuid().optional(),
}
export const listInput = z.strictObject({ action: z.literal('list'), ...browse })
export const driveTypes = ['folder', 'video', 'weights', 'dataset', 'archive', 'cad'] as const
export const searchInput = z.strictObject({
  action: z.literal('search'),
  ...browse,
  name: z.string().trim().max(256).optional(),
  type: z.enum(driveTypes).optional(),
})
export const colabInput = z.strictObject({
  action: z.literal('colabPath'),
  folderId: driveId.optional(),
})
export const bindInput = z
  .strictObject({
    action: z.literal('bind'),
    folderId: driveId.optional(),
    rootId: driveId.optional(),
    create: label.optional(),
    unbind: z.literal(true).optional(),
    requestId: z.uuid(),
  })
  .refine(
    (v) => [v.folderId, v.create, v.unbind].filter(Boolean).length === 1 && !(v.unbind && v.rootId),
  )
export type BindInput = z.infer<typeof bindInput>
const localPath = z
  .string()
  .min(1)
  .max(4096)
  .refine((s) => !s.includes('\0'))
const command = { ...target, workspacePath: localPath }
export const conflictPolicy = z.enum(['update', 'copy', 'skip'])
export const folderMode = z.enum(['archive', 'tree'])
export type UploadSource = {
  size: string
  stamp: string
  directory?: boolean
  archiveAvailable?: boolean
}
export const uploadInput = z.strictObject({
  action: z.literal('upload'),
  requestId: z.uuid(),
  filePath: localPath,
  folderId: driveId.optional(),
  policy: conflictPolicy.optional(),
  folderMode: folderMode.optional(),
  moveToTrash: z.boolean().optional(),
})
export const downloadInput = z.strictObject({
  action: z.literal('download'),
  requestId: z.uuid(),
  fileId: driveId,
  version: bytes.optional(),
  destination: localPath.optional(),
  saveAs: z.string().min(1).max(255).optional(),
})
export const trashInput = z.strictObject({
  action: z.literal('trash'),
  fileId: driveId,
  version: bytes,
})
export type TrashInput = z.infer<typeof trashInput>
export const controlInput = z.strictObject({
  action: z.literal('control'),
  taskId: z.uuid(),
  operation: z.enum(['pause', 'resume', 'cancel', 'retry']),
})
export const transfersInput = z.strictObject({
  action: z.literal('transfers'),
  taskId: z.uuid().optional(),
  itemOffset: z.number().int().nonnegative().optional(),
  before: z.number().int().positive().optional(),
})
export type TransferInput =
  | z.infer<typeof downloadInput>
  | z.infer<typeof uploadInput>
  | z.infer<typeof controlInput>
export const commandInput = z.discriminatedUnion('action', [
  bindInput.safeExtend(command),
  trashInput.extend(command),
  controlInput.extend(command),
  downloadInput.extend({ ...command, version: bytes }),
  z.strictObject({ ...command, action: z.literal('inspect'), filePath: localPath }),
  z.strictObject({
    ...command,
    action: z.literal('footprint'),
    paths: z.array(localPath).max(256),
  }),
  uploadInput
    .extend({ ...command, sourceStamp: z.string().max(256), expectedBinding: driveId.optional() })
    .refine((v) => !!v.folderId !== !!v.expectedBinding),
])
export const transferStates = [
  'queued',
  'preparing',
  'running',
  'verifying',
  'trash_pending',
  'paused',
  'quota_paused',
  'retry_wait',
  'blocked',
  'needs_verification',
  'done',
  'skipped',
  'failed',
  'cancelled',
] as const
export type TransferItem = {
  path: string
  directory: boolean
  size: string
  sha256?: string
  fileId?: string
  md5?: string
  state: 'verified' | 'pending' | 'failed' | 'skipped'
}
export const transferPageSize = 50
export type Transfer = {
  taskId: string
  direction: 'upload' | 'download'
  state: (typeof transferStates)[number]
  name: string
  localPath: string
  root: string
  size: string
  offset: string
  updated: number
  folderId: string
  fileId?: string
  version?: string
  md5?: string
  reason?: string
  message?: string
  retryAt?: number
  sha256?: string
  residue?: string
  space?: DiskSpace
  folderMode?: z.infer<typeof folderMode>
  items?: { total: number; verified: number; skipped: number; failed: number; current?: string }
  moveToTrash?: boolean
  remoteWrite?: boolean
  checksum?: 'matched' | 'mismatch' | 'unknown'
  localTrash?: 'retained' | 'pending' | 'moved' | 'unknown'
  observedFreeBytes?: string
  verifiedAt?: number
  localVerified?: boolean
  verified: boolean
  committed: boolean
  candidates?: CloudFile[]
  restarted?: string
}
export const busyTransfer = (t: Transfer) =>
  ['queued', 'preparing', 'running', 'verifying', 'trash_pending', 'retry_wait'].includes(t.state)
export type CommandInput = z.infer<typeof commandInput>
export const queryInput = z.discriminatedUnion('action', [
  statusInput,
  transfersInput,
  listInput.extend({ surface: z.enum(['upload', 'settings']).optional() }),
  searchInput,
  colabInput,
])
export const cloudFile = z.object({
  id: driveId,
  name: z.string().max(1024),
  mimeType: z.string().max(256),
  parents: z.array(driveId).max(32).optional(),
  size: bytes.optional(),
  version: bytes.optional(),
  modifiedTime: z.string().max(64).optional(),
  sha256Checksum: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
  md5Checksum: z
    .string()
    .regex(/^[\da-f]{32}$/i)
    .optional(),
  trashed: z.boolean().optional(),
  capabilities: z
    .object({
      canDownload: z.boolean().optional(),
      canEdit: z.boolean().optional(),
      canTrash: z.boolean().optional(),
    })
    .optional(),
})
export type CloudFile = z.infer<typeof cloudFile>
export type ConnectionInput = z.infer<typeof connectionInput>
export type QueryInput = z.infer<typeof queryInput>
export type CloudStatus = {
  connectionId: 'default'
  revision: number
  alias: string
  rootName: string
  configured: boolean
  hasToken?: boolean
  authorized: boolean
  connected: boolean
  authorizing: boolean
  state: 'unavailable' | 'failed' | 'degraded' | 'ready'
  email?: string
  usage?: string
  limit?: string
  rootId?: string
  binding?: string
  available?: string
  activeCount?: number
  uploaded24h?: string
  quotaPaused?: boolean
  contentRevision?: number
  pausedCount?: number
  reason?: string
}
export type DiskSpace = { required: string; available?: string; shortfall?: string }
export type CloudError = {
  space?: DiskSpace
  ok: false
  code: string
  stage: string
  retryable: boolean
  nextAction: string
  safeMessage: string
  candidates?: CloudFile[]
}
export type CloudResult =
  | {
      ok: true
      status: CloudStatus
      taskId?: string
      transfers?: Transfer[]
      entries?: TransferItem[]
      footprint?: {
        available?: string
        capacity?: string
        bytes: string
        count: number
        verified: string[]
      }
      source?: UploadSource
      files?: CloudFile[]
      trail?: CloudFile[]
      colabPath?: string
      cursor?: string
      incomplete?: boolean
    }
  | CloudError
export const driveFolder = 'application/vnd.google-apps.folder'
export function cloudSize(value?: string) {
  if (!value) return '未知'
  const n = BigInt(value),
    units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let scale = 1n,
    unit = 0
  while (n >= scale * 1000n && unit < units.length - 1) {
    scale *= 1000n
    unit++
  }
  return (unit ? Number((n * 100n) / scale) / 100 : n) + ' ' + units[unit]
}

export function formatColab(path: string) {
  return [
    'from google.colab import drive',
    "drive.mount('/content/drive')",
    'from pathlib import Path',
    'PROJECT_ROOT = Path(' + JSON.stringify(path) + ')',
    "DATA_DIR = PROJECT_ROOT / 'datasets'",
    "OUT_DIR = PROJECT_ROOT / 'weights'",
    "EXPORTS_DIR = PROJECT_ROOT / 'exports'",
  ].join('\n')
}
