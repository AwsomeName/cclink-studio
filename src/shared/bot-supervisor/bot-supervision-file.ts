import { isAlias, isNode, isMap, isScalar, parseDocument, visit } from 'yaml'
import { z } from 'zod'
import {
  ledgerAffairMode,
  botId,
  botScope,
  botSessionMode,
  botStatus,
  type BotIssue,
  type BotStatus,
  type BotStep,
  type BotSupervisionDocument,
} from './bot-supervisor-types'

const header = z.strictObject({
  cclink: z.literal('bot-supervision/1'),
  id: botId,
  scope: botScope,
  status: botStatus,
  verify_commands: z
    .array(
      z
        .string()
        .min(1)
        .max(4096)
        .refine((s) => !!s.trim() && !/[\r\n\0]/.test(s)),
    )
    .max(64)
    .default([]),
  updated: z.iso.datetime({ offset: true }),
})
const transitions: Record<BotStatus, BotStatus[]> = {
  draft: ['running', 'dropped'],
  running: ['paused_by_user', 'blocked', 'waiting_review', 'done', 'dropped'],
  paused_by_user: ['running', 'dropped'],
  blocked: ['running', 'paused_by_user', 'dropped'],
  waiting_review: ['running', 'paused_by_user', 'done', 'dropped'],
  done: [],
  dropped: [],
}
export function canTransitionBotStatus(from: BotStatus, to: BotStatus): boolean {
  return from === to || transitions[from].includes(to)
}
export class BotFileError extends Error implements BotIssue {
  constructor(
    readonly code: BotIssue['code'],
    message: string,
    readonly line?: number,
    readonly file?: string,
  ) {
    super(message)
  }
}
function invalid(message: string, line: number): never {
  throw new BotFileError('INVALID_LEDGER', message, line)
}
const stepPattern =
  /^- \[([ x])\] (\S+) \| kind=(session|affair) \| mode=(\S+) \| target=([^|]*) \| attempts=(0|[1-9]\d*) \| (.+)$/
