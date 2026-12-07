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

/** The first runnable `kicad-cli`; the settings card and the KiCad viewer both use this. */
export async function findKicadCli(candidates = kicadCliCandidates()): Promise<string | null> {
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      // Try the next place.
    }
  }
  return null
}
