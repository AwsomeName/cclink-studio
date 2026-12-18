import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { studioHomeFile, studioHomeLimit, homeFileRequest } from '../../shared/studio-home'
import { FileService } from '../fs/file-service'
import { workspaceHomeFile } from './studio-home'

let root: string, file: string, files: FileService
vi.mock('electron', () => ({ app: { getPath: () => root } }))
const check = () => {}
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'studio-home-file-')))
  file = join(root, studioHomeFile)
  files = new FileService({ getActiveWorkspace: () => root })
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
it('reads only bounded ordinary UTF-8 files and distinguishes absence from damage', async () => {
  const read = () => workspaceHomeFile(root, { action: 'read' }, files, check)
  expect(await read()).toEqual({ status: 'missing' })
  await writeFile(file, '# Demo')
  expect(await read()).toEqual({ status: 'read', text: '# Demo' })
  await writeFile(file, Buffer.from([0xff]))
  await expect(read()).rejects.toThrow()
  await writeFile(file, 'a'.repeat(studioHomeLimit + 1))
  await expect(read()).rejects.toThrow('128 KB')
  await rm(file)
  await symlink(join(root, 'missing'), file)
  await expect(read()).rejects.toThrow()
  await expect(
    workspaceHomeFile(root, { action: 'create', text: 'no' }, files, check),
  ).rejects.toThrow()
})
it('only one of two competing creates wins and no subsequent create overwrites', async () => {
  const create = (text: string) => workspaceHomeFile(root, { action: 'create', text }, files, check)
  const outcomes = await Promise.allSettled([create('one'), create('two')])
  expect(outcomes.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
  const original = await readFile(file, 'utf8')
  await expect(create('three')).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe(original)
})
it('keeps draft generation read-only and checks activation again after generation', async () => {
  await writeFile(join(root, 'README.md'), '# Tide\nMeasure tides.')
  const request = { action: 'draft' as const, id: crypto.randomUUID() }
  const result = JSON.stringify({
    summary: '潮汐观测',
    stages: [{ name: '校准', work: ['采集样本'], acceptance: '核对水位' }],
    todos: [],
    rules: [],
  })
  const generate = vi.fn(async (_prompt: string) => result)
  const draft = await workspaceHomeFile(root, request, files, check, generate)
  expect(generate.mock.calls[0][0]).toContain('Measure tides')
  expect(draft).toMatchObject({
    status: 'draft',
    text: expect.stringContaining('### 待排期 · 校准'),
  })
  let active = true
  await expect(
    workspaceHomeFile(
      root,
      request,
      files,
      () => {
        if (!active) throw Error('切换')
      },
      async () => {
        active = false
        return result
      },
    ),
  ).rejects.toThrow('切换')
  await expect(
    workspaceHomeFile(root, request, files, check, async () => 'invalid'),
  ).rejects.toThrow()
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(file, 'manual')
  await expect(workspaceHomeFile(root, request, files, check, generate)).rejects.toThrow()
  expect(generate).toHaveBeenCalledOnce()
})
it('does not accept paths, links or other actions outside the home contract', async () => {
  const locate = (relative: string) => homeFileRequest.parse({ action: 'locate', relative })
  for (const path of ['/tmp/demo', 'a/../b', 'C:\\test', '.git/config', 'a\\b'])
    expect(() => locate(path)).toThrow()
  expect(() =>
    homeFileRequest.parse({ action: 'create', text: '# Demo', path: 'README.md' }),
  ).toThrow()
  await mkdir(join(root, 'docs'))
  await symlink(join(root, 'docs'), join(root, 'link'))
  await expect(workspaceHomeFile(root, locate('link'), files, check)).rejects.toThrow()
  expect(await workspaceHomeFile(root, locate('docs'), files, check)).toEqual({
    status: 'directory',
  })
})
