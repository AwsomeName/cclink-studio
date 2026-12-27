import { sourceDenyRules } from '../tools/space-source-protection'
import { spawn } from 'node:child_process'
import { lstat } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { macCredentialDenyRules, macCredentialPaths } from '../runtime/claude-process-launch'
import type { OwnerToolAuthority } from '../tools/owner-tool-policy'
import { ownerCommandFilesystem } from './owner-command-sandbox'

// Use the same resolved grants as command/exec. Seatbelt evaluates the last matching
// rule, including explicit read-only exceptions inside the desk's affair directory.
export function macOwnerCommandPolicy(
  authority: Pick<OwnerToolAuthority, 'cwd' | 'writable' | 'protected' | 'deskFiles'>,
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

/** Codex 0.174's restricted filesystem helper also nests Seatbelt while discovering
 * project instructions. Read the desk root's instructions with the same OS boundary
 * and include them at user-message priority. No project code runs during discovery. */
export async function macDeskProjectInstructions(
  cwd: string,
  config: Record<string, unknown>,
  run: (argv: string[]) => Promise<{ exitCode: number; stdout: string }>,
) {
  const limit =
    typeof config.project_doc_max_bytes === 'number'
      ? Math.min(32_768, Math.max(0, Math.trunc(config.project_doc_max_bytes)))
      : 32_768
  if (!limit) return ''
  const fallbacks = Array.isArray(config.project_doc_fallback_filenames)
    ? config.project_doc_fallback_filenames.filter(
        (n): n is string => typeof n === 'string' && !!n && n === basename(n) && !n.includes('\0'),
      )
    : []
  const names = ['AGENTS.override.md', 'AGENTS.md', ...fallbacks]
  const result = await run([
    '/bin/sh',
    '-c',
    'limit=$1; shift; for name do if [ -f "./$name" ] && [ -s "./$name" ]; then exec /usr/bin/head -c "$limit" "./$name"; fi; done; exit 0',
    'studio-project-instructions',
    String(limit),
    ...names,
  ]).catch(async (error) => {
    if (!(error instanceof MacOwnerSandboxLaunchError)) throw error
    // A desk without instructions can still chat and use its file tools. Never
    // read project content outside the credential guard to recover from failure.
    for (const name of names) {
      try {
        await lstat(join(cwd, name))
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') continue
      }
      throw Error(
        'macOS 无法在凭证保护下读取此项目的 Bot 指令，本轮会话已停止。请在系统沙箱恢复后重试。',
      )
    }
    return { exitCode: 0, stdout: '' }
  })
  if (result.exitCode !== 0) throw Error('无法在本轮 Bot 沙箱中读取项目指令')
  return result.stdout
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

/** Shared by the probe, desk instruction reader and every invocation in this turn. */
export function createMacOwnerCommandRunner(authority: OwnerToolAuthority, signal: AbortSignal) {
  const policy = macOwnerCommandPolicy(authority, process.env)
  const status: { unavailableReason?: string } = {}
  const run = async (argv: string[], timeoutMs: number, callSignal?: AbortSignal) => {
    if (status.unavailableReason) throw new MacOwnerSandboxLaunchError()
    try {
      return await runMacOwnerCommand(
        policy,
        argv,
        callSignal ? AbortSignal.any([signal, callSignal]) : signal,
        timeoutMs,
      )
    } catch (error) {
      if (error instanceof MacOwnerSandboxLaunchError) status.unavailableReason = error.message
      throw error
    }
  }
  return { status, run }
}

// Host capability only. Each real turn still verifies its own grants and credential boundary.
export async function ownerSandboxStatus(): Promise<
  import('../../../shared/ipc/owner-profile').OwnerSandboxStatus
> {
  if (process.platform !== 'darwin') return 'non-macos'
  try {
    const policy = macOwnerCommandPolicy({ cwd: '/', writable: [], protected: [] }, process.env)
    const probe = await runMacOwnerCommand(policy, ['/usr/bin/true'], undefined, 5000)
    return probe.exitCode === 0 ? 'available' : 'unavailable'
  } catch {
    return 'unavailable'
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
