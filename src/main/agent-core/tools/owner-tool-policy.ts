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
  commandNeedsConfirmation?: boolean
  scriptSandboxVerified?: boolean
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
  const command = params.command
  if (typeof command !== 'string' || !command.trim())
    return { confirm: externalReason, mayReadExternal: true }
  // Accept whole quoted literal operands (project names often contain spaces). Any other
  // shell syntax stays on the human path; never normalize away a traversal through a link.
  const literals = command.trim().match(/'[^']*'|"[^"]*"|[^ '"\t\r\n]+/gu) ?? []
  const words = literals.map((word) => (/^['"]/.test(word) ? word.slice(1, -1) : word))
  const program = words.shift() ?? ''
  const interpreter = ['python', 'python3', 'node', 'bash', 'sh'].includes(program)
  const readProgram = ['pwd', 'ls', 'cat', 'head', 'tail', 'wc'].includes(program)
  const literalPath =
    process.platform === 'win32' ? /^[\p{L}\p{N} ._/@+:\\-]+$/u : /^[\p{L}\p{N} ._/@+-]+$/u
  const simple =
    literals.join(' ') === command.trim() &&
    !/[\r\n]/u.test(command) &&
    words.every(
      (word) =>
        literalPath.test(word) &&
        (!word.startsWith('-') || (!interpreter && /^-(?:[rfpahl]+|[0-9]+)$/.test(word))),
    )
  const cwd = typeof params.cwd === 'string' ? resolve(auth.cwd, params.cwd) : auth.cwd
  const paths = words.filter((word) => !word.startsWith('-') && literalPath.test(word))
  const reading = simple && readProgram
  const listing = reading && (program === 'ls' || program === 'pwd')
  let outside = words.some((word) => word.split('/').includes('..'))
  // Inspect every target before asking. An ordinary out-of-scope operand in a batch
  // cannot turn a later protected target into a one-shot grant.
  for (const [index, operand] of [cwd, ...paths.map((word) => resolve(cwd, word))].entries()) {
    const path = await resolveProjectedSymlinkTarget(operand)
    const access = auth.deskFiles && deskPathAccess(auth.deskFiles, path)
    if (access === 'deny' || (access === 'read' && !reading)) return { deny: protectedReason }
    if (access === 'read') continue
    if (touchesProtected(auth, path, index > 0 && !listing)) return { deny: protectedReason }
    if (!containsPath(auth.cwd, path) || !auth.writable.some((root) => containsPath(root, path)))
      outside = true
  }
  if (
    process.platform === 'win32' ||
    outside ||
    !simple ||
    (!paths.length && !listing) ||
    (!readProgram && !interpreter && !['mkdir', 'touch', 'rm', 'rmdir'].includes(program))
  )
    return { confirm: externalReason, mayReadExternal: true }
  if (auth.commandNeedsConfirmation || (interpreter && !auth.scriptSandboxVerified))
    return { confirm: '未验证本轮系统沙箱，运行命令需要逐次确认', mayReadExternal: true }
  return {
    summary: [program, ...paths.map((p) => basename(p))].join(' ').slice(0, 120),
    mayReadExternal: !['rm', 'rmdir', 'mkdir', 'touch', 'pwd'].includes(program),
  }
}

// Compare conservatively on case-insensitive volumes too. Moving an ancestor changes the
// protected entry just as surely as writing the entry itself.
function touchesProtected(auth: OwnerToolAuthority, path: string, includeAncestors = true) {
  const normalized = (value: string) => value.normalize('NFC').toLowerCase()
  return auth.protected.some(
    (entry) =>
      containsPath(normalized(entry), normalized(path)) ||
      (includeAncestors && containsPath(normalized(path), normalized(entry))),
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
