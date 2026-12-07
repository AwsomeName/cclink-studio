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
 * What the user's login shell finds on its own PATH (Conda, Nix, a custom install). Nothing is
 * put ahead of that PATH: the known install places were already tried, and a damaged one there
 * must not hide a working copy the user's PATH points at.
 */
async function findWithShell(signal?: AbortSignal): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      '/bin/zsh',
      ['-lc', 'command -v FreeCADCmd || command -v freecadcmd || command -v FreeCAD'],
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
    return stdout.trim() || null
  } catch {
    return null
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
  const triedRoots = tried.map((path) => path.match(/^(.*?\.app)\//)?.[1] ?? path)
  const shellPath = await findWithShell(options.signal)
  let shellFailure: { path: string; problem: string } | null = null
  if (shellPath && (await canExecute(shellPath))) {
    const real = await realpath(shellPath).catch(() => shellPath)
    const alreadyTried = triedRoots.some((root) => real === root || real.startsWith(`${root}/`))
    if (!alreadyTried) {
      const shell = await firstRunnableCopy([shellPath], freeCadVersion, check)
      if (shell?.problem === null) {
        return {
          kind: 'local-freecad',
          available: true,
          path: shellPath,
          version: shell.version || undefined,
          source: 'shell-path',
        }
      }
      if (shell) shellFailure = { path: shellPath, problem: shell.problem }
    }
  }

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
