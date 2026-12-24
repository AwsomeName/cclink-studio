import { editorBatchPaths } from '../tools/editor-batch-paths'
import { resolveProjectedSymlinkTarget } from '../../fs/projected-realpath'
export { resolveProjectedSymlinkTarget } from '../../fs/projected-realpath'
import { isAbsolute, join, resolve } from 'node:path'
import policyManifest from './claude-native-scheduling-policy.json'

export const CLAUDE_NATIVE_SCHEDULING_TOOLS = Object.freeze([
  ...policyManifest.deniedTools,
]) as readonly string[]

export const CLAUDE_NATIVE_SCHEDULING_POLICY_VERSION = policyManifest.policyVersion

export const CLAUDE_NATIVE_SCHEDULING_POLICY_STATUS = Object.freeze({
  enforced: true,
  policyVersion: CLAUDE_NATIVE_SCHEDULING_POLICY_VERSION,
  deniedToolCount: CLAUDE_NATIVE_SCHEDULING_TOOLS.length,
  loopSkillDisabled: true,
  sdkSkillOverride: 'off' as const,
  preToolUseGuard: true,
})

const NATIVE_SCHEDULING_TOOL_SET = new Set(CLAUDE_NATIVE_SCHEDULING_TOOLS)
const FILE_MUTATION_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const STUDIO_FILE_MUTATION_TOOLS = [
  'editor_mkdir',
  'editor_move',
  'editor_write',
  'editor_append',
  'editor_insert',
  'editor_save',
] as const
const FILE_TARGET_KEYS = new Set(['file_path', 'filePath', 'notebook_path', 'notebookPath', 'path'])
const SHELL_TOOLS = new Set(['Bash', 'Shell', 'Monitor'])
const SHELL_WRAPPERS = new Set(['bash', 'zsh', 'sh', 'pwsh', 'powershell', 'powershell.exe'])
const SYSTEM_SCHEDULER_EXECUTABLES = new Set([
  'at',
  'at.exe',
  'batch',
  'crontab',
  'launchctl',
  'schtasks',
  'schtasks.exe',
  'register-scheduledtask',
  'new-scheduledtask',
])
// Heredoc bodies are only treated as data for these consumers; anything else stays inspected.
const HEREDOC_DATA_PROGRAMS = new Set([
  'cat',
  'tee',
  'git',
  'gh',
  'grep',
  'head',
  'tail',
  'sort',
  'wc',
  'jq',
  'cd',
  'mkdir',
])
const HEREDOC_INTERPRETERS = new Set(['python', 'node', 'ruby', 'perl', 'php'])
const SHELL_RUNNERS = new Set([...SHELL_WRAPPERS, 'dash', 'ksh', 'fish', 'source', 'eval'])
export type NativeSchedulingDenialCode =
  | 'NATIVE_SCHEDULING_TOOL_BLOCKED'
  | 'NATIVE_SCHEDULING_SKILL_BLOCKED'
  | 'NATIVE_SCHEDULING_FILE_BLOCKED'
  | 'UNBOUND_EDITOR_MUTATION_BLOCKED'
  | 'SYSTEM_SCHEDULER_COMMAND_BLOCKED'

export interface NativeSchedulingDenial {
  code: NativeSchedulingDenialCode
  reason: string
}

