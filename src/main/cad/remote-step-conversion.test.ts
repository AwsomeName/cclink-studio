import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CadConversionService } from './cad-conversion-service'
import { convertRemoteStep, StepProjections } from './remote-step-conversion'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('convertRemoteStep', () => {
  it('converts through a private temp file and removes it afterwards', async () => {
    const root = await mkdtemp(join(tmpdir(), 'remote-step-'))
    roots.push(root)
    const stlPath = join(root, 'out.stl')
    await writeFile(stlPath, 'solid x')
    let seenInput = ''
    const service = {
      convertModel: vi.fn(async ({ inputPath }: { inputPath: string }) => {
        seenInput = inputPath
        return { success: true, previewPath: stlPath, cached: true, diagnostics: [] }
      }),
    } as unknown as CadConversionService
    const result = await convertRemoteStep(service, Buffer.from('ISO'), '../../evil.STP', root)
    expect(result).toEqual({ ok: true, stl: Buffer.from('solid x'), cached: true })
    expect(seenInput.startsWith(root)).toBe(true)
    expect(seenInput.endsWith('source.stp')).toBe(true)
    expect((await readdir(root)).sort()).toEqual(['out.stl'])
  })

  it('reports a missing service or a failed conversion', async () => {
    expect(await convertRemoteStep(null, Buffer.from(''), 'a.step')).toEqual({
      ok: false,
      message: 'CAD 转换未加载',
    })
    const root = await mkdtemp(join(tmpdir(), 'remote-step-'))
    roots.push(root)
    const service = {
      convertModel: vi.fn(async () => ({
        success: false,
        diagnostics: [],
        error: { message: 'STEP/STP 预览未启用。' },
      })),
    } as unknown as CadConversionService
    expect(await convertRemoteStep(service, Buffer.from('x'), 'a.step', root)).toEqual({
      ok: false,
      message: 'STEP/STP 预览未启用。',
    })
    expect(await readdir(root)).toEqual([])
  })
})

it('isolates projections by project, path and content and evicts by size and count', async () => {
  const cache = new StepProjections<number>(4, 2)
  const build = vi.fn(async () => ({ value: 1, size: 2 }))
  const verify = vi.fn(async () => {})
  const get = (project = 'p', path = 'a', hash = '1') =>
    cache.convert(project, path, hash, build, verify)
  expect((await get()).cached).toBe(false)
  expect((await get()).cached).toBe(true)
  for (const request of [
    () => get('q'),
    () => get('p', 'b'),
    () => get(),
    () => get('p', 'a', '2'),
  ])
    expect((await request()).cached).toBe(false)
  verify.mockRejectedValueOnce(Error('changed'))
  await expect(get('p', 'a', '2')).rejects.toThrow('changed')
  await cache.convert('p', 'c', '1', async () => ({ value: 2, size: 4 }), verify)
  expect((await get('p', 'a', '2')).cached).toBe(false)
})

it('shares only identical in-flight projections, retries failures and verifies each reader', async () => {
  const cache = new StepProjections<number>()
  const build = vi.fn(async () => ({ value: 1, size: 2 }))
  const verify = vi.fn(async () => {})
  const get = (project = 'p', path = 'a', hash = '1') =>
    cache.convert(project, path, hash, build, verify)
  build.mockRejectedValueOnce(Error('conversion failed'))
  const failed = await Promise.allSettled([get(), get()])
  expect(build).toHaveBeenCalledTimes(1)
  for (const result of failed)
    expect(result).toMatchObject({ status: 'rejected', reason: Error('conversion failed') })
  expect(verify).not.toHaveBeenCalled()
  verify.mockRejectedValueOnce(Error('changed'))
  const results = await Promise.allSettled([
    get(),
    get(),
    get('q'),
    get('p', 'b'),
    get('p', 'a', '2'),
  ])
  expect(build).toHaveBeenCalledTimes(5)
  expect(verify).toHaveBeenCalledTimes(5)
  expect(results[0]).toMatchObject({ status: 'rejected', reason: Error('changed') })
  expect(results.slice(1).every((r) => r.status === 'fulfilled')).toBe(true)
  expect((await get()).cached).toBe(true)
})

it('detaches an abandoned conversion before an immediate retry and ignores its late result', async () => {
  const cache = new StepProjections<number>()
  const caller = new AbortController()
  let finish!: () => void
  const gate = new Promise<void>((resolve) => {
    finish = resolve
  })
  const verify = vi.fn(async () => {})
  const build = vi.fn(async () => ({ value: 2, size: 1 }))
  build.mockImplementationOnce(async () => {
    await gate
    return { value: 1, size: 1 }
  })
  const get = (signal?: AbortSignal) => cache.convert('p', 'a', '1', build, verify, signal)
  const old = Promise.allSettled([get(caller.signal)])
  caller.abort()
  const retry = get()
  finish()
  expect(await old).toMatchObject([{ status: 'rejected' }])
  expect(await retry).toEqual({ value: 2, cached: false })
  expect(verify).toHaveBeenCalledOnce()
  expect(await get()).toEqual({ value: 2, cached: true })
})
