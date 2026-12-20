import { customReview } from './custom-review'
import { parseDocument, stringify } from 'yaml'
import { z } from 'zod'

/**
 * A short work (短工作) is a `*.work.md` file in the project: YAML properties between `---`
 * fences, then Markdown. The file is the single source of the task's definition and status
 * (ADR 0035); Studio only ever appends to the 记录 section.
 */
export const WORK_TASK_SUFFIX = '.work.md'
export const WORK_TASK_FORMAT = 'work/1'
export const WORK_TASK_GOAL_HEADING = '## 要做什么'
export const WORK_TASK_RECORD_HEADING = '## 记录'
export const RECORD_NOTE = '<!-- 以下由 Studio 追加，请勿手改 -->'

export const workTaskStatuses = ['draft', 'running', 'waiting', 'done', 'dropped'] as const
export type WorkTaskStatus = (typeof workTaskStatuses)[number]
export const workTaskModes = [
  'writing',
  'board-check',
  'publishing',
  'part-edit',
  'ai-video',
  'custom',
] as const
export type WorkTaskMode = (typeof workTaskModes)[number]

export const WORK_TASK_STATUS_LABEL: Record<WorkTaskStatus, string> = {
  draft: '草稿',
  running: '进行中',
  waiting: '等你确认',
  done: '已完成',
  dropped: '已放弃',
}
export const WORK_TASK_MODE_LABEL: Record<WorkTaskMode, string> = {
  custom: '自定义工作',
  writing: '写作',
  'board-check': '板子检查',
  publishing: '文章发布',
  'part-edit': '零件修改',
  'ai-video': 'AI 视频生成',
}

/** Project-relative POSIX path that cannot leave the project. */
export const workTaskResourcePath = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine(
    (path) =>
      !path.startsWith('/') &&
      !/^[a-zA-Z]:/.test(path) &&
      !path.includes('\\') &&
      !path.split('/').some((part) => part === '..' || part === '.') &&
      !/[\u0000-\u001f]/.test(path),
    { message: '资源路径必须是项目内的相对路径，不能含 .. 或反斜杠' },
  )

const coordinate = z.number().finite().min(-100000).max(100000)
const xyz = z.tuple([coordinate, coordinate, coordinate])
export const assemblyInstance = z.strictObject({
  path: workTaskResourcePath.refine((p) => /\.ste?p$/i.test(p) && !p.includes('//')),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  adopted: z
    .strictObject({
      name: z.string().min(1).max(512),
      version: z.number().int().min(2).max(999998),
    })
    .optional(),
  solid: z.number().int().min(0).max(31),
  offset: xyz,
  rotation: xyz,
  role: z.enum(['target', 'reference', 'display']),
})
export type AssemblyInstance = z.infer<typeof assemblyInstance>
export const stepAssembly = z
  .array(assemblyInstance)
  .min(1)
  .max(32)
  .refine((items) => items.filter((i) => i.role === 'target').length === 1, '请选择一个修改件')
  .refine(
    (items) => new Set(items.map((i) => i.path + '#' + i.solid)).size === items.length,
    '重复的装配实例',
  )

export function assemblyBaseline(items: AssemblyInstance[]): number {
  return Math.max(1, ...items.map((i) => i.adopted?.version ?? 1))
}
export function instanceName(item: AssemblyInstance): string {
  if (item.adopted) return item.adopted.name
  return (
    item.path
      .split('/')
      .pop()!
      .replace(/\.ste?p$/i, '') +
    ' · ' +
    (item.solid + 1)
  )
}

const resource = z.strictObject({
  path: workTaskResourcePath,
  access: z.enum(['read', 'write']),
})

const requirement = z
  .strictObject({
    lock: z.string().trim().min(1).max(300).optional(),
    tolerance_mm: z.number().nonnegative().max(1000).optional(),
    done_when: z.string().trim().min(1).max(300).optional(),
    note: z.string().trim().min(1).max(300).optional(),
  })
  .refine((r) => r.lock || r.done_when || r.note, {
    message: '要求至少要写 lock、done_when 或 note',
  })

