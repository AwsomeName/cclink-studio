import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CadConversionService } from './cad-conversion-service'
import { convertRemoteStep } from './remote-step-conversion'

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
