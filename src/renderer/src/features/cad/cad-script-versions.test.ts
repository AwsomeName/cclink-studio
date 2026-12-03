import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  loadCadScriptVersionChain,
  parseCadScriptVersionPath,
  resetCadScriptVersionCacheForTests,
} from './cad-script-versions'

const V1 = '11111111-1111-4111-8111-111111111111'
const V2 = '22222222-2222-4222-8222-222222222222'
const dir = '/workspace/project/产品造型'

function revision(id: string, parentId: string | null, generation: number) {
  const vector = { x: 60, y: 40, z: 20 }
  return {
    kind: 'cad-script-revision',
    id,
    parentId,
    partName: '底座',
    generation,
    brief: `第${generation}轮`,
    codeHash: 'a'.repeat(64),
    base: null,
    engine: 'replicad',
    createdAt: '2026-11-30T00:00:00.000Z',
    measurements: {
      bounds: { min: vector, max: vector, size: vector },
      volumeMm3: 1000,
      surfaceAreaMm2: 1,
      solidCount: 1,
      faceCount: 6,
      valid: true,
    },
  }
}

describe('cad script versions', () => {
  afterEach(() => {
    resetCadScriptVersionCacheForTests()
    vi.unstubAllGlobals()
  })

  it('recognises version folders and previews only', () => {
    expect(parseCadScriptVersionPath(`${dir}/${V1}/model.stl`)).toEqual({
      versionsDir: dir,
      id: V1,
    })
    expect(parseCadScriptVersionPath(`${dir}/${V1}`)).toEqual({ versionsDir: dir, id: V1 })
    expect(parseCadScriptVersionPath(`${dir}/${V1}/shape.glb`)).toBeNull()
    expect(parseCadScriptVersionPath(`/workspace/other/${V1}/model.stl`)).toBeNull()
  })

  it('walks the parent chain oldest first and labels each version', async () => {
    const files: Record<string, unknown> = {
      [`${dir}/${V1}/revision.json`]: revision(V1, null, 1),
      [`${dir}/${V2}/revision.json`]: revision(V2, V1, 2),
    }
    vi.stubGlobal('window', {
      cclinkStudio: {
        fs: {
          readFile: vi.fn(async (path: string) => {
            if (!files[path]) throw new Error('missing')
            return { content: JSON.stringify(files[path]), encoding: 'utf-8' }
          }),
        },
      },
    })
    const chain = await loadCadScriptVersionChain({ versionsDir: dir, id: V2 })
    expect(chain.map((version) => version.label)).toEqual(['底座·第1版', '底座·第2版'])
    expect(chain[1].previewPath).toBe(`${dir}/${V2}/model.stl`)
  })
})
