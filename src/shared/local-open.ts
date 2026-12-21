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
