import { z } from 'zod'
import { textSlots } from './runtime-order'
const slot = z.enum(textSlots)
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
const execution = z.object({
  number: z.number().int().positive(),
  date: day,
  attempts: z.array(attempt),
  engine: engine.optional(),
})
const automaticImages = z.array(z.string().max(512)).optional()
const branch = z.object({
  projectId: z.string(),
  result: z.enum(['accepted', 'rejected']),
  reason: z.string().optional(),
  executions: z.array(execution).optional(),
  synthesisFailed: z.boolean().optional(),
  /** The report was read, but contained nothing worth recording. */
  skipped: z.boolean().optional(),
  reportDate: day.optional(),
  receipt: z.string().optional(),
  summary: z.string().optional(),
  images: z.array(z.string()).optional(),
  imageReasons: z.record(z.string(), z.string()).optional(),
  target: z.string().optional(),
})
export type RollupBranch = z.infer<typeof branch>
export const rollupRun = z.object({
  id: z.string(),
  date: day,
  trigger: z.enum(['scheduled', 'catch-up', 'manual', 'late', 'replay', 'rewrite', 'archive']),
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
const suggestion = z.object({
  key: z.string(),
  digest: z.string(),
  title: z.string(),
  text: z.string(),
})
const insertBlock = z.object({
  id: z.string(),
  projectId,
  reportDate: day,
  reportBlob: z.string(),
  target: z.union([
    z.object({ kind: z.literal('item'), key: z.string() }),
    z.object({ kind: z.literal('new'), group: z.string(), title: z.string() }),
    // Candidates saved by earlier versions. The user picks a group when they are applied.
    z.object({ kind: z.literal('unclassified') }),
  ]),
  title: z.string().optional(),
  plan: z.string().optional(),
  text: z.string(),
  images: z.array(z.string().regex(/^\.\.\/\.\.\/assets\/[a-f0-9]{64}\.(png|jpg)$/)),
  suggestions: z.array(suggestion).optional(),
  evidenceRefs: z.array(z.string()),
})
export type InsertBlock = z.infer<typeof insertBlock>
const consumed = z.object({
  projectId,
  reportDate: day,
  blob: z.string(),
  inserted: z.string(),
  /** The plan text written into an empty cell, so a newer report may refresh it. */
  plan: z.string().optional(),
  /** Title of the row this entry created. */
  created: z.string().optional(),
  documentDate: day,
})
export type ConsumedReport = z.infer<typeof consumed>
const change = z.object({
  id: z.string(),
  projectId,
  group: z.string(),
  title: z.string(),
  created: z.boolean().optional(),
  text: z.string(),
  section: z.object({ key: z.string(), digest: z.string() }).optional(),
  plan: z
    .object({ text: z.string(), state: z.enum(['filled', 'suggested', 'adopted']) })
    .optional(),
})
export type RollupEntry = z.infer<typeof change>
export const rollupCandidate = z
  .object({
    id: z.uuid(),
    date: day,
    mode: z.enum(['incremental', 'replay', 'rewrite']),
    baseHash: z.string(),
    rulesHash: z.string().optional(),
    input: z.string().optional(),
    baseText: z.string(),
    automaticImages,
    retiredImages: automaticImages,
    blocks: z.array(insertBlock).optional(),
    /** Reports already merged into a rewrite, recorded only when it is applied. */
    merged: z
      .object({
        consumed: z.array(consumed),
        undecided: z.array(insertBlock),
        entries: z.array(change),
      })
      .optional(),
    markdown: z.string().optional(),
    warnings: z.array(z.object({ heading: z.string(), message: z.string() })),
    runId: z.string(),
    createdAt: z.number(),
    engine: engine.optional(),
    branches: z.array(branch),
  })
  .refine((v) =>
    v.mode === 'incremental'
      ? !!v.blocks?.length
      : !!v.markdown?.trim() && (v.mode !== 'replay' || !!v.merged),
  )
export type RollupCandidate = z.infer<typeof rollupCandidate>
/** One finished write: what changed, and the texts needed to take back just that. */
export const rollupWrite = z.object({
  date: day,
  at: z.number(),
  runId: z.string(),
  before: z.string(),
  after: z.string(),
  consumed: z.array(consumed),
  undecided: z.array(insertBlock),
  entries: z.array(change),
  mode: z.enum(['replay', 'rewrite']).optional(),
  undone: z.boolean().optional(),
  /** Rows kept by an undo because the user had edited them after the write. */
  kept: z.array(z.string()).optional(),
})
export type RollupWrite = z.infer<typeof rollupWrite>
export const rollupState = z.object({
  run: rollupRun.optional(),
  archive: z.enum(['archived', 'pending', 'not-applicable']),
  consumed: z.array(consumed),
  /** Entries waiting for the user to pick a group. */
  undecided: z.array(insertBlock).optional(),
  /** The group picked last time for a project, offered as the default next time. */
  homes: z.record(z.string(), z.string()).optional(),
  written: z
    .object({
      date: day,
      hash: z.string(),
      input: z.string().optional(),
      rewrite: z.boolean().optional(),
      automaticImages,
    })
    .optional(),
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
export interface RollupView {
  date: string
  recoveryWarning?: string
  settings: RollupSettings
  order: import('./runtime-order').TextSlot[]
  state: Omit<RollupState, 'consumed' | 'undecided' | 'homes'>
  last?: Omit<RollupWrite, 'before' | 'after' | 'consumed' | 'undecided'> & { diff?: string[] }
  undecided: { id: string; projectId: string; title: string; text: string; suggested?: string }[]
  groups: string[]
  candidate?: Omit<RollupCandidate, 'baseText' | 'markdown' | 'merged'> & {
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
    kind: z.enum(['incremental', 'replay', 'rewrite']),
    projectIds: z.array(projectId).max(1000).optional(),
  }),
  cancel: rollupSource.extend({ runId: z.uuid() }),
  apply: rollupSource.extend({
    candidateId: z.uuid(),
    diffHash: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  discard: rollupSource.extend({ candidateId: z.uuid() }),
  undo: rollupSource.extend({ runId: z.string() }),
  adoptPlan: rollupSource.extend({ runId: z.string(), entryId: z.string().max(300) }),
  place: rollupSource.extend({
    id: z.string().max(300),
    /** Absent when the user chooses not to record the entry. */
    group: z.string().trim().min(1).max(240).optional(),
    remember: z.boolean(),
  }),
  retryArchive: rollupSource,
  saveSettings: rollupSource.extend({ autoEnabled: z.boolean(), preferredEngine }),
}
export type RollupInput<K extends keyof typeof rollupCommands> = z.infer<(typeof rollupCommands)[K]>
export type RollupChange = { source: string; revision: number }
