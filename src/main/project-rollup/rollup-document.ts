import { adviceSections, isAdviceHeading } from './rollup-sections'
import { createHash } from 'node:crypto'
import type { ConsumedReport, InsertBlock, RollupEntry } from '../../shared/project-rollup'
import type { JournalNode } from '../../shared/hub-journal'
import { diffLines } from '../../shared/diary-change-report'
import { cell } from '../workspace/hub-journal-markdown'

export const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s*_\x60\\-]/g, '')
/** Written by earlier versions when no title matched. Never offered as a target. */
const legacyFallback = '待归类进展'
const defaultGroup = '其他项目'
const vacant = (value: string) => /^(?:[—–-]*|无|暂无)$/.test(value.trim())
type Span = { at: number; value: string }
export interface Item {
  key: string
  title: string
  group: string
  table: boolean
  at: number
  progress: string
  plan?: Span
  progressCell?: Span
  projects: string[]
}
interface Table {
  end: number
  size: number
  title: number
  progress: number
  plan: number
}
export interface Group {
  title: string
  end: number
  table?: Table
}
function columns(line: string) {
  const out: Span[] = []
  let start = 0
  for (const part of line.matchAll(/(\\*)\|/g)) {
    if (part[1].length % 2) continue
    const end = part.index + part[1].length
    if (start || line.slice(0, end).trim()) out.push({ at: start, value: line.slice(start, end) })
    start = end + 1
  }
  if (start && line.slice(start).trim()) out.push({ at: start, value: line.slice(start) })
  return out
}
function scan(text: string, nodes: JournalNode[]) {
  const items: Item[] = []
  const groups: Group[] = []
  let offset = 0,
    fence = '',
    group = '',
    header = false,
    table: Table | undefined
  const count = new Map<string, number>()
  function add(name: string, at: number, inTable: boolean, value: string, cells?: Partial<Item>) {
    const label = name.trim()
    const id = hash(JSON.stringify([group, label, inTable])).slice(0, 20)
    const n = count.get(id) ?? 0
    count.set(id, n + 1)
    const matches = nodes.filter((x) => normalize(x.title) === normalize(label))
    const scoped = matches.filter((x) =>
      nodes.some((y) => y.id === x.parent && normalize(y.title) === normalize(group)),
    )
    const linked = scoped.length ? scoped : matches.length === 1 ? matches : []
    items.push({
      key: id + '-' + n,
      title: label,
      group,
      at,
      table: inTable,
      progress: value,
      projects: linked.flatMap((n) => n.links),
      ...cells,
    })
  }
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const start = offset
    offset += raw.length + 1
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = ''
      continue
    }
    if (mark) {
      fence = mark
      table = undefined
      continue
    }
    const heading = /^ {0,3}(#{1,6})\s+(.+?)\s*$/.exec(line)
    if (heading) {
      if (heading[1].length <= 2 && groups.length)
        groups.at(-1)!.end = Math.min(groups.at(-1)!.end, start)
      if (heading[1].length === 2) {
        group = heading[2]
        groups.push({ title: group, end: text.length })
      } else if (heading[1].length === 1) group = ''
      if (heading[1].length > 1) add(heading[2], Math.min(offset, text.length), false, '')
      table = undefined
      continue
    }
    if (!line.includes('|')) {
      table = undefined
      continue
    }
    const cells = columns(line)
    const progress = cells.findIndex((c) => normalize(c.value) === '进展记录')
    if (progress >= 0) {
      table = {
        progress,
        size: cells.length,
        title: cells.findIndex((c) => /^(事项|项目|名称)$/.test(normalize(c.value))),
        plan: cells.findIndex((c) => /^(计划|后续计划|下一步)$/.test(normalize(c.value))),
        end: start + line.length,
      }
      header = true
    } else if (header) {
      header = false
      if (!cells.length || cells.some((c) => !/^:?-{1,}:?$/.test(c.value.trim()))) table = undefined
      else if (table) {
        table.end = start + line.length
        const current = groups.at(-1)
        if (group && current && table.title >= 0) current.table = table
      }
    } else if (table) {
      table.end = start + line.length
      const name = cells[table.title]
      const target = cells[table.progress]
      if (!target || !name?.value.trim()) continue
      const span = (c: Span) => ({ at: start + c.at, value: c.value })
      const { value } = target
      add(
        name.value,
        start + target.at + value.length - value.trimStart().length,
        true,
        value.trim(),
        {
          progressCell: span(target),
          plan: cells[table.plan] && span(cells[table.plan]),
        },
      )
    }
  }
  return { items, groups, open: !!fence }
}
export function catalog(text: string, nodes: JournalNode[] = []) {
  return scan(text, nodes).items
}
export function groupTitles(text: string) {
  return [...new Set(scan(text, []).groups.map((g) => g.title))].filter(
    (t) => t !== legacyFallback && !isAdviceHeading(t),
  )
}
/** Table rows, or headings in sections that keep their progress outside a table. */
export function targets(text: string, nodes: JournalNode[] = []) {
  const { items, groups } = scan(text, nodes)
  const tables = new Set(groups.filter((g) => g.table).map((g) => g.title))
  return items.filter(
    (i) =>
      i.group !== legacyFallback &&
      (i.table || (!tables.has(i.group) && !isAdviceHeading(i.title))),
  )
}

