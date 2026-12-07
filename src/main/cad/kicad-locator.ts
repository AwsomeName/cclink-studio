import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  executableCandidates,
  firstRunnableCopy,
  type CopyVersion,
  type RunnableCopy,
  type RunnableCopyCache,
} from './runnable-copy'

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
export function installedKicadClis(candidates = kicadCliCandidates()): Promise<string[]> {
  return executableCandidates(candidates)
}

export type KicadCliResolution = RunnableCopy

/**
 * The first `kicad-cli` that actually runs; see `firstRunnableCopy`. The settings card and the
 * KiCad viewer both use this, so they agree. `installed` defaults to {@link installedKicadClis}.
 */
export async function resolveKicadCli(
  version: CopyVersion,
  options: { installed?: string[]; signal?: AbortSignal; cache?: RunnableCopyCache } = {},
): Promise<KicadCliResolution | null> {
  return firstRunnableCopy(options.installed ?? (await installedKicadClis()), version, options)
}
