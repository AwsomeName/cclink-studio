import { guardAgentCommand } from '../tools/space-source-protection'
import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ClaudeSpawnedProcess, ClaudeSpawnOptions } from './claude-transport-types'

export function macCredentialPaths(env: NodeJS.ProcessEnv): string[] {
  const homes = new Set(
    [homedir(), env.HOME]
      .filter((path): path is string => Boolean(path))
      .map((path) => {
        try {
          return realpathSync(path)
        } catch {
          return path
        }
      }),
  )
  const protectedPaths = ['/Library/Keychains']
  for (const home of homes) {
    protectedPaths.push(
      join(home, 'Library', 'Keychains'),
      join(home, 'Library', 'Application Support', 'Claude'),
      join(home, '.claude'),
      join(home, '.claude.json'),
    )
  }
  return protectedPaths
}

/**
 * Do not deny com.apple.SecurityServer here: macOS HTTPS certificate trust evaluation needs it,
 * so blocking it breaks every network request of processes that use the system TLS stack
 * (ADR 0050). Offline sandboxes that also deny network may add it themselves.
 */
export function macCredentialDenyRules(protectedPaths: string[]): string[] {
  return [
    // The private no-op credential probe can run; the system utility cannot.
    '(deny process-exec (literal "/usr/bin/security"))',
    '(deny mach-lookup (global-name-regex #"^com\\.apple\\.(securityd|secd)(\\.|$)"))',
    `(deny file-read* file-write* ${protectedPaths.map((path) => `(subpath ${JSON.stringify(path)})`).join(' ')})`,
  ]
}

/** macOS credentials must remain inaccessible to the child and all descendants. */
export function claudeProcessCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): { command: string; args: string[] } {
  if (process.platform !== 'darwin') return { command, args }
  const profile = [
    '(version 1)',
    '(allow default)',
    ...macCredentialDenyRules(macCredentialPaths(env)),
  ].join('\n')
  return { command: '/usr/bin/sandbox-exec', args: ['-p', profile, command, ...args] }
}

export function applySandboxDenyRules(
  command: string,
  args: readonly string[],
  denyRules?: readonly string[],
): { command: string; args: string[] } {
  if (!denyRules?.length) return { command, args: [...args] }
  if (process.platform !== 'darwin') {
    throw new Error('当前系统无法隔离空间源码，已阻止直接执行 Agent 命令')
  }
  const rules = denyRules.join('\n')
  // Merge into an existing Seatbelt profile. Nested sandbox-exec launches fail on macOS.
  if (command === '/usr/bin/sandbox-exec' && args[0] === '-p' && typeof args[1] === 'string') {
    return { command, args: ['-p', `${args[1]}\n${rules}`, ...args.slice(2)] }
  }
  return {
    command: '/usr/bin/sandbox-exec',
    args: ['-p', `(version 1)\n(allow default)\n${rules}`, command, ...args],
  }
}

export function spawnClaudeProcess(
  options: ClaudeSpawnOptions,
  onStderr?: (data: string) => void,
  extraSandboxDenyRules?: readonly string[],
): ClaudeSpawnedProcess {
  const launch = claudeProcessCommand(options.command, options.args, options.env)
  return spawnOwnLoginClaudeProcess({ ...options, ...launch }, onStderr, extraSandboxDenyRules)
}

export function spawnOwnLoginClaudeProcess(
  options: ClaudeSpawnOptions,
  onStderr?: (data: string) => void,
  extraSandboxDenyRules?: readonly string[],
): ClaudeSpawnedProcess {
  const guarded = guardAgentCommand(options.command, options.args)
  const launch = applySandboxDenyRules(guarded.command, guarded.args, extraSandboxDenyRules)
  const child = spawn(launch.command, launch.args, {
    cwd: options.cwd,
    env: options.env,
    signal: options.signal,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (data: string) => onStderr?.(data))
  return child
}
