/**
 * Lossless reader for KiCad's S-expression files (`.kicad_sch`, `.kicad_pcb`, `.kicad_sym`).
 *
 * Every node keeps the byte range it came from, so an edit rewrites only the nodes it touches and
 * every other byte of the file stays exactly as KiCad (or the user) wrote it. Follows the token
 * rules of KiCad's own DSN lexer: lists in parentheses, double-quoted strings with backslash
 * escapes, and bare symbols/numbers separated by whitespace.
 */

export interface SAtom {
  kind: 'atom'
  /** Offsets into the source text: `text.slice(start, end)` is the atom as written. */
  start: number
  end: number
  /** Unescaped value (quotes removed for strings). */
  value: string
  quoted: boolean
}

export interface SList {
  kind: 'list'
  start: number
  end: number
  items: SNode[]
  /** First item when it is a bare symbol (`symbol`, `wire`, `at`…), otherwise ''. */
  head: string
}

export type SNode = SAtom | SList

export class SexprError extends Error {
  constructor(
    message: string,
    readonly offset: number,
  ) {
    super(`${message}（位置 ${offset}）`)
  }
}

const MAX_DEPTH = 256

/** Parses the first top-level list of `text` (KiCad files hold exactly one). */
export function parseSexpr(text: string): SList {
  return read(text, 0, text.length, 0, null) as SList
}

/**
 * Parses the items between `from` and `to` as children at `depth` (used to re-read one part of
 * a file after an edit). Throws when an item does not end inside the range.
 */
export function parseSexprItems(text: string, from: number, to: number, depth: number): SNode[] {
  const items: SNode[] = []
  read(text, from, to, depth, items)
  return items
}

function read(
  text: string,
  from: number,
  to: number,
  baseDepth: number,
  into: SNode[] | null,
): SList | null {
  let index = from
  const length = to

  const skipSpace = (): void => {
    while (index < length) {
      const code = text.charCodeAt(index)
      if (code === 32 || code === 9 || code === 10 || code === 13) index += 1
      else break
    }
  }

  const readString = (): SAtom => {
    const start = index
    index += 1
    // Fast path: most KiCad strings have no escapes, so take them in one slice. Scan only
    // this string (never search the rest of the file).
    let scan = index
    while (scan < length) {
      const code = text.charCodeAt(scan)
      if (code === 34 || code === 92) break
      scan += 1
    }
    if (scan < length && text.charCodeAt(scan) === 34) {
      const value = text.slice(index, scan)
      index = scan + 1
      return { kind: 'atom', start, end: index, value, quoted: true }
    }
    let value = ''
    while (index < length) {
      const char = text[index]
      if (char === '\\') {
        const next = text[index + 1]
        if (next === undefined) break
        value += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next
        index += 2
        continue
      }
      if (char === '"') {
        index += 1
        return { kind: 'atom', start, end: index, value, quoted: true }
      }
      value += char
      index += 1
    }
    throw new SexprError('字符串没有结束引号', start)
  }

  const readSymbol = (): SAtom => {
    const start = index
    while (index < length) {
      const code = text.charCodeAt(index)
      if (code === 32 || code === 9 || code === 10 || code === 13 || code === 40 || code === 41)
        break
      index += 1
    }
    return { kind: 'atom', start, end: index, value: text.slice(start, index), quoted: false }
  }

  const readList = (depth: number): SList => {
    if (depth > MAX_DEPTH) throw new SexprError('嵌套层级过深', index)
    const start = index
    index += 1
    const items: SNode[] = []
    for (;;) {
      skipSpace()
      if (index >= length) throw new SexprError('括号没有闭合', start)
      const char = text[index]
      if (char === ')') {
        index += 1
        const first = items[0]
        const head = first && first.kind === 'atom' && !first.quoted ? first.value : ''
        return { kind: 'list', start, end: index, items, head }
      }
      if (char === '(') items.push(readList(depth + 1))
      else if (char === '"') items.push(readString())
      else items.push(readSymbol())
    }
  }

  if (into) {
    for (;;) {
      skipSpace()
      if (index >= length) return null
      const char = text[index]
      if (char === ')') throw new SexprError('多余的右括号', index)
      if (char === '(') into.push(readList(baseDepth + 1))
      else if (char === '"') into.push(readString())
      else into.push(readSymbol())
    }
  }
  skipSpace()
  if (text[index] !== '(') throw new SexprError('文件不是 KiCad S 表达式（应以“(”开头）', index)
  return readList(baseDepth)
}

/**
 * Where each item between `from` and `to` starts and ends, without building nodes: a fast scan
 * of brackets and strings (KiCad's token rules). Throws when the range is not a sequence of
 * whole items.
 */
