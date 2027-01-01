import { z } from 'zod'
import { parseDocument, stringify } from 'yaml'
import { calculateNextRunAt, zonedDateTimeToEpoch } from './schedule-calculator'
import { reminderLimit } from './reminder-limits'
export { reminderLimit } from './reminder-limits'

export const reminderFolder = '提醒/本机'
export const reminderSuffix = '.reminder.md'
const key = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\w-]+$/)
const headerSchema = z
  .object({
    cclink: z.literal('reminder/1'),
    id: z.string().uuid(),
    title: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[^\r\n]+$/),
    timezone: z.string().max(80),
    taskId: key.optional(),
  })
  .strict()
export type ReminderHeader = z.infer<typeof headerSchema>
export type ReminderRow = { id: string; rule: string; text: string }
export type ReminderDocument = ReminderHeader & { rows: ReminderRow[] }
export type ReminderTrigger =
  | { result: 'failed' | 'completed' }
  | { time: string; weekdays: boolean; from?: string; to?: string }
const dayPattern = /^(\d{4})-(\d\d)-(\d\d)$/
function dateParts(day: string) {
  const m = dayPattern.exec(day)
  if (!m || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day)
    throw Error('日期无效，请使用 YYYY-MM-DD')
  return { year: +m[1], month: +m[2], day: +m[3] }
}
export function parseTrigger(rule: string): ReminderTrigger {
  const event = /^.{1,100} · 运行(成功|失败)$/.exec(rule)
  if (event) return { result: event[1] === '成功' ? 'completed' : 'failed' }
  const timed = /^(.+?) ((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(rule)
  if (!timed) throw Error('请填写“每天 10:30”、日期和时间，或指定任务的运行结果')
  const [, period, time] = timed
  if (period === '每天' || period === '工作日') return { time, weekdays: period === '工作日' }
  const [from, to = from, ...rest] = period.split(' 至 ')
  dateParts(from)
  dateParts(to)
  if (rest.length || from > to) throw Error('日期范围无效')
  return { time, from, to, weekdays: false }
}
export function nextReminder(rule: string, timezone: string, after: number): number | null {
  const t = parseTrigger(rule)
  if ('result' in t) return null
  if (!t.from || !t.to)
    return calculateNextRunAt(
      { kind: t.weekdays ? 'weekdays' : 'daily', time: t.time, timezone },
      after,
    )
  const [hour, minute] = t.time.split(':').map(Number)
  const at = (day: string) => zonedDateTimeToEpoch({ ...dateParts(day), hour, minute }, timezone)
  const start = at(t.from),
    end = at(t.to)
  if (start === null || end === null || after >= end) return null
  if (after < start) return start
  const next = calculateNextRunAt({ kind: 'daily', time: t.time, timezone }, after)
  return next !== null && next <= end ? next : null
}
const heading = '| 编号 | 触发规则 | 通知内容 |'
const cell = (s: string) => s.replaceAll('&', '&amp;').replaceAll('|', '&#124;')
export function renderReminderRow(r: ReminderRow) {
  return '| ' + [r.id, r.rule, r.text].map(cell).join(' | ') + ' |'
}
export function renderReminder({ rows, ...meta }: ReminderDocument) {
  return [
    '---',
    stringify(meta).trimEnd(),
    '---',
    '',
    '## 提醒',
    '',
    heading,
    '| --- | --- | --- |',
    ...rows.map(renderReminderRow),
    '',
  ].join('\n')
}
export function parseReminder(raw: string): ReminderDocument {
  if (raw.length > reminderLimit) throw Error('提醒文档过长')
  const lines = raw.split(/\r?\n/)
  const end = lines.indexOf('---', 1)
  if (lines[0] !== '---' || end < 1 || end > 32) throw Error('缺少 Markdown 文件头')
  const yaml = parseDocument(lines.slice(1, end).join('\n'))
  if (yaml.errors.length || yaml.warnings.length) throw Error('文件头格式错误，请检查 YAML')
  const head = headerSchema.safeParse(yaml.toJS({ maxAliasCount: 0 }))
  if (!head.success)
    throw Error('文件头无效，请检查 ' + head.error.issues.map((i) => i.path.join('.')).join('、'))
  const meta = head.data
  try {
    new Intl.DateTimeFormat('en', { timeZone: meta.timezone })
  } catch {
    throw Error('时区无效')
  }
  const start = lines.findIndex((s, i) => i > end && s.trim() === '## 提醒')
  const table = lines.findIndex((s, i) => i > start && s.trim() !== '')
  if (
    start < 0 ||
    lines[table]?.replace(/\s/g, '') !== heading.replace(/\s/g, '') ||
    !/^(\|:?-{3,}:?){3}\|$/.test(lines[table + 1]?.replace(/\s/g, ''))
  )
    throw Error('缺少“## 提醒”下的编号、触发规则、通知内容表格')
  const rows: ReminderRow[] = []
  for (let i = table + 2; i < lines.length && lines[i].trim(); i++) {
    const cells = lines[i]
      .trim()
      .split('|')
      .map((s) => s.trim().replaceAll('&#124;', '|').replaceAll('&amp;', '&'))
    const [, id, rule, text] = cells
    if (
      cells.length !== 5 ||
      cells[0] ||
      cells[4] ||
      !key.safeParse(id).success ||
      rows.some((r) => r.id === id) ||
      !text ||
      text.length > 240 ||
      rows.length >= 100
    )
      throw Error('第 ' + (i + 1) + ' 行无效，请检查编号、文字或表格分隔符（最多 100 行）')
    try {
      if ('result' in parseTrigger(rule) && !meta.taskId) throw Error('条件提醒需要 taskId')
    } catch (e) {
      throw Error('第 ' + (i + 1) + ' 行：' + (e as Error).message)
    }
    rows.push({ id, rule, text })
  }
  if (!rows.length) throw Error('至少保留一行提醒')
  return { ...meta, rows }
}
/** Keep user comments and unrelated Markdown unchanged when editing one row. */
export function patchReminder(raw: string, id: string, patch: ReminderRow | null) {
  const doc = parseReminder(raw)
  const index = doc.rows.findIndex((r) => r.id === id)
  if (index < 0) throw Error('提醒不存在')
  const sep = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.split(sep)
  const start = lines.findIndex((s) => s.trim() === '## 提醒')
  const table = lines.findIndex((s, i) => i > start && s.trim() !== '')
  lines.splice(table + 2 + index, 1, ...(patch ? [renderReminderRow(patch)] : []))
  return lines.join(sep)
}
const scope = z.string().min(1).max(4096).nullable()
const ref = {
  scope,
  file: z
    .string()
    .max(200)
    .regex(/^[^./\\\0][^/\\\0]*\.reminder\.md$/u),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
}
const content = z.string().min(1).max(reminderLimit)
export const reminderCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), scope: scope.optional() }).strict(),
  z
    .object({ action: z.literal('create'), scope, raw: content, conversation: key.optional() })
    .strict(),
  z.object({ action: z.literal('save'), ...ref, raw: content }).strict(),
  z.object({ action: z.literal('enable'), ...ref, value: z.boolean() }).strict(),
  z.object({ action: z.literal('skip'), ...ref, row: key }).strict(),
  z.object({ action: z.literal('remove'), ...ref }).strict(),
  z.object({ action: z.literal('editing'), ...ref, value: z.boolean() }).strict(),
  z
    .object({
      action: z.literal('viewing'),
      workspaceKey: scope.optional(),
      ids: z.array(z.string().max(512)).max(2),
    })
    .strict(),
  z.object({ action: z.literal('test') }).strict(),
])
export type ReminderCommand = z.infer<typeof reminderCommand>
export type ReminderRef = Pick<
  Extract<ReminderCommand, { action: 'save' }>,
  'scope' | 'file' | 'revision'
>
export type ReminderView = ReminderRef & {
  raw: string
  doc?: ReminderDocument
  enabled: boolean
  problem?: string
  upcoming: { row: string; at: number }[]
  last?: string
  conversation?: string
}
export type ReminderReply =
  | { ok: true; items: ReminderView[]; projects: string[]; issues: string[]; saved?: string }
  | { ok: false; error: string }
export const reminderEvent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('changed') }).strict(),
  z
    .object({
      kind: z.literal('plan'),
      scope,
      file: ref.file,
      row: key,
      conversation: key.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('conversation'),
      id: z.string().min(1).max(512),
      workspaceKey: scope.optional(),
      runId: z.string().min(1).max(512).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('codexhost'),
      workspaceKey: scope.optional(),
      id: z.string().regex(/^ch1:[\w-]{43}$/),
    })
    .strict(),
  z.object({ kind: z.literal('unavailable') }).strict(),
  z.object({ kind: z.literal('settings') }).strict(),
])
export type ReminderEvent = z.infer<typeof reminderEvent>
