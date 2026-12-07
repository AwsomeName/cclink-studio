import { access, constants } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** `kicad-cli` from the official app (system or personal Applications), Homebrew, or Linux. */
export function kicadCliCandidates(): string[] {
  const inside = 'KiCad/KiCad.app/Contents/MacOS/kicad-cli'
  return [
    join('/Applications', inside),
    join(homedir(), 'Applications', inside),
    '/opt/homebrew/bin/kicad-cli',
    '/usr/local/bin/kicad-cli',
    '/usr/bin/kicad-cli',
  ]
}

/** Every executable `kicad-cli` on this machine, in lookup order. */
export async function installedKicadClis(candidates = kicadCliCandidates()): Promise<string[]> {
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

export type KicadCliResolution =
  | { path: string; version: string; problem: null }
  | { path: string; version: null; problem: string }

/**
 * The first `kicad-cli` that actually runs, so a damaged copy in /Applications never hides a
 * working one elsewhere (such as the one-click install in ~/Applications). When none runs, the
 * first copy found and why it failed; `null` when there is none at all. The settings card and
 * the KiCad viewer both use this, so they always agree. `installed` defaults to
 * {@link installedKicadClis}.
 */
export async function resolveKicadCli(
  version: (cli: string) => Promise<string>,
  installed?: string[],
): Promise<KicadCliResolution | null> {
  installed ??= await installedKicadClis()
  let firstFailure: { path: string; problem: string } | null = null
  for (const cli of installed) {
    try {
      return { path: cli, version: await version(cli), problem: null }
    } catch (error) {
      firstFailure ??= {
        path: cli,
        problem: error instanceof Error ? error.message : String(error),
      }
    }
  }
  return firstFailure && { ...firstFailure, version: null }
}
