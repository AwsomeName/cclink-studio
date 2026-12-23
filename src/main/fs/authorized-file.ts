import { lstat, stat, open, type FileHandle } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { PreviewSizeLimitError } from './office-preview'

export async function readAuthorizedFile(
  validate: (path: string) => Promise<string>,
  filePath: string,
  maxBytes = Infinity,
  prefixBytes?: number,
): Promise<{
  path: string
  buffer: Buffer
  fileStat: Awaited<ReturnType<typeof stat>>
}> {
  const {
    path,
    fileStat,
    value: buffer,
  } = await inspectAuthorizedFile(validate, filePath, maxBytes, async (handle, size) => {
    if (prefixBytes === undefined && !Number.isFinite(maxBytes)) return handle.readFile()
    // Bound the read even if another process grows the file after stat().
    const data = Buffer.alloc(prefixBytes === undefined ? size + 1 : Math.min(size, prefixBytes))
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    return data.subarray(0, offset)
  })
  return { path, buffer, fileStat }
}

// Readers that scan in chunks must share the same pinned descriptor and final checks.
export async function inspectAuthorizedFile<T>(
  validate: (path: string) => Promise<string>,
  filePath: string,
  maxBytes: number,
  inspect: (handle: Pick<FileHandle, 'read' | 'readFile'>, size: number) => Promise<T>,
) {
  const safe = await validate(filePath)
  const before = await lstat(safe)
  if (!before.isFile()) throw new Error('文件不是普通文件')
  const handle = await open(
    safe,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  )
  try {
    const opened = await handle.stat()
    if (before.dev !== opened.dev || before.ino !== opened.ino) {
      throw new Error('OUTSIDE_WORKSPACE: 文件在安全检查后被替换')
    }
    const after = await stat(safe)
    if (after.dev !== opened.dev || after.ino !== opened.ino) {
      throw new Error('OUTSIDE_WORKSPACE: 文件路径在打开后发生变化')
    }
    await validate(safe)
    if (!opened.isFile()) throw new Error('文件不是普通文件')
    if (opened.size > maxBytes)
      throw new PreviewSizeLimitError(`文件超过预览大小限制（${maxBytes / 1024 / 1024} MB）`)
    const value = await inspect(handle, opened.size)
    const [openedAfterRead, pathAfterRead] = await Promise.all([handle.stat(), stat(safe)])
    if (
      openedAfterRead.dev !== opened.dev ||
      openedAfterRead.ino !== opened.ino ||
      openedAfterRead.size !== opened.size ||
      openedAfterRead.mtimeMs !== opened.mtimeMs ||
      openedAfterRead.ctimeMs !== opened.ctimeMs ||
      pathAfterRead.dev !== opened.dev ||
      pathAfterRead.ino !== opened.ino ||
      pathAfterRead.size !== opened.size ||
      pathAfterRead.mtimeMs !== opened.mtimeMs ||
      pathAfterRead.ctimeMs !== opened.ctimeMs
    ) {
      throw new Error('SOURCE_CHANGED: 文件在读取期间发生变化')
    }
    await validate(safe)
    return { path: safe, value, fileStat: openedAfterRead }
  } finally {
    await handle.close()
  }
}
