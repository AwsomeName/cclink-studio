import { execFile, type ChildProcess } from 'node:child_process'
import { delimiter, join } from 'node:path'

/**
 * Windows 上 npm 安装的 CLI 入口是 .cmd，Node 不能在无 shell 时直接启动它。
 * 官方包内都带真正的 .exe，因此从 PATH 和 npm 全局目录推出 .exe 的位置。
 */
function searchDirectories(env: NodeJS.ProcessEnv): string[] {
  const path = env.PATH ?? env.Path ?? ''
  const directories = path
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
  // 刚装完 CLI、Studio 尚未重启时，进程的 PATH 里可能还没有 npm 全局目录。
  if (env.APPDATA) directories.push(join(env.APPDATA, 'npm'))
  return [...new Set(directories)]
}

export function windowsCodexCandidates(
  env: NodeJS.ProcessEnv = process.env,
  arch: string = process.arch,
): string[] {
  const [name, target] =
    arch === 'arm64'
      ? ['codex-win32-arm64', 'aarch64-pc-windows-msvc']
      : ['codex-win32-x64', 'x86_64-pc-windows-msvc']
  const executable = join('vendor', target, 'bin', 'codex.exe')
  const directories = searchDirectories(env)
  return [
    ...directories.map((directory) => join(directory, 'codex.exe')),
    ...directories.flatMap((directory) => {
      const scope = join(directory, 'node_modules', '@openai')
      return [
        join(scope, 'codex', 'node_modules', '@openai', name, executable),
        join(scope, name, executable),
        join(scope, 'codex', executable),
      ]
    }),
  ]
}

export function windowsClaudeCandidates(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const directories = searchDirectories(env)
  return [
    join(home, '.local', 'bin', 'claude.exe'),
    ...directories.map((directory) => join(directory, 'claude.exe')),
    ...directories.map((directory) =>
      join(directory, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
    ),
  ]
}

/** Windows 没有进程组信号，用 taskkill 结束整棵进程树；必须在父进程退出前调用。 */
export function killWindowsProcessTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
  execFile(
    taskkill,
    ['/PID', String(child.pid), '/T', '/F'],
    { windowsHide: true, timeout: 5_000 },
    (error) => {
      if (error && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    },
  )
}
