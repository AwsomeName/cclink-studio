import { z } from 'zod'
import { diaryDateParts } from './personal-diary-source'
import { hubRepo } from './project-hub'

export const standaloneJournal = 'studio:local-journal'

const key = z.string().regex(/^[a-z0-9][-a-z0-9:.]{0,219}$/)
export const journalStates = ['推进中', '等我', '阻塞', 'Agent 在做', '暂缓', '已完成'] as const
const text = z.string().max(32000)
export const journalNode = z
  .object({
    id: key,
    parent: key.nullable(),
    title: z.string().trim().min(1).max(240),
    progress: text,
    plan: text,
    links: z.array(key).max(1000),
    status: z.enum(journalStates),
    pinned: z.boolean(),
    rank: z.number().finite(),
  })
  .strict()
export type JournalNode = z.infer<typeof journalNode>
const nodes = z.array(journalNode).max(5000)
const sha = z.string().regex(/^[a-f0-9]{40}$/)
export const journalCommit = z.object({
  sha,
  title: z.string().max(500),
  date: z.iso.datetime({ offset: true }),
  body: z.string().max(1000).optional(),
  changedFiles: z.number().int().nonnegative().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
})
export const journalChangedFile = z.object({
  path: z.string().max(300),
  status: z.string().max(32),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
})
export const journalRepoDoc = z.object({
  path: z.string().max(120),
  excerpt: z.string().max(1600),
})
const source = z.object({
  repo: hubRepo,
  branch: z.string().max(255),
  head: sha.optional(),
  before: sha.optional(),
  checked: z.number(),
  status: z.enum(['首次读取', '有更新', '无新提交', '读取失败', '未授权', '部分记录']),
  detail: z.string().max(500),
  commits: z.array(journalCommit).max(50),
  changedFiles: z.array(journalChangedFile).max(40).optional(),
  docs: z.array(journalRepoDoc).max(6).optional(),
  release: z
    .object({
      tag: z.string().max(120),
      date: z.string().max(64),
    })
    .optional(),
  summary: z.string().max(600),
  projects: z.array(key).max(1000),
  lastUpdate: z
    .object({ date: z.iso.date(), text: z.string().max(1200), ai: z.boolean().optional() })
    .optional(),
})
export type JournalSource = z.infer<typeof source>
export function journalBrief(s?: JournalSource) {
  return s?.lastUpdate
    ? [s.lastUpdate.date, s.lastUpdate.ai ? 'AI 摘要' : '提交记录', s.lastUpdate.text].join(' · ')
    : ''
}
const edit = z.object({
  time: z.number(),
  before: journalNode.nullable(),
  after: journalNode.nullable(),
  undo: z.boolean(),
})
const date = z.iso.date()
export const journalSynthesis = z.object({
  at: z.number(),
  status: z.enum(['pending', 'applied', 'skipped', 'failed']),
  detail: z.string().max(500),
  repos: z.array(hubRepo).max(100),
  rulesHash: z.string().max(64).optional(),
})
export type JournalSynthesis = z.infer<typeof journalSynthesis>
export const journalDay = z.object({
  version: z.literal(1),
  date,
  revision: z.number().int().nonnegative(),
  saved: z.number(),
  previous: date.optional(),
  nodes,
  history: z.array(edit),
  sources: z.array(source),
  collected: z.number().optional(),
  synthesis: journalSynthesis.optional(),
  reports: z.array(
    z.object({
      id: key,
      repo: hubRepo.nullable(),
      name: z.string().max(240),
      summary: text,
      path: z.string().max(1024),
    }),
  ),
  revisionId: z.string().max(128).optional(),
})
export type JournalDay = z.infer<typeof journalDay>
export const journalPolicy = z.object({ repos: z.array(hubRepo).max(100), ai: z.boolean() })
export type JournalPolicy = z.infer<typeof journalPolicy>
const update = z.object({ date, revision: z.number().int().nonnegative() })
export const journalCommand = z
  .object({
    source: z.string().min(1).max(4096),
    readAt: z.number().int().positive(),
    action: z.discriminatedUnion('kind', [
      z
        .object({
          kind: z.literal('open'),
          date: date.optional(),
          seed: nodes.optional(),
          reports: journalDay.shape.reports.max(1000).optional(),
        })
        .strict(),
      update.extend({ kind: z.literal('edit'), node: journalNode }).strict(),
      update.extend({ kind: z.literal('undo'), index: z.number().int().nonnegative() }).strict(),
      update.extend({ kind: z.literal('policy'), policy: journalPolicy }).strict(),
      update
        .extend({
          kind: z.literal('collect'),
          manual: z.boolean(),
          reapplyRules: z.boolean().optional(),
        })
        .strict(),
      update
        .extend({
          kind: z.literal('synthesis'),
          status: z.enum(['applied', 'skipped']),
          detail: z.string().max(500).optional(),
        })
        .strict(),
      update
        .extend({
          kind: z.literal('suggest'),
          id: key,
          plan: text.optional(),
          instruction: z.string().trim().min(1).max(1500),
        })
        .strict(),
      z.object({ kind: z.literal('reset-rules'), date }).strict(),
    ]),
  })
  .strict()
