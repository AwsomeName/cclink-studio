import { Extension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

export interface ParsedRecordItemHeader {
  marker: '-' | '*' | '+'
  date: string
  rest: string
  dateOffset: number
}

export interface MarkdownRecordDateMatch {
  from: number
  to: number
  date: string
}

export interface MarkdownFenceState {
  marker: '`' | '~'
  length: number
}

const FENCE_OPEN_RE = /^([ \t]*)(`{3,}(?!.*`)|~{3,})(.*)$/
const HORIZONTAL_RULE_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/
const RECORD_HEADER_RE = /^( {0,3}([-*+])[ \t]+)(\d{4}-\d{2}-\d{2})(?:[ \t]+(.*))?$/
const LEGACY_DRAFT_SOURCE_RE = /^[ \t]*([*_])起草来源：[^\r\n*?_]+?\1[ \t]*$/
const LEGACY_DRAFT_SOURCE_TEXT_RE = /^起草来源：\S.*$/
const LEADING_DATE_RE = /^(\d{4}-\d{2}-\d{2})(?:[ \t]|$)/

/**
 * Checks that `value` is a real Gregorian calendar date in strict `YYYY-MM-DD` form
 * (rejects non-existent dates such as `2026-02-30` or `2026-02-29`).
 */
export function isValidCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const utc = new Date(Date.UTC(year, month - 1, day))
  return (
    utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day
  )
}

export function isLegacyDraftSourceLine(line: string): boolean {
  const trimmed = line.replace(/\r$/, '')
  return LEGACY_DRAFT_SOURCE_RE.test(trimmed)
}

export function isLegacyDraftSourceText(text: string): boolean {
  return LEGACY_DRAFT_SOURCE_TEXT_RE.test(text.trim())
}

export function tryUpdateMarkdownFence(
  line: string,
  active: MarkdownFenceState | null,
): {
  next: MarkdownFenceState | null
  isFenceLine: boolean
} {
  if (active) {
    const closeRe = new RegExp(`^[ \\t]*${active.marker}{${active.length},}[ \\t]*$`)
    if (closeRe.test(line)) {
      return { next: null, isFenceLine: true }
    }
    return { next: active, isFenceLine: true }
  }
  const open = FENCE_OPEN_RE.exec(line)
  if (open) {
    const marker = open[2][0] as '`' | '~'
    return {
      next: { marker, length: open[2].length },
      isFenceLine: true,
    }
  }
  return { next: null, isFenceLine: false }
}

/**
 * Recognizes a top-level bullet record header line: `- YYYY-MM-DD ...` (`-`, `*`, or `+`)
 * with a real calendar date.
 */
export function parseRecordItemHeader(rawLine: string): ParsedRecordItemHeader | null {
  const line = rawLine.replace(/\r$/, '')
  if (HORIZONTAL_RULE_RE.test(line)) return null
  const match = RECORD_HEADER_RE.exec(line)
  if (!match) return null
  const [, prefix, marker, date, rest = ''] = match
  if (!isValidCalendarDate(date)) return null
  return {
    marker: marker as '-' | '*' | '+',
    date,
    rest: rest.trim(),
    dateOffset: prefix.length,
  }
}

/**
 * Scans raw Markdown text for valid `- YYYY-MM-DD` record dates outside fenced code blocks,
 * returning exact character offsets `[from, to]` of the 10-character date token (for CodeMirror
 * source-mode decorations).
 */
export function scanMarkdownRecordDates(source: string): MarkdownRecordDateMatch[] {
  const matches: MarkdownRecordDateMatch[] = []
  let fence: MarkdownFenceState | null = null
  let offset = 0

  while (offset <= source.length) {
    const lfIndex = source.indexOf('\n', offset)
    const rawLineEnd = lfIndex === -1 ? source.length : lfIndex
    const lineEnd =
      rawLineEnd > offset && source[rawLineEnd - 1] === '\r' ? rawLineEnd - 1 : rawLineEnd
    const line = source.slice(offset, lineEnd)

    const fenceStep = tryUpdateMarkdownFence(line, fence)
    fence = fenceStep.next
    if (!fenceStep.isFenceLine) {
      const parsed = parseRecordItemHeader(line)
      if (parsed) {
        const from = offset + parsed.dateOffset
        matches.push({
          from,
          to: from + parsed.date.length,
          date: parsed.date,
        })
      }
    }

    if (lfIndex === -1) break
    offset = lfIndex + 1
  }

  return matches
}