export function inspectNativeSchedulingToolUse(
  toolName: string,
  toolInput: unknown,
): NativeSchedulingDenial | null {
  if (NATIVE_SCHEDULING_TOOL_SET.has(toolName)) {
    return denial(
      'NATIVE_SCHEDULING_TOOL_BLOCKED',
      'Claude 原生调度工具已禁用；请使用 CCLink Studio 的 scheduled_task_* 工具。',
    )
  }

  if (toolName === 'Skill' && isLoopSkillInput(toolInput)) {
    return denial(
      'NATIVE_SCHEDULING_SKILL_BLOCKED',
      'Claude 原生 /loop 已禁用；Studio 定时任务只能由 ScheduledTaskService 管理。',
    )
  }

  if (isFileMutationTool(toolName)) {
    const targets = collectFileTargets(toolInput, toolName)
    if (isStudioFileMutationTool(toolName) && targets.length === 0) {
      return denial(
        'UNBOUND_EDITOR_MUTATION_BLOCKED',
        '普通 Agent 不能对未显式绑定文件路径的编辑器草稿执行写入；请先保存文件并提供明确路径。',
      )
    }
    if (targets.some(isExternalSchedulingFile)) {
      return denial(
        'NATIVE_SCHEDULING_FILE_BLOCKED',
        '已阻止写入 Claude 或系统调度配置；Studio 定时任务不能通过文件工具绕过。',
      )
    }
  }

  if (SHELL_TOOLS.has(toolName)) {
    const { shell, code } = separateHeredocData(getStringField(toolInput, 'command') ?? '')
    if (
      isExternalSchedulerCommand(shell) ||
      containsExternalSchedulingPath(code) ||
      code.split(/[\s'"`,()[\]]+/).some(isExternalSchedulingFile)
    ) {
      return denial(
        'SYSTEM_SCHEDULER_COMMAND_BLOCKED',
        '已阻止创建或调用系统、Claude 原生调度；请使用 Studio 定时任务界面和 scheduled_task_* 工具。',
      )
    }
  }

  return null
}

/**
 * 补充纯字符串策略无法识别的实际 symlink 目标。
 * 仅检查工具已经明确给出的文件路径或 shell 路径 token，不扫描整个工作空间。
 */
export async function inspectNativeSchedulingSymlinkToolUse(
  toolName: string,
  toolInput: unknown,
  workspaceRoot: string,
): Promise<NativeSchedulingDenial | null> {
  const targets = isFileMutationTool(toolName)
    ? collectFileTargets(toolInput, toolName)
    : SHELL_TOOLS.has(toolName)
      ? collectShellPathCandidates(
          separateHeredocData(getStringField(toolInput, 'command') ?? '').shell,
          workspaceRoot,
        )
      : []
  if (targets.length === 0) return null

  const root = resolve(workspaceRoot)
  for (const target of targets) {
    const candidate = isAbsolute(target) ? resolve(target) : resolve(root, target)
    try {
      const projectedTarget = await resolveProjectedSymlinkTarget(candidate)
      // The workspace's .claude directory can itself be a link. Compare the real
      // destination before treating a same-named fixture as ordinary project data.
      const workspaceState =
        /(?:^|[\\/])scheduled_tasks\.json$/i.test(projectedTarget) &&
        projectedTarget ===
          (await resolveProjectedSymlinkTarget(resolve(root, '.claude', 'scheduled_tasks.json')))
      if (
        workspaceState ||
        isExternalSchedulingFile(candidate) ||
        isExternalSchedulingFile(projectedTarget)
      ) {
        return denial(
          'NATIVE_SCHEDULING_FILE_BLOCKED',
          '已阻止通过符号链接写入 Claude 或系统调度配置；Studio 定时任务不能通过文件别名绕过。',
        )
      }
    } catch (error) {
      // Long literal arguments are not files. Keep real write targets and failed alias
      // resolution fail-closed, including redirects to otherwise valid filenames.
      if (
        SHELL_TOOLS.has(toolName) &&
        (error as NodeJS.ErrnoException).code === 'ENAMETOOLONG' &&
        candidate.split(/[\\/]/).some((part) => Buffer.byteLength(part) > 255)
      )
        continue
      return denial(
        'NATIVE_SCHEDULING_FILE_BLOCKED',
        '无法安全验证文件别名的最终写入目标，Studio 已按调度边界拒绝本次写入。',
      )
    }
  }
  return null
}

function isStudioFileMutationTool(toolName: string): boolean {
  return STUDIO_FILE_MUTATION_TOOLS.some(
    (name) => toolName === name || toolName.endsWith(`__${name}`),
  )
}

function isFileMutationTool(toolName: string): boolean {
  return FILE_MUTATION_TOOLS.has(toolName) || isStudioFileMutationTool(toolName)
}

function denial(code: NativeSchedulingDenialCode, message: string): NativeSchedulingDenial {
  return { code, reason: `${code}: ${message}` }
}

function isLoopSkillInput(input: unknown): boolean {
  if (!input || typeof input !== 'object') return false
  const record = input as Record<string, unknown>
  return [record.skill, record.name, record.command].some(
    (value) => typeof value === 'string' && /^\/?loop(?:\s|$)/i.test(value.trim()),
  )
}

function collectFileTargets(input: unknown, toolName: string): string[] {
  if (/(?:^|__)(?:editor_mkdir|editor_move)$/.test(toolName))
    return editorBatchPaths(toolName, input)
  if (!input || typeof input !== 'object') return []
  return Object.entries(input as Record<string, unknown>).flatMap(([key, value]) => {
    if (!FILE_TARGET_KEYS.has(key)) return []
    if (typeof value === 'string') return value.trim() ? [value.trim()] : []
    if (Array.isArray(value))
      return value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    return []
  })
}

function isExternalSchedulingFile(rawPath: string): boolean {
  const path = normalizePolicyPath(rawPath)
  if (!path) return false
  // Only absolute paths name system binaries; relative ones are resolved in the alias pass.
  if (
    /^[\\/]/.test(rawPath.trim()) &&
    /^(?:usr\/)?s?bin\//.test(path) &&
    SYSTEM_SCHEDULER_EXECUTABLES.has(executableName(path))
  )
    return true
  return (
    /(?:^|\/)\.claude\/scheduled_tasks\.json$/.test(path) ||
    /(?:^|\/)library\/launchagents\/[^/]+\.plist$/.test(path) ||
    /(?:^|\/)\.config\/systemd\/user\/[^/]+\.timer$/.test(path) ||
    /(?:^|\/)etc\/systemd\/(?:system|user)\/[^/]+\.timer$/.test(path) ||
    /(?:^|\/)etc\/(?:crontab|cron\.(?:d|daily|hourly|monthly|weekly))(?:\/|$)/.test(path) ||
    /(?:^|\/)windows\/system32\/tasks(?:\/|$)/.test(path)
  )
}

function nestedShellScript(tokens: string[], index: number) {
  if (!SHELL_WRAPPERS.has(executableName(tokens[index]))) return
  const flag = tokens.findIndex((token, i) => i > index && stripQuotes(token) === '-c')
  if (flag !== -1 && tokens[flag + 1]) return stripQuotes(tokens[flag + 1])
}

function isExternalSchedulerCommand(command: string): boolean {
  const normalized = command.replaceAll('\\\n', ' ')
  if (
    containsExternalSchedulingPath(normalized) ||
    collectShellPathCandidates(normalized).some(isExternalSchedulingFile)
  )
    return true

  return splitShellSegments(normalized).some((segment) => {
    const tokens = tokenizeShellSegment(segment)
    const executableIndex = findExecutableIndex(tokens)
    if (executableIndex === -1) return false
    const executable = executableName(tokens[executableIndex])
    const args = tokens
      .slice(executableIndex + 1)
      .join(' ')
      .toLowerCase()

    // A relative executable is checked against its actual path in the alias pass.
    if (SYSTEM_SCHEDULER_EXECUTABLES.has(executable))
      return !isRelativeProgramPath(stripQuotes(tokens[executableIndex]))
    if (executable === 'systemctl') return /(?:list-timers|\.timer\b)/i.test(args)
    if (executable === 'systemd-run')
      return /--on-(?:active|boot|calendar|startup|unit-active)/i.test(args)
    const nested = nestedShellScript(tokens, executableIndex)
    return !!nested && isExternalSchedulerCommand(nested)
  })
}

interface Heredoc {
  delimiter: string
  quoted: boolean
  stripTabs: boolean
}

/**
 * Removes heredoc bodies that are provably data from the shell text. Interpreter input is
 * returned as `code` so protected paths in it are still checked. Ambiguous syntax is left
 * in place, and therefore inspected as commands.
 */
function separateHeredocData(command: string): { shell: string; code: string } {
  let shell = ''
  let code = ''
  let copied = 0
  let lineStart = 0
  let quote = ''
  let pending: Heredoc[] = []
  const unchangedRest = () => ({ shell: shell + command.slice(copied), code })

  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    if (char === '\\' && quote !== "'") {
      i++
      continue
    }
    if (quote) {
      // Substitutions nest their own quotes, so later quote state would be unreliable.
      if (quote === '"' && (char === '`' || command.startsWith('$(', i))) return unchangedRest()
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      if (char === "'" && command[i - 1] === '$') return unchangedRest()
      quote = char
      continue
    }
    if (char === '#' && (i === 0 || /[\s;|&()]/.test(command[i - 1]))) {
      const newline = command.indexOf('\n', i)
      if (newline === -1) return unchangedRest()
      i = newline - 1
      continue
    }
    if (command.startsWith('<<<', i)) {
      i += 2
      continue
    }
    if (command.startsWith('<<', i)) {
      const operator =
        /<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n\\$`]+)"|(\\?)([\w.-]+))(?=[ \t\n;|&<>]|$)/y
      operator.lastIndex = i
      const match = operator.exec(command)
      if (!match) return unchangedRest()
      pending.push({
        delimiter: match[2] ?? match[3] ?? match[5] ?? '',
        quoted: match[5] === undefined || match[4] === '\\',
        stripTabs: match[1] === '-',
      })
      i += match[0].length - 1
      continue
    }
    if (char !== '\n') continue
    if (pending.length === 0) {
      lineStart = i + 1
      continue
    }

    let next = i + 1
    let substitutions = ''
    let bodies = ''
    for (const heredoc of pending) {
      const result = readHeredoc(command, next, heredoc)
      if (!result) return unchangedRest()
      if (!heredoc.quoted) substitutions += heredocSubstitutions(result.body)
      bodies += `${result.body}\n`
      next = result.next
    }
    const usage = classifyHeredoc(command.slice(lineStart, i), command.slice(next))
    if (usage !== 'shell') {
      shell += command.slice(copied, i + 1) + substitutions
      if (usage === 'code') code += bodies
      copied = next
    }
    pending = []
    lineStart = next
    i = next - 1
  }
  return unchangedRest()
}

function readHeredoc(
  command: string,
  start: number,
  { delimiter, quoted, stripTabs }: Heredoc,
): { body: string; next: number } | null {
  let cursor = start
  while (cursor < command.length) {
    const lineStart = cursor
    let line = ''
    for (;;) {
      const newline = command.indexOf('\n', cursor)
      line += command.slice(cursor, newline === -1 ? command.length : newline)
      cursor = newline === -1 ? command.length : newline + 1
      // Unquoted heredocs join continued lines before looking for the delimiter.
      if (quoted || newline === -1 || !/(?:^|[^\\])(?:\\\\)*\\$/.test(line)) break
      line = line.slice(0, -1)
    }
    if (stripTabs) line = line.replace(/^\t+/, '')
    if (line === delimiter) return { body: command.slice(start, lineStart), next: cursor }
    if (line.startsWith(`${delimiter})`)) return null
  }
  return null
}

/** Command substitutions still execute inside an unquoted heredoc. */
function heredocSubstitutions(body: string): string {
  let commands = ''
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') {
      i++
      continue
    }
    const backtick = body[i] === '`'
    if (!backtick && !body.startsWith('$(', i)) continue
    const start = i + (backtick ? 1 : 2)
    let end = start
    let depth = 1
    let quote = ''
    for (; end < body.length; end++) {
      const char = body[end]
      if (char === '\\' && quote !== "'") {
        end++
      } else if (backtick) {
        if (char === '`') break
      } else if (quote) {
        if (char === quote) quote = ''
      } else if (char === '"' || char === "'") {
        quote = char
      } else if (char === '(') {
        depth++
      } else if (char === ')' && --depth === 0) {
        break
      }
    }
    // Put nested substitutions on their own lines so each one is inspected.
    commands += `${body.slice(start, end).replace(/\$\(|[`)]/g, '\n')}\n`
    i = end
  }
  return commands
}

function classifyHeredoc(intro: string, tail: string): 'shell' | 'code' | 'data' {
  // Substitutions, continued pipelines and redirected groups may feed the body to a shell.
  if (
    /[(`]|\$[{[]|\|\s*$/.test(intro) ||
    /(?:^|[;\n])[ \t]*(?:[})]|done|fi|esac)(?=[;\s|>&]|$)/.test(tail)
  )
    return 'shell'

  const programs = shellPrograms(intro)
  const introWords = shellWords(intro)
  if (!programs.every(isHeredocDataConsumer) || introWords.some((word) => SHELL_RUNNERS.has(word)))
    return 'shell'

  // A body saved to a file is still a script when a later command runs that file.
  const written = introWords.filter(
    (word) => !/^(?:-.*|\d*)$/.test(word) && !isHeredocDataConsumer(word),
  )
  const tailWords = new Set(shellWords(tail))
  const reused = written.some((word) => tailWords.has(word))
  if (
    reused &&
    ([...tailWords].some((word) => SHELL_RUNNERS.has(word)) ||
      /(?:^|[\n;&|])[ \t]*\.[ \t]/.test(tail) ||
      shellPrograms(tail).some((program) => !isHeredocDataConsumer(program)))
  )
    return 'shell'

  return [...programs, ...(reused ? tailWords : [])].some((name) =>
    HEREDOC_INTERPRETERS.has(withoutVersion(name)),
  )
    ? 'code'
    : 'data'
}

