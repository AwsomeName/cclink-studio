import { isWorkspaceFile } from './tab-workspace'
import { fileFormat } from './file-types'

export function localFallback(info: LocalFileInfo, external: boolean) {
  const reason =
    external && fileFormat(info.path) === 'gerber'
      ? '将所在文件夹作为项目打开以浏览多图层。'
      : info.reason
  return reason ? reason + ' · ' + info.size.toLocaleString() + ' 字节' : undefined
}

/** Package roots and their contents are never ordinary folders or project roots. */
export function isMacPackagePath(path: string): boolean {
  return /\.(app|pkg|bundle|framework)(?:[\\/]|$)/i.test(path)
}

export const packageOpenError = '不能打开 macOS 应用程序包或组件包，请在 Finder 中查看'

export function registeredFileRoot(path: string, roots: readonly string[]): string | null {
  const canonical = path.normalize('NFC')
  let match: string | null = null
  let length = 0
  for (const root of roots) {
    const prefix = root.normalize('NFC').replace(/\/+$/, '') + '/'
    if (prefix.length > length && canonical.startsWith(prefix)) {
      match = root
      length = prefix.length
    }
  }
  return match
}

export function isCurrentProjectFile(
  path: string,
  active: string | null,
  owner: string | null,
): boolean {
  return !!active && (!owner || owner === active) && isWorkspaceFile(path, active)
}

export function localFileOwnership(
  info: Pick<LocalFileInfo, 'path' | 'workspacePath'>,
  active: string | null,
) {
  const external = !isCurrentProjectFile(info.path, active, info.workspacePath)
  return {
    localExternal: external ? (true as const) : undefined,
    matchedLocalRoot: external ? (info.workspacePath ?? undefined) : undefined,
  }
}

export type LocalFileCheckMode = 'identity' | 'availability' | 'attachment'
export const MAX_PASTE_FILES = 20

export interface LocalFileInfo {
  path: string
  workspacePath: string | null
  size: number
  reason?: string
}

/** A Finder selection causes at most one switch. The current local project wins a mixed batch. */
export function localOpenAnchor(files: LocalFileInfo[], current: string | null) {
  if (current && files.some((file) => file.workspacePath === current)) return current
  return files.find((file) => file.workspacePath)?.workspacePath ?? null
}

export function getTabTypeForFile(extension?: string): 'model' | 'editor' | 'file-preview' {
  switch (fileFormat(extension ?? '')) {
    case 'model':
      return 'model'
    case 'markdown':
    case 'text':
    case 'html':
    case 'gerber':
      return 'editor'
    default:
      return 'file-preview'
  }
}
