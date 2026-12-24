import {
  deskPathAccess,
  overlapsProtectedOwnerPath,
  withinDeskRoot,
} from '../../owner/owner-desk-files'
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
  confirmAfterExternalRead?: boolean
  externalEvidence: boolean
}

// A temporary global override never rewrites the profile or unlocks memory-only sessions.
export function effectiveOwnerAuthority(
  auth: OwnerToolAuthority,
  fullLocal: boolean,
): OwnerToolAuthority {
  return fullLocal && !auth.memoryOnly
    ? { ...auth, level: 'full', confirmAfterExternalRead: false }
    : auth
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
  interpreter?: boolean
  mayReadExternal?: boolean
}

const protectedReason = 'Bot 不能修改负责人的权限、记忆或由 Studio 维护的交办记录'
const externalReason =
  '命令包含工作区外路径或路径效果不明确，请确认这一次操作（静态检查，不是 OS 级沙箱）'

interface CommandOperand {
  path: string
  /** Lists names or statistics only, so an ancestor of a protected entry is acceptable. */
  listing: boolean
}

interface ReadOptions {
  flag: RegExp
  /** Options whose separate next word is a number. */
  number?: RegExp
  /** Search programs only: options whose separate next word is the pattern. */
  pattern?: RegExp
}

const lineOptions: ReadOptions = {
  flag: /^-(?:[qv]+|\d+|[nc][+-]?\d+|-(?:lines|bytes)=[+-]?\d+)$/,
  number: /^-(?:[nc]|-lines|-bytes)$/,
}
// Exact read-only options. Anything that writes, executes a program, follows links or names
// another input file is deliberately absent.
const readOptions = new Map<string, ReadOptions>([
  ['cat', { flag: /^-[AETbenstuv]+$/ }],
  ['head', lineOptions],
  ['tail', lineOptions],
  ['wc', { flag: /^-(?:[Lclmw]+|-(?:lines|words|bytes|chars))$/ }],
  ['ls', { flag: /^-[1AFSacdfhlprt]+$/ }],
  [
    'grep',
    {
      flag: /^-(?:[EFGHIPachilnoqrsvwx]+|[EFGHIPachilnoqrsvwx]*[ABCm]\d+|-(?:ignore-case|line-number|recursive|fixed-strings|extended-regexp))$/,
      // BSD grep takes only an attached number for -C; a separate one would be the pattern.
      number: /^-[EFGHIPachilnoqrsvwx]*[ABm]$/,
      pattern: /^-[EFGHIPachilnoqrsvwx]*e$/,
    },
  ],
  [
    'rg',
    {
      flag: /^-(?:[FHINPSUacilnopqsvwx]+|[FHINPSUacilnopqsvwx]*[ABCm]\d+|-(?:ignore-case|line-number|fixed-strings|files-with-matches))$/,
      number: /^-[FHINPSUacilnopqsvwx]*[ABCm]$/,
      pattern: /^-[FHINPSUacilnopqsvwx]*e$/,
    },
  ],
  ['git status', { flag: /^(?:--short|--branch|--porcelain|-s|-b|-sb)$/ }],
  ['git diff', { flag: /^--stat$/ }],
])

