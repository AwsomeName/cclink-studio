import { decodeMarkdownPath, splitMarkdownDestinationSuffix } from '@shared/markdown-document'
import { formatMarkdownSizedImage, MIN_MARKDOWN_IMAGE_WIDTH } from '@shared/markdown-sized-image'

export function imageWidthAttribute(value: unknown): number | null {
  const width = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(width) && width >= MIN_MARKDOWN_IMAGE_WIDTH ? Math.round(width) : null
}

/** Absolute local path (or unchanged network/data URL) for an image reference in a document. */
export function resolveMarkdownImageSource(source: string, documentPath?: string): string {
  if (!source || /^(?:https?:|data:|blob:)/i.test(source)) return source
  const { path } = splitMarkdownDestinationSuffix(source)
  if (path.startsWith('file://')) return decodeMarkdownPath(path.slice('file://'.length))
  const decodedPath = decodeMarkdownPath(path)
  if (decodedPath.startsWith('/')) return decodedPath
  if (!documentPath) return decodedPath
  const directory = documentPath.slice(0, Math.max(0, documentPath.lastIndexOf('/')))
  const parts = `${directory}/${decodedPath}`.split('/')
  const normalized: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') normalized.pop()
    else normalized.push(part)
  }
  return `/${normalized.join('/')}`
}

export function formatMarkdownImageReference(attrs: Record<string, unknown>): string {
  const source = String(attrs.markdownSrc ?? attrs.src ?? '')
  const width = imageWidthAttribute(attrs.width)
  if (width)
    return formatMarkdownSizedImage({
      src: source,
      alt: String(attrs.alt ?? ''),
      width,
      title: attrs.title == null ? undefined : String(attrs.title),
    })
  const destination = /[\s()<>]/.test(source)
    ? '<' + source.replace(/[<>\\]/g, '\\$&') + '>'
    : source
  const alt = String(attrs.alt ?? '').replace(/[[\]\\]/g, '\\$&')
  const title = attrs.title ? ` "${String(attrs.title).replace(/["\\]/g, '\\$&')}"` : ''
  return `![${alt}](${destination}${title})`
}
