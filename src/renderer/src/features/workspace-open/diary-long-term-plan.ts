import {
  isLegacyDraftSourceLine,
  isLegacyDraftSourceText,
  isValidCalendarDate,
  parseRecordItemHeader,
  scanMarkdownRecordDates,
  tryUpdateMarkdownFence,
  type MarkdownFenceState,
  type MarkdownRecordDateMatch,
  type ParsedRecordItemHeader,
} from '../markdown/markdown-record-dates'

export {
  isLegacyDraftSourceLine,
  isLegacyDraftSourceText,
  isValidCalendarDate,
  parseRecordItemHeader,
  scanMarkdownRecordDates,
  type MarkdownRecordDateMatch,
  type ParsedRecordItemHeader,
}

export interface LongTermPlanDoingItem {
  text: string
  checkbox: boolean
}

export interface LongTermPlanRecordItem {
  date: string
  snippet: string
}

export interface LongTermPlanCardSummary {
  planLines: string[]
  doingItems: LongTermPlanDoingItem[]
  records: LongTermPlanRecordItem[]
  allDoingCompleted: boolean
  isEmpty: boolean
}

const HORIZONTAL_RULE_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/
const SETEXT_UNDERLINE_RE = /^ {0,3}(=+|-+)[ \t]*$/
const TOP_LEVEL_LIST_RE = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/
const TASK_ITEM_RE = /^[ \t]*[-*+][ \t]+\[([ xX])\](?:[ \t]+(.*))?$/
const INVALID_PLAN_NAME_CHARS_RE = /[\\/:*?"<>|\u0000-\u001f]/

/**
 * Validates a user-entered long-term plan name and returns the normalized `<名称>.md` file name.
 * Rejects empty names, dot-prefixed names, path separators/illegal filename characters, overly
 * long names, and case-insensitive duplicates within the same `长期/` directory.
 */
export function validateLongTermPlanName(
  rawName: string,
  existingFileNames: readonly string[] = [],
  currentFileName?: string,
): string {
  const base = rawName.trim().replace(/\.md$/i, '').trim()
  if (!base) throw new Error('请输入长期计划名称')
  if (base === '.' || base === '..' || base.startsWith('.')) {
    throw new Error('长期计划名称不能以点开头')
  }
  if (base.endsWith('.')) {
    throw new Error('长期计划名称不能以点结尾')
  }
  if (INVALID_PLAN_NAME_CHARS_RE.test(base)) {
    throw new Error('长期计划名称包含不支持的字符')
  }
  if (base.length > 120) {
    throw new Error('长期计划名称不能超过 120 个字符')
  }
  const fileName = `${base}.md`
  const targetLower = fileName.toLowerCase()
  const collides = existingFileNames.some((existing) => {
    if (currentFileName && existing === currentFileName) return false
    return existing.toLowerCase() === targetLower
  })
  if (collides) {
    throw new Error(`已存在同名长期计划「${base}」`)
  }
  return fileName
}

export function planDisplayName(fileName: string): string {
  return fileName.replace(/\.md$/i, '')
}

export function sortLongTermPlanEntries<T extends { name: string }>(entries: readonly T[]): T[] {
  return [...entries].sort((left, right) =>
    planDisplayName(left.name).localeCompare(planDisplayName(right.name), 'zh-CN'),
  )
}

export function buildInitialLongTermPlanContent(title: string): string {
  return `# ${title}\n\n## 计划\n\n## 正在做的事\n\n## 记录\n`
}

const PREVIEW_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"' }
const PREVIEW_LITERAL_RE =
  /\\([!-/:-@[-`{-~])|(?<!`)(`+)(?!`)(.+?)(?<!`)\2(?!`)|&(amp|lt|gt|quot);/g

/**
 * One line as the reader sees it. `inline` is for text that follows a date or a checkbox, where a
 * leading `1.` or `#` is part of the sentence rather than a list or heading marker.
 */
function cleanCardPreviewText(raw: string, inline = false): string {
  // Escapes, code spans and entities are literal: set them aside from the syntax cleanup below.
  const literals: string[] = []
  let text = raw
    .trim()
    .replace(
      PREVIEW_LITERAL_RE,
      (_, escaped?: string, _ticks?: string, code?: string, entity = '') => {
        const literal = escaped ?? code?.replace(/^ (.*\S.*) $/, '$1') ?? PREVIEW_ENTITIES[entity]
        return `\u0000${literals.push(literal) - 1}\u0000`
      },
    )
  if (!inline) {
    text = text
      .replace(/^#{1,6}[ \t]+/, '')
      .replace(/^>[ \t]*/, '')
      .replace(/^(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/, '')
  }
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\u0000(\d+)\u0000/g, (_, index: string) => literals[Number(index)])
    .trim()
}

interface AnalyzedPlanLine {
  text: string
  inCode: boolean
  isFenceDelimiter: boolean
  inListContinuation: boolean
}

interface TopLevelPlanHeading {
  level: 1 | 2 | 3 | 4 | 5 | 6
  title: string
  startLine: number
  endLine: number
}

interface ActivePlanFence {
  marker: '`' | '~'
  length: number
  baseIndent: number
}

function countIndentColumns(line: string): number {
  let cols = 0
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === ' ') cols += 1
    else if (ch === '\t') cols += 4 - (cols % 4)
    else break
  }
  return cols
}

function stripLeadingIndentColumns(line: string, targetCols: number): string | null {
  if (targetCols <= 0) return line
  let cols = 0
  let index = 0
  while (index < line.length && cols < targetCols) {
    const ch = line[index]
    if (ch === ' ') {
      cols += 1
      index += 1
    } else if (ch === '\t') {
      const nextCols = cols + (4 - (cols % 4))
      index += 1
      if (nextCols > targetCols) {
        return ' '.repeat(nextCols - targetCols) + line.slice(index)
      }
      cols = nextCols
    } else {
      return null
    }
  }
  return cols >= targetCols ? line.slice(index) : null
}

function parseTopLevelAtxHeading(
  line: string,
): { level: 1 | 2 | 3 | 4 | 5 | 6; title: string } | null {
  if (countIndentColumns(line) > 3) return null
  const match = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*)$/.exec(line)
  if (!match) return null
  const level = match[1].length as 1 | 2 | 3 | 4 | 5 | 6
  const rawRest = match[2].replace(/[ \t]+$/, '')
  const title = rawRest.replace(/(?:^|[ \t]+)#+$/, '').trim()
  return { level, title }
}

/**
 * Single shared CommonMark block/heading/fence analyzer used by both card summary parsing and
 * `## 记录` append boundary detection:
 * - Recognizes ATX headings (`#`..`######`) and Setext headings (`===` level 1, `---` level 2)
 *   with at most 3 leading spaces at top level.
 * - Treats 4+ leading spaces or leading Tab outside paragraphs/lists as indented code, never headings.
 * - Tracks fenced code blocks (` ``` ` / `~~~`) and active list-item continuations so headings
 *   inside code or indented inside a record list item are never mistaken for top-level headings.
 */
function analyzePlanMarkdownLines(rawLines: readonly string[]): {
  lines: AnalyzedPlanLine[]
  headings: TopLevelPlanHeading[]
} {
  const analyzed: AnalyzedPlanLine[] = rawLines.map((text) => ({
    text,
    inCode: false,
    isFenceDelimiter: false,
    inListContinuation: false,
  }))
  const headings: TopLevelPlanHeading[] = []

  let activeFence: ActivePlanFence | null = null
  const listIndentStack: number[] = []
  let paragraphStartLine = -1
  let inIndentedCode = false

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i]
    const trimmed = line.trim()
    const leadingCols = countIndentColumns(line)

    if (activeFence) {
      analyzed[i].inCode = true
      analyzed[i].inListContinuation = activeFence.baseIndent > 0
      const closeCandidate = stripLeadingIndentColumns(line, activeFence.baseIndent)
      const closeRe = new RegExp(`^ {0,3}${activeFence.marker}{${activeFence.length},}[ \\t]*$`)
      if (
        (leadingCols <= 3 && closeRe.test(line)) ||
        (closeCandidate !== null &&
          countIndentColumns(closeCandidate) <= 3 &&
          closeRe.test(closeCandidate))
      ) {
        analyzed[i].isFenceDelimiter = true
        activeFence = null
      }
      continue
    }

    if (trimmed.length === 0) {
      paragraphStartLine = -1
      if (inIndentedCode) {
        // Blank line stays in indented code block only if a later non-blank line is also >= 4 cols.
        let lookahead = i + 1
        while (lookahead < rawLines.length && !rawLines[lookahead].trim()) {
          lookahead += 1
        }
        if (lookahead < rawLines.length && countIndentColumns(rawLines[lookahead]) >= 4) {
          analyzed[i].inCode = true
        } else {
          inIndentedCode = false
        }
      } else if (listIndentStack.length > 0) {
        let lookahead = i + 1
        while (lookahead < rawLines.length && !rawLines[lookahead].trim()) {
          lookahead += 1
        }
        if (
          lookahead < rawLines.length &&
          countIndentColumns(rawLines[lookahead]) >= listIndentStack[listIndentStack.length - 1]
        ) {
          analyzed[i].inListContinuation = true
        }
      }
      continue
    }

    while (
      listIndentStack.length > 0 &&
      leadingCols < listIndentStack[listIndentStack.length - 1]
    ) {
      listIndentStack.pop()
      paragraphStartLine = -1
    }

    const inListItem = listIndentStack.length > 0
    if (inListItem) {
      analyzed[i].inListContinuation = true
      inIndentedCode = false
      const baseIndent = listIndentStack[listIndentStack.length - 1]
      const innerLine = stripLeadingIndentColumns(line, baseIndent)
      if (innerLine !== null && countIndentColumns(innerLine) <= 3) {
        const fenceOpen = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)$/.exec(innerLine)
        if (fenceOpen) {
          activeFence = {
            marker: fenceOpen[1][0] as '`' | '~',
            length: fenceOpen[1].length,
            baseIndent,
          }
          analyzed[i].inCode = true
          analyzed[i].isFenceDelimiter = true
          continue
        }
        if (!HORIZONTAL_RULE_RE.test(innerLine)) {
          const nestedList = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*)|()())$/.exec(innerLine)
          if (nestedList) {
            const sepRaw = nestedList[3] ?? ''
            const restContent = nestedList[4] ?? ''
            const sepCols =
              !restContent.trim() || countIndentColumns(sepRaw) >= 5
                ? 1
                : Math.max(1, countIndentColumns(sepRaw))
            listIndentStack.push(baseIndent + nestedList[1].length + nestedList[2].length + sepCols)
          }
        }
      }
      continue
    }

    // Top-level construct (`listIndentStack.length === 0`)
    if (paragraphStartLine === -1 && leadingCols >= 4) {
      inIndentedCode = true
      analyzed[i].inCode = true
      continue
    }
    inIndentedCode = false

    if (paragraphStartLine !== -1 && leadingCols <= 3) {
      const setext = SETEXT_UNDERLINE_RE.exec(line)
      if (setext) {
        const level = setext[1][0] === '=' ? 1 : 2
        const title = rawLines
          .slice(paragraphStartLine, i)
          .map((part) => part.trim())
          .join(' ')
          .trim()
        headings.push({
          level,
          title,
          startLine: paragraphStartLine,
          endLine: i,
        })
        paragraphStartLine = -1
        continue
      }
    }

    if (leadingCols <= 3) {
      const fenceOpen = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)$/.exec(line)
      if (fenceOpen) {
        activeFence = {
          marker: fenceOpen[1][0] as '`' | '~',
          length: fenceOpen[1].length,
          baseIndent: 0,
        }
        analyzed[i].inCode = true
        analyzed[i].isFenceDelimiter = true
        paragraphStartLine = -1
        continue
      }

      const atx = parseTopLevelAtxHeading(line)
      if (atx) {
        headings.push({
          level: atx.level,
          title: atx.title,
          startLine: i,
          endLine: i,
        })
        paragraphStartLine = -1
        continue
      }

      if (HORIZONTAL_RULE_RE.test(line)) {
        paragraphStartLine = -1
        continue
      }

      if (/^ {0,3}>/.test(line)) {
        paragraphStartLine = -1
        continue
      }

      const listOpen = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*)|()())$/.exec(line)
      if (listOpen) {
        const marker = listOpen[2]
        const sepRaw = listOpen[3] ?? ''
        const restContent = listOpen[4] ?? ''
        const canInterruptParagraph =
          paragraphStartLine === -1 ||
          (restContent.trim().length > 0 &&
            (marker === '-' || marker === '*' || marker === '+' || /^1[.)]$/.test(marker)))
        if (canInterruptParagraph) {
          const sepCols =
            !restContent.trim() || countIndentColumns(sepRaw) >= 5
              ? 1
              : Math.max(1, countIndentColumns(sepRaw))
          listIndentStack.push(listOpen[1].length + marker.length + sepCols)
          paragraphStartLine = -1
          continue
        }
      }
    }

    if (paragraphStartLine === -1 && leadingCols <= 3) {
      paragraphStartLine = i
    }
  }

  return { lines: analyzed, headings }
}