function splice(text: string, at: number, length: number, value: string) {
  return text.slice(0, at) + value + text.slice(at + length)
}
function setCell(text: string, { at, value }: Span, next: string) {
  const inner = value.trim()
  const padding = inner ? value.indexOf(inner) : 0
  return inner
    ? splice(text, at + padding, inner.length, next)
    : splice(text, at, value.length, ' ' + next + ' ')
}
const separator = /<br\s*\/?>/i
/** Take out one untouched entry. Undefined means the user has edited, moved or removed it. */
function remove(text: string, inserted: string, plan?: string) {
  const at = text.indexOf(inserted)
  if (at < 0 || text.lastIndexOf(inserted) !== at) return undefined
  const end = at + inserted.length
  for (const i of catalog(text)) {
    if (i.table && i.progressCell) {
      const from = i.at,
        to = i.at + i.progress.length
      if (at < from || end > to) continue
      const before = text.slice(from, at),
        after = text.slice(end, to)
      if (before && !/<br\s*\/?>$/i.test(before)) return undefined
      if (after && !/^<br\s*\/?>/i.test(after)) return undefined
      const rest = after
        ? before + after.replace(separator, '')
        : before.replace(/<br\s*\/?>$/i, '')
      // Clear only the exact automatic plan in the same row, never a later manual edit.
      if (plan && i.plan && i.plan.value.trim() === plan) {
        if (i.plan.at > i.progressCell.at) text = setCell(text, i.plan, '')
        else return setCell(setCell(text, i.progressCell, rest || '—'), i.plan, '')
      }
      return setCell(text, i.progressCell, rest || '—')
    }
  }
  const line = text.lastIndexOf('\n', at - 1) + 1
  if (text.slice(line, at) !== '- ' || !/^(?:\r?\n|$)/.test(text.slice(end))) return undefined
  const newline = /^\r?\n/.exec(text.slice(end))?.[0].length ?? 0
  return splice(text, line, end + newline - line, '')
}
function removeRow(text: string, item: Item) {
  const start = text.lastIndexOf('\n', item.at) + 1
  const end = text.indexOf('\n', item.at)
  return end < 0
    ? text.slice(0, start).replace(/\r?\n$/, '')
    : splice(text, start, end + 1 - start, '')
}
const find = (text: string, group: string, title: string) =>
  catalog(text).find(
    (i) => i.table && i.group === group && normalize(i.title) === normalize(cell(title)),
  )
