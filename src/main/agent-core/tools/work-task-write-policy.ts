import { resolveProjectedSymlinkTarget } from '../../fs/projected-realpath'
import { targetPaths } from './owner-affair-write-guard'
import { workspaceDirectoryIdentity } from '../../workspace/workspace-output'
import { isAbsolute, relative, resolve } from 'node:path'
import type { ToolAnnotations, ToolExecutionContext } from './types.js'

/**
 * Short work (短工作, ADR 0035) write boundary. A run bound to a task may only change the
 * task's writable resources. This is a hard check inside the authorization broker, which every
 * local backend (Claude Code PreToolUse, Codex approvals, Studio MCP) already goes through.
 */
export type WorkTaskRunPolicy = NonNullable<ToolExecutionContext['workTaskPolicy']>

const PATH_KEYS = ['file_path', 'filePath', 'notebook_path', 'notebookPath', 'path', 'paths']

/** Native tools that change files by path. */
const NATIVE_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
/** Studio editor tools that change files by path. */
const EDITOR_WRITE_TOOLS = new Set([
  'editor_write',
  'editor_append',
  'editor_insert',
  'editor_save',
])
/** Shell commands can write anywhere, so they are closed for bound runs. */
const SHELL_TOOLS = new Set(['Bash', 'KillShell', 'android_shell'])
const CODEX_FILE_CHANGE = 'Codex 文件修改'
/** Studio tools that write only into the directory one parameter names (零件修改, W4). */
const TARGET_DIR_TOOLS: Record<string, { key: string; hint: string }> = {
  cad_run_script: {
    key: 'partDir',
    hint: '零件修改短工作里请用 partDir 指向可写的零件目录，结果会原地替换该零件。',
  },
  video_propose_cut: { key: 'projectDir', hint: '请只剪辑短工作授权的视频工程。' },
  video_update_storyboard: {
    key: 'projectDir',
    hint: 'AI 视频短工作里请用 projectDir 指向可写的视频工程文件夹。',
  },
}

/**
 * Tasks you dropped while a run was still going. A dropped task never reopens, so this only
 * grows; it closes writes at once, before the run's cancellation lands.
 */
const closedTasks = new Set<string>()

export function workTaskKey(root: string, path: string, id: string): string {
  return JSON.stringify([resolve(root), resolve(path), id])
}

export function closeWorkTaskWrites(key: string): void {
  closedTasks.add(key)
}

const READ_ONLY_NATIVE_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch'])

function isReadOnlyNative(name: string): boolean {
  return READ_ONLY_NATIVE_TOOLS.has(name)
}

function bareName(toolName: string): string {
  const index = toolName.lastIndexOf('__')
  return toolName.startsWith('mcp__') && index !== -1 ? toolName.slice(index + 2) : toolName
}

function pathsOf(params: Record<string, unknown>): string[] {
  const found: string[] = []
  for (const key of PATH_KEYS) {
    const value = params[key]
    for (const item of Array.isArray(value) ? value : [value])
      if (typeof item === 'string' && item.trim()) found.push(item)
  }
  return found
}

function display(policy: WorkTaskRunPolicy, path: string): string {
  const rel = relative(policy.workspaceRoot, path)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split('\\').join('/') : path
}

function allowedList(policy: WorkTaskRunPolicy): string {
  return policy.writableLabels.length > 0 ? policy.writableLabels.join('、') : '（没有可写资源）'
}

function outside(policy: WorkTaskRunPolicy, paths: string[]): string | null {
  const writable = new Set(policy.writablePaths)
  for (const path of paths) {
    const absolute = isAbsolute(path) ? resolve(path) : resolve(policy.workspaceRoot, path)
    if (!writable.has(absolute)) return absolute
  }
  return null
}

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
  if (
    !paths.length &&
    (name === CODEX_FILE_CHANGE || NATIVE_WRITE_TOOLS.has(name) || EDITOR_WRITE_TOOLS.has(name))
  )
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

/** Returns a readable denial reason, or null when the call stays inside the task's boundary. */
export function workTaskDenialFor(
  context: ToolExecutionContext,
  toolName: string,
  params: Record<string, unknown>,
  annotations?: ToolAnnotations,
): string | null {
  const policy = context.workTaskPolicy
  if (!policy) return null
  if (
    policy.directoryIdentity &&
    workspaceDirectoryIdentity(policy.workspaceRoot, { allowAlias: true }) !==
      policy.directoryIdentity
  )
    return '短工作原目录已变化，已拒绝访问'
  const name = bareName(toolName)
  const prefix = `这件短工作「${policy.title}」只允许修改：${allowedList(policy)}。`
  if (
    closedTasks.has(workTaskKey(policy.workspaceRoot, policy.taskPath, policy.taskId)) &&
    !(annotations?.readOnlyHint ?? isReadOnlyNative(name))
  )
    return `这件短工作「${policy.title}」已放弃，Agent 不能再修改文件。`
  if (name === 'editor_mkdir' || name === 'editor_move')
    return prefix + '短工作仅限修改任务声明的可写资源内容，运行中不支持搬移或重组目录。'
  if (SHELL_TOOLS.has(name))
    return `${prefix}短工作运行中不能执行命令行（命令可能改动范围外的文件），请改用文件读写工具。`
  if (name === CODEX_FILE_CHANGE) {
    const changes = Array.isArray(params.changes) ? params.changes : []
    // A patch may also move a file (kind.move_path): the destination must be writable too.
    const paths = changes
      .flatMap((change) => {
        if (!change || typeof change !== 'object') return [null]
        const { path, kind } = change as { path?: unknown; kind?: unknown }
        const movePath =
          kind && typeof kind === 'object' ? (kind as { move_path?: unknown }).move_path : null
        return movePath === null || movePath === undefined ? [path] : [path, movePath]
      })
      .filter((path): path is string => typeof path === 'string')
    if (paths.length < changes.length) return `${prefix}无法确认这次改动的文件，已拒绝。`
    if (paths.length === 0) return `${prefix}无法确认这次改动的文件，已拒绝。`
    const escaped = outside(policy, paths)
    return escaped ? `${prefix}「${display(policy, escaped)}」不在可写资源里，已拒绝。` : null
  }
  if (NATIVE_WRITE_TOOLS.has(name) || EDITOR_WRITE_TOOLS.has(name)) {
    const paths = pathsOf(params)
    if (paths.length === 0) return `${prefix}无法确认要写的文件，已拒绝。`
    const escaped = outside(policy, paths)
    return escaped ? `${prefix}「${display(policy, escaped)}」不在可写资源里，已拒绝。` : null
  }
  const target = TARGET_DIR_TOOLS[name]
  if (target) {
    const dir = params[target.key]
    if (typeof dir !== 'string' || !dir.trim()) return `${prefix}${target.hint}`
    const escaped = outside(policy, [dir])
    return escaped ? `${prefix}「${display(policy, escaped)}」不在可写资源里，已拒绝。` : null
  }
  // Any other Studio tool that changes state could write files outside the task. Reads stay open.
  if (annotations && !annotations.readOnlyHint)
    return `${prefix}工具 ${name} 会改动文件或状态，短工作运行中不可用。`
  return null
}
