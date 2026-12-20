import MarkdownIt from 'markdown-it'
import { parseMarkdownSizedImage } from '@shared/markdown-sized-image'
import { isTableCellBreak } from './markdown-table-breaks'

// Tokenization only. HTML from a document is never rendered by this parser.
const parser = new MarkdownIt({ html: true })

// Mask only the extension boundaries. The body between directive markers remains Markdown.
const extensionLine =
  /^[ \t]*(?:\[\^[^\]\n]+\]:|:{3,}(?:\s*[A-Za-z]|\s*$)|(?:import|export)\s+.+['"])/m
export function hasLiteralSyntax(source: string): boolean {
  return source.includes('<') || /^---[ \t]*\r?\n/.test(source) || extensionLine.test(source)
}

/** A pair of thematic breaks alone doesn't make a YAML metadata header. Share
 * this boundary between the editor and the line mapper so body ranges agree. */
export function frontmatterEnd(lines: string[]): number {
  if (!/^---\s*$/.test(lines[0] ?? '')) return -1
  let mapping = false
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (/^---\s*$/.test(line)) return mapping ? i : -1
    if (mapping || /^\s*(?:#|$)/.test(line)) continue
    if (!/^(?:[^#\s:][^:]*:(?:\s|$)|\{)/.test(line.trimStart())) return -1
    mapping = true
  }
  return -1
}

function literalRanges(source: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  const lines = source.split('\n')
  const protectedLines = new Set<number>()
  const endOfHeader = frontmatterEnd(lines)
  if (endOfHeader > 0) ranges.push([0, endOfHeader + 1])
  let block: [number, number] | null = null
  let inTable = false
  for (const token of parser.parse(source, {})) {
    if ((token.type === 'fence' || token.type === 'code_block') && token.map) {
      for (let i = token.map[0]; i < token.map[1]; i++) protectedLines.add(i)
    }
    if (token.level === 0) {
      block = token.map
      inTable = token.type === 'table_open'
    }
    if (!block) continue
    const html =
      token.type === 'html_block'
        ? [token]
        : (token.children ?? []).filter((child) => child.type === 'html_inline')
    // A sized image is supported syntax; so is `<br>` as the line break inside a table cell.
    const unsupported = (item: { content: string }): boolean =>
      !parseMarkdownSizedImage(item.content) && !(inTable && isTableCellBreak(item.content))
    if (html.some(unsupported)) {
      ranges.push(block)
      block = null
    }
  }
  for (let i = 0; i < lines.length; i++) {
    if (protectedLines.has(i) || !extensionLine.test(lines[i])) continue
    let end = i + 1
    if (/^\s*\[\^/.test(lines[i])) {
      while (end < lines.length && /^(?: {4}|\t)/.test(lines[end])) end++
    }
    ranges.push([i, end])
  }
  // HTML inside metadata or a footnote must never cause overlapping replacements.
  const result: Array<[number, number]> = []
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    const previous = result.at(-1)
    if (previous && previous[1] > start) previous[1] = Math.max(previous[1], end)
    else result.push([start, end])
  }
  return result
}

/** Share the same temporary fenced placeholders on both sides of a round-trip comparison.
 * Their language is absent from both originals, so user-written fences cannot be decoded. */
export function protectMarkdownLiterals(source: string, reference?: string) {
  let language = 'cclink-preserved-html'
  while (source.includes(language) || reference?.includes(language)) language += 'x'
  const blocks: string[] = []
  const ids = new Map<string, number>()
  function mask(markdown: string): string {
    if (!hasLiteralSyntax(markdown)) return markdown
    const lines = markdown.split('\n')
    for (const [start, end] of literalRanges(markdown).reverse()) {
      let last = end
      while (last > start && !lines[last - 1].trim()) last--
      const raw = lines
        .slice(start, last)
        .join('\n')
        .replace(/\r(?=\n|$)/g, '')
      const id = ids.get(raw) ?? blocks.length
      if (!ids.has(raw)) {
        ids.set(raw, id)
        blocks.push(raw)
      }
      lines.splice(start, last - start, '```' + language, String(id), '```')
    }
    return lines.join('\n')
  }
  const maskedSource = mask(source)
  const maskedReference = reference === undefined ? undefined : mask(reference)
  return {
    language,
    blocks,
    source: maskedSource,
    reference: maskedReference,
    restore(markdown: string): string {
      if (!blocks.length) return markdown
      const fence = new RegExp('^```' + language + '\\n(\\d+)\\n```$', 'gm')
      // Preserve tight directive boundaries only when the same markers remain in
      // the same order. Their body is still ordinary editable Markdown.
      if (maskedReference && blocks.some((block) => /^\s*:::/.test(block))) {
        const original = maskedReference.replace(/\r\n?/g, '\n').split(fence)
        const parts = markdown.split(fence)
        if (
          original.length === parts.length &&
          original.every((part, i) => i % 2 === 0 || part === parts[i])
        ) {
          for (let i = 1; i < parts.length; i += 2) {
            const marker = blocks[Number(parts[i])]
            if (/^\s*:::\s*$/.test(marker) && !original[i - 1].endsWith('\n\n'))
              parts[i - 1] = parts[i - 1].replace(/\n\n$/, '\n')
            if (/^\s*:::+\s*[a-z]/i.test(marker) && !original[i + 1].startsWith('\n\n'))
              parts[i + 1] = parts[i + 1].replace(/^\n\n/, '\n')
            parts[i] = marker
          }
          return parts.join('')
        }
      }
      return markdown.replace(fence, (match, index: string) => blocks[Number(index)] ?? match)
    },
  }
}
