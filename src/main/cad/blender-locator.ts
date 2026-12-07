import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { executableCandidates, firstRunnableCopy, type RunnableCopy } from './runnable-copy'

const execFileAsync = promisify(execFile)

export function blenderCandidates(): string[] {
  return [
    '/Applications/Blender.app/Contents/MacOS/Blender',
    join(homedir(), 'Applications/Blender.app/Contents/MacOS/Blender'),
    '/opt/homebrew/bin/blender',
    '/usr/local/bin/blender',
    '/usr/bin/blender',
  ]
}

const versions = new Map<string, string>()

/** First line of `blender --version`; successes are remembered, failures retried next time. */
async function blenderVersion(path: string): Promise<string> {
  const known = versions.get(path)
  if (known) return known
  // A cold first launch (Gatekeeper, Python start-up) can take several seconds.
  const { stdout, stderr } = await execFileAsync(path, ['--version'], { timeout: 30_000 })
  const line =
    `${stdout}\n${stderr}`
      .split('\n')
      .map((text) => text.trim())
      .find(Boolean) ?? '未知版本'
  versions.set(path, line)
  return line
}

/**
 * The first Blender that runs, so a damaged copy in /Applications never hides a working one in
 * ~/Applications. The settings card and product-shape modelling both use this.
 */
export async function resolveBlender(
  installed?: string[],
  version: (path: string) => Promise<string> = blenderVersion,
): Promise<RunnableCopy | null> {
  return firstRunnableCopy(installed ?? (await executableCandidates(blenderCandidates())), version)
}

export async function findBlenderExecutable(): Promise<string | null> {
  const blender = await resolveBlender()
  return blender?.problem === null ? blender.path : null
}