/** Split into pipeline stages of literal words; any other shell syntax is unsupported. */
function literalPipeline(command: string): string[][] | undefined {
  const source = command.trim()
  const token =
    /[ \t]*(?:(\|)|(?:(--[a-z-]+=)?(?:'([^'\r\n]*)'|"((?:[^"$`\\!\r\n]|\\[^"$`\\!\r\n])*)")|([\p{L}\p{N}._/@+:,%-][\p{L}\p{N}._/@+:,%=-]*))(?=[ \t|]|$))/uy
  const stages: string[][] = [[]]
  while (token.lastIndex < source.length) {
    const match = token.exec(source)
    if (!match) return undefined
    if (match[1]) stages.push([])
    else stages[stages.length - 1].push((match[2] ?? '') + (match[3] ?? match[4] ?? match[5] ?? ''))
  }
  return stages
}

/** The paths read by a provably read-only pipeline, or undefined when that is not provable. */
function readOnlyOperands(command: string): CommandOperand[] | undefined {
  const stages = literalPipeline(command)
  if (!stages) return undefined
  const operands: CommandOperand[] = []
  for (const [index, words] of stages.entries()) {
    const program = words.splice(0, words[0] === 'git' ? 2 : 1).join(' ')
    // Only a line range followed by print. Other sed scripts may write or run commands.
    if (program === 'sed' && words[0] === '-n' && /^\d+(?:,\d+)?p$/.test(words[1] ?? '')) {
      const files = words.slice(2)
      if (files.some((file) => file.startsWith('-'))) return undefined
      operands.push(...files.map((path) => ({ path, listing: false })))
      continue
    }
    const options = readOptions.get(program)
    if (!options) return undefined
    const flags: string[] = []
    const paths: string[] = []
    let needsPattern = options.pattern !== undefined
    while (words.length) {
      const word = words.shift() ?? ''
      if (word === '--') {
        paths.push(...words.splice(0))
      } else if (!word.startsWith('-')) {
        paths.push(word)
      } else {
        flags.push(word)
        if (options.flag.test(word)) continue
        // Search filters are literal patterns, unlike -f (pattern file) and --pre (program).
        if (program === 'grep' && /^--(?:include|exclude)=.+$/.test(word)) continue
        if (program === 'rg' && /^--(?:glob|type)=.+$/.test(word)) continue
        if (
          (program === 'rg' && /^(?:-g|--glob|-t|--type)$/.test(word)) ||
          (program === 'grep' && /^--(?:include|exclude)$/.test(word) && !paths.length)
        ) {
          if (!words.shift()) return undefined
          continue
        }
        // Not every platform permutes arguments, so a value option must precede operands.
        const value = paths.length ? undefined : words.shift()
        if (value === undefined) return undefined
        if (options.pattern?.test(word)) needsPattern = false
        else if (!options.number?.test(word) || !/^[+-]?\d+$/.test(value)) return undefined
      }
    }
    if (program === 'git diff' && !flags.length) return undefined
    // The search pattern is text, not a path.
    if (needsPattern && paths.shift() === undefined) return undefined
    // Without a path these search the working directory recursively.
    const recursive =
      program === 'rg'
        ? index === 0
        : program === 'grep' && flags.some((flag) => /^-(?:[a-zA-Z]*r|-recursive$)/.test(flag))
    if (recursive && !paths.length) paths.push('.')
    const listing = program === 'ls' || program.startsWith('git ')
    operands.push(...paths.map((path) => ({ path, listing })))
  }
  return operands
}
async function commandPlan(
  auth: OwnerToolAuthority,
  params: Record<string, unknown>,
): Promise<OwnerToolPlan> {
  // Only unambiguous literal commands qualify for unattended execution. Quoting, shell
  // operators, expansion and directory changes can change how later operands are resolved.
  const full = auth.level === 'full'
  if (params.run_in_background || (params.dangerouslyDisableSandbox && !full))
    return { deny: 'Bot 命令不能申请取消沙箱或脱离当前运行' }
  const command = params.command
  if (typeof command !== 'string' || !command.trim())
    return full ? { deny: '命令为空' } : { confirm: externalReason, mayReadExternal: true }
  // Accept whole quoted literal operands (project names often contain spaces). Any other
  // shell syntax stays on the human path; never normalize away a traversal through a link.
  const literals = command.trim().match(/'[^']*'|"[^"]*"|[^ '"\t\r\n]+/gu) ?? []
  const words = literals.map((word) => (/^['"]/.test(word) ? word.slice(1, -1) : word))
  const program = words.shift() ?? ''
  const interpreter = ['python', 'python3', 'node', 'bash', 'sh'].includes(program)
  // Only full access uses the wider read-only grammar; other levels keep the strict one below.
  const readOperands = full ? readOnlyOperands(command) : undefined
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
  const reading = readOperands !== undefined || (simple && readProgram)
  const listing = simple && (program === 'ls' || program === 'pwd')
  const operands = readOperands ?? paths.map((path) => ({ path, listing }))
  let outside = words.some((word) => word.split('/').includes('..'))
  // Inspect every target before asking. An ordinary out-of-scope operand in a batch
  // cannot turn a later protected target into a one-shot grant.
  for (const operand of [{ path: cwd, listing: true }, ...operands]) {
    const path = await resolveProjectedSymlinkTarget(resolve(cwd, operand.path))
    const desk = auth.deskFiles
    let access = desk && deskPathAccess(desk, path)
    // ADR 0055: for full access only the desk's explicit read/deny roots are protected;
    // an ordinary path outside the project is not.
    if (
      full &&
      desk &&
      access === 'deny' &&
      ![...desk.readRoots, ...desk.deniedRoots].some((root) => withinDeskRoot(root, path))
    )
      access = undefined
    if (access === 'deny' || (access === 'read' && !reading)) return { deny: protectedReason }
    if (access === 'read') {
      if (!operand.listing && desk?.deniedRoots.some((root) => withinDeskRoot(path, root)))
        return { deny: protectedReason }
      continue
    }
    if (overlapsProtectedOwnerPath(auth.protected, path, !operand.listing))
      return { deny: protectedReason }
    if (!containsPath(auth.cwd, path) || !auth.writable.some((root) => containsPath(root, path)))
      outside = true
  }
  // ADR 0055: a full-access Bot runs any command like the user's own terminal. Literal
  // protected targets were refused above; nothing else asks per command.
  if (full)
    return {
      summary: command.trim().replace(/\s+/g, ' ').slice(0, 120),
      mayReadExternal: !(
        simple &&
        !outside &&
        ['rm', 'rmdir', 'mkdir', 'touch', 'pwd'].includes(program)
      ),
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
    interpreter,
    summary: [program, ...paths.map((p) => basename(p))].join(' ').slice(0, 120),
    mayReadExternal: !['rm', 'rmdir', 'mkdir', 'touch', 'pwd'].includes(program),
  }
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
  if (targets.some((p) => overlapsProtectedOwnerPath(auth.protected, p)))
    return { deny: protectedReason }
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
  const inProject = targets.every((p) => containsPath(auth.project, p))
  // ADR 0055: full access writes anywhere in the project without asking. FileService still
  // enforces the project boundary; writes outside the project keep the one-shot decision.
  if (auth.level === 'full' && inProject && paths.every((p) => isAbsolute(p)))
    return { summary, ...(auth.affairId ? { editorRoot: auth.project } : {}) }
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
