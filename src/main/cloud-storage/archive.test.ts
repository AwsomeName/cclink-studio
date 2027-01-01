import { supportsArchive, archiveAvailable, verifyArchive } from './archive'
import { setup } from './transfer.test-support'
import { it, expect, vi } from 'vitest'
import * as zlib from 'node:zlib'
it('requires both Zstd streams and a successful round trip', async () => {
  expect(await archiveAvailable).toBe(true)
  expect(await supportsArchive({ ...zlib, createZstdCompress: undefined })).toBe(false)
  expect(await supportsArchive({ ...zlib, createZstdDecompress: undefined })).toBe(false)
  expect(
    await supportsArchive({
      ...zlib,
      createZstdDecompress: () => {
        throw Error('unsupported')
      },
    }),
  ).toBe(false)
})
it('rejects corrupted archives without extracting to disk', async () => {
  const f = await setup()
  try {
    await expect(
      verifyArchive(f.path, f.root, [], new AbortController().signal),
    ).rejects.toMatchObject({ code: 'archive_invalid' })
  } finally {
    vi.unstubAllGlobals()
    await f.close()
  }
})
