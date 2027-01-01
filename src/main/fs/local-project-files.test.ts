import { statSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '../../shared/workspace-ref'
import { FileService } from './file-service'
import { ProjectFiles } from './project-files'
import { readProductProject } from './product-source'

vi.mock('electron', () => ({ app: { getPath: () => '' }, shell: {} }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, statSync: vi.fn(fs.statSync) }
})

let root: string
const files = new FileService({ getActiveWorkspace: () => root })
const projects = new ProjectFiles(files)
const signal = new AbortController().signal
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'local-project-files-')))
})
afterEach(async () => {
  projects.reset()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

it('bounds synchronous root identity checks in a 526-file product scan', async () => {
  const product = join(root, 'product')
  const screens = join(product, 'f', 'screens')
  await mkdir(screens, { recursive: true })
  await writeFile(join(product, 'product.yaml'), 'id: product')
  await writeFile(join(product, 'f', 'node.yaml'), 'kind: feature\nid: f')
  for (let i = 0; i < 524; i++)
    await writeFile(join(screens, i + '.yaml'), 'id: s' + i + '\ntitle: screen')
  vi.mocked(statSync).mockClear()
  const source = projects.open(localWorkspaceRef(root))
  const reads = vi.spyOn(source, 'readBytes')
  await readProductProject(source, signal)
  expect(reads).toHaveBeenCalledTimes(526)
  const calls = vi.mocked(statSync).mock.calls.filter(([path]) => path === root).length
  // Two stat passes and one byte pass, plus directory and batch boundaries.
  expect(calls).toBeGreaterThan(0)
  expect(calls).toBeLessThan(526 * 8)
}, 15000)

it.each(['alias', 'directory'])(
  'rejects replacement of the project %s during authorization',
  async (target) => {
    const dir = join(root, 'dir')
    const alias = join(root, 'alias')
    await mkdir(dir)
    await writeFile(join(dir, 'a'), 'original')
    await symlink(dir, alias)
    const source = projects.open(localWorkspaceRef(target === 'alias' ? alias : dir))
    const authorize = files.assertReadableFile.bind(files)
    vi.spyOn(files, 'assertReadableFile').mockImplementationOnce(async (path) => {
      const result = await authorize(path)
      if (target === 'alias') {
        await rm(alias)
        await symlink(root, alias)
      } else {
        await rename(dir, join(root, 'old'))
        await mkdir(dir)
        await writeFile(join(dir, 'a'), 'replacement')
      }
      return result
    })
    await expect(source.readBytes('a', 50, signal)).rejects.toMatchObject({ code: 'stale' })
  },
)

it('discards a local read if its activation changes during authorization', async () => {
  const ref = localWorkspaceRef(root)
  let generation = 1
  const sources = new ProjectFiles(files, {
    provider: () => null,
    accountId: () => undefined,
    activation: () => ({ ref, generation }),
  })
  const source = sources.open(ref)
  await writeFile(join(root, 'a'), 'first')
  const authorize = files.assertReadableFile.bind(files)
  vi.spyOn(files, 'assertReadableFile').mockImplementationOnce(async (path) => {
    const result = await authorize(path)
    generation++
    return result
  })
  await expect(source.readBytes('a', 50, signal)).rejects.toMatchObject({ code: 'stale' })
})
