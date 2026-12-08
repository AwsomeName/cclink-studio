import { readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException).code === code
}

async function checkedDirectory(root: string, path: string): Promise<string> {
  const directory = resolve(path)
  if (directory !== root && !directory.startsWith(root + sep)) {
    throw new Error('路径不在 Agent 临时下载目录内')
  }
  const expectedRoot = join(await realpath(dirname(root)), basename(root))
  const expected = resolve(expectedRoot, relative(root, directory))
  if ((await realpath(directory)) !== expected) throw new Error('Agent 临时下载目录包含符号链接')
  return expected
}

/** Validate the parent separately, so unlink can safely remove a leaf symlink itself. */
async function checkedEntry(root: string, path: string): Promise<string> {
  const entry = resolve(path)
  return join(await checkedDirectory(root, dirname(entry)), basename(entry))
}

export async function removeAgentTempFile(root: string, path: string): Promise<void> {
  try {
    await unlink(await checkedEntry(root, path))
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
  }
}

export async function removeEmptyAgentDirectory(root: string, path: string): Promise<void> {
  if (resolve(path) === resolve(root)) return
  try {
    await rmdir(await checkedEntry(root, path))
  } catch (error) {
    if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ENOTEMPTY')) throw error
  }
}

/** Never follow directory symlinks or recursively remove a directory. */
export async function sweepAgentDownloadFiles(
  root: string,
  referenced: ReadonlySet<string>,
  hasLiveDownload: (directory: string) => boolean,
): Promise<void> {
  async function visit(directory: string): Promise<void> {
    const directoryPath = await checkedDirectory(root, directory)
    for (const entry of await readdir(directoryPath, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      try {
        if (entry.isDirectory()) {
          if (hasLiveDownload(path)) continue
          await visit(path)
          if (!hasLiveDownload(path)) await removeEmptyAgentDirectory(root, path)
        } else if (!referenced.has(path) && !hasLiveDownload(directory)) {
          await removeAgentTempFile(root, path)
        }
      } catch (error) {
        console.warn('[BrowserDownloadStore] 临时下载清理失败:', path, error)
      }
    }
  }
  try {
    await visit(root)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) console.warn('[BrowserDownloadStore] 临时下载清理失败:', error)
  }
}
