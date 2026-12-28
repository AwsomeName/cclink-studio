import { sourceDenyRules } from '../tools/space-source-protection'
import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { macCredentialDenyRules, macCredentialPaths } from '../runtime/claude-process-launch'
import type { CommandScope } from './owner-command-sandbox'
import { ownerCommandFilesystem } from './owner-command-sandbox'

// Use the same resolved grants as command/exec. Seatbelt evaluates the last matching
// rule, including explicit read-only exceptions inside the desk's affair directory.
export function macOwnerCommandPolicy(
  authority: Pick<CommandScope, 'cwd' | 'writable' | 'protected' | 'deskFiles'>,
  env: NodeJS.ProcessEnv,
  gateRelayPort?: number,
) {
  if (
    gateRelayPort !== undefined &&
    (!Number.isInteger(gateRelayPort) || gateRelayPort < 1 || gateRelayPort > 65535)
  )
    throw Error('无效的门禁中继端口')
  // /usr/bin/python3 is an xcrun launcher. Use the installed developer runtime
  // directly, so Python does not need developer-service IPC inside the sandbox.
  const path = [
    ...new Set([
      ...(env.PATH ?? '').split(delimiter).filter(isAbsolute),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
    ]),
  ]
  try {
    const python = realpathSync('/var/db/xcode_select_link/usr/bin/python3')
    path.splice(path.indexOf('/usr/bin'), 0, dirname(python))
  } catch {
    /* The developer runtime is optional. */
  }
  const runtimeRoots = [
    '/bin',
    '/usr/bin',
    '/usr/lib',
    '/usr/share',
    '/System',
    '/Library/Developer/CommandLineTools',
    '/Applications/Xcode.app/Contents/Developer',
    '/Library/Frameworks/Python.framework',
    '/opt/homebrew/Cellar',
    '/usr/local/Cellar',
  ]
  const rules = [
    '(version 1)',
    '(deny default file-link)',
    '(import "/System/Library/Sandbox/Profiles/system.sb")',
    '(allow process-fork process-exec sysctl-read file-read-metadata)',
    '(allow signal process-info* (target self))',
    ...runtimeRoots.map(
      (root) => `(allow file-read* file-map-executable (subpath ${JSON.stringify(root)}))`,
    ),
    '(allow file-read* (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom") (literal "/private/var/db/xcode_select_link"))',
    '(allow file-write-data (literal "/dev/null"))',
  ]
  // A standalone Node installation can live under the user's home. Grant the
  // executable itself, never its enclosing home or an arbitrary PATH directory.
  for (const program of ['node', 'python', 'python3']) {
    for (const dir of path) {
      try {
        const executable = realpathSync(join(dir, program))
        rules.push(
          '(allow file-read* file-map-executable (literal ' + JSON.stringify(executable) + '))',
        )
        break
      } catch {
        /* next PATH entry */
      }
    }
  }
  const entries = Object.entries(ownerCommandFilesystem(authority))
    .filter(([p]) => isAbsolute(p))
    .sort(([a], [b]) => a.length - b.length)
  const ancestors = new Set<string>()
  for (const [p, mode] of entries) {
    const target = '(subpath ' + JSON.stringify(p) + ')'
    if (mode !== 'deny') rules.push('(allow file-read* file-map-executable ' + target + ')')
    rules.push('(' + (mode === 'write' ? 'allow' : 'deny') + ' file-write* ' + target + ')')
    if (mode === 'deny') rules.push('(deny file-read* file-map-executable ' + target + ')')
  }
  const credentials = macCredentialPaths(env)
  for (const home of new Set([homedir(), env.HOME].filter((p): p is string => !!p))) {
    for (const name of ['.codex', '.aws', '.ssh', '.gnupg', '.config/gh'])
      credentials.push(join(home, name))
  }
  for (const p of [env.CODEX_HOME, env.CLAUDE_CONFIG_DIR]) {
    if (p && isAbsolute(p)) {
      credentials.push(p)
      try {
        credentials.push(realpathSync(p))
      } catch {
        /* also protect missing paths */
      }
    }
  }
  rules.push(
    ...macCredentialDenyRules([...new Set(credentials)]),
    // Network is denied below, so the TLS trust lookup is not needed in this sandbox.
    '(deny mach-lookup (global-name "com.apple.SecurityServer"))',
    '(deny network*)',
    // The relay owns only the IPv4 loopback socket. An unrelated IPv6
    // service may be listening on the very same port.
    ...(gateRelayPort !== undefined
      ? [
          '(allow signal (target children))',
          '(allow file-read* (literal "/private/etc/hosts"))',
          `(allow network-outbound (remote tcp "localhost:${gateRelayPort}"))`,
          '(deny network-outbound (remote tcp6))',
        ]
      : []),
  )
  // Moving a parent also moves every protected entry beneath it.
  for (const p of [...entries.map(([p]) => p), ...credentials]) {
    for (let ancestor = p; !ancestors.has(ancestor); ancestor = dirname(ancestor))
      ancestors.add(ancestor)
  }
  for (const p of ancestors)
    rules.push('(deny file-write-unlink (literal ' + JSON.stringify(p) + '))')
  return {
    profile: [...rules, ...sourceDenyRules()].join('\n'),
    cwd: authority.cwd,
    env: { HOME: homedir(), PATH: path.join(delimiter), LANG: 'en_US.UTF-8' },
  }
}