export type JournalCommand = z.infer<typeof journalCommand>
export interface JournalView {
  timezone?: string
  today: string
  dates: string[]
  day?: JournalDay
  previous?: Pick<JournalDay, 'sources' | 'saved' | 'reports' | 'nodes' | 'date'>
  policy: JournalPolicy
  suggestion?: string
  /** Absolute path of the selected day's document. Absent when no file exists on disk. */
  markdownPath?: string
  todayPath?: string
  /** Its saved text, or a read-only conversion of a past day that only has a JSON record. */
  markdown?: string
  /** The same for the closest earlier recorded day. An empty string is a saved empty document. */
  previousMarkdown?: string
  /** Full synthesized Markdown document returned by AI collection, applied safely in the editor. */
  synthesizedMarkdown?: string
  /** The exact saved text that document was generated from. Never apply it over anything else. */
  synthesizedBase?: string
  /** Absolute path of this source's generation rules Markdown file (`生成规则.md`). */
  rulesPath?: string
  /** Saved text of the generation rules Markdown file. */
  rulesMarkdown?: string
  /** Default rules generated for this source's current nodes, for accurate diff/badge checks. */
  defaultRulesMarkdown?: string
  /** True when the saved rules differ from the generated default rules for this source. */
  rulesCustomized?: boolean
}
export type JournalResult = { ok: true; view: JournalView } | { ok: false; message: string }

export function localJournalDate(now = new Date(), timezone?: string) {
  if (timezone) {
    const { year, month, day } = diaryDateParts(timezone, now)
    return [year, month, day].join('-')
  }
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-')
}
export function journalFields(a: JournalNode, b: JournalNode) {
  return (Object.keys(a) as (keyof JournalNode)[]).filter(
    (k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]),
  )
}
// Revert only the affected fields. Never roll another row, or a later change to this field, back silently.
export function undoJournalChange(day: JournalDay, index: number) {
  const { before, after } = day.history[index] ?? {}
  if (!before && !after) throw Error('修改记录不存在')
  const current = day.nodes.find((n) => n.id === (after ?? before)!.id)
  if (!after) {
    if (current) throw Error('该事项已恢复')
    return { before: null, after: before! }
  }
  if (!current) throw Error('该事项已移除')
  if (!before) {
    if (journalFields(current, after).length || day.nodes.some((n) => n.parent === after.id))
      throw Error('请先撤销该项后续修改和新增的下级事项')
    return { before: current, after: null }
  }
  const fields = journalFields(before, after)
  if (journalFields(current, after).some((k) => fields.includes(k)))
    throw Error('同一字段已再次修改，请先核对后续修改')
  return {
    before: current,
    after: { ...current, ...Object.fromEntries(fields.map((k) => [k, before[k]])) },
  }
}
