import { constants, open, realpath } from 'node:fs/promises'
import { extname, isAbsolute } from 'node:path'
import type { PlatformImageSource } from './publishing-platform-contract'

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
export const SUPPORTED_IMAGE_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
])

/** Bind only the host-selected file. The pack cannot supply or replace a path at read time. */
function createImageReader(
  { sourcePath, size, modifiedAt }: PlatformImageSource,
  current: () => boolean,
) {
  let used = false
  return async (): Promise<Uint8Array> => {
    if (!current()) throw new Error('本次图片读取许可已过期')
    if (used) throw new Error('本次图片读取许可已使用')
    used = true
    if (!isAbsolute(sourcePath) || !SUPPORTED_IMAGE_TYPES.has(extname(sourcePath).toLowerCase()))
      throw new Error('不支持的正文图片路径或类型')
    const assertCanonicalPath = async () => {
      const canonical = await realpath(sourcePath)
      // macOS exposes /private/var through /var, including the system temporary directory.
      if (
        canonical !== sourcePath &&
        !(process.platform === 'darwin' && canonical === '/private' + sourcePath)
      )
        throw new Error('冻结图片路径已变化')
      return canonical
    }
    const canonicalBeforeOpen = await assertCanonicalPath()
    const file = await open(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW)
    let bytes: Uint8Array
    try {
      const canonicalAfterOpen = await assertCanonicalPath()
      if (canonicalAfterOpen !== canonicalBeforeOpen) throw new Error('冻结图片路径已变化')
      const before = await file.stat()
      if (
        !before.isFile() ||
        before.size > MAX_IMAGE_BYTES ||
        (size !== undefined && before.size !== size) ||
        (modifiedAt !== undefined && before.mtimeMs !== modifiedAt)
      )
        throw new Error('冻结图片不可用或已变化')
      bytes = await file.readFile()
      const after = await file.stat()
      if (
        bytes.length !== before.size ||
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs
      )
        throw new Error('读取期间冻结图片已变化')
    } finally {
      await file.close()
    }
    if (!current()) throw new Error('本次图片读取许可已过期')
    return bytes
  }
}

/** Native previews are optional. Avoid file I/O until the platform actually sees one. */
export async function withImageReaders<T>(
  assets: readonly PlatformImageSource[],
  use: (sources: readonly PlatformImageSource[]) => Promise<T>,
): Promise<T> {
  let current = true
  try {
    return await use(
      assets.map((asset) => ({
        ...asset,
        readImageBytes:
          asset.kind === 'remote' ? undefined : createImageReader(asset, () => current),
      })),
    )
  } finally {
    current = false
  }
}
