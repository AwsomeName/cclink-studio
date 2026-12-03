import { NodeSelection, type EditorState } from '@tiptap/pm/state'
import { base64ToBlob } from '../../utils/image-clipboard'
import { resolveMarkdownImageSource } from './markdown-image-source'

const MARKDOWN_IMAGE_NODE_NAMES = new Set(['image', 'inlineImage'])

/** The resolved source of the image the selection holds (a clicked image), else null. */
export function selectedMarkdownImageSource(
  state: EditorState,
  documentPath?: string,
): string | null {
  const { selection } = state
  if (!(selection instanceof NodeSelection)) return null
  if (!MARKDOWN_IMAGE_NODE_NAMES.has(selection.node.type.name)) return null
  const source = String(selection.node.attrs.src ?? '')
  return source ? resolveMarkdownImageSource(source, documentPath) : null
}

/**
 * Whether Studio can read this image's bytes itself. Network images are not fetched: the
 * renderer's connect-src stays 'self', so those keep the editor's native copy (HTML + URL).
 */
export function canCopyMarkdownImageBytes(source: string): boolean {
  return source.startsWith('/') || /^data:image\//i.test(source)
}

export interface MarkdownImageReader {
  readLocalImage(path: string): Promise<{ content: string; mimeType: string }>
}

export async function loadMarkdownImageBlob(
  source: string,
  reader: MarkdownImageReader = defaultMarkdownImageReader,
): Promise<Blob> {
  const data = /^data:([^;,]+)((?:;[^;,]*)*?);base64,(.*)$/is.exec(source)
  if (data) return base64ToBlob(data[3]!.replace(/\s+/g, ''), data[1]!.toLowerCase())
  if (!source.startsWith('/')) throw new Error('无法读取这张图片')
  const { content, mimeType } = await reader.readLocalImage(source)
  return base64ToBlob(content, mimeType)
}

/** Plain-text flavor for a copied image: its Markdown destination, so a text paste keeps it. */
export function markdownImageLeafText(node: {
  type: { name: string }
  attrs: Record<string, unknown>
}): string {
  if (!MARKDOWN_IMAGE_NODE_NAMES.has(node.type.name)) return ''
  return String(node.attrs.markdownSrc ?? node.attrs.src ?? '')
}

const defaultMarkdownImageReader: MarkdownImageReader = {
  async readLocalImage(path) {
    const result = await window.cclinkStudio.fs.renderFile(path)
    if (result.kind !== 'image') throw new Error('文件不是受支持的图片')
    return { content: result.content, mimeType: result.mimeType }
  },
}
