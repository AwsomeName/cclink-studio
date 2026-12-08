import { deskPathAccess } from '../../owner/owner-desk-files'
import type { OwnerDeskFiles } from '../../owner/owner-identity-context'
import { OWNER_MEMORY_TOOLS } from '../../mcp/modules/owner-memory'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import type { OwnerLevel } from '../../../shared/owner/profile'
import { resolveProjectedSymlinkTarget } from '../backends/claude-native-scheduling-policy'
import { targetPaths } from './owner-affair-write-guard'

/** The main process re-reads these facts on each call, including after a confirmation wait. */
export interface OwnerToolAuthority {
  ownerId: string
  level: OwnerLevel
  project: string
  cwd: string
  affairId?: string
  writable: string[]
  protected: string[]
  deskFiles?: OwnerDeskFiles
  memoryOnly?: boolean
  externalEvidence: boolean
}

export const workerEditorTools = ['editor_mkdir', 'editor_write', 'editor_append', 'editor_insert']
export const workerMcpTool = (name: string) =>
  workerEditorTools.includes(name.replace(/^mcp__cclink_studio__/, ''))

export function containsPath(root: string, path: string) {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

interface OwnerToolPlan {
  deny?: string
  confirm?: string
  editorRoot?: string
  summary?: string
  mayReadExternal?: boolean
}

const protectedReason = 'Bot 不能修改负责人的权限、记忆或由 Studio 维护的交办记录'
const externalReason =
  '命令包含工作区外路径或路径效果不明确，请确认这一次操作（静态检查，不是 OS 级沙箱）'

async function commandPlan(
  auth: OwnerToolAuthority,
  params: Record<string, unknown>,
): Promise<OwnerToolPlan> {
  // Only unambiguous literal commands qualify for unattended execution. Quoting, shell
  // operators, expansion and directory changes can change how later operands are resolved.
  if (params.dangerouslyDisableSandbox || params.run_in_background)
    return { deny: 'Bot 命令不能申请取消沙箱或脱离当前运行' }
  if (process.platform === 'win32') return { confirm: externalReason, mayReadExternal: true }
  const command = params.command
  if (typeof command !== 'string' || !command.trim())
    return { confirm: externalReason, mayReadExternal: true }
  // Accept whole quoted literal operands (project names often contain spaces). Any other
  // shell syntax stays on the human path; never normalize away a traversal through a link.
  const literals = command.trim().match(/'[^']*'|"[^"]*"|[^ '"\t\r\n]+/gu) ?? []
  if (literals.join(' ') !== command.trim())
    return { confirm: externalReason, mayReadExternal: true }
  const words = literals.map((word) => (/^['"]/.test(word) ? word.slice(1, -1) : word))
  if (words.some((word) => !/^[\p{L}\p{N} ._/@+-]+$/u.test(word)))
    return { confirm: externalReason, mayReadExternal: true }
  const program = words.shift()!
  if (
    ![
      'pwd',
      'ls',
      'cat',
      'head',
      'tail',
      'wc',
      'mkdir',
      'touch',
      'rm',
      'rmdir',
      'python',
      'python3',
      'node',
      'bash',
      'sh',
    ].includes(program) ||
    (['python', 'python3', 'node', 'bash', 'sh'].includes(program) &&
      words.some((word) => word.startsWith('-'))) ||
    words.some((word) => word.split('/').includes('..')) ||
    /[\r\n]/u.test(command) ||
    words.some((word) => word.startsWith('-') && !/^-(?:[rfpahl]+|[0-9]+)$/.test(word))
  )
    return { confirm: externalReason, mayReadExternal: true }
  const cwd = typeof params.cwd === 'string' ? resolve(auth.cwd, params.cwd) : auth.cwd
  if (!containsPath(auth.cwd, await resolveProjectedSymlinkTarget(cwd)))
    return { confirm: '命令工作目录超出工作区：' + cwd, mayReadExternal: true }
  const paths = words.filter((word) => !word.startsWith('-'))
  // Without an operand the shell/interpreter could consume input from elsewhere.
  if (!paths.length && !['pwd', 'ls'].includes(program))
    return { confirm: externalReason, mayReadExternal: true }
  for (const word of paths) {
    const path = await resolveProjectedSymlinkTarget(resolve(cwd, word))
    if (!containsPath(auth.cwd, path) || !auth.writable.some((root) => containsPath(root, path)))
      return { confirm: '命令路径超出工作区或约定：' + path, mayReadExternal: true }
    if (
      auth.deskFiles &&
      deskPathAccess(auth.deskFiles, path) === 'read' &&
      ['ls', 'cat', 'head', 'tail', 'wc'].includes(program)
    )
      continue
    if (touchesProtected(auth, path)) return { deny: protectedReason }
  }
  return {
    summary: [program, ...paths.map((p) => basename(p))].join(' ').slice(0, 120),
    mayReadExternal: !['rm', 'rmdir', 'mkdir', 'touch', 'pwd'].includes(program),
  }
}

// Compare conservatively on case-insensitive volumes too. Moving an ancestor changes the
// protected entry just as surely as writing the entry itself.
function touchesProtected(auth: OwnerToolAuthority, path: string) {
  const normalized = (value: string) => value.normalize('NFC').toLowerCase()
  return auth.protected.some(
    (entry) =>
      containsPath(normalized(entry), normalized(path)) ||
      containsPath(normalized(path), normalized(entry)),
  )
}

export async function ownerToolPlan(
  auth: OwnerToolAuthority,
  name: string,
  params: Record<string, unknown>,
  read: boolean,
): Promise<OwnerToolPlan> {
  // Identity-bound memory is a separate capability. Proposals only create a pending
  // candidate; the existing memory service owns user adoption and assignment checks.
  if (OWNER_MEMORY_TOOLS.some((tool) => tool === name)) return { summary: name }
  if (auth.memoryOnly) return { deny: '本回合只开放 Bot 记忆查询和提议' }
  if (name === 'owner_command') name = 'Bash'
  if (auth.affairId && !workerMcpTool(name) && name !== 'Bash')
    return { deny: '执行会话只开放约定的文件写工具及可逐次授权的命令工具' }
  if (name === 'Bash') return commandPlan(auth, params)
  if (read) return {}
  const paths = targetPaths(name, params)
  if (!paths.length) return { confirm: '操作的目标或对外影响需要你逐次确认' }
  const targets = await Promise.all(
    paths.map((p) => resolveProjectedSymlinkTarget(resolve(auth.cwd, p.trim()))),
  )
  if (targets.some((p) => touchesProtected(auth, p))) return { deny: protectedReason }
  // A worker's cwd is the affair folder. A project subdirectory is an additional, exact
  // FileService root for this call only. Never switch roots for relative operands.
  const root = auth.writable.find((root) => targets.every((path) => containsPath(root, path)))
  const summary =
    name +
    ' · ' +
    basename(targets[0])
      .replace(/[\r\n]/g, ' ')
      .slice(0, 80) +
    (targets.length > 1 ? ' 等 ' + targets.length + ' 项' : '')
  if (root) {
    if (root !== auth.cwd && paths.some((p) => !isAbsolute(p)))
      return { deny: '交办目录外的项目子目录请使用绝对路径' }
    return { summary, ...(auth.affairId && root !== auth.cwd ? { editorRoot: root } : {}) }
  }
  // Outside the agreement, a one-shot user decision can admit project files. FileService
  // continues to enforce the project boundary even after the user approves.
  return {
    confirm: '目标超出本次可写范围，请确认这一次操作',
    ...(auth.affairId &&
    paths.every((p) => isAbsolute(p)) &&
    targets.every((p) => containsPath(auth.project, p))
      ? { editorRoot: auth.project }
      : {}),
  }
}
