import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { BrowserDownloadRecord } from '../../shared/ipc/browser'
import { sanitizeFilename } from './browser-download-store'

const extensions = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
} as const
type ImageMime = keyof typeof extensions

export function detectImageMime(header: Buffer): ImageMime | undefined {
  if (header.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'
  if (header.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg'
  const signature = header.toString('latin1', 0, 32)
  if (/^GIF8[79]a/.test(signature)) return 'image/gif'
  if (signature.startsWith('RIFF') && signature.slice(8, 12) === 'WEBP') return 'image/webp'
  if (signature.slice(4, 8) === 'ftyp' && header.length >= 16) {
    const boxEnd = Math.min(header.readUInt32BE(0), header.length)
    for (let offset = 8; offset + 4 <= boxEnd; offset += 4) {
      if (offset === 12) continue // minor version, followed by compatible brands
      const brand = header.toString('latin1', offset, offset + 4)
      if (brand === 'avif' || brand === 'avis') return 'image/avif'
    }
  }
  if (signature.startsWith('BM') && header.length >= 14) return 'image/bmp'
  const xml = header
    .toString('utf8')
    .trimStart()
    .replace(/^<\?xml\s[^?]*\?>/i, '')
    .trimStart()
  if (/^<svg(?:\s|\/?>)/.test(xml)) return 'image/svg+xml'
  return undefined
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function imageFilename(
  url: string,
  disposition: string | null,
  title: string | undefined,
  mime: ImageMime,
): string {
  const fromHeader =
    disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1] ??
    disposition?.match(/filename\s*=\s*"([^"]+)"/i)?.[1] ??
    disposition?.match(/filename\s*=\s*([^;]+)/i)?.[1]
  const names = [fromHeader, new URL(url).pathname.split('/').pop()]
  const base = names
    .map((name) => {
      const leaf = basename(decode(name ?? '').replaceAll('\\', '/'))
      return basename(leaf, extname(leaf))
    })
    .find((name) => name && !/^(?:\d+|[a-f0-9-]{12,}|it|image|img|download|u=.*)$/i.test(name))
  const stem = sanitizeFilename(
    (base || title || 'image-' + new Date().toISOString().replace(/\D/g, '').slice(0, 14)).replace(
      /[/\\]/g,
      '_',
    ),
  ).replace(/^\.+/, '')
  return (
    Array.from(stem || 'image')
      .slice(0, 48)
      .join('') +
    '.' +
    extensions[mime]
  )
}

export async function readImageForClipboard(record: BrowserDownloadRecord | null) {
  const path = record?.savedPath ?? record?.tempPath
  if (
    !path ||
    record?.status !== 'completed' ||
    record.fileMissing ||
    record.retention === 'discarded'
  )
    throw new Error('请先保存图片，文件可能已移动或删除')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 20 * 1024 * 1024)
      throw new Error('仅支持复制 20 MB 以内的图片文件')
    const data = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    const mimeType = detectImageMime(data.subarray(0, 4096))
    if (
      !mimeType ||
      mimeType === 'image/svg+xml' ||
      offset !== stat.size ||
      (await file.stat()).size !== offset
    )
      throw new Error('文件已变化或不支持复制此图片位图')
    return { base64: data.toString('base64'), mimeType }
  } finally {
    await file.close()
  }
}
