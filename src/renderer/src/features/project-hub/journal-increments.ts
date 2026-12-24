import { journalBrief, type JournalDay } from '@shared/hub-journal'
import { cclinkMarkdownMetadataLineOffset } from '@shared/markdown-document'
import { scanMarkdownBlocks } from '../markdown/markdown-codec'
import { affairKey, plainText } from '../space-views/diary-affairs'

const NAME_COLUMN = '事项'
const PROGRESS_COLUMN = '进展记录'

interface Row {
  /** Index into the document's lines. */
  line: number
  /** Index into the row split at its pipes; -1 when the row does not fit the header. */
  progress: number
}

const splitRow = (line: string) => line.split(/(?<!\\)\|/)

/** Cells between the optional outer pipes, and the split index of the first one. */
function rowCells(line: string) {
  const parts = splitRow(line)
  const first = parts.length > 1 && !parts[0].trim() ? 1 : 0
  const last = parts.length > 1 && !parts.at(-1)!.trim() ? -1 : undefined
  return { first, cells: parts.slice(first, last) }
}

/** Titles as read: the document escapes characters that the structured record stores plainly. */
const title = (text: string) =>
  text.replace(/<br\s*\/?>/gi, ' ').replace(/\\([!-/:-@[-`{-~])/g, '$1')
const keyOf = (group: string, name: string) => affairKey(title(group), title(name))

/** Commit text is untrusted: it must read literally and stay within one table cell. */
const literal = (text: string) =>
  text
    .trim()
    // `[` stays bare because `\[` opens display math; an escaped `]` already prevents a link.
    .replace(/[\\`*_\]<|~$&]/g, '\\$&')
    // Escapes inside an automatic link would change its address.
    .replace(/:(?=\/\/)/g, '\\:')
    .replace(/\s*(?:\r\n|\r|\n)\s*/g, '<br>')
    .replace(/\p{Cc}/gu, ' ')

/** Keep entry boundaries when normalizing Markdown escapes and whitespace in a table cell. */
const entries = (text: string) =>
  '\n' + text.replace(/[\\\s]/g, '').replace(/<br\/?>/gi, '\n') + '\n'

/** Rows of real item tables placed directly under a `##` title that occurs once. */
function findRows(markdown: string, lines: string[], plans?: JournalPlan[]) {
  const rows = new Map<string, Row[]>()
  const groups = new Map<string, number>()
  const tables: { group: string; start: number; end: number }[] = []
  const offset = cclinkMarkdownMetadataLineOffset(markdown)
  let group: string | null = null
  for (const block of scanMarkdownBlocks(markdown)) {
    if (block.kind === 'heading') {
      // Any other level starts a part whose group is not certain.
      group = /^ {0,3}##\s+(.*?)(?:\s+#+)?\s*$/.exec(block.raw)?.[1] ?? null
      if (group) {
        const key = keyOf(group, '')
        groups.set(key, (groups.get(key) ?? 0) + 1)
      }
      continue
    }
    // Four spaces make it an indented code block.
    if (block.kind !== 'table' || !group || /^(?: {4}| {0,3}\t)/.test(block.raw)) continue
    const start = block.startLine - 1 + offset
    const above = lines.slice(0, start).join('\n')
    if (above.lastIndexOf('<!--') > above.lastIndexOf('-->')) continue
    tables.push({ group, start, end: block.endLine + offset })
  }
  for (const table of tables) {
    const uniqueGroup = groups.get(keyOf(table.group, '')) === 1
    if (!plans && !uniqueGroup) continue
    const header = rowCells(lines[table.start]).cells.map((cell) => keyOf('', cell))
    const columns = [NAME_COLUMN, PROGRESS_COLUMN].map((name) => header.indexOf(keyOf('', name)))
    if (columns.some((column) => column < 0 || header.lastIndexOf(header[column]) !== column))
      continue
    const [name, progress] = columns
    const plan = header.indexOf(keyOf('', '计划'))
    for (let line = table.start + 2; line < table.end; line++) {
      const { first, cells } = rowCells(lines[line])
      if (!cells[name]?.trim()) continue
      const key = keyOf(table.group, cells[name])
      if (plans && cells[plan]?.trim())
        plans.push({
          group: plainText(title(table.group)),
          name: plainText(title(cells[name])),
          plan: plainText(title(cells[plan])),
          line: line + 1,
          key,
        })
      const row = {
        line,
        progress: uniqueGroup && cells.length === header.length ? first + progress : -1,
      }
      rows.set(key, [...(rows.get(key) ?? []), row])
    }
  }
  return rows
}

interface JournalPlan {
  group: string
  name: string
  plan: string
  line: number
  key: string
}
function indexedItems(day: JournalDay) {
  const groups = new Map(day.nodes.filter((n) => !n.parent).map((n) => [n.id, n.title]))
  const byKey = new Map<string, JournalDay['nodes'][number] | null>()
  const byProject = new Map<string, string | null>()
  for (const node of day.nodes) {
    if (!node.parent) continue
    const group = groups.get(node.parent)
    if (!group) continue
    const key = keyOf(group, node.title)
    byKey.set(key, byKey.has(key) ? null : node)
    for (const id of node.links) byProject.set(id, byProject.has(id) ? null : key)
  }
  return { byKey, byProject }
}

export function journalPlans(markdown: string, day: JournalDay) {
  const plans: JournalPlan[] = []
  const rows = findRows(markdown, markdown.split(/\r\n|\r|\n/), plans)
  const { byKey } = indexedItems(day)
  return plans.map((item) => {
    const matches = rows.get(item.key)
    const node = matches?.length === 1 && matches[0].progress >= 0 ? byKey.get(item.key) : undefined
    return { ...item, node: node ? { ...node, plan: item.plan } : undefined }
  })
}

/** The item each new observation belongs to. Anything ambiguous is left for a person. */
function newEvidence(before: JournalDay, after: JournalDay) {
  const uniqueItem = sourceItems(after)
  return after.sources.flatMap((source) => {
    const prior = before.sources.find((s) => s.repo === source.repo)
    if (
      source.status !== '有更新' ||
      source.lastUpdate?.date !== after.date ||
      !source.lastUpdate.text.trim() ||
      !source.head ||
      !prior?.head ||
      prior.head === source.head
    )
      return []
    const key = uniqueItem(source)
    if (!key) return []
    return [{ key, brief: journalBrief(source) }]
  })
}

/** The one item a source maps to; shared repositories or unclear items map to nothing. */
function sourceItems(day: JournalDay) {
  const { byKey, byProject } = indexedItems(day)
  const counts = new Map<string, number>()
  for (const { repo } of day.sources) counts.set(repo, (counts.get(repo) ?? 0) + 1)
  return (source: JournalDay['sources'][number]) => {
    if (source.projects.length !== 1 || counts.get(source.repo) !== 1) return undefined
    const key = byProject.get(source.projects[0])
    return key && byKey.get(key) ? key : undefined
  }
}

/**
 * Sources whose complete AI-labelled summary of this day is written in the 进展记录 cell of their one
 * matching row. Titles, plans, shared repositories and hand-written text never count.
 */
export function journalAiWrites(markdown: string, day: JournalDay) {
  const summaries = day.sources.filter(
    ({ lastUpdate }) => lastUpdate?.ai && lastUpdate.date === day.date && lastUpdate.text.trim(),
  )
  if (!summaries.length) return []
  const uniqueItem = sourceItems(day)
  const candidates = summaries.flatMap((source) => {
    const key = uniqueItem(source)
    return key ? [{ source, key, brief: entries(literal(journalBrief(source))) }] : []
  })
  // Most days have no AI summary: skip parsing the document entirely.
  if (!candidates.length) return []
  const lines = markdown.split(/\r\n|\r|\n/)
  const rows = findRows(markdown, lines)
  return candidates.flatMap(({ source, key, brief }) => {
    const matches = rows.get(key) ?? []
    if (matches.length !== 1 || matches[0].progress < 0) return []
    const cell = splitRow(lines[matches[0].line])[matches[0].progress] ?? ''
    // Whole entries only: an earlier summary that merely starts with this text does not count.
    return entries(cell).includes(brief) ? [source] : []
  })
}

/**
 * Put today's new commit evidence before the 进展记录 of the one matching row. Everything else in
 * the document stays byte for byte, and unclear matches change nothing.
 */
export function appendJournalEvidence(
  markdown: string,
  before: JournalDay,
  after: JournalDay,
): string {
  const evidence = newEvidence(before, after)
  if (!evidence.length) return markdown
  // Even entries are lines, odd entries their original line endings.
  const pieces = markdown.split(/(\r\n|\r|\n)/)
  const rows = findRows(
    markdown,
    pieces.filter((_, index) => index % 2 === 0),
  )
  for (const { key, brief } of evidence) {
    const matches = rows.get(key) ?? []
    if (matches.length !== 1 || matches[0].progress < 0) continue
    const { line, progress } = matches[0]
    const row = pieces[line * 2]
    const parts = splitRow(row)
    const cell = parts[progress]
    // Same whole-entry test as journalAiWrites, in the progress cell only.
    const summary = literal(brief)
    if (entries(cell).includes(entries(summary))) continue
    const text = cell.trimStart()
    parts[progress] = text
      ? cell.slice(0, cell.length - text.length) + summary + '<br>' + text
      : ` ${summary} `
    pieces[line * 2] = parts.join('|')
  }
  return pieces.join('')
}
