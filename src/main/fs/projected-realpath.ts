import { lstat, readlink, realpath } from 'node:fs/promises'
import { dirname, parse, relative, resolve, sep } from 'node:path'

export async function resolveProjectedSymlinkTarget(candidate: string, depth = 0): Promise<string> {
  if (depth > 16) throw new Error('符号链接层级过深')

  const absolute = resolve(candidate)
  const root = parse(absolute).root
  const segments = relative(root, absolute).split(sep).filter(Boolean)
  let projected = root
  for (let index = 0; index < segments.length; index += 1) {
    projected = resolve(projected, segments[index])
    try {
      const entry = await lstat(projected)
      if (!entry.isSymbolicLink()) continue
      const linkTarget = await readlink(projected)
      return resolveProjectedSymlinkTarget(
        resolve(dirname(projected), linkTarget, ...segments.slice(index + 1)),
        depth + 1,
      )
    } catch (error) {
      if (isMissingPathError(error)) {
        return resolve(await realpath(dirname(projected)), ...segments.slice(index))
      }
      throw error
    }
  }
  return realpath(projected)
}

function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT'
  )
}