function parseStep(text: string, line: number): BotStep {
  const fields = stepPattern.exec(text)
  if (!fields) invalid('步骤格式错误', line)
  const [, check, id, kind, mode, target, count, description] = fields
  const parsedMode = (kind === 'session' ? botSessionMode : ledgerAffairMode).safeParse(mode)
  if (
    !parsedMode.success ||
    !botId.safeParse(id).success ||
    !description.trim() ||
    !Number.isSafeInteger(Number(count))
  )
    invalid('步骤编号、模式、次数或说明无效', line)
  return {
    done: check === 'x',
    id,
    kind: kind === 'session' ? 'session' : 'affair',
    mode: parsedMode.data,
    target,
    attempts: Number(count),
    description,
  }
}
function stepLine(step: BotStep) {
  return `- [${step.done ? 'x' : ' '}] ${step.id} | kind=${step.kind} | mode=${step.mode} | target=${step.target} | attempts=${step.attempts} | ${step.description}`
}
function read(source: string) {
  const lines = source.split(/(?<=\n)/)
  const text = lines.map((line) => line.replace(/\r?\n$/, ''))
  const end = text.indexOf('---', 1)
  if (text[0]?.replace(/^\uFEFF/, '') !== '---' || end < 2) invalid('缺少 YAML 头或结束行', 1)
  const unsafe = text.findIndex((line) => /[\r\0]/.test(line))
  if (unsafe !== -1) invalid('非法控制字符', unsafe + 1)
  const yaml = lines.slice(1, end).join('')
  const at = (pos = 0) => yaml.slice(0, pos).split('\n').length + 1
  const doc = parseDocument(yaml, { schema: 'core', uniqueKeys: true, prettyErrors: false })
  const problem = doc.errors[0] ?? doc.warnings[0]
  if (problem) invalid('YAML 语法错误', at(problem.pos[0]))
  if (!isMap(doc.contents) || doc.contents.flow) invalid('需要逐行的 YAML 字段', 2)
  visit(doc, {
    Node(_, node) {
      if (node.tag || ('anchor' in node && node.anchor) || isAlias(node))
        invalid('不支持 YAML 标签、锚点或别名', at(node.range?.[0]))
    },
  })
  for (const pair of doc.contents.items) {
    if (
      !isScalar(pair.key) ||
      typeof pair.key.value !== 'string' ||
      !Object.hasOwn(header.shape, pair.key.value)
    )
      invalid('未知的 YAML 字段', at(isScalar(pair.key) ? pair.key.range?.[0] : 0))
  }
  const parsed = header.safeParse(doc.toJS({ maxAliasCount: 0 }))
  if (!parsed.success) {
    const field = String(parsed.error.issues[0].path[0])
    const node = doc.get(field, true)
    invalid('字段缺失或无效：' + field, at(isNode(node) ? node.range?.[0] : 0))
  }
  const markers = [
    '<!-- bot:steps -->',
    '<!-- /bot:steps -->',
    '<!-- bot:log -->',
    '<!-- /bot:log -->',
  ]
  const positions: number[] = []
  for (const [i, line] of text.entries()) {
    if (!/<!--\s*\/?bot:/.test(line)) continue
    if (i <= end || line !== markers[positions.length])
      invalid('账本标记重复、错序或格式错误', i + 1)
    positions.push(i)
  }
  if (positions.length !== 4) invalid('缺少 ' + markers[positions.length], lines.length)
  const [startSteps, endSteps, startLog, endLog] = positions
  const steps: BotStep[] = [],
    log: string[] = []
  const ids = new Set<string>()
  for (let i = startSteps + 1; i < endSteps; i++) {
    if (!text[i].trim()) continue
    const step = parseStep(text[i], i + 1)
    if (ids.has(step.id)) invalid('步骤编号重复', i + 1)
    ids.add(step.id)
    steps.push(step)
  }
  for (let i = startLog + 1; i < endLog; i++) {
    if (!text[i].trim()) continue
    if (!/^- \S/.test(text[i])) invalid('督导日志格式错误', i + 1)
    log.push(text[i])
  }
  const { cclink: _, ...fields } = parsed.data
  const document: BotSupervisionDocument = { ...fields, steps, log, source }
  return { document, lines, positions, doc, at }
}
export function parseBotSupervisionFile(
  source: string,
): { readOnly: false; document: BotSupervisionDocument } | { readOnly: true; error: BotIssue } {
  try {
    return { readOnly: false, document: read(source).document }
  } catch (e) {
    return {
      readOnly: true,
      error: {
        code: 'INVALID_LEDGER',
        line: e instanceof BotFileError ? e.line : 1,
        message: e instanceof BotFileError ? e.message : '无法解析事务账本',
      },
    }
  }
}
type Patch = Partial<Pick<BotSupervisionDocument, 'status' | 'updated' | 'steps' | 'log'>>
/** Always reparse the original bytes. Never normalize unrelated Markdown, comments or line endings. */
export function serializeBotSupervisionFile(
  input: BotSupervisionDocument,
  patch: Patch = {},
): string {
  const { document, lines, positions, doc, at } = read(input.source)
  if (patch.status && !canTransitionBotStatus(document.status, patch.status))
    throw new BotFileError('INVALID_TRANSITION', '不允许的事务状态流转')
  const original = lines.slice()
  for (const key of ['status', 'updated'] as const) {
    const value = patch[key]
    if (value === undefined || value === document[key]) continue
    const node = doc.get(key, true)
    if (!isScalar(node) || !node.range) invalid('无法安全更新字段', 2)
    const [start, stop] = node.range
    const index = at(start) - 1
    const offset = start - original.slice(1, index).join('').length
    if (at(stop) !== index + 1 || /[\r\n]/.test(value)) invalid('需要单行标量', index + 1)
    const line = lines[index],
      quote = ['"', "'"].includes(line[offset]) ? line[offset] : ''
    lines[index] = line.slice(0, offset) + quote + value + quote + line.slice(offset + stop - start)
  }
  function replace(start: number, end: number, rows: string[]) {
    const eol = lines[start].endsWith('\r\n') ? '\r\n' : '\n'
    let next = 0
    for (let i = start + 1; i < end; i++) {
      if (!lines[i].trim()) continue
      lines[i] =
        next < rows.length ? rows[next++] + (lines[i].endsWith('\r\n') ? '\r\n' : '\n') : ''
    }
    lines[end] =
      rows
        .slice(next)
        .map((row) => row + eol)
        .join('') + lines[end]
  }
  for (const row of [...(patch.steps?.map(stepLine) ?? []), ...(patch.log ?? [])])
    if (/[\r\n]/.test(row)) invalid('步骤与日志必须为单行', 1)
  if (patch.steps) replace(positions[0], positions[1], patch.steps.map(stepLine))
  if (patch.log) replace(positions[2], positions[3], patch.log)
  const result = lines.join('')
  read(result)
  return result
}
