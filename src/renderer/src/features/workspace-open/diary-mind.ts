/**
 * 心理 page (docs/design/my-space-mind-2026-11-30/mockup.html): mood and energy as the user wrote
 * them in the diary header (昨日心情：7 踏实，因为…, 昨日精力：4) or in 心理.md, and the thought
 * records in 心理.md's 「## 想法记录」 table. Nothing is inferred from diary prose and nothing is
 * scored by the app; the numbers are the user's own.
 */
import { MIND_RECORD_FILE } from '@shared/personal-mind'
import type { DiaryLedgerKind } from './diary-ledger'

export const mindLedger: DiaryLedgerKind = {
  title: '心理',
  file: MIND_RECORD_FILE,
  fields: ['心情', '精力'],
  template: () => mindTemplate(),
}

export interface Mood {
  /** 0–10 as written, higher is better; null when the text gives no number. */
  score: number | null
  /** The first word after the score (踏实, 有点烦); null when there is none. */
  word: string | null
  /** What came after 因为, or else after the first comma. */
  reason: string | null
}

/**
 * 「7 踏实，因为睡够了」「烦躁 6/10」「2 崩溃，报价被退回」「还行」. The score is the first number from 0
 * to 10 (an optional /10 is dropped); numbers outside that range are not a score.
 */
export function parseMood(value: string): Mood {
  let text = value.trim()
  let reason: string | null = null
  const because = /因为/.exec(text)
  const comma = /[，,；;。]/.exec(text)
  if (because) {
    reason =
      text
        .slice(because.index + 2)
        .replace(/^[\s，,：:]+/, '')
        .trim() || null
    text = text.slice(0, because.index)
  } else if (comma) {
    reason = text.slice(comma.index + 1).trim() || null
    text = text.slice(0, comma.index)
  }
  // The score is in the part before the reason; 「12 小时」「3 次」 are not scores.
  let score: number | null = null
  const number =
    /(^|[^\d.])(\d{1,2}(?:\.\d)?)\s*(\/\s*10|分(?!钟))?(?![\d.]|\s*(?:小时|个|分钟|点|次|天|公里|元|块))/.exec(
      text,
    )
  if (number && Number(number[2]) <= 10) {
    score = Number(number[2])
    text =
      text.slice(0, number.index + number[1].length) +
      ' ' +
      text.slice(number.index + number[0].length)
  }
  const word =
    text
      .replace(/[\s，,；;。：:、]+/g, ' ')
      .trim()
      .split(' ')[0] || null
  return { score, word, reason }
}

/** Energy 1–5: the first whole number in that range (「4」「3/5」「2，下午撑不住」). */
export function parseEnergy(value: string): number | null {
  const match = /(^|[^\d.])([1-5])(?:\s*\/\s*5)?(?![\d.])/.exec(value)
  return match ? Number(match[2]) : null
}

/** The value written back for a 记一条 from its separate inputs. */
export function composeMood(score: string, word: string, reason: string): string {
  const head = [score.trim(), word.trim()].filter(Boolean).join(' ')
  const why = reason.trim()
  return why ? `${head}${head ? '，' : ''}因为${why.replace(/^因为/, '')}` : head
}

export const THOUGHT_SECTION = '想法记录'
/** Columns of the thought record table after 日期. */
export const THOUGHT_COLUMNS = [
  '当时发生了什么',
  '冒出来的想法',
  '情绪',
  '支持或不支持它的事实',
  '换个角度看',
] as const
export type ThoughtColumn = (typeof THOUGHT_COLUMNS)[number]

export interface ThoughtRecord {
  date: string
  cells: Record<ThoughtColumn, string>
}

const splitCells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'))
const isSeparator = (cells: string[]): boolean => cells.every((cell) => /^:?-{3,}:?$/.test(cell))
const isThoughtHeader = (cells: string[]): boolean =>
  cells[0] === '日期' && THOUGHT_COLUMNS.every((name) => cells.includes(name))
const cellText = (value: string): string =>
  value
    .trim()
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\|/g, '\\|')

/** Thought records in the file, newest first; tables are found by their header, not their heading. */
export function parseThoughts(content: string): ThoughtRecord[] {
  const records: ThoughtRecord[] = []
  let columns: string[] | null = null
  for (const line of content.split('\n')) {
    if (!line.trim().startsWith('|')) {
      columns = null
      continue
    }
    const cells = splitCells(line)
    if (!columns) {
      if (isThoughtHeader(cells)) columns = cells
      continue
    }
    if (isSeparator(cells) || !/^\d{4}-\d{2}-\d{2}$/.test(cells[0])) continue
    const record = { date: cells[0], cells: {} as Record<ThoughtColumn, string> }
    for (const name of THOUGHT_COLUMNS) record.cells[name] = cells[columns.indexOf(name)] ?? ''
    records.push(record)
  }
  return records.sort((a, b) => b.date.localeCompare(a.date))
}

const thoughtTable = (): string[] => {
  const columns = ['日期', ...THOUGHT_COLUMNS]
  return [`| ${columns.join(' | ')} |`, `| ${columns.map(() => '---').join(' | ')} |`]
}

/** A new 心理.md: the mood table first, then the thought record section. */
export function mindTemplate(): string {
  const columns = ['日期', ...mindLedger.fields]
  return [
    `# ${mindLedger.title}`,
    '',
    '只在这台电脑上：我的空间同步不上传这个文件，定时任务也不读取它。',
    '',
    `| ${columns.join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    '',
    `## ${THOUGHT_SECTION}`,
    '',
    ...thoughtTable(),
    '',
  ].join('\n')
}

/** The file with one more thought record: appended to its table, or a new section at the end. */
export function appendThought(
  content: string,
  date: string,
  values: Partial<Record<ThoughtColumn, string>>,
): string {
  const lines = content.replace(/\s+$/, '').split('\n')
  let header: string[] | null = null
  let lastRow = -1
  let inTable = false
  lines.forEach((line, index) => {
    if (!line.trim().startsWith('|')) {
      inTable = false
      return
    }
    const cells = splitCells(line)
    if (isThoughtHeader(cells)) {
      header = cells
      inTable = true
    }
    if (inTable) lastRow = index
  })
  if (header) {
    const columns: string[] = header
    const row = `| ${[date, ...columns.slice(1).map((name) => cellText(values[name as ThoughtColumn] ?? ''))].join(' | ')} |`
    lines.splice(lastRow + 1, 0, row)
    return lines.join('\n') + '\n'
  }
  const row = `| ${[date, ...THOUGHT_COLUMNS.map((name) => cellText(values[name] ?? ''))].join(' | ')} |`
  const head = content.trim() ? content.replace(/\s+$/, '') + '\n\n' : `# ${mindLedger.title}\n\n`
  return `${head}## ${THOUGHT_SECTION}\n\n${[...thoughtTable(), row].join('\n')}\n`
}

/**
 * The request prefilled in the Agent panel for 陪我梳理: this one record, and the role the Agent
 * keeps (ask and compare with the user's own facts; no diagnosis, no verdict, no rewriting).
 */
export function thoughtPrompt(record: ThoughtRecord): string {
  const lines = THOUGHT_COLUMNS.map((name) => `- ${name}：${record.cells[name] || '（没写）'}`)
  return [
    `帮我梳理 ${record.date} 的这条想法记录：`,
    ...lines,
    '',
    '请只做两件事：针对我写的想法提一两个问题，帮我对照我自己写下的事实。' +
      '不要下诊断或给心理学标签，不要评价我，不要劝我想开点，也不要替我写「换个角度看」，由我自己写。',
  ].join('\n')
}