/** Add an empty row to a group, or a table when the group has none yet. */
function addRow(text: string, group: string, title: string, nl: string) {
  let sections = scan(text, []).groups
  if (!sections.some((g) => g.title === group)) {
    text = text.replace(/\s*$/, '') + nl + nl + '## ' + group + nl
    sections = scan(text, []).groups
  }
  const section =
    sections.find((g) => g.title === group && g.table) ?? sections.find((g) => g.title === group)
  if (!section) throw Error('正文包含未闭合代码块，请检查')
  if (section.table) {
    const { size, end, title: name, progress } = section.table
    const cells = Array.from({ length: size }, () => '')
    cells[name] = cell(title)
    cells[progress] = '—'
    return splice(text, end, 0, nl + '| ' + cells.join(' | ') + ' |')
  }
  const body = text.slice(0, section.end).replace(/\s*$/, '')
  const rest = text.slice(section.end)
  const rows = ['| 事项 | 进展记录 | 计划 |', '| --- | --- | --- |', `| ${cell(title)} | — |  |`]
  return body + nl + nl + rows.join(nl) + nl + (rest ? nl + rest : '')
}
const mark = (projectId: string) => '（report/' + projectId + '）'
export function mentions(text: string, projectId: string, reportDate: string) {
  return text
    .split(reportDate + '：')
    .slice(1)
    .some((part) => part.split(/<br\s*\/?>|\r?\n/i, 1)[0].includes(mark(projectId)))
}
// Rebuild a scratch document before classification. Withdrawal is all-or-nothing
// per report. A missing or ambiguous marker can mean a manual edit or a rewrite.
export function withdrawToday(
  base: string,
  ledger: ConsumedReport[],
  date: string,
  projects: Set<string>,
) {
  let text = base
  const conflicts = new Set<string>()
  for (const projectId of projects) {
    const records = ledger.filter(
      (x) => x.documentDate === date && x.reportDate === date && x.projectId === projectId,
    )
    const active = records.filter((x) => x.blob === records.at(-1)?.blob && x.inserted)
    let draft = text
    for (const old of active) {
      const owner = old.created
        ? catalog(draft).find(
            (i) => i.table && i.title === old.created && i.progress.includes(old.inserted),
          )
        : undefined
      const next = remove(draft, old.inserted, old.plan)
      if (next === undefined) {
        conflicts.add(projectId)
        break
      }
      draft = next
      if (owner) {
        const row = catalog(draft).find((i) => i.key === owner.key)
        if (row && vacant(row.progress) && vacant(row.plan?.value ?? '')) {
          const line = draft.slice(draft.lastIndexOf('\n', row.at) + 1).split('\n', 1)[0]
          if (
            columns(line).every(
              (c) => !c.value.trim() || c.value.trim() === row.title || c.value.trim() === '—',
            )
          )
            draft = removeRow(draft, row)
        }
      }
    }
    if (mentions(draft, projectId, date)) conflicts.add(projectId)
    if (!conflicts.has(projectId)) text = draft
  }
  return { text, conflicts }
}
export function mergeBlocks(
  base: string,
  blocks: InsertBlock[],
  ledger: ConsumedReport[],
  date: string,
  /** Blocks from a report whose other entries are already in the document. */
  append = false,
) {
  let text = base,
    conflict = false
  const nl = base.includes('\r\n') ? '\r\n' : '\n'
  const consumed: ConsumedReport[] = []
  const entries: RollupEntry[] = []
  const unplaced: InsertBlock[] = []
  if (scan(base, []).open) throw Error('正文包含未闭合代码块，请检查')
  const known = new Set(ledger.map((r) => r.plan).filter(Boolean))
  const created: { group: string; title: string }[] = []
  const reports = new Map(
    append ? [] : blocks.map((b) => [b.projectId + ':' + b.reportDate, b] as const),
  )
  for (const { projectId, reportDate } of reports.values()) {
    const records = ledger.filter(
      (x) => x.projectId === projectId && x.reportDate === reportDate && x.inserted,
    )
    // An update replaces what the previous revision of this report wrote, unless it was edited.
    const previous = records.filter((x) => x.blob === records.at(-1)!.blob)
    for (const old of previous) {
      const without = remove(text, old.inserted, old.plan)
      if (without === undefined) conflict = true
      else {
        text = without
        const row =
          old.created !== undefined
            ? catalog(text).find((i) => i.table && i.title === old.created)
            : undefined
        if (row) created.push({ group: row.group, title: row.title })
      }
    }
    // A carried document can already contain this report's entry on a second Mac.
    if (mentions(text, projectId, reportDate)) conflict = true
  }
  for (const b of blocks) {
    const { projectId, reportDate, target } = b
    if (target.kind === 'unclassified') {
      unplaced.push(b)
      continue
    }
    let item =
      target.kind === 'item'
        ? catalog(text).find((i) => i.key === target.key)
        : find(text, target.group, target.title)
    const adding = target.kind === 'new' && !item
    if (target.kind === 'new' && !item) {
      text = addRow(text, target.group, target.title, nl)
      item = find(text, target.group, target.title)
    }
    if (!item) {
      unplaced.push(b)
      continue
    }
    const inserted =
      reportDate +
      '：' +
      cell(b.text) +
      (b.plan && !item.plan
        ? (/[。！？.!?]$/.test(b.text) ? '' : '。') + '下一步：' + cell(b.plan)
        : '') +
      mark(projectId) +
      b.images.map((p) => ' ![汇报图片](' + p + ')').join('')
    const { title, group } = item
    // The same entry can already be here when the document came from a second Mac.
    if (!append && text.includes(inserted)) {
      consumed.push({ projectId, reportDate, blob: b.reportBlob, inserted, documentDate: date })
      continue
    }
    if (item.table && item.progressCell) {
      const old = vacant(item.progress) ? '' : item.progress
      text = setCell(text, item.progressCell, inserted + (old ? '<br>' + old : ''))
    } else {
      const lead = item.at === text.length && !text.endsWith('\n') ? nl : ''
      text = splice(text, item.at, 0, lead + '- ' + inserted + nl)
    }
    let plan: RollupEntry['plan']
    let filled: string | undefined
    if (b.plan && item.plan) {
      const target = catalog(text).find((i) => i.key === item.key)?.plan
      const value = cell(b.plan)
      const sourced = value + '（来源：' + projectId + '）'
      const current = target?.value.trim() ?? ''
      if (target && vacant(current)) {
        text = setCell(text, target, sourced)
        filled = sourced
        known.add(sourced)
        plan = { text: value, state: 'filled' }
      } else if (target && normalize(current) !== normalize(value))
        plan = { text: value, state: 'suggested' }
    }
    entries.push({
      id: b.id,
      projectId,
      group,
      title,
      text: b.plan && !item.plan ? b.text + ' 下一步：' + b.plan : b.text,
      ...(adding ? { created: true } : {}),
      ...(plan ? { plan } : {}),
    })
    for (const suggestion of b.suggestions ?? []) {
      const { key, digest, title, text: advice } = suggestion
      entries.push({
        id: b.id + ':' + key,
        projectId,
        group,
        title,
        text: b.text,
        section: { key, digest },
        plan: { text: advice, state: 'suggested' },
      })
    }
    consumed.push({
      projectId,
      reportDate,
      blob: b.reportBlob,
      inserted,
      documentDate: date,
      ...(filled ? { plan: filled } : {}),
      ...(adding || created.some((c) => c.group === group && c.title === title)
        ? { created: title }
        : {}),
    })
  }
  // A row this feature created earlier may no longer be used by the updated report.
  for (const row of created) {
    const item = find(text, row.group, row.title)
    const plan = item?.plan?.value.trim() ?? ''
    if (item && vacant(item.progress) && (vacant(plan) || known.has(plan)))
      text = removeRow(text, item)
  }
  return { text, consumed, conflict, entries, unplaced }
}
export function adoptPlan(text: string, entry: RollupEntry) {
  if (entry.section) {
    const matches = adviceSections(text).filter((s) => s.digest === entry.section!.digest)
    const section = matches[0]
    if (matches.length !== 1 || section.key !== entry.section.key) return undefined
    const nl = text.includes('\r\n') ? '\r\n' : '\n'
    const replacement = entry.plan!.text.replace(/\r?\n/g, nl)
    return splice(text, section.start, section.body.length, replacement)
  }
  const matches = catalog(text).filter(
    (i) => i.table && i.group === entry.group && i.title === entry.title && i.plan,
  )
  if (matches.length !== 1) return undefined
  const plan = matches[0].plan!
  const current = plan.value.trim()
  // Adopting adds to the plan the user already wrote. It never replaces it.
  return setCell(text, plan, (vacant(current) ? '' : current + '<br>') + entry.plan!.text)
}
/** A row the user chose a group for, when AI could not decide. */
export function placed(block: InsertBlock, group: string): InsertBlock {
  return { ...block, target: { kind: 'new', group, title: block.title ?? block.projectId } }
}
export function fallbackGroup(text: string) {
  return groupTitles(text).length ? undefined : defaultGroup
}

