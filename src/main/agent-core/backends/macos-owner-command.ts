import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { macCredentialDenyRules, macCredentialPaths } from '../runtime/claude-process-launch'
import type { OwnerToolAuthority } from '../tools/owner-tool-policy'
import { ownerCommandFilesystem } from './owner-command-sandbox'

// Use the same resolved grants as command/exec. Seatbelt evaluates the last matching
// rule, including explicit read-only exceptions inside the desk's affair directory.
export function macOwnerCommandPolicy(authority: OwnerToolAuthority, env: NodeJS.ProcessEnv) {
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
  rules.push(...macCredentialDenyRules([...new Set(credentials)]), '(deny network*)')
  // Moving a parent also moves every protected entry beneath it.
  for (const p of [...entries.map(([p]) => p), ...credentials]) {
    for (let ancestor = p; !ancestors.has(ancestor); ancestor = dirname(ancestor))
      ancestors.add(ancestor)
  }
  for (const p of ancestors)
    rules.push('(deny file-write-unlink (literal ' + JSON.stringify(p) + '))')
  return {
    profile: rules.join('\n'),
    cwd: authority.cwd,
    env: { HOME: homedir(), PATH: path.join(delimiter), LANG: 'en_US.UTF-8' },
  }
}

/** Codex 0.174's restricted filesystem helper also nests Seatbelt while discovering
 * project instructions. Read the desk root's instructions with the same OS boundary
 * and include them at user-message priority. No project code runs during discovery. */
export async function macDeskProjectInstructions(
  policy: ReturnType<typeof macOwnerCommandPolicy>,
  config: Record<string, unknown>,
  signal?: AbortSignal,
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
  const result = await runMacOwnerCommand(
    policy,
    [
      '/bin/sh',
      '-c',
      'limit=$1; shift; for name do if [ -f "./$name" ] && [ -s "./$name" ]; then exec /usr/bin/head -c "$limit" "./$name"; fi; done; exit 0',
      'studio-project-instructions',
      String(limit),
      'AGENTS.override.md',
      'AGENTS.md',
      ...fallbacks,
    ],
    signal,
    5000,
  )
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

export function runMacOwnerCommand(
  policy: ReturnType<typeof macOwnerCommandPolicy>,
  argv: string[],
  signal?: AbortSignal,
  timeoutMs = 50_000,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/sandbox-exec', ['-p', policy.profile, ...argv], {
      cwd: policy.cwd,
      env: policy.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let remaining = 32_768
    const collect = (target: Buffer[], chunk: Buffer) => {
      if (!remaining) return
      const bytes = chunk.subarray(0, remaining)
      target.push(bytes)
      remaining -= bytes.length
    }
    child.stdout.on('data', (chunk: Buffer) => collect(stdout, chunk))
    child.stderr.on('data', (chunk: Buffer) => collect(stderr, chunk))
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
    child.once('error', (error) => {
      failure = error
    })
    // A background child can keep a pipe open after the shell exits.
    child.once('exit', killGroup)
    child.once('close', (code, killed) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (failure || killed) reject(failure ?? Error('Bot 命令被中断：' + killed))
      else
        resolve({
          exitCode: code ?? 1,
          stdout: Buffer.concat(stdout).toString(),
          stderr: Buffer.concat(stderr).toString(),
        })
    })
  })
}
