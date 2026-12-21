/** Package roots and their contents are never ordinary folders or project roots. */
export function isMacPackagePath(path: string): boolean {
  return /\.(app|pkg|bundle|framework)(?:[\\/]|$)/i.test(path)
}

export const packageOpenError = '不能打开 macOS 应用程序包或组件包，请在 Finder 中查看'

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