export function macOwnerShell(command: string) {
  return [
    '/bin/bash',
    '--noprofile',
    '--norc',
    '-c',
    'if ! command -v python >/dev/null; then python() { command python3 "$@"; }; fi\n' + command,
  ]
}

export const macOwnerCommandUnavailable =
  'macOS 未能加载本轮命令沙箱或凭证保护策略，命令已停用。请停止重试，可继续使用本轮开放的文件工具。'

export class MacOwnerSandboxLaunchError extends Error {
  constructor() {
    super(macOwnerCommandUnavailable)
  }
}

export function runMacOwnerCommand(
  policy: ReturnType<typeof macOwnerCommandPolicy>,
  argv: string[],
  signal?: AbortSignal,
  timeoutMs = 50_000,
  capture: 'head' | 'tail' = 'head',
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    // Only this fixed shell sees fd 3. Its marker distinguishes a failed launcher
    // from a user program returning the same exit code or printing sandbox errors.
    const launch = () =>
      spawn(
        '/usr/bin/sandbox-exec',
        [
          '-p',
          policy.profile,
          '/bin/sh',
          '-c',
          'printf 1 >&3 || exit 1; exec 3>&-; exec "$@"',
          'studio-guarded-command',
          ...argv,
        ],
        {
          cwd: policy.cwd,
          env: policy.env,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe', 'pipe'] as const,
        },
      )
    let child: ReturnType<typeof launch>
    try {
      child = launch()
    } catch {
      reject(new MacOwnerSandboxLaunchError())
      return
    }
    let started = false
    child.stdio[3]!.on('data', (chunk: Buffer) => {
      started ||= chunk.toString() === '1'
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let remaining = 32_768
    const collect = (target: Buffer[], chunk: Buffer) => {
      if (capture === 'tail') {
        // A long test log often prints its actionable failure only at the end.
        const end = chunk.subarray(-16384)
        target[0] = target.length ? Buffer.concat([target[0], end]).subarray(-16384) : end
        return
      }
      if (!remaining) return
      const bytes = chunk.subarray(0, remaining)
      target.push(bytes)
      remaining -= bytes.length
    }
    child.stdout!.on('data', (chunk: Buffer) => collect(stdout, chunk))
    child.stderr!.on('data', (chunk: Buffer) => collect(stderr, chunk))
    let failure: Error | undefined
    const killGroup = () => {
      if (!child.pid) return
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') failure = error as Error
      }
    }
    const abort = () => {
      failure = Error('Bot 命令已取消')
      killGroup()
    }
    const timer = setTimeout(() => {
      failure = Error('Bot 命令运行超时')
      killGroup()
    }, timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    child.once('error', () => {
      failure ??= new MacOwnerSandboxLaunchError()
    })
    // A background child can keep a pipe open after the shell exits.
    child.once('exit', killGroup)
    child.once('close', (code, killed) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (failure) reject(failure)
      else if (!started) reject(new MacOwnerSandboxLaunchError())
      else if (killed) reject(Error('Bot 命令被中断：' + killed))
      else
        resolve({
          exitCode: code ?? 1,
          stdout: Buffer.concat(stdout).toString(),
          stderr: Buffer.concat(stderr).toString(),
        })
    })
  })
}
