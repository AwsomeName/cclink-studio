import { z } from 'zod'
import { localSlots } from './runtime-order'
const slot = z.enum(localSlots)
const day = z.iso.date()
const projectId = z.string().regex(/^[a-z][a-z0-9-]{0,99}$/)
export const preferredEngine = z.union([slot, z.literal('follow')])
export const rollupSettings = z.object({
  version: z.literal(1),
  autoEnabled: z.boolean(),
  time: z.literal('01:00'),
  preferredEngine,
})
export type RollupSettings = z.infer<typeof rollupSettings>
const attempt = z.object({
  slot,
  outcome: z.enum(['skipped', 'failed', 'used']),
  reason: z.string().optional(),
})
const engine = z.object({ slot, model: z.string().optional(), ms: z.number() })
const branch = z.object({
  projectId: z.string(),
  result: z.enum(['accepted', 'rejected']),
  reason: z.string().optional(),
  synthesisFailed: z.boolean().optional(),
  reportDate: day.optional(),
  receipt: z.string().optional(),
  summary: z.string().optional(),
  images: z.array(z.string()).optional(),
  target: z.string().optional(),
})
export type RollupBranch = z.infer<typeof branch>
export const rollupRun = z.object({
  id: z.string(),
  date: day,
  trigger: z.enum(['scheduled', 'catch-up', 'manual', 'late', 'rewrite', 'archive']),
  state: z.enum([
    'idle',
    'collecting',
    'archiving',
    'synthesizing',
    'succeeded',
    'partial',
    'skipped',
    'failed',
  ]),
  step: z.string().optional(),
  startedAt: z.number(),
  endedAt: z.number().optional(),
  reason: z
    .object({
      code: z.string(),
      message: z.string(),
      next: z.enum(['retry', 'open-settings', 'open-document']).optional(),
    })
    .optional(),
  engine: engine.optional(),
  attempts: z.array(attempt),
  branches: z.array(branch),
})
export type RollupRun = z.infer<typeof rollupRun>
export type RunState = RollupRun['state']
const insertBlock = z.object({
  id: z.string(),
  projectId,
  reportDate: day,
  reportBlob: z.string(),
  target: z.union([
    z.object({ kind: z.literal('item'), key: z.string() }),
    z.object({ kind: z.literal('unclassified') }),
  ]),
  text: z.string(),
  images: z.array(z.string().regex(/^\.\.\/\.\.\/assets\/[a-f0-9]{64}\.(png|jpg)$/)),
  evidenceRefs: z.array(z.string()),
})
export type InsertBlock = z.infer<typeof insertBlock>
export const rollupCandidate = z
  .object({
    id: z.uuid(),
    date: day,
    mode: z.enum(['incremental', 'rewrite']),
    baseHash: z.string(),
    baseText: z.string(),
    blocks: z.array(insertBlock).optional(),
    markdown: z.string().optional(),
    warnings: z.array(z.object({ heading: z.string(), message: z.string() })),
    runId: z.string(),
    createdAt: z.number(),
    engine: engine.optional(),
    branches: z.array(branch),
  })
  .refine((v) => (v.mode === 'rewrite' ? !!v.markdown?.trim() : !!v.blocks?.length))
export type RollupCandidate = z.infer<typeof rollupCandidate>
const consumed = z.object({
  projectId,
  reportDate: day,
  blob: z.string(),
  inserted: z.string(),
  documentDate: day,
})
export type ConsumedReport = z.infer<typeof consumed>
export const rollupState = z.object({
  run: rollupRun.optional(),
  archive: z.enum(['archived', 'pending', 'not-applicable']),
  consumed: z.array(consumed),
  written: z.object({ date: day, hash: z.string(), rewrite: z.boolean().optional() }).optional(),
  completed: day.optional(),
  checkedAt: z.number().optional(),
  fetchRetry: z
    .object({ date: day, failures: z.number().int().positive(), at: z.number().optional() })
    .optional(),
  lateDate: day.optional(),
  checkWarning: z.string().optional(),
  late: z.array(projectId),
  snapshotAt: z.number().optional(),
})
export type RollupState = z.infer<typeof rollupState>
export type ArchiveState = RollupState['archive']
export type DocumentState = 'carried-over' | 'synthesized' | 'pending-apply' | 'unprocessed'
export interface RollupView {
  date: string
  recoveryWarning?: string
  documentState: DocumentState
  settings: RollupSettings
  order: import('./runtime-order').LocalSlot[]
  state: Omit<RollupState, 'consumed'>
  candidate?: Omit<RollupCandidate, 'baseText' | 'markdown'> & {
    previewError?: string
    diffHash: string
    diff: string[]
    changed: boolean
    conflict: boolean
  }
}
export const rollupSource = z.object({ source: z.string().min(1).max(4096) }).strict()
export const rollupCommands = {
  getView: rollupSource.extend({ checkReports: z.boolean().optional() }),
  run: rollupSource.extend({
    kind: z.enum(['incremental', 'late', 'rewrite']),
    projectIds: z.array(projectId).max(1000).optional(),
  }),
  cancel: rollupSource.extend({ runId: z.uuid() }),
  apply: rollupSource.extend({
    candidateId: z.uuid(),
    diffHash: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  discard: rollupSource.extend({ candidateId: z.uuid() }),
  retryArchive: rollupSource,
  saveSettings: rollupSource.extend({ autoEnabled: z.boolean(), preferredEngine }),
}
export type RollupInput<K extends keyof typeof rollupCommands> = z.infer<(typeof rollupCommands)[K]>
export type RollupChange = { source: string; revision: number }
