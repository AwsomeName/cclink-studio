import { parseDocument } from 'yaml'
import { z } from 'zod'
import { keyLine, sectionText, splitFrontMatter, workTaskResourcePath } from './work-task-file'

/** Read-only parser for archived longterm/1 documents. */
export const LONGTERM_SUFFIX = '.longterm.md'
export const LONGTERM_FORMAT = 'longterm/1'
export const LONGTERM_EXPERIENCE_HEADING = '## 积累的经验'
export const LONGTERM_RUNS_HEADING = '## 运行记录'

export const longtermSchedule = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('daily'),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    timezone: z.string().min(1).max(64),
  }),
  z.strictObject({
    kind: z.literal('weekdays'),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    timezone: z.string().min(1).max(64),
  }),
  z.strictObject({
    kind: z.literal('weekly'),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    timezone: z.string().min(1).max(64),
  }),
])
export type LongtermSchedule = z.infer<typeof longtermSchedule>

export const longtermProperties = z
  .strictObject({
    cclink: z.literal(LONGTERM_FORMAT),
    id: z.uuid(),
    title: z.string().trim().min(1).max(120),
    duty: z.string().trim().min(1).max(500),
    // 第一版长期任务只读：要改东西就开短工作。
    resources: z
      .array(
        z.strictObject({
          path: z
            .string()
            .regex(/^[^\r\n\\]*$/, '资源路径暂不支持换行或反斜杠')
            .pipe(workTaskResourcePath),
          access: z.literal('read'),
        }),
      )
      .min(1)
      .max(50),
    schedule: longtermSchedule,
    rules: z.array(z.string().trim().min(1).max(300)).max(30).default([]),
    on_issue: z.literal('notify').default('notify'),
    scheduled_task: z.string().min(1).max(128).nullable().default(null),
    created: z.string().min(1),
  })
  .refine((p) => new Set(p.resources.map((r) => r.path)).size === p.resources.length, {
    message: '同一个资源路径不能出现两次',
    path: ['resources'],
  })
export type LongtermProperties = z.infer<typeof longtermProperties>

export interface LongtermDocument {
  properties: LongtermProperties
  experience: string
  runs: Array<{ text: string }>
  body: string
}

export type LongtermParseResult =
  | { ok: true; document: LongtermDocument }
  | { ok: false; error: { line: number | null; message: string } }

export function parseLongtermFile(text: string): LongtermParseResult {
  const parts = splitFrontMatter(text)
  if (!parts) return { ok: false, error: { line: 1, message: '文件开头缺少用 --- 包住的属性区' } }
  const doc = parseDocument(parts.yaml)
  if (doc.errors.length > 0) {
    const first = doc.errors[0]
    return {
      ok: false,
      error: {
        line: first.linePos ? first.linePos[0].line + 1 : null,
        message: '属性区格式错误：' + first.message.split('\n')[0],
      },
    }
  }
  let value: unknown
  try {
    value = doc.toJS()
  } catch {
    return { ok: false, error: { line: null, message: '属性区包含无效或过多的 YAML 引用' } }
  }
  const parsed = longtermProperties.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return {
      ok: false,
      error: {
        line: keyLine(parts.yaml, issue.path[0]),
        message: `属性 ${issue.path.join('.') || '(根)'} 不对：${issue.message}`,
      },
    }
  }
  const experience = (sectionText(parts.body, LONGTERM_EXPERIENCE_HEADING) ?? '').trim()
  const runs = (sectionText(parts.body, LONGTERM_RUNS_HEADING) ?? '')
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => ({ text: line.slice(2).trim() }))
  return { ok: true, document: { properties: parsed.data, experience, runs, body: parts.body } }
}

export function isLongtermPath(path: string): boolean {
  return path.toLowerCase().endsWith(LONGTERM_SUFFIX)
}

const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export function describeLongtermSchedule(schedule: LongtermSchedule): string {
  if (schedule.kind === 'daily') return `每天 ${schedule.time}`
  if (schedule.kind === 'weekdays') return `工作日 ${schedule.time}`
  return `每${schedule.weekdays.map((day) => WEEKDAY[day]).join('、')} ${schedule.time}`
}
