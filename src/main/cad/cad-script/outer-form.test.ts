import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { outerForm, type OuterForm } from '../../../shared/cad/outer-form'
import type { SpeakerFit } from '../../../shared/cad/speaker-fit'
import type { DesignJob, Triple } from '../../../shared/cad/speaker-fit'
import { formPhases, type FormPhase } from './form-phases'
import { runCadScript } from './runner'

const form = { point: [0, 0, 10] as Triple, length: 14, width: 4, rise: 0.6, angle: 0 }
const curves = Array.from({ length: 5 }, (_, i) =>
  Array.from(
    { length: 7 },
    (_, j): Triple => [
      ((j - 3) * form.length) / 6,
      i - 2,
      j >= 2 && j <= 4 ? 0.72 * (1 - ((i - 2) / 2) ** 2) ** 2 - 0.12 : -0.12,
    ],
  ),
)
it('requires a wall limit for inward cuts and an explicit pocket for zero displacement', () => {
  expect(outerForm.safeParse({ ...form, rise: -0.3 }).success).toBe(false)
  expect(outerForm.safeParse({ ...form, rise: -0.3, minWall: 0.8 }).success).toBe(true)
  for (const rise of [0, 0.02, -0.05, 3.01, -3.01, NaN])
    expect(outerForm.safeParse({ ...form, rise, minWall: 1 }).success).toBe(false)
  expect(outerForm.safeParse({ ...form, fit: { depth: 1 } }).success).toBe(false)
})
it('preserves an internal cavity, boss and aperture after STEP readback and blocks spanning a hole or the inner wall', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'outer-skin-'))
  try {
    const job = { jobDir: dir, timeoutMs: 90000 }
    const start = await runCadScript({
      ...job,
      code: 'return makeBox([-42,-6,0],[42,6,10]).cut(makeBox([-41,-5,-1],[41,5,8.8])).fuse(makeCylinder(2,6,[20,0,3])).cut(makeCylinder(1,9,[20,0,2]))',
    })
    if (!start.ok) throw Error(start.message)
    const basePath = join(dir, 'model.step')
    const run = async (design: DesignJob) => {
      const result = await runCadScript({ ...job, basePath, code: '', design })
      if (!result.ok) throw Error(result.message)
      return result
    }
    for (const point of [
      [18, 0, 10],
      [0, 0, 8.8],
      [0, 5, 10],
    ] as Triple[]) {
      await expect(run({ kind: 'formBuild', form: { ...form, point }, curves })).rejects.toThrow(
        /外壁|遮挡|边界|开口/,
      )
    }
    const after = await run({ kind: 'formBuild', form, curves })
    expect(after.formReport?.rise).toBeCloseTo(0.6, 3)
    expect(after.formReport?.samples).toBe(9)
    expect(after.measurements.volumeMm3).toBeGreaterThan(start.measurements.volumeMm3)
    expect((await readFile(basePath, 'utf8')).includes('ISO-10303')).toBe(true)
    expect((await run({ kind: 'measure', point: [0, 0, 0], axis: '+Z' })).sections).toEqual([
      [8.8, 10.6],
    ])
    expect((await run({ kind: 'measure', point: [20, 0, 0], axis: '+Z' })).sections).toEqual([])
    expect((await run({ kind: 'measure', point: [21.5, 0, 0], axis: '+Z' })).sections).toEqual([
      [3, 10],
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 90000)

it('rebuilds a gently curved shell while retaining the bore', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'outer-curve-'))
  try {
    const job = { jobDir: dir, timeoutMs: 90000 }
    const start = await runCadScript({
      ...job,
      code: 'return makeCylinder(35,100,[-50,0,0],[1,0,0]).cut(makeCylinder(33,102,[-51,0,0],[1,0,0]))',
    })
    if (!start.ok) throw Error(start.message)
    const basePath = join(dir, 'model.step')
    const result = await runCadScript({
      ...job,
      code: '',
      basePath,
      design: { kind: 'formBuild', form: { ...form, point: [0, 35, 0] }, curves },
    })
    if (!result.ok) throw Error(result.message)
    expect(result.formReport?.rise).toBeCloseTo(0.6, 3)
    const bore = await runCadScript({
      ...job,
      code: '',
      basePath,
      design: { kind: 'measure', point: [0, 0, 0], axis: '+Y' },
    })
    if (!bore.ok) throw Error(bore.message)
    expect(bore.sections).toEqual([
      [-35, -33],
      [33, 35.6],
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 90000)

it('rejects a shallow crease even when the outside has no hole or step', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'outer-crease-'))
  try {
    const job = { jobDir: dir, timeoutMs: 90000 }
    const made = await runCadScript({
      ...job,
      code: "return draw([-10,2]).lineTo([2,2]).lineTo([10,1.6]).lineTo([10,0]).lineTo([-10,0]).close().sketchOnPlane('XY',-5).extrude(10)",
    })
    if (!made.ok) throw Error(made.message)
    const basePath = join(dir, 'model.step')
    const before = await readFile(basePath)
    const result = await runCadScript({
      ...job,
      code: '',
      basePath,
      design: { kind: 'formFrame', form: { ...form, point: [0, 2, 0] } },
    })
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('锐边') })
    expect((await readFile(basePath)).equals(before)).toBe(true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 90000)

// Three distinct tangent circular strips. The slot lies behind the central one.
const threeFaces = `return draw([-10,49.06])
    .threePointsArcTo([-2,49.96],[-6,49.655952680])
    .tangentArcTo([2,49.96])
    .tangentArcTo([10,49.06])
    .lineTo([10,48.2]).lineTo([-10,48.2]).close()
    .sketchOnPlane('XY',-6).extrude(12)`
it.each([
  ['double curvature', 'return makeSphere(50).intersect(makeBox([-10,48.2,-6],[10,51,6]))', 1],
  ['three tangent faces', threeFaces, 3],
] as const)(
  'follows %s, rejects thin floors and preserves inner geometry outside the linked recess',
  async (_name, code, count) => {
    const dir = await mkdtemp(join(tmpdir(), 'outer-saddle-'))
    try {
      const job = { jobDir: dir, timeoutMs: 90000 }
      const made = await runCadScript({
        ...job,
        code,
      })
      if (!made.ok) throw Error(made.message)
      const basePath = join(dir, 'source.step')
      await copyFile(join(dir, 'model.step'), basePath)
      const spec: OuterForm = {
        point: [0, 50, 0],
        length: 14,
        width: 8,
        rise: 0.6,
        angle: 0,
        minWall: 1,
      }
      const fit: SpeakerFit = {
        shape: 'round',
        width: 2,
        length: 2,
        height: 1.2,
        axis: '-Y',
        x: 0,
        y: 48.2,
        z: 0,
        depth: 0.9,
        clearance: 0.1,
        turn: 0,
        cover: null,
        minWall: 1,
        source: '量具',
      }
      const run = async (design: DesignJob) => {
        const phases: FormPhase[] = []
        const res = await runCadScript({ ...job, basePath, code: '', design }, (phase) =>
          phases.push(phase),
        )
        if (!res.ok) throw Error(res.message)
        if (design.kind === 'formBuild') {
          const { rise, fit } = design.form
          expect(phases).toEqual(formPhases.slice(rise ? 1 : 5, fit ? undefined : 4))
        }
        return res
      }
      const build = async (form: OuterForm) => {
        const frame = form.rise ? (await run({ kind: 'formFrame', form })).formFrame : undefined
        const rim = form.rise > 0 ? -0.12 : 0.12
        const rows =
          frame?.skin.map((row, i) =>
            row.map(
              (z, j): Triple => [
                ((j - 3) * form.length) / 6,
                ((i - 2) * form.width) / 4,
                z +
                  rim +
                  (j >= 2 && j <= 4 ? (form.rise - rim) * (1 - ((i - 2) / 2) ** 2) ** 2 : 0),
              ],
            ),
          ) ?? []
        return (await run({ kind: 'formBuild', form, frame, curves: rows })).formReport!
      }
      await expect(build({ ...spec, rise: 0, fit })).rejects.toThrow('槽底')
      const slotOnly = await build({ ...spec, rise: 0, fit: { ...fit, depth: 0.4 } })
      expect(slotOnly.pocket?.wall).toBeCloseTo(1.4, 3)
      expect(slotOnly.added).toBe(0)
      await expect(
        build({ ...spec, fit: { ...fit, guard: { x: 0, y: 48.2, z: 0, radius: 1 } } }),
      ).rejects.toThrow('保护柱')
      const combined = await build({ ...spec, fit })
      expect(combined.faces).toBe(count)
      expect(combined.samples).toBe(9 + (count - 1) * 2)
      expect(combined.relief).toBeGreaterThan(count === 1 ? 0.5 : 0.4)
      expect(combined.pocket?.wall).toBeCloseTo(1.5, 3)
      expect(combined.pocket?.overlapAfter).toBe(0)
      const inward = await build({ ...spec, rise: -0.3, fit: { ...fit, depth: 0.25 } })
      expect(inward.faces).toBe(count)
      expect(inward.removed).toBeGreaterThan(0)
      if (count > 1) {
        const only = await build({ ...spec, rise: 0.25 })
        expect(only.faces).toBe(count)
        expect(only.pocket).toBeUndefined()
        for (const x of [-2.05, -1.95, 1.95, 2.05]) {
          const result = await runCadScript({
            ...job,
            code: '',
            basePath: join(dir, 'model.step'),
            design: { kind: 'measure', axis: '+Y', point: [x, 0, 0] },
          })
          if (!result.ok) throw Error(result.message)
          expect(result.sections).toHaveLength(1)
          expect(result.sections![0][0]).toBeCloseTo(48.2, 4)
          expect(result.sections![0][1]).toBeGreaterThan(50.1)
        }
      }
      expect(inward.pocket?.wall).toBeCloseTo(1.25, 3)
      await expect(build({ ...spec, rise: -1.1 })).rejects.toThrow(/壁厚|内腔/)
      await expect(build({ ...spec, fit: { ...fit, axis: '+Y' } })).rejects.toThrow('背面')
      await expect(build({ ...spec, fit: { ...fit, depth: 1.6 } })).rejects.toThrow('槽底')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
  120000,
)

it('uses the verified assembly mesh and returns the same tangent grid as a fresh STEP import', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-import-grid-'))
  try {
    const basePath = join(dir, 'model.step')
    const job = { jobDir: dir, timeoutMs: 30000, code: '' }
    const model = await runCadScript({ ...job, code: 'return makeBox([-32,-12,0],[32,12,10])' })
    if (!model.ok) throw Error(model.message)
    const placed = await runCadScript({
      ...job,
      basePath,
      design: {
        kind: 'baseline',
        placement: {
          path: 'part.step',
          hash: '1'.repeat(64),
          solid: 0,
          offset: [0, 0, 0],
          rotation: [0, 0, 0],
          role: 'target',
        },
      },
    })
    if (!placed.ok || !placed.formBasis) throw Error('missing import data')
    const frameJob = { ...job, basePath, design: { kind: 'formFrame' as const, form } }
    const warm = await runCadScript({ ...frameJob, formBasis: placed.formBasis })
    const cold = await runCadScript(frameJob)
    if (!cold.ok || !warm.ok) throw Error('missing frame')
    expect(warm.formFrame).toEqual(cold.formFrame)
    expect(await readFile(join(dir, 'model.stl'))).toEqual(
      await readFile(join(dir, 'reference.stl')),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 30000)
