import { editorBatchPaths } from './editor-batch-paths'
const PATH_KEYS = ['file_path', 'filePath', 'notebook_path', 'notebookPath', 'path']
const NATIVE_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const EDITOR_WRITE_TOOLS = new Set([
  'editor_write',
  'editor_append',
  'editor_insert',
  'editor_save',
])
export const CODEX_FILE_CHANGE = 'Codex 文件修改'
const bare = (toolName: string) => toolName.replace(/^mcp__cclink_studio__/, '')

export function isPathWriteTool(name: string) {
  return NATIVE_WRITE_TOOLS.has(name) || EDITOR_WRITE_TOOLS.has(name)
}

export function pathsOf(params: Record<string, unknown>): string[] {
  const found: string[] = []
  for (const key of [...PATH_KEYS, 'paths']) {
    const value = params[key]
    for (const item of Array.isArray(value) ? value : [value])
      if (typeof item === 'string' && item.trim()) found.push(item)
  }
  return found
}

export function targetPaths(toolName: string, params: Record<string, unknown>): string[] {
  const name = bare(toolName)
  if (name === CODEX_FILE_CHANGE) {
    const changes = Array.isArray(params.changes) ? params.changes : []
    return changes.flatMap((change) => {
      if (!change || typeof change !== 'object') return []
      const { path, kind } = change as { path?: unknown; kind?: unknown }
      const move =
        kind && typeof kind === 'object' ? (kind as { move_path?: unknown }).move_path : null
      const destination =
        kind && typeof kind === 'object' ? (kind as { movePath?: unknown }).movePath : undefined
      return [path, move, destination].filter((p): p is string => typeof p === 'string')
    })
  }
  if (name === 'editor_mkdir' || name === 'editor_move') return editorBatchPaths(name, params)
  if (!isPathWriteTool(name)) return []
  return PATH_KEYS.map((key) => params[key]).filter((p): p is string => typeof p === 'string')
}
