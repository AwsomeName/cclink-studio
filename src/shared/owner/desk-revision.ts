import { z } from 'zod'
import type { Plan } from './research'

export const projectSubdir = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (path) =>
      path
        .split('/')
        .every((part) => part && part !== '.' && part !== '..' && !/[\\:\x00-\x1f]/u.test(part)),
    '请选择项目内的子目录',
  )

const revisionField = z.enum(['scope', 'output', 'timing', 'outcome'])
const edit = z
  .object({
    field: revisionField,
    index: z.number().int().min(1).max(8).optional(),
    text: z.string().trim().min(1).max(1200),
  })
  .strict()
export const deskChanges = z
  .object({
    edits: z.array(edit).max(11).optional(),
    add: z.array(projectSubdir).max(16).optional(),
    remove: z.array(projectSubdir).max(16).optional(),
    note: z.string().trim().min(1).max(600).optional(),
  })
  .strict()
export const deskRevision = z.object({
  id: z.string().uuid(),
  revision: z.number().int().positive(),
  expiresAt: z.number().int().positive(),
  changes: deskChanges,
})
export type DeskChanges = z.infer<typeof deskChanges>

export function revisedAgreement(plan: Plan, writable: string[], changes: DeskChanges) {
  const next = structuredClone(plan)
  const rows: { label: string; before: string; after: string }[] = []
  const labels = { scope: '范围', output: '交付与验收', timing: '时间' }
  for (const { field, index, text } of changes.edits ?? []) {
    let label: string, before: string
    if (field === 'outcome') {
      const outcome = index && next.outcomes?.[index - 1]
      if (!outcome || text.length > 300) throw Error('验收条目不存在或超过 300 字')
      label = '验收条目 ' + index
      before = outcome.text
      outcome.text = text
    } else {
      if (index !== undefined) throw Error('只有验收条目需要序号')
      label = labels[field]
      before = next[field] ?? ''
      next[field] = text
    }
    if (before === text || rows.some((row) => row.label === label))
      throw Error('重复或未改变的约定条目')
    rows.push({ label, before, after: text })
  }
  const dirs = new Set(writable)
  for (const dir of changes.remove ?? []) {
    if (!dirs.delete(dir)) throw Error('待移除的目录不在约定内')
    rows.push({ label: '可写子目录', before: dir, after: '' })
  }
  for (const dir of changes.add ?? []) {
    if (dirs.has(dir) || changes.remove?.includes(dir)) throw Error('重复的可写目录')
    dirs.add(dir)
    rows.push({ label: '可写子目录', before: '', after: dir })
  }
  if (dirs.size > 16) throw Error('可写子目录最多 16 个')
  if (changes.note) rows.push({ label: '补充说明', before: '', after: changes.note })
  if (!rows.length) throw Error('请至少提出一处修改')
  return { plan: next, writable: [...dirs], rows }
}
