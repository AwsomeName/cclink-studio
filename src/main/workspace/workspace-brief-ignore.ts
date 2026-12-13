import { constants, lstatSync, unlinkSync } from 'node:fs'
import { open, realpath, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'

const rules = Buffer.from(
  '\n# CCLink Studio private workspace brief\n/.gitignore\n/workspace-brief.json\n/workspace-brief.json.*\n',
)
const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK

async function hasRules(file: FileHandle, size: number) {
  if (size < rules.length) return false
  const tail = Buffer.alloc(rules.length)
  const { bytesRead } = await file.read(tail, 0, tail.length, size - tail.length)
  return bytesRead === rules.length && tail.equals(rules)
}

// Only touch Studio's own trailing block. A pre-existing per-directory ignore
// file keeps its original bytes; the repository root ignore file is never edited.
export async function privateBriefRules(
  root: string,
  action: 'inspect' | 'install' | 'release',
): Promise<boolean> {
  const dir = join(root, '.cclink-studio')
  if ((await realpath(dir).catch(() => null)) !== dir) {
    if (action === 'install') throw Error('项目说明目录不可用')
    return false
  }
  const path = join(dir, '.gitignore')
  if (action === 'release' && !(await privateBriefRules(root, 'inspect'))) return false
  const mode =
    action === 'install'
      ? constants.O_RDWR | constants.O_APPEND | constants.O_CREAT
      : action === 'release'
        ? constants.O_RDWR
        : constants.O_RDONLY
  const file = await open(path, flags | mode, 0o600).catch((error) => {
    if (action !== 'install' && ['ENOENT', 'ELOOP'].includes(error.code)) return null
    throw error
  })
  if (!file) return false
  try {
    const stat = await file.stat({ bigint: true })
    if (!stat.isFile() || stat.nlink > 1n) {
      if (action === 'inspect') return false
      throw Error('项目说明忽略规则不可写')
    }
    const size = Number(stat.size)
    const installed = await hasRules(file, size)
    if (action === 'inspect') return installed
    const current = lstatSync(path, { bigint: true })
    if (current.dev !== stat.dev || current.ino !== stat.ino || current.ctimeNs !== stat.ctimeNs)
      throw Error('项目说明忽略规则已变更')
    if (action === 'install' && !installed) {
      await file.writeFile(rules)
      await file.sync()
    } else if (action === 'release' && installed) {
      if (size === rules.length) unlinkSync(path)
      else await file.truncate(size - rules.length)
    }
    return installed
  } finally {
    await file.close()
  }
}
