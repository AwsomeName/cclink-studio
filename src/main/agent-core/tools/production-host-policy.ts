/**
 * Remote commands aimed at a host the user marked as production (ADR 0037).
 *
 * This reads the command line only. It cannot see targets inside script files, tools that open
 * SSH on their own, or a DNS name that happens to resolve to a marked address. When the target of
 * an ssh-family command is built at runtime, or the catalog is unreadable, it asks for
 * confirmation instead of guessing.
 */
import { productionHosts, type ProductionHosts } from '../../hosts/host-agent-exposure'
import {
  commandBasename,
  extractSubstitutions,
  splitSegments,
  stripRedirections,
  tokenize,
} from './delete-kill-policy'

const COMMAND_TOOLS = new Set(['Bash', 'workspace_command', 'owner_command', 'Monitor'])
const REMOTE_COMMANDS = new Set(['ssh', 'scp', 'sftp', 'rsync', 'autossh', 'mosh', 'ssh-copy-id'])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'xargs', 'parallel'])
/** These only read or print their arguments. */
const TEXT_COMMANDS = new Set(['echo', 'printf', 'grep', 'egrep', 'rg', 'man', 'which', 'type'])
const MAX_DEPTH = 6

const VALUE_FLAGS: Record<string, string> = {
  ssh: 'BbcDEeFIiJLlmOopQRSWw',
  autossh: 'BbcDEeFIiJLlmMOopQRSWw',
  scp: 'cDFiJloPSX',
  sftp: 'BbcDFiJloPRSsX',
  mosh: 'p',
  'ssh-copy-id': 'iopFt',
}

export interface ProductionCommand {
  host: string
  reason: string
}

export function productionCommandFor(
  toolName: string,
  params: Record<string, unknown> | undefined,
): ProductionCommand | null {
  const command = params?.command
  if (!COMMAND_TOOLS.has(toolName) || typeof command !== 'string') return null
  const hosts = productionHosts()
  if (!hosts.any || !/ssh|scp|sftp|rsync|mosh/i.test(command.replace(/['"\\]/g, ''))) return null
  return analyze(command.replace(/\\\r?\n/g, ' '), hosts, 0)
}

function confirmFor(host: string): ProductionCommand {
  return { host, reason: `远程执行：生产主机 ${host}，每次都需要本人确认` }
}

const unclear: ProductionCommand = {
  host: '无法确定',
  reason: '远程执行：目标在运行时才确定，可能是生产主机，需要本人确认',
}

const unreadable: ProductionCommand = {
  host: '无法核对',
  reason: '远程执行：主机列表无法读取，不能排除生产主机，需要本人确认',
}

function analyze(command: string, hosts: ProductionHosts, depth: number): ProductionCommand | null {
  if (depth > MAX_DEPTH) return unclear
  // "$_" keeps a substituted word in place, so `ssh $(cat target)` still reads as dynamic.
  const { rest, inner } = extractSubstitutions(command, '$_')
  for (const nested of inner) {
    const found = analyze(nested, hosts, depth + 1)
    if (found) return found
  }
  const segments = splitSegments(rest).map((segment) =>
    stripRedirections(tokenize(segment)).map((token) => token.text),
  )
  const feedsShell = segments.some((words) =>
    words.some((word) => SHELLS.has(commandBasename(word))),
  )
  for (const words of segments) {
    const head = commandBasename(words.find((word) => !/^[A-Za-z_]\w*=/.test(word)) ?? '')
    if (TEXT_COMMANDS.has(head) && !feedsShell) continue
    for (const [index, word] of words.entries()) {
      const name = commandBasename(word)
      if (REMOTE_COMMANDS.has(name)) {
        // Any position counts: sshpass, sudo, env, timeout and xargs all put ssh further right.
        const found = remoteTarget(name, words.slice(index + 1), hosts, depth)
        if (found) return found
      } else if (
        /\s/.test(word) &&
        !(head === 'git' && /^(?:-m|--message)$/.test(words[index - 1]))
      ) {
        // sh -c, eval, python -c, expect -c, rsync -e and similar carry a command as one word.
        const found = analyze(word, hosts, depth + 1)
        if (found) return found
      }
    }
  }
  return null
}

function remoteTarget(
  name: string,
  args: string[],
  hosts: ProductionHosts,
  depth: number,
): ProductionCommand | null {
  const targets: string[] = []
  const operands: string[] = []
  const singleTarget = !['scp', 'rsync'].includes(name)
  let customConfig = false
  let index = 0
  for (; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--') continue
    if (!arg.startsWith('-') || arg === '-') {
      operands.push(arg)
      if (!singleTarget) continue
      index++
      break
    }
    // rsync has long options and few that name a host; its -e value is analyzed as a command.
    if (name === 'rsync' || arg.startsWith('--')) continue
    const flags = VALUE_FLAGS[name] ?? ''
    const at = [...arg.slice(1)].findIndex((letter) => flags.includes(letter))
    if (at < 0) continue
    const letter = arg[at + 1]
    const value = arg.slice(at + 2) || args[++index] || ''
    if (letter === 'F' && value !== 'none') customConfig = true
    if (letter === 'J') targets.push(...value.split(','))
    if (letter === 'W') targets.push(value)
    if (letter === 'o') {
      const option = /^\s*([A-Za-z]+)\s*[= ]\s*(.*)$/.exec(value)
      const key = option?.[1].toLowerCase()
      if (key === 'hostname') targets.push(option![2])
      if (key === 'proxyjump') targets.push(...option![2].split(','))
      if (key === 'proxycommand') {
        const found = analyze(option![2], hosts, depth + 1)
        if (found) return found
      }
    }
  }
  for (const operand of operands) {
    if (singleTarget) targets.push(operand)
    else {
      const remote = /^(?:scp|rsync):\/\//i.test(operand)
        ? operand
        : /^((?:[^/:[\]]+@)?(?:\[[^\]]+\]|[^/:]+)):/.exec(operand)?.[1]
      if (remote) targets.push(remote)
      // A bare "$SRC" may expand to host:path. A path such as "$HOME/x" cannot.
      else if (/^\$\{?\w+\}?$/.test(operand)) targets.push(operand)
    }
  }
  if (!targets.length) return null
  if (!hosts.known) return unreadable
  for (const target of targets) {
    const host = hostOf(target)
    if (/[$`]/.test(host)) return unclear
    const match = hosts.match(host)
    if (match) return confirmFor(match)
  }
  if (customConfig) return unclear
  // The remote side may hop again: ssh jump "ssh prod uptime".
  const remoteCommand = singleTarget ? args.slice(index).join(' ') : ''
  return remoteCommand ? analyze(remoteCommand, hosts, depth + 1) : null
}

function hostOf(target: string): string {
  let host = target.trim().replace(/^(?:ssh|scp|sftp|rsync):\/\//i, '')
  host = host.slice(host.lastIndexOf('@') + 1)
  const bracketed = /^\[([^\]]+)\]/.exec(host)
  if (bracketed) return bracketed[1]
  host = host.split('/')[0]
  // One colon is host:port or host:path. More than one is a bare IPv6 address.
  return host.split(':').length === 2 ? host.split(':')[0] : host
}