export const markdownRecordDatesKey = new PluginKey<DecorationSet>('markdownRecordDates')

/**
 * Computes view-only ProseMirror decorations for a long-term plan document:
 * 1. `Decoration.inline` (`class="md-record-date"`, `data-record-date="YYYY-MM-DD"`) on valid
 *    calendar dates at the start of top-level bullet `listItem`s (`- YYYY-MM-DD ...`).
 * 2. `Decoration.node` (`class="md-legacy-draft-source"`) on a trailing legacy
 *    `*起草来源：…*` paragraph so legacy files do not render the footer as body prose while
 *    leaving the Markdown file untouched on disk.
 */
export function buildMarkdownRecordDateDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []
  let lastTopNode: ProseMirrorNode | null = null
  let lastTopPos = 0

  doc.forEach((topNode, topPos) => {
    lastTopNode = topNode
    lastTopPos = topPos
    if (topNode.type.name !== 'bulletList') return

    topNode.forEach((listItem, listItemOffset) => {
      if (listItem.type.name !== 'listItem') return
      const firstBlock = listItem.firstChild
      if (!firstBlock || firstBlock.type.name !== 'paragraph') return

      const inlineStart = topPos + 1 + listItemOffset + 1 + 1
      let prefixText = ''
      const positions: number[] = []
      let aborted = false

      firstBlock.forEach((inlineChild, inlineOffset) => {
        if (aborted || prefixText.length >= 12) return
        if (inlineChild.isText && inlineChild.text) {
          for (
            let index = 0;
            index < inlineChild.text.length && prefixText.length < 12;
            index += 1
          ) {
            prefixText += inlineChild.text[index]
            positions.push(inlineStart + inlineOffset + index)
          }
          return
        }
        if (prefixText.length < 10) {
          aborted = true
        } else {
          prefixText += ' '
          positions.push(inlineStart + inlineOffset)
        }
      })

      if (aborted || positions.length < 10) return
      const match = LEADING_DATE_RE.exec(prefixText)
      if (!match) return
      const date = match[1]
      if (!isValidCalendarDate(date)) return

      const from = positions[0]
      const to = positions[9] + 1
      decorations.push(
        Decoration.inline(from, to, {
          class: 'md-record-date',
          'data-record-date': date,
        }),
      )
    })
  })

  const tailNode = lastTopNode as ProseMirrorNode | null
  if (tailNode && tailNode.type.name === 'paragraph' && tailNode.childCount === 1) {
    const onlyInline = tailNode.firstChild
    if (
      onlyInline?.isText &&
      onlyInline.text &&
      isLegacyDraftSourceText(onlyInline.text) &&
      onlyInline.marks.some((mark) => mark.type.name === 'italic' || mark.type.name === 'em')
    ) {
      decorations.push(
        Decoration.node(lastTopPos, lastTopPos + tailNode.nodeSize, {
          class: 'md-legacy-draft-source',
        }),
      )
    }
  }

  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty
}

export const MarkdownRecordDates = Extension.create({
  name: 'markdownRecordDates',

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: markdownRecordDatesKey,
        state: {
          init: (_config, state) => buildMarkdownRecordDateDecorations(state.doc),
          apply: (transaction, decorations) => {
            if (!transaction.docChanged) return decorations
            return buildMarkdownRecordDateDecorations(transaction.doc)
          },
        },
        props: {
          decorations: (state) => markdownRecordDatesKey.getState(state),
        },
      }),
    ]
  },
})
