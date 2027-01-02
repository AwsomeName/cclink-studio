import { z } from 'zod'

export const transferHost = z.union([z.literal('local'), z.uuid()])
export const transferName = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (s) =>
      s !== '.' &&
      s !== '..' &&
      !s.includes('/') &&
      !s.includes('\0') &&
      !/[\uD800-\uDFFF]/u.test(s),
  )
export const transferPath = z
  .string()
  .max(4096)
  .refine(
    (p) =>
      p === '/' ||
      (p.startsWith('/') &&
        p
          .slice(1)
          .split('/')
          .every((n) => transferName.safeParse(n).success)),
  )
const location = { host: transferHost, path: transferPath }
const policy = z.enum(['keep', 'skip', 'overwrite'])
export const transferRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), host: transferHost, path: transferPath.optional() }),
  z.strictObject({ action: z.literal('mkdir'), ...location, name: transferName }),
  z.strictObject({
    action: z.literal('copy'),
    from: z.strictObject(location),
    to: z.strictObject(location),
    names: z
      .array(transferName)
      .min(1)
      .max(256)
      .refine((a) => new Set(a).size === a.length),
    targetSide: z.enum(['left', 'right']),
  }),
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.enum(['resume', 'restart', 'cancel']), id: z.uuid() }),
  z.strictObject({
    action: z.literal('resolve'),
    id: z.uuid(),
    conflict: z.uuid(),
    policy,
    all: z.boolean(),
  }),
])
export type TransferRequest = z.infer<typeof transferRequest>
export type ConflictPolicy = z.infer<typeof policy>
export const fileEntry = z.object({
  name: transferName,
  kind: z.enum(['file', 'dir', 'other']),
  size: z.number().int().nonnegative(),
  mode: z.number().int().min(0).max(0o777).optional(),
  mtime: z.string().max(40),
  ctime: z.string().max(40).optional(),
  key: z.string().max(256),
})
export type FileEntry = z.infer<typeof fileEntry>
export const folderView = z.object({
  path: transferPath,
  home: transferPath,
  free: z.number().int().nonnegative(),
  entries: z.array(fileEntry).max(20000),
})
export type FolderView = z.infer<typeof folderView>
export const jobState = z.enum([
  'queued',
  'checking',
  'running',
  'verifying',
  'conflict',
  'blocked',
  'interrupted',
  'changed',
  'done',
  'partial',
  'cancelled',
  'cancelling',
  'cleanup',
  'skipped',
])
export interface HostJob {
  id: string
  from: string
  to: string
  name: string
  side: 'left' | 'right'
  destination: string
  state: z.infer<typeof jobState>
  total: number
  offset: number
  speed: number
  message?: string
  conflict?: { id: string; path: string; size: number; canOverwrite: boolean }
}
export type TransferReply =
  | { ok: true; jobs: HostJob[]; folder?: FolderView; warning?: string }
  | { ok: false; code: string; message: string }
