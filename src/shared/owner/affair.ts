import { deskRevision, projectSubdir } from './desk-revision'
export { projectSubdir } from './desk-revision'
import { workspaceRefLabel, workspaceRefKey, type RemoteWorkspaceRef } from '../workspace-ref'
import { anyRemoteWorkspaceRefSchema } from '../ipc/remote-workspace-ref-schema'
import { researchSchema } from './research'
import { z } from 'zod'
import { ownerSlot } from '../ipc/owner-preferences'

/** Every project keeps its affairs in this folder at its root (ADR 0053). */
export const AFFAIR_FOLDER = '交办'
export const PAUSED_OWNER_DISABLED = '负责人已停用，待改派'

export const material = z.object({
  name: z.string().trim().min(1).max(120),
  text: z.string().max(4000),
})
export const receipt = z.object({ index: z.number().int(), quote: z.string().min(1).max(500) })
const label = z.string().trim().min(1).max(120)
/**
 * Where an affair shows up (ADR 0042): exactly one home. For an affair it is derived from the
 * project its folder sits in (ADR 0053) and never stored; a Bot stores its own home. My Space has a fixed location and is
 * recorded by identity; the company by its project id, so rebinding 我的公司 leaves old affairs
 * with the old company; other local projects by path. A home grants no access to any file.
 */
const onDeviceHome = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('personal') }).strict(),
  z
    .object({
      kind: z.literal('company'),
      projectId: z.string().min(1).max(200),
      label: label.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('local'),
      path: z
        .string()
        .min(1)
        .max(4096)
        .refine((p) => /^(\/|[A-Za-z]:[\\/])/.test(p), '归属项目的路径必须是绝对路径'),
      projectId: z.string().min(1).max(200).nullable().optional(),
      label: label.optional(),
    })
    .strict(),
])
export const workspaceHome = z.union([onDeviceHome, anyRemoteWorkspaceRefSchema])
export type WorkspaceHome = z.infer<typeof onDeviceHome> | RemoteWorkspaceRef

export function homeLabel(home: WorkspaceHome): string {
  if (home.kind === 'remote') return workspaceRefLabel(home)
  switch (home.kind) {
    case 'personal':
      return '我的空间'
    case 'company':
      return home.label ? '我的公司 · ' + home.label : '我的公司'
    case 'local':
      return home.label ?? workspaceRefLabel({ kind: 'local', path: home.path })
  }
}

export function homeKey(home: WorkspaceHome): string {
  switch (home.kind) {
    case 'personal':
      return 'personal'
    case 'company':
      return 'company:' + home.projectId
    case 'local':
      return 'local:' + home.path
    case 'remote':
      return workspaceRefKey(home)!
  }
}
/** Missing on affairs created before homes existed: they read as My Space. */
export const homeOrPersonal = (home: WorkspaceHome | undefined): WorkspaceHome =>
  home ?? { kind: 'personal' }
/** Whether two homes name the same place (labels and cached ids aside). */
export function sameHome(a: WorkspaceHome | undefined, b: WorkspaceHome | undefined): boolean {
  return homeKey(homeOrPersonal(a)) === homeKey(homeOrPersonal(b))
}
/**
 * Where a stored home is now, as the main process found it (ADR 0042 §2.7): still there, moved
 * (found again by its project id at another path), or missing. The renderer never infers this.
 */
export const homeLocation = z.object({
  status: z.enum(['here', 'moved', 'missing', 'remote_unsupported']),
  path: z.string().optional(),
})
export type HomeLocation = z.infer<typeof homeLocation>
export const agentPins = z
  .object({ coordinate: ownerSlot.optional(), research: ownerSlot.optional() })
  .strict()
export type AgentPins = z.infer<typeof agentPins>
export const affair = z.object({
  id: z.string().uuid(),
  title: z.string().trim().min(1).max(120),
  goal: z.string().trim().min(1).max(1500),
  sources: z.array(material).max(6),
  research: researchSchema.optional(),
  confirmed: z.boolean(),
  updated: z.number(),
  attempt: z.string().nullable(),
  run: z.string().nullable(),
  issue: z.string().max(16000),
  result: z.array(receipt).nullable(),
  method: z.enum(['agent', 'local']).nullable(),
  /**
   * The affair's primary responsible Owner (ADR 0038). Kept only on the affair; an Owner's list of
   * affairs is derived from this. Legacy affairs have none until the user assigns one.
   */
  ownerId: z.string().uuid().nullable().optional(),
  /**
   * Set when the user paused the Owner on this affair (ADR 0039): no new work is dispatched until
   * the user resumes. Pausing also stops runs in flight.
   */
  closedAt: z.number().int().nonnegative().optional(),
  paused: z
    .object({ at: z.number(), reason: z.string().max(200) })
    .nullable()
    .optional(),
  /**
   * The affair's home (ADR 0042). Set when the affair is created; missing on older affairs, which
   * read as My Space. An ordinary save keeps the stored value: only a dedicated command moves it.
   */
  workspaceHome: workspaceHome.optional(),
  /**
   * Slots the user pinned on this affair per work type (ADR 0043 §3). A pinned slot is used
   * alone, without fallback. An ordinary save keeps the stored value: only a dedicated command
   * changes it. Existing sessions keep their runtime.
   */
  agentPins: agentPins.optional(),
  /** Missing on older agreements, which grant only the affair folder. */
  writableSubdirs: z.array(projectSubdir).max(16).optional(),
})
/** A verified report projection, retained in the affair journal for the desk timeline. */
export const deliveryReceipt = z.object({
  ownerId: z.string().uuid(),
  revision: z.number().int().positive(),
  at: z.number().int().nonnegative(),
  gaps: z.number().int().nonnegative(),
  file: z.string().min(1).max(240).optional(),
})
export const planEditStamp = z.string().regex(/^[0-9a-f]{64}$/)
export const planVersion = z.union([
  z.number().int().positive(),
  z.object({ revision: z.number().int().positive(), stamp: planEditStamp }).strict(),
])
export type PlanVersion = z.infer<typeof planVersion>
export function displayedPlanVersion(directory: DirectoryInfo): PlanVersion {
  return directory.planEditStamp
    ? { revision: directory.revision, stamp: directory.planEditStamp }
    : directory.revision
}
export const directoryInfo = z.object({
  planEditStamp: planEditStamp.optional(),
  deliveries: z.array(deliveryReceipt).max(100).optional(),
  deskRevision: deskRevision.optional(),
  boardEdits: z.number().optional(),
  previousEditOnly: z.boolean().optional(),
  decisionReceipts: z
    .array(z.object({ at: z.number(), ownerId: z.string(), text: z.string() }))
    .max(100)
    .optional(),
  confirmedReceipt: z.object({ at: z.number(), ownerId: z.string() }).optional(),
  path: z.string(),
  revision: z.number().int().positive(),
  files: z.array(z.string()),
  reportFile: z.string().optional(),
  autoApprovals: z.array(z.string().max(500)).max(20).optional(),
  error: z.string().optional(),
})
export type DirectoryInfo = z.infer<typeof directoryInfo>
export type AffairRecord = z.infer<typeof affair>
/** Research delivers a report; the older excerpt workflow delivered verified receipts. */
export function affairDelivered(record: Pick<AffairRecord, 'research' | 'result'>): boolean {
  return record.research ? record.research.phase === 'done' : record.result !== null
}
export type Affair = AffairRecord & { directory?: DirectoryInfo }
