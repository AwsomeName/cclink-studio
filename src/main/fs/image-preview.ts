import type { FsRenderResult } from '../../shared/ipc/fs'

function imagePreview(
  path: string,
  fileName: string,
  mimeType: string,
  buffer: Buffer,
): Extract<FsRenderResult, { kind: 'image' }> {
  return {
    kind: 'image',
    content: buffer.toString('base64'),
    encoding: 'base64',
    mimeType,
    fileName,
    path,
  }
}

function imageMime(bytes: Buffer, path: string): string | undefined {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png'
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpeg'
  const header = bytes.subarray(0, 32).toString('latin1')
  if (/^GIF8[79]a/u.test(header)) return 'gif'
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'webp'
  if (/\.ico$/i.test(path) && bytes.length >= 22 && bytes.readUInt32LE(0) === 65536) return 'x-icon'
  if (header.startsWith('BM') && bytes.length >= 54) return 'bmp'
  if (header.slice(4, 8) === 'ftyp' && /avif|avis/u.test(header.slice(8))) return 'avif'
  if (/\.svg$/iu.test(path) && /<svg(?:\s|\/?>)/iu.test(bytes.subarray(0, 8192).toString('utf8')))
    return 'svg+xml'
  return undefined
}

export function detectImagePreview(path: string, fileName: string, data: Buffer) {
  const mime = imageMime(data, fileName)
  return mime ? imagePreview(path, fileName, 'image/' + mime, data) : null
}
