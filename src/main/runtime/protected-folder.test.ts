import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { assertFolderReadable, assertFolderWritable, replaceFileFrom } from './protected-folder'

describe.skipIf(process.platform === 'win32')('protected folder access', () => {
  let directory: string
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cclink protected $(x) "q" '))
  })
  afterEach(() => rm(directory, { recursive: true, force: true }))

  it('replaces a file in a folder that does not exist yet and leaves no draft behind', async () => {
    const source = join(directory, 'source.md')
    const target = join(directory, '新 文件夹', 'log.md')
    for (const content of ['第一版', '第二版']) {
      await writeFile(source, content)
      await replaceFileFrom(source, target)
      expect(await readFile(target, 'utf-8')).toBe(content)
    }
    expect(await readdir(join(directory, '新 文件夹'))).toEqual(['log.md'])
  })

  it.skipIf(process.getuid?.() === 0)('reports why a folder cannot be used', async () => {
    const locked = join(directory, 'locked')
    await mkdir(locked)
    await expect(assertFolderWritable(locked)).resolves.toBeUndefined()
    await chmod(locked, 0o500)
    await expect(assertFolderReadable(locked)).resolves.toBeUndefined()
    await expect(assertFolderWritable(locked)).rejects.toMatchObject({ code: 'EACCES' })
    await chmod(locked, 0o000)
    await expect(assertFolderReadable(locked)).rejects.toMatchObject({ code: 'EACCES' })
    await chmod(locked, 0o700)
    await expect(assertFolderReadable(join(directory, 'none'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })
})
