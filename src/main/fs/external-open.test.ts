import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, realpath, symlink, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ExternalOpenQueue } from './external-open-queue'
import { isBinarySample } from './inspect-local-file'
import { FileService } from './file-service'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, shell: {} }))
afterEach(() => {
  vi.useRealTimers()
})
it('holds batches through startup and drains once per ready handshake', async () => {
  vi.useFakeTimers()
  const q = new ExternalOpenQueue()
  const wake = vi.fn()
  q.enqueue('a', wake)
  const cold = q.startupBatch()
  vi.advanceTimersByTime(79)
  q.enqueue('b', wake)
  expect(wake).not.toHaveBeenCalled()
  expect(q.takeReadyBatches()).toEqual([])
  vi.advanceTimersByTime(1)
  expect(await cold).toEqual(['a', 'b'])
  q.enqueue('c', wake)
  vi.advanceTimersByTime(80)
  expect(wake).toHaveBeenCalledTimes(2)
  expect(q.takeReadyBatches()).toEqual([['a', 'b'], ['c']])
  expect(q.takeReadyBatches()).toEqual([])
  q.recordSystemOpen('/a')
  expect(q.isReturning('/a')).toBe(true)
  vi.advanceTimersByTime(3000)
  expect(q.isReturning('/a')).toBe(false)
})
it('rejects NULs and malformed samples without rejecting a partial final code point', () => {
  expect(isBinarySample(Buffer.from([0xff, 0xff]))).toBe(true)
  expect(isBinarySample(Buffer.from([1, 0]))).toBe(true)
  expect(isBinarySample(Buffer.from('x'.repeat(8191) + '一').subarray(0, 8192))).toBe(false)
})
it('matches the deepest registered real path, detects binary .ts and blocks unavailable documents', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-open-')))
  try {
    const project = join(root, 'nested')
    const data = join(root, 'studio')
    const path = join(project, 'demo.ts')
    const service = new FileService({
      getActiveWorkspace: () => null,
      listRegisteredWorkspaces: () => [root, project],
      machineBrowse: { protectedRoots: [data] },
    })
    const inspect = (target: string) =>
      service.withAccess({ rendererId: 9 }, () => service.inspectLocalFile(target))
    await mkdir(project)
    await mkdir(data)
    await writeFile(path, Buffer.from([71, 0, 1]))
    await symlink(path, join(root, 'alias.ts'))
    expect(await inspect(join(root, 'alias.ts'))).toMatchObject({
      path,
      workspacePath: project,
      reason: expect.stringContaining('二进制'),
    })
    await writeFile(path, 'a'.repeat(8192) + '\0')
    expect((await inspect(path)).reason).toBeUndefined()
    await writeFile(join(data, 'private'), 'test')
    await symlink(join(data, 'private'), join(root, 'alias'))
    await expect(inspect(join(root, 'alias'))).rejects.toThrow('PROTECTED_PATH')
    await expect(inspect(join(root, 'missing'))).rejects.toThrow('不存在')
    await mkdir(join(root, 'Example.app'))
    await expect(inspect(join(root, 'Example.app'))).rejects.toThrow('应用程序包')
    await writeFile(join(root, '.file.icloud'), '')
    await expect(inspect(join(root, '.file.icloud'))).rejects.toThrow('iCloud')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
