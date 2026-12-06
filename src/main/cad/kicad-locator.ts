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
