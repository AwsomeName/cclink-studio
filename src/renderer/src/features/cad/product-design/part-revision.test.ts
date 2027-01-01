import { describe, expect, it } from 'vitest'
import type { CadScriptRevision } from '@shared/cad/cad-script'
import { partGenerated, type PartEditState } from './PartEdit'

function revision(id: string, x: number, valid = true): CadScriptRevision {
  return {
    kind: 'cad-script-revision',
    id,
    parentId: null,
    partName: '底座',
    generation: 2,
    brief: '右边加宽 5 mm',
    codeHash: 'a'.repeat(64),
    base: null,
    engine: 'occt',
    createdAt: '2026-12-01T00:00:00.000Z',
    measurements: {
      bounds: { min: { x: 0, y: 0, z: 0 }, max: { x, y: 40, z: 20 }, size: { x, y: 40, z: 20 } },
      volumeMm3: x * 800,
      surfaceAreaMm2: 1,
      solidCount: valid ? 1 : 0,
      faceCount: 6,
      valid,
    },
  }
}

const BEFORE = '11111111-1111-4111-8111-111111111111'
const AFTER = '22222222-2222-4222-8222-222222222222'
const state = (after: CadScriptRevision | null): PartEditState => ({
  partPath: '结构设计/底座',
  before: { stl: null, revision: revision(BEFORE, 60) },
  after: { stl: null, revision: after },
  error: null,
})
describe('part edit steps', () => {
  it('only counts a new revision as generated', () => {
    expect(partGenerated(state(revision(BEFORE, 60)))).toBe(false)
    expect(partGenerated(state(revision(AFTER, 65)))).toBe(true)
  })
})
