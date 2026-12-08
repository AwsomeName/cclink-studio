import { constants } from 'node:fs'
import { access, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { CadBackendStatus, CadConversionError } from '../../shared/ipc/cad'
import {
  COPY_CHECK_TIMEOUT_MS,
  executableCandidates,
  firstRunnableCopy,
  RunnableCopyCache,
  type CopyVersion,
} from './runnable-copy'

const execFileAsync = promisify(execFile)

/** Inside one FreeCAD.app, the headless binaries Studio runs with `-c`, GUI binary last. */
const APP_BINARIES = [
  'Contents/Resources/bin/freecadcmd',
  'Contents/Resources/bin/FreeCADCmd',
  'Contents/MacOS/FreeCADCmd',
  'Contents/MacOS/FreeCAD',
]

/**
 * Each place FreeCAD may be installed, as a list of binaries in preference order. Only one binary
 * per place is tried, so a damaged FreeCAD.app is run once, not once per binary inside it.
 */
function knownFreeCadPlaces(): string[][] {
  return [
    ...['/Applications', join(homedir(), 'Applications')].map((root) =>
      APP_BINARIES.map((binary) => join(root, 'FreeCAD.app', binary)),
    ),
    ['/opt/homebrew/bin/FreeCADCmd', '/opt/homebrew/bin/freecadcmd'],
    ['/usr/local/bin/FreeCADCmd', '/usr/local/bin/freecadcmd'],
  ]
}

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

/**
 * Every FreeCAD binary on the user's login-shell PATH (Conda, Nix, a custom install), in PATH
 * order, headless binaries first. All matches are returned, not just the first, so a damaged
 * Homebrew copy early in PATH does not hide a working one later. Nothing is put ahead of that
 * PATH: the known install places were already tried.
 */
async function findWithShell(signal?: AbortSignal): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(
      '/bin/zsh',
      // `whence -pa` lists each name's matches in every PATH directory; `true` keeps the exit
      // status clean when some names are missing.
      ['-lc', 'whence -pa FreeCADCmd freecadcmd FreeCAD; true'],
      {
        timeout: 5000,
        killSignal: 'SIGKILL',
        signal,
        env: {
          ...process.env,
          PATH: [process.env.PATH ?? '', `${homedir()}/.local/bin`].join(delimiter),
        },
      },
    )
    return stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('/'))
      .slice(0, 16)
  } catch {
    return []
  }
}

/**
 * Rejects when the copy can't run or exits non-zero; resolves to the bounded `FreeCAD …` version
 * line, or '' when it prints none (other output may carry environment noise and is dropped).
 */
const freeCadVersion: CopyVersion = async (path, signal) => {
  const { stdout, stderr } = await execFileAsync(path, ['--version'], {
    timeout: COPY_CHECK_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    signal,
  })
  return (
    `${stdout}\n${stderr}`
      .split('\n')
      .map((line) => line.trim())
      .find((line) => /^FreeCAD(?:Cmd)?\s/i.test(line))
      ?.slice(0, 256) ?? ''
  )
}

/** Conversions and modelling check at most every 30 s; the settings card checks afresh. */
const featureCache = new RunnableCopyCache()

function notFoundError(detail?: string): CadConversionError {
  return {
    code: 'backend-not-found',
    message: '未找到可用的 FreeCAD/FreeCADCmd。',
    detail,
    retryable: true,
  }
}

function cannotRunError(problem: string): CadConversionError {
  return {
    code: 'backend-not-found',
    message: '找到了 FreeCAD，但它无法运行。',
    detail: `可能没装完整；点一键安装即可换上一份能用的。${problem.split('\n')[0].slice(0, 200)}`,
    retryable: true,
  }
}

export interface DetectFreeCadOptions {
  signal?: AbortSignal
  /** Skip the 30 s memory of earlier checks (the settings card always does). */
  fresh?: boolean
}

/**
 * The first FreeCAD that runs: the configured path when there is one, otherwise the known
 * install places in order, then the login shell's PATH. A damaged copy never hides a working one
 * later in that order; when none runs, the first damaged copy is reported as unusable.
 */
export async function detectFreeCad(
  configuredPath?: string,
  options: DetectFreeCadOptions = {},
): Promise<CadBackendStatus> {
  const check = { signal: options.signal, cache: options.fresh ? undefined : featureCache }
  const configured = configuredPath?.trim()
  if (configured) {
    const path = expandHome(configured)
    if (!(await canExecute(path))) {
      return {
        kind: 'local-freecad',
        available: false,
        path,
        source: 'configured',
        error: notFoundError(`配置的 FreeCAD 路径不可执行或不存在: ${path}`),
      }
    }
    const copy = await firstRunnableCopy([path], freeCadVersion, check)
    if (copy?.problem === null) {
      return {
        kind: 'local-freecad',
        available: true,
        path,
        version: copy.version || undefined,
        source: 'configured',
      }
    }
    return {
      kind: 'local-freecad',
      available: false,
      path,
      source: 'configured',
      error: cannotRunError(copy?.problem ?? ''),
    }
  }

  const places: string[] = []
  for (const binaries of knownFreeCadPlaces()) {
    const [first] = await executableCandidates(binaries)
    if (first) places.push(first)
  }
  const known = await firstRunnableCopy(await executableCandidates(places), freeCadVersion, check)
  if (known?.problem === null) {
    return {
      kind: 'local-freecad',
      available: true,
      path: known.path,
      version: known.version || undefined,
      source: 'known-path',
    }
  }

  // Conda, Nix or a custom PATH can still provide a working FreeCADCmd. Skip anything inside a
  // place already tried, so a damaged FreeCAD.app is not run a second time through another binary.
  const tried = await Promise.all(places.map((place) => realpath(place).catch(() => place)))
  const appRoot = (path: string): string => path.match(/^(.*?\.app)\//)?.[1] ?? path
  // Also one binary per FreeCAD.app found on PATH, so a damaged app there is run only once.
  const triedRoots = tried.map(appRoot)
  const shellPaths: string[] = []
  for (const path of await executableCandidates(await findWithShell(options.signal))) {
    const real = await realpath(path).catch(() => path)
    if (triedRoots.some((root) => real === root || real.startsWith(`${root}/`))) continue
    triedRoots.push(appRoot(real))
    shellPaths.push(path)
  }
  const shell = await firstRunnableCopy(shellPaths, freeCadVersion, check)
  if (shell?.problem === null) {
    return {
      kind: 'local-freecad',
      available: true,
      path: shell.path,
      version: shell.version || undefined,
      source: 'shell-path',
    }
  }
  const shellFailure = shell ? { path: shell.path, problem: shell.problem } : null

  const damaged =
    known?.problem != null ? { path: known.path, problem: known.problem } : shellFailure
  if (damaged) {
    return {
      kind: 'local-freecad',
      available: false,
      path: damaged.path,
      source: known ? 'known-path' : 'shell-path',
      error: cannotRunError(damaged.problem),
    }
  }
  return {
    kind: 'local-freecad',
    available: false,
    source: 'not-found',
    error: notFoundError(
      '请安装 FreeCAD，或在设置页手动填写 FreeCADCmd / FreeCAD 可执行文件路径。',
    ),
  }
}
