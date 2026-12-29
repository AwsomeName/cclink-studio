import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { link, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises'
import { FileService } from '../fs/file-service'
import { CapabilityDataAccess } from './capability-data-access'
import { projectRef } from './capability-local-store'
import { fixture } from './test-fixture'
vi.mock('electron', () => ({ app: { getPath: () => '' }, shell: {} }))
function data(root: string, assertWorkspaceOrigin?: () => Promise<void>) {
  const files = new FileService({ getActiveWorkspace: () => root, assertWorkspaceOrigin })
  return new CapabilityDataAccess(
    projectRef(root),
    [
      { path: 'data/*.json', access: 'readwrite', list: true },
      { path: 'notes.md', access: 'readwrite', list: true },
      { path: 'log.txt', access: 'read', list: false },
    ],
    files,
  )
}
it('creates lazily, compares hashes, preserves Markdown verbatim and limits UTF-8 data', async () => {
  const { root } = await fixture()
  const access = data(root)
  expect(await access.list()).toEqual({ files: [], truncated: false })
  const path = 'data/test.json'
  const { hash } = await access.write(path, '{}', null)
  expect(await access.read(path)).toEqual({ content: '{}', path, hash })
  await expect(access.write(path, '[]', null)).rejects.toMatchObject({ code: 'conflict' })
  await access.write(path, '[]', hash)
  await expect(access.write(path, 'oops', hash)).rejects.toMatchObject({ code: 'conflict' })
  await access.write('notes.md', '# Title', null)
  expect(await readFile(join(root, 'notes.md'), 'utf8')).toBe('# Title')
  await expect(access.write('log.txt', '', null)).rejects.toMatchObject({ code: 'denied' })
  await expect(access.write(path, '中'.repeat(800000), hash)).rejects.toMatchObject({
    code: 'too-large',
  })
  await writeFile(join(root, 'log.txt'), Buffer.from([255]))
  await expect(access.read('log.txt')).rejects.toMatchObject({ code: 'invalid' })
})
it('denies sensitive names, links, parents and out-of-scope requests', async () => {
  const { root, base } = await fixture()
  const access = data(root)
  await mkdir(join(root, 'data'))
  await writeFile(join(base, 'safe'), 'test')
  await link(join(base, 'safe'), join(root, 'data/hard.json'))
  await symlink(join(base, 'safe'), join(root, 'data/soft.json'))
  for (const path of [
    '../safe',
    '/etc/passwd',
    'data/.git/HEAD',
    '.cclink-studio/x',
    'data/secrets.json',
    'data/hard.json',
    'data/soft.json',
    'data/id_ed25519.json',
  ]) {
    await expect(access.read(path)).rejects.toThrow()
    await expect(access.write(path, 'x', null)).rejects.toThrow()
  }
  expect((await access.list()).files).toEqual([])
  await rename(join(root, 'data'), join(root, 'old'))
  await symlink(join(root, 'old'), join(root, 'data'))
  await expect(access.write('data/item.json', 'x', null)).rejects.toThrow()
})
it('rechecks parent swaps inside the FileService save queue', async () => {
  const { root } = await fixture()
  await mkdir(join(root, 'data'))
  await mkdir(join(root, 'private'))
  const access = data(root, async () => {
    await rename(join(root, 'data'), join(root, 'old'))
    await symlink(join(root, 'private'), join(root, 'data'))
  })
  await expect(access.write('data/a.json', 'x', null)).rejects.toThrow()
  await expect(readFile(join(root, 'private/a.json'))).rejects.toMatchObject({ code: 'ENOENT' })
})
it('rechecks hashes and watches creation and atomic replacement', async () => {
  const { root } = await fixture()
  const access = data(root)
  const changes = vi.fn()
  const watcher = access.watch(changes)
  try {
    await watcher.refresh()
    await access.write('data/a.json', '1', null)
    await vi.waitFor(() => expect(changes).toHaveBeenCalledWith(['data/a.json']), { timeout: 3000 })
    await writeFile(join(root, 'data/a.json'), '2')
    await watcher.refresh()
    expect(changes).toHaveBeenCalledTimes(2)
  } finally {
    watcher.stop()
  }
})
