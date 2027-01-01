import { z } from 'zod'
import {
  folderMode,
  cloudFile,
  conflictPolicy,
  driveId,
  transferStates,
  type Transfer,
} from '../../shared/cloud-storage'
import type { CloudStorageProvider } from './provider'
const count = z.number().int().nonnegative()
export const prefix = 'extension:google-drive:upload:'
export const jobSchema = z
  .strictObject({
    taskId: z.uuid(),
    requestId: z.uuid(),
    fingerprint: z.string(),
    account: driveId,
    origin: z.enum(['agent', 'ui']),
    root: z.string(),
    directory: z.string(),
    execution: z.string(),
    checkout: z.string(),
    revision: count,
    bindingRevision: count,
    direction: z.enum(['upload', 'download']),
    localPath: z.string(),
    stamp: z.string(),
    size: count,
    folderId: driveId,
    name: z.string(),
    policy: conflictPolicy,
    folderMode: folderMode.optional(),
    inventory: z.string().optional(),
    childIndex: count.optional(),
    stageId: z.string().optional(),
    stageStamp: z.string().optional(),
    items: z
      .strictObject({
        total: count,
        verified: count,
        skipped: count,
        failed: count,
        current: z.string().optional(),
      })
      .optional(),
    moveToTrash: z.boolean().optional(),
    localTrash: z.enum(['retained', 'pending', 'moved', 'unknown']).optional(),
    observedFreeBytes: z.string().optional(),
    verifiedAt: count.optional(),
    fileId: driveId.optional(),
    previous: z.string().optional(),
    version: z.string().optional(),
    md5: z.string().optional(),
    sha256: z.string().optional(),
    volume: z.string().optional(),
    ancestor: z.string().optional(),
    parentStamp: z.string().optional(),
    partId: z.string().optional(),
    prefixHash: z.string().optional(),
    residue: z.string().optional(),
    space: z
      .strictObject({
        required: z.string(),
        available: z.string().optional(),
        shortfall: z.string().optional(),
      })
      .optional(),
    attempt: count,
    updated: count,
    created: count,
    offset: count,
    state: z.enum(transferStates),
    retries: count,
    retryAt: count.optional(),
    credentialRef: z.string().optional(),
    restarted: count.optional(),
    committing: z.boolean().optional(),
    committed: z.boolean(),
    verified: z.boolean(),
    reason: z.string().optional(),
    message: z.string().optional(),
    candidates: z.array(cloudFile).max(100).optional(),
  })
  .refine((j) => j.offset <= j.size && (!j.credentialRef || j.credentialRef === prefix + j.taskId))
export type Job = z.infer<typeof jobSchema>
export function project(j: Job): Transfer {
  const {
    taskId,
    direction,
    state,
    name,
    localPath,
    root,
    size,
    offset,
    updated,
    folderId,
    fileId,
    version,
    md5,
    reason,
    message,
    retryAt,
    verified,
    committed,
    candidates,
    restarted,
  } = j
  return {
    folderMode: j.folderMode,
    items: j.items,
    moveToTrash: j.moveToTrash,
    localTrash: j.localTrash,
    verifiedAt: j.verifiedAt,
    observedFreeBytes: j.observedFreeBytes,
    remoteWrite: j.direction === 'upload' ? j.committed : undefined,
    checksum: j.verified ? 'matched' : j.reason === 'checksum' ? 'mismatch' : 'unknown',
    sha256: j.sha256,
    space: j.space,
    residue: j.residue,
    taskId,
    direction,
    state,
    name,
    localPath,
    root,
    size: String(size),
    offset: String(offset),
    updated,
    folderId,
    fileId,
    version,
    md5,
    reason,
    message,
    retryAt,
    verified,
    committed,
    candidates,
    restarted: restarted ? String(restarted) : undefined,
  }
}
export interface Worker {
  current(): Job
  save(patch: Partial<Job>): Job
  use<T>(operation: (p: CloudStorageProvider) => Promise<T>): Promise<T>
  signal: AbortSignal
}
export function terminal(job: Job) {
  return ['skipped', 'done', 'cancelled', 'failed'].includes(job.state)
}
