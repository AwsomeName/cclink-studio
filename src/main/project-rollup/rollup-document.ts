import { createHash } from 'node:crypto'
import type { ConsumedReport, InsertBlock } from '../../shared/project-rollup'
import type { JournalNode } from '../../shared/hub-journal'
import { cell } from '../workspace/hub-journal-markdown'

export const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s*_\x60\\-]/g, '')
export interface Item {
  key: string
  title: string
  group: string
  table: boolean
  at: number
  progress: string
  projects: string[]
}
function columns(line: string) {
  const out: { at: number; value: string }[] = []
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
export function catalog(text: string, nodes: JournalNode[] = []) {
  const items: Item[] = []
  let offset = 0,
    fence = '',
    group = '',
    progress = -1,
    title = -1,
    header = false
  const count = new Map<string, number>()
  function add(name: string, at: number, table: boolean, value: string) {
    const label = name.trim()
    const id = hash(JSON.stringify([group, label, table])).slice(0, 20)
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
      table,
      progress: value,
      projects: linked.flatMap((n) => n.links),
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
      progress = -1
      continue
    }
    const heading = /^ {0,3}(#{1,6})\s+(.+?)\s*$/.exec(line)
    if (heading) {
      if (heading[1].length === 2) group = heading[2]
      if (heading[1].length > 1) add(heading[2], Math.min(offset, text.length), false, '')
      progress = -1
      continue
    }
    if (!line.includes('|')) {
      progress = -1
      continue
    }
    const cells = columns(line)
    const index = cells.findIndex((c) => normalize(c.value) === '进展记录')
    if (index >= 0) {
      progress = index
      title = cells.findIndex((c) => /^(事项|项目|名称)$/.test(normalize(c.value)))
      header = true
    } else if (header) {
      header = false
      if (!cells.length || cells.some((c) => !/^:?-{1,}:?$/.test(c.value.trim()))) progress = -1
    } else if (cells[progress] && cells[title]?.value.trim()) {
      const { at, value } = cells[progress]
      add(
        cells[title].value,
        start + at + value.length - value.trimStart().length,
        true,
        value.trim(),
      )
    }
  }
  return items
}
export function choices(items: Item[], projectId: string) {
  const linked = items.filter((i) => i.projects.includes(projectId))
  return linked.length ? linked : items.filter((i) => normalize(i.title) === normalize(projectId))
}
const fallback = '待归类进展'
export function mergeBlocks(
  base: string,
  blocks: InsertBlock[],
  ledger: ConsumedReport[],
  date: string,
) {
  let text = base,
    conflict = false
  const consumed: ConsumedReport[] = []
  const nl = base.includes('\r\n') ? '\r\n' : '\n'
  for (const b of blocks) {
    const { projectId, reportDate } = b
    const old = [...ledger]
      .reverse()
      .find((x) => x.projectId === projectId && x.reportDate === reportDate && x.inserted)
    const mark = '（report/' + projectId + '）'
    const inserted =
      reportDate +
      '：' +
      cell(b.text) +
      mark +
      b.images.map((p) => ' ![汇报图片](' + p + ')').join('')
    const items = catalog(text)
    const key = b.target.kind === 'item' ? b.target.key : undefined
    let item = items.find((i) => i.key === key)
    const at = old ? text.indexOf(old.inserted) : -1
    const owned =
      old &&
      at >= 0 &&
      text.lastIndexOf(old.inserted) === at &&
      items.some((i) =>
        i.table
          ? at >= i.at &&
            at + old.inserted.length <= i.at + i.progress.length &&
            (at === i.at || /<br\s*\/?>$/i.test(text.slice(i.at, at))) &&
            (at + old.inserted.length === i.at + i.progress.length ||
              /^<br\s*\/?>/i.test(text.slice(at + old.inserted.length)))
          : at >= i.at &&
            text
              .slice(i.at, at)
              .split('\n')
              .every((s) => !s || s.startsWith('- ') || s.startsWith('## ')) &&
            text.slice(at - 2, at) === '- ' &&
            /^(?:\r?\n|$)/.test(text.slice(at + old.inserted.length)),
      )
    if (!old && text.includes(inserted)) {
      // A carried document can already contain this exact entry on a second Mac.
      conflict = true
    } else if (old && owned) {
      text = text.slice(0, at) + inserted + text.slice(at + old.inserted.length)
    } else {
      if (
        old ||
        (key && !item) ||
        text
          .split(reportDate + '：')
          .slice(1)
          .some((segment) => segment.split(/<br\s*\/?>|\r?\n/i, 1)[0].includes(mark))
      )
        conflict = true
      if (!item) item = items.find((i) => !i.table && i.title === fallback)
      if (!item) {
        text += nl + nl + '## ' + fallback + nl
        item = catalog(text).at(-1)
        if (!item || item.title !== fallback) throw Error('正文包含未闭合代码块，请检查')
      }
      const prefix = item.table
        ? ''
        : (item.at === text.length && !text.endsWith('\n') ? nl : '') + '- '
      const suffix = item.table ? (item.progress ? '<br>' : '') : nl
      text = text.slice(0, item.at) + prefix + inserted + suffix + text.slice(item.at)
    }
    consumed.push({ projectId, reportDate, blob: b.reportBlob, inserted, documentDate: date })
  }
  return { text, consumed, conflict }
}
