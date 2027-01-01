import { stepAssembly } from '../cad/product-design/assembly'
import { projectResourcePath as historyResourcePath } from '../project-resource-path'
export { projectResourcePath as historyResourcePath } from '../project-resource-path'
import {
  HISTORY_SUFFIX,
  historyModes,
  type HistoryMode,
  historyStatuses,
  type HistoryStatus,
} from '../task-modes'
export {
  HISTORY_SUFFIX,
  historyModes,
  type HistoryMode,
  historyStatuses,
  type HistoryStatus,
} from '../task-modes'
import { customReview } from './custom-review'
import { parseDocument } from 'yaml'
import { z } from 'zod'

/** Read-only parser for historical Markdown. ADR 0110. */
export const HISTORY_FORMAT = 'work/1'
export const HISTORY_GOAL_HEADING = '## 要做什么'
export const HISTORY_RECORD_HEADING = '## 记录'

export const HISTORY_STATUS_LABEL: Record<HistoryStatus, string> = {
  draft: '草稿',
  running: '进行中',
  waiting: '等你确认',
  done: '已完成',
  dropped: '已放弃',
}
export const HISTORY_MODE_LABEL: Record<HistoryMode, string> = {
  custom: '自定义能力',
  writing: '写作',
  'board-check': '板子检查',
  publishing: '文章发布',
  'part-edit': '零件修改',
  'ai-video': 'AI 视频生成',
}

const resource = z.strictObject({
  path: historyResourcePath,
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

export const historyProperties = z
  .strictObject({
    cclink: z.literal(HISTORY_FORMAT),
    id: z.uuid(),
    title: z.string().trim().min(1).max(120),
    status: z.enum(historyStatuses),
    mode: z.enum(historyModes),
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
    { message: '自定义能力与模板不匹配', path: ['custom'] },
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
export type HistoryProperties = z.infer<typeof historyProperties>

export interface HistoryRecord {
  /** The text after `- `, e.g. `2026-11-30 16:20 开始`. */
  text: string
}

export interface HistoryDocument {
  properties: HistoryProperties
  /** Free Markdown under 「要做什么」. */
  goal: string
  records: HistoryRecord[]
  /** The Markdown body exactly as written (everything after the closing fence). */
  body: string
}

export interface HistoryParseError {
  /** 1-based line in the file, when known. */
  line: number | null
  message: string
}

export type HistoryParseResult =
  | { ok: true; document: HistoryDocument }
  | { ok: false; error: HistoryParseError }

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

export function parseHistoryFile(text: string): HistoryParseResult {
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
  const parsed = historyProperties.safeParse(doc.toJS())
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
  const goal = (sectionText(parts.body, HISTORY_GOAL_HEADING) ?? '').trim()
  const records = (sectionText(parts.body, HISTORY_RECORD_HEADING) ?? '')
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => ({ text: line.slice(2).trim() }))
  return { ok: true, document: { properties: parsed.data, goal, records, body: parts.body } }
}

export function isHistoryPath(path: string): boolean {
  return path.toLowerCase().endsWith(HISTORY_SUFFIX)
}
