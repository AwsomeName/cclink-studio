import { type JournalDay } from '@shared/hub-journal'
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

/** Rows of real item tables placed directly under a `##` title that occurs once. */
function findRows(markdown: string, lines: string[], plans: JournalPlan[]) {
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
      if (cells[plan]?.trim())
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
  for (const node of day.nodes) {
    if (!node.parent) continue
    const group = groups.get(node.parent)
    if (!group) continue
    const key = keyOf(group, node.title)
    byKey.set(key, byKey.has(key) ? null : node)
  }
  return { byKey }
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