const rowTitle = (line: string) => (line.includes('|') ? columns(line)[0]?.value.trim() : undefined)
/**
 * Take one write back out of a document the user may have edited since. Lines the user changed
 * after the write are kept as they are and reported.
 */
export function undoWrite(before: string, after: string, current: string) {
  if (current === after) return { text: before, kept: [] as string[] }
  const crlf = current.includes('\r\n')
  const [a, b, c] = [before, after, current].map((s) => s.replace(/\r\n/g, '\n'))
  // Which lines of the written document survive, and what was typed around them.
  const survives: boolean[] = []
  const typed: string[][] = [[]]
  for (const line of diffLines(b, c, true).diff) {
    if (line[0] === '+') typed.at(-1)!.push(line.slice(2))
    else {
      survives.push(line[0] === ' ')
      typed.push([])
    }
  }
  const out: string[] = [...typed[0]]
  const kept: string[] = []
  let index = 0
  let added: number[] = []
  let removed: string[] = []
  const lines = b.replace(/\n$/, '').split('\n')
  function flush() {
    const old = [...removed]
    const restore = (i: number) => {
      const title = rowTitle(lines[i])
      const match = old.findIndex((line) =>
        title === undefined ? rowTitle(line) === undefined : rowTitle(line) === title,
      )
      return match < 0 ? undefined : old.splice(match, 1)[0]
    }
    for (const i of added) {
      const original = restore(i)
      if (survives[i]) {
        if (original !== undefined) out.push(original)
      } else kept.push(rowTitle(lines[i]) ?? lines[i].trim())
      out.push(...typed[i + 1])
    }
    out.push(...old)
    added = []
    removed = []
  }
  for (const line of diffLines(a, b, true).diff) {
    if (line[0] === '-') removed.push(line.slice(2))
    else if (line[0] === '+') added.push(index++)
    else {
      flush()
      if (survives[index]) out.push(lines[index])
      out.push(...typed[index + 1])
      index++
    }
  }
  flush()
  const text = out.join('\n') + (c.endsWith('\n') ? '\n' : '')
  return { text: crlf ? text.replace(/\n/g, '\r\n') : text, kept: kept.filter(Boolean) }
}