function splitAnalyzedCardLines(source: string): {
  lines: AnalyzedPlanLine[]
  headings: TopLevelPlanHeading[]
} {
  const rawLines = source.replace(/\r\n?/g, '\n').split('\n')
  // Strip trailing blank lines and trailing legacy `*起草来源：…*` lines so legacy files do not
  // display draft-source footers as prose on cards.
  let end = rawLines.length
  while (end > 0) {
    const candidate = rawLines[end - 1]
    if (!candidate.trim() || isLegacyDraftSourceLine(candidate)) {
      end -= 1
      continue
    }
    break
  }
  return analyzePlanMarkdownLines(rawLines.slice(0, end))
}

function isIndentedContinuation(line: string): boolean {
  return /^(?: {2,}|\t)\S/.test(line)
}

function extractRecordsFromSection(lines: readonly AnalyzedPlanLine[]): {
  records: LongTermPlanRecordItem[]
  consumedIndices: Set<number>
} {
  const entries: LongTermPlanRecordItem[] = []
  const consumed = new Set<number>()

  let index = 0
  while (index < lines.length) {
    const current = lines[index]
    if (current.inCode || current.inListContinuation) {
      index += 1
      continue
    }
    const header = parseRecordItemHeader(current.text)
    if (!header) {
      index += 1
      continue
    }

    consumed.add(index)
    let snippet = cleanCardPreviewText(header.rest, true)
    let cursor = index + 1

    while (cursor < lines.length) {
      const next = lines[cursor]
      if (next.inCode) {
        // Indented fenced code block belongs to this list item; top-level code ends it.
        if (next.inListContinuation) {
          consumed.add(cursor)
          if (!snippet && !next.isFenceDelimiter) {
            snippet = cleanCardPreviewText(next.text)
          }
          cursor += 1
          continue
        }
        break
      }

      if (!next.text.trim()) {
        // A blank line continues the record item only if followed by an indented line.
        let lookahead = cursor + 1
        while (lookahead < lines.length && !lines[lookahead].text.trim()) {
          lookahead += 1
        }
        if (
          lookahead < lines.length &&
          (lines[lookahead].inListContinuation || isIndentedContinuation(lines[lookahead].text))
        ) {
          while (cursor < lookahead) {
            consumed.add(cursor)
            cursor += 1
          }
          continue
        }
        break
      }

      if (next.inListContinuation || isIndentedContinuation(next.text)) {
        consumed.add(cursor)
        if (!snippet) snippet = cleanCardPreviewText(next.text)
        cursor += 1
        continue
      }

      // Unindented line: starts a new list item / heading / hr -> terminates current record item.
      if (
        TOP_LEVEL_LIST_RE.test(next.text) ||
        parseTopLevelAtxHeading(next.text) !== null ||
        HORIZONTAL_RULE_RE.test(next.text)
      ) {
        break
      }

      // CommonMark lazy continuation line of the current record item.
      consumed.add(cursor)
      if (!snippet) snippet = cleanCardPreviewText(next.text)
      cursor += 1
    }

    entries.push({ date: header.date, snippet })
    index = cursor
  }

  return {
    records: entries.slice(-2).reverse(),
    consumedIndices: consumed,
  }
}

