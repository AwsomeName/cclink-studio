import { realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { machineWriteProtected } from './machine-access'
import { resolveProjectedSymlinkTarget } from './projected-realpath'

export const MACHINE_BROWSE_PROTECTED = 'PROTECTED_PATH: Studio 自身数据目录不在工作台中浏览'

/** Shared by interactive access and snapshot recovery. Resolve the target anew on every use. */
export function machineBrowseGuard(protectedRoots: readonly string[]) {
  const roots = Promise.all(
    protectedRoots.map(async (root) => {
      const absolute = resolve(root)
      return [absolute, await realpath(absolute).catch(() => absolute)]
    }),
  ).then((paths) => ({ protectedRoots: paths.flat() }))
  return async (path: string): Promise<string> => {
    if (!isAbsolute(path)) throw Error('请提供本机绝对路径')
    const grant = await roots
    const absolute = resolve(path)
    if (machineWriteProtected(grant, absolute)) throw Error(MACHINE_BROWSE_PROTECTED)
    const canonical = await realpath(absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return resolveProjectedSymlinkTarget(absolute)
    })
    if (machineWriteProtected(grant, canonical)) throw Error(MACHINE_BROWSE_PROTECTED)
    return canonical
  }
}