export const workTaskProperties = z
  .strictObject({
    cclink: z.literal(WORK_TASK_FORMAT),
    id: z.uuid(),
    title: z.string().trim().min(1).max(120),
    status: z.enum(workTaskStatuses),
    mode: z.enum(workTaskModes),
    assembly: stepAssembly.optional(),
    custom: customReview.optional(),
    resources: z.array(resource).max(50).default([]),
    requirements: z.array(requirement).max(50).default([]),
    on_finish: z.enum(['confirm-then-commit', 'auto-commit']).default('confirm-then-commit'),
    created: z.string().min(1),
    finished: z.string().nullable().optional(),
    result_commit: z
      .string()
      .regex(/^[0-9a-f]{7,64}$/)
      .nullable()
      .optional(),
  })
  .refine(
    (p) =>
      p.mode === 'custom'
        ? !!p.custom && !p.resources.length && !p.assembly && p.on_finish === 'confirm-then-commit'
        : !p.custom,
    { message: '自定义工作与模板不匹配', path: ['custom'] },
  )
  .refine(
    (p) => {
      if (!p.assembly) return true
      const references = new Set(
        p.assembly.filter((i) => i.role === 'reference').map((i) => i.path),
      )
      const targets = p.resources.filter((i) => i.access === 'write')
      return (
        p.mode === 'part-edit' &&
        targets.length === 1 &&
        /^产品设计\/[^/]+$/.test(targets[0].path) &&
        p.resources.length === references.size + 1 &&
        p.resources.every((r) => r.access === 'write' || references.has(r.path))
      )
    },
    { message: '装配与工作资源不匹配', path: ['resources'] },
  )
  .refine((p) => new Set(p.resources.map((r) => r.path)).size === p.resources.length, {
    message: '同一个资源路径不能出现两次',
    path: ['resources'],
  })
export type WorkTaskProperties = z.infer<typeof workTaskProperties>

export interface WorkTaskRecord {
  /** The text after `- `, e.g. `2026-11-30 16:20 开始`. */
  text: string
}

export interface WorkTaskDocument {
  properties: WorkTaskProperties
  /** Free Markdown under 「要做什么」. */
  goal: string
  records: WorkTaskRecord[]
  /** The Markdown body exactly as written (everything after the closing fence). */
  body: string
}

export interface WorkTaskParseError {
  /** 1-based line in the file, when known. */
  line: number | null
  message: string
}

export type WorkTaskParseResult =
  | { ok: true; document: WorkTaskDocument }
  | { ok: false; error: WorkTaskParseError }

export function splitFrontMatter(
  text: string,
): { yaml: string; body: string; bodyLine: number } | null {
  const normalized = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    // Tolerate the Markdown editor's resource comment if an older build saved one in front.
    .replace(/^<!-- cclink-document: [^\n]* -->\n+/, '')
  if (!normalized.startsWith('---\n')) return null
  const end = normalized.indexOf('\n---', 4)
  if (end === -1) return null
  const afterFence = normalized.indexOf('\n', end + 4)
  const yaml = normalized.slice(4, end + 1)
  const body = afterFence === -1 ? '' : normalized.slice(afterFence + 1)
  return { yaml, body, bodyLine: yaml.split('\n').length + 2 }
}

export function sectionText(body: string, heading: string): string | null {
  const lines = body.split('\n')
  const start = lines.findIndex((line) => line.trim() === heading)
  if (start === -1) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) {
      end = i
      break
    }
  }
  return lines.slice(start + 1, end).join('\n')
}

export function keyLine(yaml: string, key: PropertyKey | undefined): number | null {
  if (typeof key !== 'string') return null
  const index = yaml.split('\n').findIndex((line) => line.startsWith(`${key}:`))
  return index === -1 ? null : index + 2
}

export function parseWorkTaskFile(text: string): WorkTaskParseResult {
  const parts = splitFrontMatter(text)
  if (!parts) {
    return {
      ok: false,
      error: { line: 1, message: '文件开头缺少用 --- 包住的属性区' },
    }
  }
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
  const parsed = workTaskProperties.safeParse(doc.toJS())
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const key = issue.path[0]
    return {
      ok: false,
      error: {
        line: keyLine(parts.yaml, key),
        message: `属性 ${issue.path.join('.') || '(根)'} 不对：${issue.message}`,
      },
    }
  }
  const goal = (sectionText(parts.body, WORK_TASK_GOAL_HEADING) ?? '').trim()
  const records = (sectionText(parts.body, WORK_TASK_RECORD_HEADING) ?? '')
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => ({ text: line.slice(2).trim() }))
  return { ok: true, document: { properties: parsed.data, goal, records, body: parts.body } }
}

