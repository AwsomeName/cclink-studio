import { constants } from 'node:fs'
import { access } from 'node:fs/promises'

export type RunnableCopy =
  | { path: string; version: string; problem: null }
  | { path: string; version: null; problem: string }

/** Candidates that exist and are executable, in lookup order. */
export async function executableCandidates(candidates: string[]): Promise<string[]> {
  const found: string[] = []
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      found.push(candidate)
    } catch {
      // Not here.
    }
  }
  return found
}

/**
 * The first installed copy that actually runs (`version` resolves), so a damaged copy earlier in
 * the lookup order never hides a working one, such as a one-click install in ~/Applications.
 * When none runs, the first copy and why it failed; `null` when nothing is installed.
 */
export async function firstRunnableCopy(
  installed: string[],
  version: (path: string) => Promise<string>,
): Promise<RunnableCopy | null> {
  let firstFailure: { path: string; problem: string } | null = null
  for (const path of installed) {
    try {
      return { path, version: await version(path), problem: null }
    } catch (error) {
      firstFailure ??= { path, problem: error instanceof Error ? error.message : String(error) }
    }
  }
  return firstFailure && { ...firstFailure, version: null }
}
