import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  executableCandidates,
  firstOutputLine,
  firstRunnableCopy,
  RunnableCopyCache,
  type CopyVersion,
  type RunnableCopy,
} from './runnable-copy'

export function blenderCandidates(): string[] {
  return [
    '/Applications/Blender.app/Contents/MacOS/Blender',
    join(homedir(), 'Applications/Blender.app/Contents/MacOS/Blender'),
    '/opt/homebrew/bin/blender',
    '/usr/local/bin/blender',
    '/usr/bin/blender',
  ]
}

const blenderVersion: CopyVersion = async (path, signal) =>
  (await firstOutputLine(path, ['--version'], signal)) || '未知版本'

/** Modelling checks at most every 30 s; the settings card always checks afresh. */
const modellingCache = new RunnableCopyCache()

/**
 * The first Blender that runs, so a damaged copy in /Applications never hides a working one in
 * ~/Applications. The settings card and product-shape modelling both use this.
 */
export async function resolveBlender(
  options: {
    signal?: AbortSignal
    fresh?: boolean
    installed?: string[]
    version?: CopyVersion
  } = {},
): Promise<RunnableCopy | null> {
  return firstRunnableCopy(
    options.installed ?? (await executableCandidates(blenderCandidates())),
    options.version ?? blenderVersion,
    { signal: options.signal, cache: options.fresh ? undefined : modellingCache },
  )
}