function shellPrograms(command: string): string[] {
  return splitShellSegments(command.replaceAll('\\\n', ' ')).flatMap((segment) => {
    const tokens = tokenizeShellSegment(segment)
    const index = findExecutableIndex(tokens)
    return index === -1 ? [] : [executableName(tokens[index])]
  })
}

function shellWords(command: string): string[] {
  return command.split(/[\s;|&<>()'"`]+/).map(executableName)
}

function withoutVersion(name: string): string {
  return name.replace(/\d[\d.]*$/, '')
}

function isHeredocDataConsumer(name: string): boolean {
  const program = withoutVersion(name)
  // An empty name is the numeric remainder of a descriptor redirect such as 2>&1.
  return !program || HEREDOC_DATA_PROGRAMS.has(program) || HEREDOC_INTERPRETERS.has(program)
}

function isRelativeProgramPath(path: string): boolean {
  return (
    path.startsWith('./') || (path.includes('/') && !/^(?:\/|~|[a-z]:)|[\\$`*?"'[{]/i.test(path))
  )
}
function containsExternalSchedulingPath(command: string): boolean {
  const normalized = command.replaceAll('\\', '/').toLowerCase()
  return (
    /(?:^|[^a-z0-9_.-])\.claude\/scheduled_tasks\.json(?:$|[^a-z0-9_.-])/u.test(normalized) ||
    /(?:^|[^a-z0-9_.-])(?:~\/|\/[^\s'"<>|;]*\/)?library\/launchagents\/[^\s'"<>|;]+\.plist\b/u.test(
      normalized,
    ) ||
    /(?:^|[^a-z0-9_.-])(?:~\/)?\.config\/systemd\/user\/[^\s'"<>|;]+\.timer\b/u.test(normalized) ||
    /\/etc\/systemd\/(?:system|user)\/[^\s'"<>|;]+\.timer\b/u.test(normalized) ||
    /\/etc\/(?:crontab|cron\.(?:d|daily|hourly|monthly|weekly))(?:\/|\b)/u.test(normalized) ||
    /windows\/system32\/tasks(?:\/|\b)/u.test(normalized)
  )
}

/**
 * Without workspaceRoot (the synchronous check), project paths stay relative. The symlink
 * check supplies the real root, so synchronous callers need no additional argument.
 */
function collectShellPathCandidates(command: string, workspaceRoot?: string): string[] {
  const candidates: string[] = []
  let shellCwd = workspaceRoot ?? ''

  for (const segment of splitShellSegments(command.replaceAll('\\\n', ' '))) {
    const tokens = tokenizeShellSegment(segment)
    const executableIndex = findExecutableIndex(tokens)
    if (executableIndex === -1) continue
    const program = stripQuotes(tokens[executableIndex])
    const nested = nestedShellScript(tokens, executableIndex)
    if (nested) candidates.push(...collectShellPathCandidates(nested, shellCwd))
    if (isRelativeProgramPath(program)) candidates.push(join(shellCwd, program))
    if (/^\(*(?:cd|pushd)$/.test(executableName(program))) {
      const directory = tokens
        .slice(executableIndex + 1)
        .map(normalizeShellPathToken)
        .find(Boolean)
      if (directory)
        shellCwd = isAbsolute(directory) ? resolve(directory) : join(shellCwd, directory)
      continue
    }

    for (const rawToken of tokens.slice(executableIndex + 1)) {
      const stripped = stripQuotes(rawToken).trim()
      if (/^(?:>>?|<<?)$/u.test(stripped)) {
        continue
      }
      const inlineRedirect = stripped.match(/^(?:>>?|<<?)(.+)$/u)?.[1]
      const token = normalizeShellPathToken(inlineRedirect ?? stripped)
      if (!token) continue
      candidates.push(isAbsolute(token) ? resolve(token) : join(shellCwd, token))
    }
  }
  return candidates
}

function normalizeShellPathToken(rawToken: string): string {
  const token = stripQuotes(rawToken)
    .replace(/[),]+$/u, '')
    .trim()
  if (
    !token ||
    token.length > 1024 ||
    token.startsWith('-') ||
    /^[A-Za-z_][A-Za-z0-9_]*=/u.test(token)
  )
    return ''
  return token
}

function normalizePolicyPath(rawPath: string): string {
  const segments: string[] = []
  for (const segment of rawPath.trim().replaceAll('\\', '/').toLowerCase().split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') segments.pop()
    else segments.push(segment)
  }
  return segments.join('/')
}

function splitShellSegments(command: string): string[] {
  // A newline or separator in a quoted message is data, not another command.
  const segments: string[] = []
  let start = 0
  let quote = ''
  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    if (char === '\\' && quote !== "'") {
      i++
      continue
    }
    if (quote) {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '\n' || char === ';' || char === '|' || char === '&') {
      segments.push(command.slice(start, i).trim())
      start = i + 1
    }
  }
  segments.push(command.slice(start).trim())
  return segments
}

function tokenizeShellSegment(segment: string): string[] {
  return segment.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? []
}

function findExecutableIndex(tokens: string[]): number {
  let index = 0
  while (index < tokens.length) {
    const token = stripQuotes(tokens[index]).toLowerCase()
    if (token === 'sudo' || token === 'command' || token === 'builtin') {
      index += 1
      while (index < tokens.length && tokens[index].startsWith('-')) index += 1
      continue
    }
    if (token === 'env') {
      index += 1
      while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) index += 1
      continue
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      index += 1
      continue
    }
    return index
  }
  return -1
}

function executableName(rawToken: string): string {
  return stripQuotes(rawToken).replaceAll('\\', '/').split('/').at(-1)?.toLowerCase() ?? ''
}

function stripQuotes(value: string): string {
  return value.replace(/^['"]|['"]$/g, '')
}

function getStringField(input: unknown, key: string): string | null {
  if (!input || typeof input !== 'object') return null
  const value = (input as Record<string, unknown>)[key]
  return typeof value === 'string' ? value.slice(0, 100_000) : null
}
