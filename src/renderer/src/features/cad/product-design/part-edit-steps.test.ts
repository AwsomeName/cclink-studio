import { describe, expect, it } from 'vitest'
import type { CadScriptRevision } from '@shared/cad/cad-script'
import { partEditSteps, partGenerated, type PartEditState } from './PartEdit'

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
const marks = (steps: ReturnType<typeof partEditSteps>) =>
  Object.fromEntries(steps.map((step) => [step.key, step.state]))

describe('part edit steps', () => {
  it('only counts a new revision as generated', () => {
    expect(partGenerated(state(revision(BEFORE, 60)))).toBe(false)
    expect(partGenerated(state(revision(AFTER, 65)))).toBe(true)
  })

  it('follows the task status and the measured part', () => {
    expect(marks(partEditSteps('draft', state(revision(BEFORE, 60))))).toMatchObject({
      start: 'active',
      generate: 'pending',
    })
    expect(marks(partEditSteps('running', state(revision(BEFORE, 60))))).toMatchObject({
      start: 'done',
      generate: 'active',
    })
    const waiting = partEditSteps('waiting', state(revision(AFTER, 65)))
    expect(marks(waiting)).toMatchObject({ generate: 'done', verify: 'done', confirm: 'active' })
    expect(waiting.find((step) => step.key === 'verify')?.evidence).toContain('65 × 40 × 20 mm')
    expect(marks(partEditSteps('waiting', state(revision(AFTER, 65, false))))).toMatchObject({
      verify: 'failed',
    })
    expect(marks(partEditSteps('done', state(revision(AFTER, 65))))).toMatchObject({
      confirm: 'done',
      commit: 'pending',
    })
    expect(
      marks(
        partEditSteps('done', state(revision(AFTER, 65)), {
          state: 'committed',
          commit: 'a'.repeat(40),
        }),
      ).commit,
    ).toBe('done')
    expect(
      marks(partEditSteps('done', state(revision(AFTER, 65)), { state: 'failed', message: '冲突' }))
        .commit,
    ).toBe('failed')
  })
})
