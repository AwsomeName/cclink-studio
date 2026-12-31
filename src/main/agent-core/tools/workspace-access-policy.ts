import { resolveProjectedSymlinkTarget } from '../../fs/projected-realpath'
import { CODEX_FILE_CHANGE, isPathWriteTool, pathsOf, targetPaths } from './tool-target-paths'
import { isAbsolute, relative, resolve } from 'node:path'
import type { ToolAnnotations, ToolExecutionContext } from './types.js'

export async function workspaceAccessDenial(
  context: ToolExecutionContext,
  name: string,
  params: Record<string, unknown>,
  annotations?: ToolAnnotations | null,
) {
  if (!context.workspaceAccess) return null
  const workspace = context.trustedWorkspace
  if (workspace?.kind !== 'local') return '当前任务缺少本地工作目录'
  if (
    context.workspaceAccess === 'readonly' &&
    (!annotations?.readOnlyHint || annotations.destructiveHint)
  )
    return '当前步骤只读，不能修改或执行命令'
  if (name === 'Bash' && (context.runOwnerCommand || context.workspaceCommands))
    return '本轮命令须通过已绑定的工作目录沙箱执行'
  const paths = [...new Set([...pathsOf(params), ...targetPaths(name, params)])]
  if (!paths.length && (name === CODEX_FILE_CHANGE || isPathWriteTool(name)))
    return '无法核实写入位置'
  // The tool schema may nest paths in batches, scenes, or move descriptors.
  const queue: unknown[] = [params]
  const seen = new Set<object>()
  while (queue.length) {
    const value = queue.pop()
    if (!value || typeof value !== 'object' || seen.has(value)) continue
    seen.add(value)
    for (const [key, item] of Object.entries(value)) {
      if (item && typeof item === 'object') queue.push(item)
      if (!/(?:paths?|dir|directory|destination|cwd)$/i.test(key)) continue
      for (const path of Array.isArray(item) ? item : [item])
        if (typeof path === 'string') paths.push(path)
    }
  }
  if (!paths.length) return null
  try {
    const root = await resolveProjectedSymlinkTarget(workspace.rootPath)
    for (const path of paths) {
      const target = await resolveProjectedSymlinkTarget(resolve(workspace.rootPath, path))
      const rel = relative(root, target)
      if (rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel))
        return '路径超出当前任务工作目录'
    }
  } catch {
    return '无法安全核实任务路径'
  }
  return null
}
