import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function blenderCandidates(): string[] {
  return [
    '/Applications/Blender.app/Contents/MacOS/Blender',
    join(homedir(), 'Applications/Blender.app/Contents/MacOS/Blender'),
    '/opt/homebrew/bin/blender',
    '/usr/local/bin/blender',
    '/usr/bin/blender',
  ]
}

export async function findBlenderExecutable(): Promise<string | null> {
  for (const candidate of blenderCandidates()) {
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      /* next installation */
    }
  }
  return null
}