export function scanItemRanges(text: string, from: number, to: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  let index = from
  while (index < to) {
    const code = text.charCodeAt(index)
    if (code === 32 || code === 9 || code === 10 || code === 13) {
      index += 1
      continue
    }
    const start = index
    if (code === 40) {
      let depth = 0
      while (index < to) {
        const c = text.charCodeAt(index)
        if (c === 34) {
          index += 1
          while (index < to && text.charCodeAt(index) !== 34)
            index += text.charCodeAt(index) === 92 ? 2 : 1
        } else if (c === 40) depth += 1
        else if (c === 41) {
          depth -= 1
          if (depth === 0) break
        }
        index += 1
      }
      if (index >= to) throw new SexprError('括号没有闭合', start)
      index += 1
    } else if (code === 41) {
      throw new SexprError('多余的右括号', index)
    } else if (code === 34) {
      index += 1
      while (index < to && text.charCodeAt(index) !== 34)
        index += text.charCodeAt(index) === 92 ? 2 : 1
      if (index >= to) throw new SexprError('字符串没有结束引号', start)
      index += 1
    } else {
      while (index < to) {
        const c = text.charCodeAt(index)
        if (c === 32 || c === 9 || c === 10 || c === 13 || c === 40 || c === 41) break
        index += 1
      }
    }
    ranges.push([start, index])
  }
  return ranges
}

/** Moves every offset in `node` by `delta` (the text before it grew or shrank). */
export function shiftNode(node: SNode, delta: number): void {
  node.start += delta
  node.end += delta
  if (node.kind === 'list') for (const item of node.items) shiftNode(item, delta)
}

/** Length of the common start of `a` and `b`, compared in large native chunks first. */
export function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length)
  let index = 0
  for (const step of [1 << 16, 1 << 10, 1 << 4, 1]) {
    while (index + step <= max && a.slice(index, index + step) === b.slice(index, index + step))
      index += step
  }
  return index
}

/** Length of the common end of `a` and `b`, at most `max`. */
export function commonSuffixLength(a: string, b: string, max: number): number {
  let count = 0
  for (const step of [1 << 16, 1 << 10, 1 << 4, 1]) {
    while (
      count + step <= max &&
      a.slice(a.length - count - step, a.length - count) ===
        b.slice(b.length - count - step, b.length - count)
    )
      count += step
  }
  return count
}

// ---------- navigation ----------

export function lists(node: SList, head?: string): SList[] {
  const result: SList[] = []
  for (const item of node.items) {
    if (item.kind === 'list' && (head === undefined || item.head === head)) result.push(item)
  }
  return result
}

export function list(node: SList | undefined, head: string): SList | undefined {
  if (!node) return undefined
  for (const item of node.items) if (item.kind === 'list' && item.head === head) return item
  return undefined
}

/** The atom at position `index` of the list (0 is the head). */
export function atom(node: SList | undefined, index: number): SAtom | undefined {
  const item = node?.items[index]
  return item && item.kind === 'atom' ? item : undefined
}

export function str(node: SList | undefined, index: number, fallback = ''): string {
  return atom(node, index)?.value ?? fallback
}

export function num(node: SList | undefined, index: number, fallback = 0): number {
  const value = Number(atom(node, index)?.value)
  return Number.isFinite(value) ? value : fallback
}

/** True when the list has a bare flag atom (`hide`, `bold`) or a `(flag yes)` child. */
export function flag(node: SList | undefined, name: string): boolean {
  if (!node) return false
  for (const item of node.items.slice(1)) {
    if (item.kind === 'atom' && !item.quoted && item.value === name) return true
    if (item.kind === 'list' && item.head === name) {
      const value = str(item, 1, 'yes')
      return value !== 'no' && value !== 'false'
    }
  }
  return false
}

/** `(name yes|no)` children; `fallback` when absent. */
export function yesNo(node: SList | undefined, name: string, fallback: boolean): boolean {
  const child = list(node, name)
  if (!child) return fallback
  const value = str(child, 1, 'yes')
  return value === 'yes' || value === 'true'
}

// ---------- writing ----------

export interface TextEdit {
  start: number
  end: number
  text: string
}

/** Applies non-overlapping edits; untouched bytes are copied verbatim. */
export function applyEdits(text: string, edits: TextEdit[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end)
  let out = ''
  let cursor = 0
  for (const edit of sorted) {
    if (edit.start < cursor) throw new Error('编辑区间重叠')
    out += text.slice(cursor, edit.start) + edit.text
    cursor = edit.end
  }
  return out + text.slice(cursor)
}

/** KiCad's string quoting: backslash and quote escaped, newlines as `\n`. */
export function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`
}

/** Numbers as KiCad writes them: up to 4 decimals, no trailing zeros, never `-0`. */
export function formatNumber(value: number): string {
  const rounded = Math.round(value * 10000) / 10000
  if (Object.is(rounded, -0) || rounded === 0) return '0'
  return String(rounded)
}

/**
 * The range to cut when deleting `node` from its parent: the node plus the whitespace that
 * separated it from the previous sibling, so the remaining lines keep KiCad's layout.
 */
export function deletionRange(text: string, node: SNode): TextEdit {
  let start = node.start
  while (start > 0 && /[ \t]/.test(text[start - 1])) start -= 1
  if (start > 0 && text[start - 1] === '\n') {
    start -= 1
    if (start > 0 && text[start - 1] === '\r') start -= 1
  }
  return { start, end: node.end, text: '' }
}

/** Leading whitespace of the line `offset` sits on, used to indent inserted nodes. */
export function lineIndent(text: string, offset: number): string {
  let lineStart = offset
  while (lineStart > 0 && text[lineStart - 1] !== '\n') lineStart -= 1
  const match = /^[ \t]*/.exec(text.slice(lineStart, offset))
  return match ? match[0] : ''
}
