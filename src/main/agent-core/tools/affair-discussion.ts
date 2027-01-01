import { CODEX_FILE_CHANGE, isPathWriteTool } from './tool-target-paths'
import { workspaceDirectoryIdentity } from '../../workspace/workspace-output'

import type { ToolAnnotations, ToolExecutionContext } from './types.js'

const READ_ONLY_NATIVE_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch'])

function isReadOnlyNative(name: string): boolean {
  return READ_ONLY_NATIVE_TOOLS.has(name)
}

function bareName(toolName: string): string {
  const index = toolName.lastIndexOf('__')
  return toolName.startsWith('mcp__') && index !== -1 ? toolName.slice(index + 2) : toolName
}

export function discussionDenialFor(
  context: ToolExecutionContext,
  toolName: string,
  _params: Record<string, unknown>,
  annotations?: ToolAnnotations,
): string | null {
  const policy = context.affairDiscussion
  if (!policy) return null
  if (
    policy.directoryIdentity &&
    workspaceDirectoryIdentity(policy.workspaceRoot, { allowAlias: true }) !==
      policy.directoryIdentity
  )
    return '能力任务原目录已变化，已拒绝访问'
  const name = bareName(toolName)
  // Internal MCP calls get their registered annotations at authorizeInternalTool.
  if (!annotations && toolName.startsWith('mcp__cclink_studio__')) return null
  const forbidden = [
    'Bash',
    'KillShell',
    'android_shell',
    'editor_mkdir',
    'editor_move',
    'cad_run_script',
    'video_propose_cut',
    'video_update_storyboard',
    CODEX_FILE_CHANGE,
  ]
  if (
    forbidden.includes(name) ||
    isPathWriteTool(name) ||
    !(annotations?.readOnlyHint ?? isReadOnlyNative(name))
  )
    return '交办方案讨论仅供读取，不能执行命令、写入文件或对外操作。'
  return null
}
