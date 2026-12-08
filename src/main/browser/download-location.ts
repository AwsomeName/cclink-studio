import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  realpathSync,
  statSync,
  unlinkSync,
  openSync,
  closeSync,
  writeSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, parse, relative, sep } from 'node:path'
import type { DownloadDirectoryIssue } from '../../shared/ipc/settings'

export const systemDownloadsDirectory = (): string => app.getPath('downloads')

export function directoryLabel(path: string, short = false): string {
  if (!path) return ''
  if (path === systemDownloadsDirectory())
    return process.platform === 'win32' ? 'Downloads' : '~/Downloads'
  const home = homedir()
  const homeLabel = path.startsWith(home + sep) ? '~' + path.slice(home.length) : path
  if (!short || path === join(home, 'Desktop') || path === join(home, 'Documents')) return homeLabel
  return basename(path) || path
}

export function insideDirectory(path: string, parent: string): boolean {
  const suffix =
    process.platform === 'darwin'
      ? relative(parent.toLowerCase(), path.toLowerCase())
      : relative(parent, path)
  return suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix)
}

export class DownloadDirectoryError extends Error {
  constructor(readonly issue: DownloadDirectoryIssue) {
    super(issue.message)
  }
}

export function directoryIssue(error: unknown, path = ''): DownloadDirectoryIssue {
  if (error instanceof DownloadDirectoryError) return error.issue
  const errno = (error as NodeJS.ErrnoException)?.code
  switch (errno) {
    case 'ENOENT': {
      const volume =
        process.platform === 'darwin'
          ? path.match(/^\/Volumes\/[^/]+/)?.[0]
          : process.platform === 'win32' && path
            ? parse(path).root
            : null
      if (volume && !existsSync(volume))
        return { code: 'volume_unmounted', message: '目录所在磁盘未挂载' }
      return { code: 'missing', message: '目录不存在' }
    }
    case 'ENOTDIR':
      return { code: 'not_directory', message: '保存位置不是文件夹' }
    case 'EPERM':
    case 'EACCES':
      return {
        code: 'permission_denied',
        message:
          '无权写入目录（' +
          errno +
          '）' +
          (process.platform === 'darwin'
            ? '，请在系统设置 → 隐私与安全性 → 文件与文件夹中授权'
            : '，请检查文件夹权限'),
      }
    case 'EROFS':
      return { code: 'read_only', message: '目录所在磁盘只读（EROFS）' }
    case 'EDQUOT':
    case 'ENOSPC':
      return {
        code: 'disk_full',
        message: '保存位置磁盘空间不足（' + errno + '），请清理空间或更换磁盘',
      }
    default:
      return {
        code: 'probe_failed',
        message: '无法写入下载位置' + (errno ? '（' + errno + '）' : ''),
      }
  }
}

export function canFallback(issue: DownloadDirectoryIssue): boolean {
  return !['disk_full', 'probe_failed', 'fallback_conflict'].includes(issue.code)
}

/** Realpath first, including aliases into userData. Probe with exclusive creation and an actual byte. */
export function checkDownloadDirectory(path: string, custom: boolean): string {
  if (!path || path.includes('\0') || !isAbsolute(path))
    throw new DownloadDirectoryError({ code: 'unset', message: '请选择下载文件夹' })
  const canonical = realpathSync.native(path)
  if (!statSync(canonical).isDirectory())
    throw new DownloadDirectoryError({ code: 'not_directory', message: '保存位置不是文件夹' })
  if (custom) {
    const privateDir = app.getPath('userData')
    const denied = [existsSync(privateDir) ? realpathSync.native(privateDir) : privateDir]
    if (process.platform === 'darwin')
      denied.push(
        '/System',
        '/Library',
        '/Applications',
        '/usr',
        '/bin',
        '/sbin',
        '/etc',
        '/private',
      )
    if (process.platform === 'linux')
      denied.push('/usr', '/bin', '/sbin', '/etc', '/boot', '/proc', '/sys', '/dev')
    if (process.platform === 'win32')
      denied.push(
        ...[
          process.env.SystemRoot,
          process.env.ProgramFiles,
          process.env['ProgramFiles(x86)'],
        ].filter((entry): entry is string => Boolean(entry)),
      )
    if (
      canonical === parse(canonical).root ||
      (process.platform === 'darwin' && /^\/Volumes(?:\/[^/]+)?$/i.test(canonical)) ||
      denied.some((root) => insideDirectory(canonical, root))
    ) {
      throw new DownloadDirectoryError({
        code: 'forbidden_path',
        message: '不能选择系统、磁盘根目录或 Studio 内部数据目录作为下载位置',
      })
    }
  }
  const probe = join(canonical, '.cclink-download-probe-' + randomUUID())
  const fd = openSync(probe, 'wx', 0o600)
  try {
    try {
      writeSync(fd, Buffer.from([0]))
    } finally {
      closeSync(fd)
    }
  } finally {
    unlinkSync(probe)
  }
  return canonical
}
