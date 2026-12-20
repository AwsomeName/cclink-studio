/**
 * The one HTML form Studio edits in Markdown: an image with a display width.
 *
 *   <img src="doc.assets/a.png" alt="说明" width="240">
 *
 * Only `src`, `alt`, optional `title` and `width` (whole pixels) are allowed, double-quoted, in any order, with an
 * optional `/>`. Anything else (style, height, other tags) stays "raw HTML" and keeps the
 * out-of-scope protection. Typora, GitHub, VS Code and Obsidian render this form at that width.
 */
export interface MarkdownSizedImage {
  src: string
  alt: string
  title?: string
  width: number
}

export const MIN_MARKDOWN_IMAGE_WIDTH = 48
export const MAX_MARKDOWN_IMAGE_WIDTH = 4096

const ATTRIBUTE = /\s+([a-z]+)="([^"<>]*)"/giy
const TAG_SOURCE = String.raw`<img(?:\s+(?:src|alt|title|width)="[^"<>]*")+\s*\/?>`
const TAG_AT_START = new RegExp(`^${TAG_SOURCE}`, 'i')
const TAG_ANYWHERE = new RegExp(TAG_SOURCE, 'gi')

function decode(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

export function encodeMarkdownImageAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Parses exactly one strict sized-image tag; null for any other HTML. */
export function parseMarkdownSizedImage(tag: string): MarkdownSizedImage | null {
  const trimmed = tag.trim()
  const match = /^<img((?:\s+[a-z]+="[^"<>]*")+)\s*\/?>$/i.exec(trimmed)
  if (!match) return null
  const attributes = new Map<string, string>()
  ATTRIBUTE.lastIndex = 0
  const body = match[1]
  let consumed = 0
  for (let next = ATTRIBUTE.exec(body); next; next = ATTRIBUTE.exec(body)) {
    const name = next[1].toLowerCase()
    if (!['src', 'alt', 'title', 'width'].includes(name) || attributes.has(name)) return null
    attributes.set(name, next[2])
    consumed = ATTRIBUTE.lastIndex
  }
  if (consumed !== body.length) return null
  const src = decode(attributes.get('src') ?? '').trim()
  const widthText = attributes.get('width') ?? ''
  if (!src || !/^[1-9]\d{0,3}$/.test(widthText)) return null
  const width = Number(widthText)
  if (width < MIN_MARKDOWN_IMAGE_WIDTH || width > MAX_MARKDOWN_IMAGE_WIDTH) return null
  const title = attributes.get('title')
  return {
    src,
    alt: decode(attributes.get('alt') ?? ''),
    width,
    ...(title === undefined ? {} : { title: decode(title) }),
  }
}

/** Keep source offsets intact and hide literal Markdown in alt/title from the link scanner. */
export function maskMarkdownSizedImages(
  source: string,
  visit: (src: string, start: number, end: number) => void,
): string {
  return source.replace(TAG_ANYWHERE, (tag: string, offset: number) => {
    const image = parseMarkdownSizedImage(tag)
    const attribute = /\ssrc="([^"]*)"/i.exec(tag)
    if (!image || !attribute) return tag
    const start = offset + attribute.index + attribute[0].length - attribute[1].length - 1
    visit(image.src, start, start + attribute[1].length)
    return ' '.repeat(tag.length)
  })
}

/** The strict tag at the very start of `source`, if any (for tokenizers). */
export function matchMarkdownSizedImageAtStart(
  source: string,
): (MarkdownSizedImage & { raw: string }) | null {
  const match = TAG_AT_START.exec(source)
  if (!match) return null
  const image = parseMarkdownSizedImage(match[0])
  return image ? { ...image, raw: match[0] } : null
}

export function formatMarkdownSizedImage(image: MarkdownSizedImage): string {
  const title = image.title == null ? '' : ` title="${encodeMarkdownImageAttribute(image.title)}"`
  return `<img src="${encodeMarkdownImageAttribute(image.src)}" alt="${encodeMarkdownImageAttribute(image.alt)}"${title} width="${Math.round(image.width)}">`
}

/**
 * Rewrites every strict sized-image tag to plain Markdown image syntax so structure checks and
 * the raw-HTML guard see an ordinary image; widths are returned in document order.
 */
export function replaceMarkdownSizedImages(source: string): { source: string; widths: number[] } {
  const widths: number[] = []
  const replaced = source.replace(TAG_ANYWHERE, (tag) => {
    const image = parseMarkdownSizedImage(tag)
    if (!image) return tag
    widths.push(image.width)
    const alt = image.alt.replace(/[[\]\\]/g, '\\$&')
    const title = image.title ? ' "' + image.title.replace(/["\\]/g, '\\$&') + '"' : ''
    return `![${alt}](<${image.src.replace(/[<>]/g, '')}>${title})`
  })
  return { source: replaced, widths }
}
