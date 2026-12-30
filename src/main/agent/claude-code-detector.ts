import { constants } from 'node:fs'
import { access, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { windowsClaudeCandidates } from '../agent-core/runtime/windows-agent-cli'

const execFileAsync = promisify(execFile)

export interface ClaudeCodeStatus {
  installed: boolean
  path: string | null
  source: 'configured' | 'known-path' | 'shell-path' | 'spawn-path' | 'not-found'
  error?: string
}

const KNOWN_CLAUDE_PATHS =
  process.platform === 'win32'
    ? windowsClaudeCandidates(homedir())
    : [
        '/opt/homebrew/bin/claude',
        '/usr/local/bin/claude',
        `${homedir()}/.local/bin/claude`,
        `${homedir()}/.npm-global/bin/claude`,
      ]

function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/')) return `${homedir()}${path.slice(1)}`
  return path
}

async function canExecute(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function findWithShell(): Promise<string | null> {
  // Windows 的 PATH 已包含在候选路径里，也没有 zsh。
  if (process.platform === 'win32') return null
  try {
    const { stdout } = await execFileAsync('/bin/zsh', ['-lc', 'command -v claude'], {
      timeout: 5000,
      env: {
        ...process.env,
        PATH: [
          '/opt/homebrew/bin',
          '/usr/local/bin',
          `${homedir()}/.local/bin`,
          `${homedir()}/.npm-global/bin`,
          process.env.PATH ?? '',
        ].join(delimiter),
      },
    })
    return stdout.trim() || null
  } catch {
    return null
  }
}

export async function detectClaudeCode(configuredPath?: string): Promise<ClaudeCodeStatus> {
  const configured = configuredPath?.trim()
  if (configured) {
    const path = expandHome(configured)
    if (await canExecute(path)) {
      return { installed: true, path, source: 'configured' }
    }
    return {
      installed: false,
      path,
      source: 'configured',
      error: `配置的 Claude Code 路径不可用: ${path}`,
    }
  }

  for (const candidate of KNOWN_CLAUDE_PATHS) {
    if (await canExecute(candidate)) {
      return { installed: true, path: candidate, source: 'known-path' }
    }
  }

  const shellPath = await findWithShell()
  if (shellPath) {
    return { installed: true, path: shellPath, source: 'shell-path' }
  }

  return {
    installed: false,
    path: null,
    source: 'not-found',
    error: '未找到 Claude Code CLI。请安装 Claude Code，或在设置页手动填写 claude 路径。',
  }
}

export async function detectLocalClaudeForOwnLogin({
  home = homedir(),
  knownPaths = KNOWN_CLAUDE_PATHS.map((path) => path.replace(homedir() + '/', home + '/')),
  shellLookup = findWithShell,
}: {
  home?: string
  knownPaths?: string[]
  shellLookup?: () => Promise<string | null>
} = {}): Promise<ClaudeCodeStatus> {
  const executable = async (path: string) =>
    (await canExecute(path)) && (await stat(path).catch(() => null))?.isFile()
  for (const path of [...knownPaths, join(home, '.claude/local/claude')]) {
    if (await executable(path)) return { installed: true, path, source: 'known-path' }
  }
  const shellPath = await shellLookup()
  if (shellPath && (await executable(shellPath)))
    return { installed: true, path: shellPath, source: 'shell-path' }
  const root = join(home, 'Library/Application Support/Claude/claude-code')
  const versions = (await readdir(root).catch(() => [])).filter((v) => /^\d+\.\d+\.\d+$/.test(v))
  versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  for (const version of versions) {
    for (const hash of await readdir(join(root, version)).catch(() => [])) {
      const dir = join(root, version, hash)
      const path = join(dir, 'claude.app/Contents/MacOS/claude')
      if (
        (await stat(join(dir, '.verified')).catch(() => null))?.isFile() &&
        (await executable(path))
      )
        return { installed: true, path, source: 'known-path' }
    }
  }
  return {
    installed: false,
    path: null,
    source: 'not-found',
    error: '未找到本机 Claude Code。请安装 Claude Code 或 Claude 桌面版并登录。',
  }
}
