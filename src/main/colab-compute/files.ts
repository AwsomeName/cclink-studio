import { assertAgentTarget } from '../agent-core/tools/space-source-protection'
import { lstat, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { ColabError } from './cli'

const deny = () =>
  new ColabError('INVALID_PATH', '脚本、上传和下载文件必须位于当前工作空间内，下载目录须已存在')
function inside(dir: string, path: string) {
  const rel = relative(dir, path)
  return rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

export async function localFile(
  root: string,
  input: string,
  output = false,
  check?: (path: string) => Promise<string>,
) {
  const requested = resolve(root, input)
  const base = await realpath(root).catch(() => {
    throw deny()
  })
  if (!inside(root, requested) && !inside(base, requested)) throw deny()
  // Resolve through the OS, including '..' inside nested symlink targets.
  const target = await (
    output
      ? realpath(dirname(requested)).then((parent) => join(parent, basename(requested)))
      : realpath(requested)
  ).catch(() => {
    throw deny()
  })
  if (!inside(base, target)) throw deny()
  if (check && (await check(target)) !== target) throw deny()
  if (output) await assertAgentTarget(target)
  const info = await lstat(target).catch((e) => {
    if (output && e.code === 'ENOENT') return null
    throw deny()
  })
  if (info && (!info.isFile() || info.nlink !== 1)) throw deny()
  return target
}

// Don't let the CLI follow a newly substituted destination or truncate a file on failure.
export async function downloadFile(
  target: string,
  download: (file: string) => Promise<string>,
  verify: () => Promise<string>,
  signal: AbortSignal,
) {
  const dir = await mkdtemp(join(dirname(target), '.colab-'))
  try {
    const file = join(dir, 'artifact')
    const output = await download(file)
    if ((await verify()) !== target || !(await lstat(file)).isFile()) throw deny()
    signal.throwIfAborted()
    await rename(file, target)
    return output
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}
