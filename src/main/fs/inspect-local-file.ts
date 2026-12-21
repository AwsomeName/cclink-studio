import { readAuthorizedFile } from './authorized-file'
import { isMacPackagePath, packageOpenError } from '../../shared/local-open'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileFormat } from '../../shared/file-types'

const runFile = promisify(execFile)
const cloudOnly = '文件仅在 iCloud 云端，请先在 Finder 下载到本地'
const unsupported = /\.(doc|xls|ppt|odt|ods|odp|dmg|exe|mkv|flv|avi|wmv|mpeg4?|mpg|rmvb?)$/i

export function isBinarySample(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return true
  // An 8 KiB sample may end in the middle of a valid code point.
  const text = new TextDecoder().decode(bytes, { stream: bytes.length === 8192 })
  return (text.match(/\uFFFD/g)?.length ?? 0) > text.length * 0.01
}

export async function checkLocalAvailability(path: string) {
  if (/\.icloud$/i.test(path)) throw Error(cloudOnly)
  if (isMacPackagePath(path)) throw Error(packageOpenError)
  if (process.platform === 'darwin') {
    // Darwin sys/stat.h SF_DATALESS. Node Stats does not expose st_flags.
    const { stdout } = await runFile('/usr/bin/stat', ['-f', '%f', path])
    if (Number(stdout.trim()) & 0x40000000) throw Error(cloudOnly)
  }
}

export function localPreviewReason(path: string, sample: Buffer) {
  if (unsupported.test(path) || fileFormat(path) === 'unsupported')
    return '此格式暂不支持内置预览。'
  if (isBinarySample(sample)) return '检测到二进制内容，已停止文本加载。'
  return undefined
}

export async function inspectLocalContent(
  path: string,
  validate: (path: string) => Promise<string>,
) {
  await checkLocalAvailability(path)
  const sampleSize = ['text', 'markdown', 'html'].includes(fileFormat(path)) ? 8192 : 0
  const { buffer, fileStat } = await readAuthorizedFile(validate, path, Infinity, sampleSize)
  return { size: Number(fileStat.size), reason: localPreviewReason(path, buffer) }
}