function extractPlainPreviewLines(
  lines: readonly AnalyzedPlanLine[],
  limit: number,
  skipIndices?: ReadonlySet<number>,
): string[] {
  const picked: string[] = []
  for (let i = 0; i < lines.length && picked.length < limit; i += 1) {
    if (skipIndices?.has(i)) continue
    const item = lines[i]
    if (item.inCode) continue
    const trimmed = item.text.trim()
    if (!trimmed || HORIZONTAL_RULE_RE.test(item.text) || isLegacyDraftSourceLine(item.text)) {
      continue
    }
    const cleaned = cleanCardPreviewText(item.text)
    if (cleaned) picked.push(cleaned)
  }
  return picked
}

function extractCodePreviewLines(
  lines: readonly AnalyzedPlanLine[],
  limit: number,
  skipIndices?: ReadonlySet<number>,
): string[] {
  const picked: string[] = []
  for (let i = 0; i < lines.length && picked.length < limit; i += 1) {
    if (skipIndices?.has(i)) continue
    const item = lines[i]
    if (!item.inCode || item.isFenceDelimiter) continue
    const trimmed = item.text.trim()
    if (!trimmed) continue
    picked.push(trimmed)
  }
  return picked
}

function extractDoingPreviewItems(
  lines: readonly AnalyzedPlanLine[],
  limit = 2,
): LongTermPlanDoingItem[] {
  const taskEntries: Array<{ checked: boolean; text: string }> = []
  for (const item of lines) {
    if (item.inCode) continue
    const match = TASK_ITEM_RE.exec(item.text)
    if (!match) continue
    const checked = match[1].toLowerCase() === 'x'
    const text = cleanCardPreviewText(match[2] ?? '', true)
    taskEntries.push({ checked, text })
  }

  if (taskEntries.length > 0) {
    return taskEntries
      .filter((entry) => !entry.checked && entry.text.length > 0)
      .slice(0, limit)
      .map((entry) => ({ text: entry.text, checkbox: true }))
  }

  return extractPlainPreviewLines(lines, limit).map((text) => ({
    text,
    checkbox: false,
  }))
}