/** Key order is fixed so that diffs stay readable. */
function propertiesYaml(properties: WorkTaskProperties): string {
  const ordered: Record<string, unknown> = {
    cclink: properties.cclink,
    id: properties.id,
    title: properties.title,
    status: properties.status,
    mode: properties.mode,
    resources: properties.resources,
    ...(properties.custom ? { custom: properties.custom } : {}),
    ...(properties.assembly ? { assembly: properties.assembly } : {}),
    requirements: properties.requirements,
    on_finish: properties.on_finish,
    created: properties.created,
  }
  if (properties.finished !== undefined) ordered.finished = properties.finished
  if (properties.result_commit !== undefined) ordered.result_commit = properties.result_commit
  return stringify(ordered, { lineWidth: 0 })
}

export function serializeWorkTask(properties: WorkTaskProperties, body: string): string {
  const checked = workTaskProperties.parse(properties)
  const tail = body.startsWith('\n') ? body : '\n' + body
  return `---\n${propertiesYaml(checked)}---\n${tail.endsWith('\n') ? tail : tail + '\n'}`
}

export function newWorkTaskBody(goal: string): string {
  return `\n${WORK_TASK_GOAL_HEADING}\n\n${goal.trim()}\n\n${WORK_TASK_RECORD_HEADING}\n\n${RECORD_NOTE}\n`
}

/** Appends `- text` at the end of the 记录 section, creating the section when it is missing. */
export function appendWorkTaskRecord(body: string, text: string): string {
  return appendLineUnder(body, WORK_TASK_RECORD_HEADING, text)
}

/** Appends `- text` at the end of a `## heading` section, creating it (with the note) if missing. */
export function appendLineUnder(body: string, heading: string, text: string): string {
  const line = `- ${text.replace(/\s*\n\s*/g, ' ').trim()}`
  const lines = body.replace(/\n+$/, '').split('\n')
  const start = lines.findIndex((l) => l.trim() === heading)
  if (start === -1) {
    return `${lines.join('\n')}\n\n${heading}\n\n${RECORD_NOTE}\n${line}\n`
  }
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) {
      end = i
      break
    }
  }
  let insertAt = end
  while (insertAt > start + 1 && lines[insertAt - 1].trim() === '') insertAt--
  lines.splice(insertAt, 0, line)
  return lines.join('\n') + '\n'
}

/** Replaces the 「要做什么」 text, keeping every other part of the body as written. */
export function replaceWorkTaskGoal(body: string, goal: string): string {
  const lines = body.split('\n')
  const start = lines.findIndex((l) => l.trim() === WORK_TASK_GOAL_HEADING)
  if (start === -1) return `\n${WORK_TASK_GOAL_HEADING}\n\n${goal.trim()}\n${body}`
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) {
      end = i
      break
    }
  }
  lines.splice(start + 1, end - start - 1, '', goal.trim(), '')
  return lines.join('\n')
}

const TRANSITIONS: Record<WorkTaskStatus, WorkTaskStatus[]> = {
  draft: ['running', 'dropped'],
  running: ['waiting', 'done', 'dropped'],
  waiting: ['running', 'done', 'dropped'],
  done: [],
  dropped: [],
}

export function canTransitionWorkTask(from: WorkTaskStatus, to: WorkTaskStatus): boolean {
  return TRANSITIONS[from].includes(to)
}

export function isWorkTaskPath(path: string): boolean {
  return path.toLowerCase().endsWith(WORK_TASK_SUFFIX)
}

/** File name for a new task: the title with path-unsafe characters replaced. */
export function workTaskFileName(title: string): string {
  const safe = title
    .trim()
    .replace(/[\u0000-\u001f/\\:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 80)
  return (safe || '新短工作') + WORK_TASK_SUFFIX
}
