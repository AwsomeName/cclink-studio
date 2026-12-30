import { guardAgentCommand } from '../tools/space-source-protection'
import { hostEnvironmentForAgent } from '../../hosts/host-agent-exposure'
import { killWindowsProcessTree } from '../runtime/windows-agent-cli'
import { spawn } from 'node:child_process'

/** ADR 0055: a full-access Bot command runs like one typed into the user's own terminal. */
export const OWNER_SHELL_TIMEOUT_MS = 600_000
export const OWNER_SHELL_OUTPUT_BYTES = 262_144

/** Same shell and flags as the Studio terminal: zsh opens as login + interactive. */
export function ownerShellArgv(command: string, env: NodeJS.ProcessEnv = process.env): string[] {
  if (process.platform === 'win32')
    return [
      'powershell.exe',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      // 中文 Windows 默认输出 GBK，统一成 UTF-8，否则中文结果会乱码。
      '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);' + command,
    ]
  const shell = env.SHELL || '/bin/zsh'
  return [shell, ...(/(^|\/)zsh$/.test(shell) ? ['-l', '-i'] : ['-l']), '-c', command]
}

export function runOwnerShellCommand(
  command: string,
  cwd: string,
  signal?: AbortSignal,
  timeoutMs = OWNER_SHELL_TIMEOUT_MS,
  outputBytes = OWNER_SHELL_OUTPUT_BYTES,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return runOwnerArgv(ownerShellArgv(command), cwd, timeoutMs, signal, outputBytes, {
    ...process.env,
    ...hostEnvironmentForAgent(),
  })
}

/** Runs a fixed argv (no shell) with the same limits, used for host-side helper reads. */
export function runOwnerArgv(
  argv: string[],
  cwd: string,
  timeoutMs = OWNER_SHELL_TIMEOUT_MS,
  signal?: AbortSignal,
  outputBytes = OWNER_SHELL_OUTPUT_BYTES,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  signal?.throwIfAborted()
  const [program, ...args] = argv
  return new Promise((resolve, reject) => {
    const launch = guardAgentCommand(program, args)
    const child = spawn(launch.command, launch.args, {
      cwd,
      env,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let remaining = outputBytes
    let truncated = false
    const collect = (target: Buffer[], chunk: Buffer) => {
      if (!remaining) {
        truncated = true
        return
      }
      const bytes = chunk.subarray(0, remaining)
      if (bytes.length < chunk.length) truncated = true
      target.push(bytes)
      remaining -= bytes.length
    }
    child.stdout.on('data', (chunk: Buffer) => collect(stdout, chunk))
    child.stderr.on('data', (chunk: Buffer) => collect(stderr, chunk))
    let failure: Error | undefined
    const killGroup = () => {
      if (!child.pid) return
      try {
        if (process.platform === 'win32') killWindowsProcessTree(child)
        else process.kill(-child.pid, 'SIGKILL')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') failure ??= error as Error
      }
    }
    const abort = () => {
      failure = Error('Bot 命令已取消')
      killGroup()
    }
    const timer = setTimeout(() => {
      failure = Error(`Bot 命令运行超过 ${Math.round(timeoutMs / 60_000)} 分钟，已停止`)
      killGroup()
    }, timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    child.once('error', (error) => {
      failure ??= error
    })
    // A background child can keep a pipe open after the shell exits.
    child.once('exit', killGroup)
    child.once('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (failure) return reject(failure)
      const note = truncated ? `\n[输出超过 ${outputBytes / 1024} KiB，已截断]` : ''
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdout).toString() + (truncated && stdout.length ? note : ''),
        stderr: Buffer.concat(stderr).toString() + (truncated && !stdout.length ? note : ''),
      })
    })
  })
}
