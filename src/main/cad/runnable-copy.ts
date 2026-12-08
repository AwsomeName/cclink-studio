import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, realpath } from 'node:fs/promises'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * Per copy. A warm Blender or KiCad answers in about a second, and a damaged one fails at once,
 * but the first launch of a freshly copied KiCad (macOS scanning its 5 GB bundle) measured 14.6 s;
 * the external-tools probe allows 100 s, so a hung copy still leaves room for the next one.
 */
export const COPY_CHECK_TIMEOUT_MS = 40_000

export type RunnableCopy =
  | { path: string; version: string; problem: null }
  | { path: string; version: null; problem: string }

export type CopyVersion = (path: string, signal?: AbortSignal) => Promise<string>

/**
 * Candidates that exist and are executable, in lookup order. Paths that resolve to the same file
 * (case-insensitive APFS, Homebrew links) are kept once, so a damaged copy is never run twice.
 */
export async function executableCandidates(candidates: string[]): Promise<string[]> {
  const found: string[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      const real = await realpath(candidate)
      if (seen.has(real)) continue
      seen.add(real)
      found.push(candidate)
    } catch {
      // Not here.
    }
  }
  return found
}

let generation = 0

/** Drops every remembered check, e.g. after a one-click install or uninstall changed a copy. */
export function forgetRunnableCopies(): void {
  generation += 1
}

/**
 * Short-lived memory of which copies ran, so switching layers or repeating a modelling step does
 * not relaunch a damaged copy each time. It only saves work: the external-tools probe always
 * checks afresh, and anything older than the TTL is checked again.
 */
export class RunnableCopyCache {
  private readonly entries = new Map<
    string,
    { at: number; generation: number; result: RunnableCopy }
  >()

  constructor(
    private readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  get(path: string): RunnableCopy | null {
    const entry = this.entries.get(path)
    if (!entry || entry.generation !== generation || this.now() - entry.at > this.ttlMs) return null
    return entry.result
  }

  set(path: string, result: RunnableCopy): void {
    this.entries.set(path, { at: this.now(), generation, result })
  }
}

/**
 * The first installed copy that actually runs (`version` resolves), so a damaged copy earlier in
 * the lookup order never hides a working one, such as a one-click install in ~/Applications.
 * When none runs, the first copy and why it failed; `null` when nothing is installed. Aborting
 * stops the search instead of marking the remaining copies as broken.
 */
export async function firstRunnableCopy(
  installed: string[],
  version: CopyVersion,
  options: { signal?: AbortSignal; cache?: RunnableCopyCache } = {},
): Promise<RunnableCopy | null> {
  const { signal, cache } = options
  let firstFailure: RunnableCopy | null = null
  for (const path of installed) {
    signal?.throwIfAborted()
    let result = cache?.get(path) ?? null
    if (!result) {
      try {
        result = { path, version: await version(path, signal), problem: null }
      } catch (error) {
        signal?.throwIfAborted()
        result = {
          path,
          version: null,
          problem: error instanceof Error ? error.message : String(error),
        }
      }
      cache?.set(path, result)
    }
    if (result.problem === null) return result
    firstFailure ??= result
  }
  return firstFailure
}

/** First non-empty output line of `<path> <args>`; rejects when it can't run or exits non-zero. */
export async function firstOutputLine(
  path: string,
  args: string[],
  signal?: AbortSignal,
  timeout = COPY_CHECK_TIMEOUT_MS,
): Promise<string> {
  const { stdout, stderr } = await execFileAsync(path, args, {
    timeout,
    killSignal: 'SIGKILL',
    signal,
  })
  return (
    `${stdout}\n${stderr}`
      .split('\n')
      .map((line) => line.trim())
      .find(Boolean) ?? ''
  )
}
