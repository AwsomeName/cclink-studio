import { lstat, mkdtemp, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { resolveComputeFile, type FileGuard } from '../cloud-compute/files'
import { ColabError } from './cli'

const deny = () =>
  new ColabError('INVALID_PATH', '脚本、上传和下载文件必须位于当前工作空间内，下载目录须已存在')
export function localFile(root: string, input: string, output = false, check?: FileGuard) {
  return resolveComputeFile(deny, root, input, output, check)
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