/**
 * Parses a long-term plan Markdown document into the 3-part Home overview card summary
 * (`计划` / `正在做` / `记录`), with non-blank fallbacks:
 * - When all 3 segments have nothing to show but the document contains body prose (including
 *   non-dated paragraphs/notes inside `## 记录` or other sections), shows up to the first 2
 *   body lines.
 * - When there is no ordinary displayable prose/tasks/records, falls back to the first lines
 *   inside code blocks (excluding fence delimiter lines); ordinary prose always takes priority.
 * - When only checked task items remain (`- [x]`) and there is no other prose or code, sets
 *   `allDoingCompleted: true` so the card displays `正在做的事都已完成` instead of going blank.
 * - When only `# 标题` / empty section headings exist, sets `isEmpty: true`.
 */
export function parseLongTermPlanCardSummary(source: string): LongTermPlanCardSummary {
  const { lines, headings } = splitAnalyzedCardLines(source)
  const headingByStartLine = new Map<number, TopLevelPlanHeading>()
  for (const heading of headings) {
    headingByStartLine.set(heading.startLine, heading)
  }

  let titleRange: { start: number; end: number } | null = null
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].text.trim()) continue
    if (!lines[i].inCode) {
      const firstHeading = headingByStartLine.get(i)
      if (firstHeading && firstHeading.level === 1) {
        titleRange = { start: firstHeading.startLine, end: firstHeading.endLine }
      }
    }
    break
  }

  type SectionKind = 'preamble' | 'plan' | 'doing' | 'records' | 'other'
  const buckets: Record<SectionKind, AnalyzedPlanLine[]> = {
    preamble: [],
    plan: [],
    doing: [],
    records: [],
    other: [],
  }
  const orderedProseCandidates: AnalyzedPlanLine[] = []
  let currentSection: SectionKind = 'preamble'
  let hasStandardSections = false

  for (let i = 0; i < lines.length; i += 1) {
    if (titleRange && i >= titleRange.start && i <= titleRange.end) continue
    const heading = headingByStartLine.get(i)
    if (heading && (heading.level === 1 || heading.level === 2)) {
      if (heading.level === 2 && heading.title === '计划') {
        currentSection = 'plan'
        hasStandardSections = true
      } else if (heading.level === 2 && heading.title === '正在做的事') {
        currentSection = 'doing'
        hasStandardSections = true
      } else if (heading.level === 2 && heading.title === '记录') {
        currentSection = 'records'
        hasStandardSections = true
      } else {
        currentSection = 'other'
      }
      i = heading.endLine
      continue
    }

    const item = lines[i]
    buckets[currentSection].push(item)
    // Exclude checked task lines from fallback prose so all-checked tasks trigger `allDoingCompleted`.
    const taskMatch = !item.inCode ? TASK_ITEM_RE.exec(item.text) : null
    if (!taskMatch || taskMatch[1].toLowerCase() !== 'x') {
      orderedProseCandidates.push(item)
    }
  }

  if (hasStandardSections) {
    const planLines = extractPlainPreviewLines(buckets.plan, 2)
    const doingItems = extractDoingPreviewItems(buckets.doing, 2)
    const { records } = extractRecordsFromSection(buckets.records)
    const hasCheckedTasks = buckets.doing.some((line) => {
      if (line.inCode) return false
      const match = TASK_ITEM_RE.exec(line.text)
      return Boolean(match && match[1].toLowerCase() === 'x')
    })

    if (planLines.length === 0 && doingItems.length === 0 && records.length === 0) {
      const fallbackLines = extractPlainPreviewLines(orderedProseCandidates, 2)
      if (fallbackLines.length > 0) {
        return {
          planLines: fallbackLines,
          doingItems: [],
          records: [],
          allDoingCompleted: false,
          isEmpty: false,
        }
      }
      const codeFallbackLines = extractCodePreviewLines(orderedProseCandidates, 2)
      if (codeFallbackLines.length > 0) {
        return {
          planLines: codeFallbackLines,
          doingItems: [],
          records: [],
          allDoingCompleted: false,
          isEmpty: false,
        }
      }
      if (hasCheckedTasks) {
        return {
          planLines: [],
          doingItems: [],
          records: [],
          allDoingCompleted: true,
          isEmpty: false,
        }
      }
      return {
        planLines: [],
        doingItems: [],
        records: [],
        allDoingCompleted: false,
        isEmpty: true,
      }
    }

    return {
      planLines,
      doingItems,
      records,
      allDoingCompleted: false,
      isEmpty: false,
    }
  }

  // Free-form document without standard `## 计划` / `## 正在做的事` / `## 记录` headings.
  const bodyLines = lines.filter(
    (_, idx) => !(titleRange && idx >= titleRange.start && idx <= titleRange.end),
  )
  const { records, consumedIndices } = extractRecordsFromSection(bodyLines)
  const nonCheckedBodyLines = bodyLines.filter((line, idx) => {
    if (consumedIndices.has(idx)) return false
    const match = !line.inCode ? TASK_ITEM_RE.exec(line.text) : null
    return !(match && match[1].toLowerCase() === 'x')
  })
  const planLines = extractPlainPreviewLines(nonCheckedBodyLines, 4)
  const hasCheckedFreeformTasks = bodyLines.some((line) => {
    if (line.inCode) return false
    const match = TASK_ITEM_RE.exec(line.text)
    return Boolean(match && match[1].toLowerCase() === 'x')
  })

  if (planLines.length === 0 && records.length === 0) {
    const codeFallbackLines = extractCodePreviewLines(bodyLines, 4, consumedIndices)
    if (codeFallbackLines.length > 0) {
      return {
        planLines: codeFallbackLines,
        doingItems: [],
        records: [],
        allDoingCompleted: false,
        isEmpty: false,
      }
    }
    if (hasCheckedFreeformTasks) {
      return {
        planLines: [],
        doingItems: [],
        records: [],
        allDoingCompleted: true,
        isEmpty: false,
      }
    }
    return {
      planLines: [],
      doingItems: [],
      records: [],
      allDoingCompleted: false,
      isEmpty: true,
    }
  }

  return {
    planLines,
    doingItems: [],
    records,
    allDoingCompleted: false,
    isEmpty: false,
  }
}

const BLOCK_START_RE =
  /^[ \t]*(?:`{3,}|~{3,}|#{1,6}[ \t]+|(?:[-*+]|\d+[.)])[ \t]+|>|(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|={3,}[ \t]*$)/
const PARAGRAPH_INTERRUPT_NEEDS_BLANK_RE =
  /^[ \t]*(?:`{3,}|~{3,}|#{1,6}[ \t]+|\d+[.)][ \t]+|(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|={3,}[ \t]*$|-{2,}[ \t]*$)/
const TABLE_SEPARATOR_LINE_RE =
  /^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/

function trimOuterBlankLines(lines: readonly string[]): string[] {
  let start = 0
  let end = lines.length
  while (start < end && !lines[start].trim()) start += 1
  while (end > start && !lines[end - 1].trim()) end -= 1
  return lines.slice(start, end)
}

function closeUnclosedFence(lines: readonly string[]): string[] {
  let fence: MarkdownFenceState | null = null
  for (const line of lines) {
    fence = tryUpdateMarkdownFence(line, fence).next
  }
  if (!fence) return [...lines]
  return [...lines, fence.marker.repeat(fence.length)]
}

function unescapeAfterRecordDatePrefix(text: string): string {
  return text
    .replace(/^(\d{1,9})\\([.)])(?=\s|$)/, '$1$2')
    .replace(/^\\(#{1,6}(?=\s|$)|[+-](?=\s|$)|-(?: *-){2,}$)/, '$1')
}

/**
 * Formats `selectedText` as a single `- YYYY-MM-DD ...` list item (using `\n` internally;
 * caller joins with the target file's EOL). Multi-line paragraphs, nested lists, headings,
 * tables, and fenced code blocks are indented by 2 spaces so CommonMark and Tiptap keep them
 * inside one list item without breaking document structure.
 */
export function formatRecordListItemLines(date: string, selectedText: string): string[] {
  if (!isValidCalendarDate(date)) {
    throw new Error(`无效的日记日期：${date}`)
  }
  const normalized = selectedText.replace(/\r\n?/g, '\n')
  const trimmedLines = trimOuterBlankLines(normalized.split('\n'))
  if (trimmedLines.length === 0) {
    throw new Error('选中的内容为空')
  }

  const safeLines = closeUnclosedFence(trimmedLines)
  if (safeLines.length === 1 && !BLOCK_START_RE.test(safeLines[0])) {
    return [`- ${date} ${unescapeAfterRecordDatePrefix(safeLines[0].trim())}`]
  }

  const firstStartsTable =
    safeLines.length >= 2 &&
    safeLines[0].includes('|') &&
    TABLE_SEPARATOR_LINE_RE.test(safeLines[1])
  const firstIsBlock = BLOCK_START_RE.test(safeLines[0]) || firstStartsTable

  const output: string[] = []
  let startIndex = 0
  let fence: MarkdownFenceState | null = null
  let prevWasPlainText = false

  if (firstIsBlock) {
    output.push(`- ${date}`)
    if (PARAGRAPH_INTERRUPT_NEEDS_BLANK_RE.test(safeLines[0]) || firstStartsTable) {
      output.push('')
    }
  } else {
    const firstText = safeLines[0].trimEnd()
    output.push(`- ${date} ${unescapeAfterRecordDatePrefix(firstText.trimStart())}`)
    startIndex = 1
    prevWasPlainText = true
  }

  for (let i = startIndex; i < safeLines.length; i += 1) {
    const line = safeLines[i]
    const wasInFence = fence !== null
    const step = tryUpdateMarkdownFence(line, fence)
    fence = step.next

    if (!line.trim()) {
      output.push('')
      if (!wasInFence) prevWasPlainText = false
      continue
    }

    if (!wasInFence && prevWasPlainText) {
      const startsTable =
        i + 1 < safeLines.length &&
        line.includes('|') &&
        TABLE_SEPARATOR_LINE_RE.test(safeLines[i + 1])
      if (PARAGRAPH_INTERRUPT_NEEDS_BLANK_RE.test(line) || startsTable) {
        output.push('')
      }
    }

    output.push(`  ${line.trimEnd()}`)
    prevWasPlainText =
      !wasInFence &&
      !step.isFenceLine &&
      !BLOCK_START_RE.test(line) &&
      !(i > 0 && TABLE_SEPARATOR_LINE_RE.test(line))
  }

  return output
}

function detectEol(source: string): '\r\n' | '\n' {
  const crlfCount = (source.match(/\r\n/g) ?? []).length
  const bareLfCount = (source.replace(/\r\n/g, '').match(/\n/g) ?? []).length
  return crlfCount > 0 && crlfCount >= bareLfCount ? '\r\n' : '\n'
}

/**
 * Appends `- YYYY-MM-DD <selectedText>` to the end of the `## 记录` section in `source`
 * (or creates `## 记录` at the end of the file if missing), preserving original line endings,
 * trailing newline conventions, and any chapters after `## 记录`.
 */
export function appendRecordToPlanMarkdown(
  source: string,
  date: string,
  selectedText: string,
): string {
  const itemLines = formatRecordListItemLines(date, selectedText)
  const eol = detectEol(source)
  const hadTrailingNewline = source.length === 0 || /\r?\n$/.test(source)

  const normalized = source.replace(/\r\n?/g, '\n')
  const rawLines = normalized.length === 0 ? [] : normalized.split('\n')
  if (hadTrailingNewline && rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop()
  }

  // Locate top-level `## 记录` and the next top-level H1/H2 heading using the shared analyzer.
  const { headings } = analyzePlanMarkdownLines(rawLines)
  const recordsHeading = headings.find((heading) => heading.level === 2 && heading.title === '记录')
  const nextSectionHeading = recordsHeading
    ? headings.find(
        (heading) =>
          heading.startLine > recordsHeading.endLine &&
          (heading.level === 1 || heading.level === 2),
      )
    : undefined

  let updatedLines: string[]
  if (recordsHeading) {
    const recordsHeadingEnd = recordsHeading.endLine
    const nextSectionHeadingIndex = nextSectionHeading ? nextSectionHeading.startLine : -1
    const sectionEnd = nextSectionHeadingIndex === -1 ? rawLines.length : nextSectionHeadingIndex
    // Do not bury a legacy trailing `*起草来源：…*` line above the newly appended record.
    let contentEnd = sectionEnd
    if (nextSectionHeadingIndex === -1) {
      while (contentEnd > recordsHeadingEnd + 1) {
        const tail = rawLines[contentEnd - 1]
        if (!tail.trim() || isLegacyDraftSourceLine(tail)) {
          contentEnd -= 1
          continue
        }
        break
      }
    }
    let lastNonBlankInRecords = contentEnd - 1
    while (lastNonBlankInRecords > recordsHeadingEnd && !rawLines[lastNonBlankInRecords].trim()) {
      lastNonBlankInRecords -= 1
    }

    const before = rawLines.slice(0, lastNonBlankInRecords + 1)
    const after = rawLines.slice(lastNonBlankInRecords + 1)
    const needsBlankAfterHeading = lastNonBlankInRecords === recordsHeadingEnd
    const needsBlankBeforeNextSection = after.length > 0 && after[0].trim().length > 0
    updatedLines = [
      ...before,
      ...(needsBlankAfterHeading ? [''] : []),
      ...itemLines,
      ...(needsBlankBeforeNextSection ? [''] : []),
      ...after,
    ]
  } else {
    // No `## 记录` section yet: append `## 记录` at the end (before any trailing legacy footer).
    let insertAt = rawLines.length
    while (insertAt > 0) {
      const tail = rawLines[insertAt - 1]
      if (!tail.trim() || isLegacyDraftSourceLine(tail)) {
        insertAt -= 1
        continue
      }
      break
    }
    const before = rawLines.slice(0, insertAt)
    const trailingFooter = rawLines.slice(insertAt)
    const hasTrailingFooterContent = trailingFooter.some((line) => line.trim().length > 0)

    updatedLines = [
      ...before,
      ...(before.length > 0 ? [''] : []),
      '## 记录',
      '',
      ...itemLines,
      ...(hasTrailingFooterContent
        ? ['', ...trailingFooter.filter((line, idx) => idx > 0 || line.trim().length > 0)]
        : []),
    ]
  }

  const joined = updatedLines.join(eol)
  return hadTrailingNewline ? `${joined}${eol}` : joined
}
