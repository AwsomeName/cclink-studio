import { it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import { mkdtemp, copyFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { runCadScript } from './runner'
import { cablePath, norm, delta } from '../../../shared/cad/hinge-cable'
import { hingeSpec } from '../../../shared/cad/hinge'
import type { SpeakerFit } from '../../../shared/cad/speaker-fit'
import { bendMetrics } from '../../../shared/cad/wire-route'
async function setup(
  run: (dir: string, make: (name: string, code: string) => Promise<string>) => Promise<void>,
) {
  const jobDir = await mkdtemp(join(tmpdir(), 'temple-check-'))
  try {
    await run(jobDir, async (name, code) => {
      const result = await runCadScript({ jobDir, code, timeoutMs: 90000 })
      if (!result.ok) throw Error(result.message)
      await copyFile(join(jobDir, 'model.step'), join(jobDir, name))
      return join(jobDir, name)
    })
  } finally {
    await rm(jobDir, { recursive: true, force: true })
  }
}
it('rejects an invalid axis, range or fixed reference before starting CAD', () => {
  const valid = { path: 'parts/frame.STP', from: [1, 2, 3], to: [1, 2, 4], angle: -90, gap: 0 }
  expect(hingeSpec.safeParse(valid).success).toBe(true)
  for (const patch of [
    { to: valid.from },
    { angle: 0 },
    { angle: -181 },
    { gap: -0.1 },
    { path: '/frame.step' },
    { path: '../frame.step' },
    { path: 'frame.stl' },
  ])
    expect(hingeSpec.safeParse({ ...valid, ...patch }).success).toBe(false)
})
it('rotates real STEP solids, finds contact between clear stops, and accepts a separated sweep', async () => {
  await setup(async (jobDir, make) => {
    const basePath = await make('arm.step', 'return makeCylinder(0.9,2,[8.5,0,0])')
    const framePath = await make('post.step', 'return makeCylinder(1.2,2,[4.683914,5.202014,0])')
    const h = hingeSpec.parse({
      path: 'post.step',
      from: [0, 0, 0],
      to: [0, 0, 1],
      angle: 92,
      gap: 0.3,
    })
    const run = (angle: number, gap = h.gap) =>
      runCadScript({
        basePath,
        framePath,
        jobDir,
        code: '',
        timeoutMs: 90000,
        design: { kind: 'motion', hinge: { ...h, angle, gap } },
      })
    const check = await run(92)
    if (!check.ok) throw Error(check.message)
    const band = check.motion?.bands.find((b) => b.status === 'contact')
    expect(band?.from).toBeCloseTo(37.07, 0)
    expect(band?.to).toBeCloseTo(58.93, 0)
    expect(check.motion?.worst.gap).toBe(0)
    const reverse = await run(-92)
    if (!reverse.ok || !reverse.motion) throw Error('Missing reverse sweep')
    expect(reverse.motion.bands).toEqual([])
    const nearest = reverse.motion.worst.gap
    // The endpoint meets the threshold, but the adjoining interval needs a margin.
    expect(await run(-92, nearest)).toMatchObject({
      ok: true,
      motion: { bands: [{ status: 'unknown', from: expect.closeTo(0, 6) }] },
    })
    expect(await run(-92, nearest + 0.1)).toMatchObject({
      ok: true,
      motion: { bands: expect.arrayContaining([expect.objectContaining({ status: 'gap' })]) },
    })
  })
}, 60000)
it('cuts a rounded wire channel around a protected post, remeasures it and rejects tight bends', async () => {
  await setup(async (jobDir, make) => {
    const basePath = await make('arm.step', 'return makeBaseBox(70,20,5)')
    const fit: SpeakerFit = {
      x: -18,
      y: 0,
      z: 5,
      width: 8,
      length: 8,
      height: 3,
      turn: 0,
      axis: '+Z',
      minWall: 0.8,
      depth: 2,
      clearance: 0.2,
      source: 'test',
      shape: 'round',
      cover: 2,
      guard: { x: 0, y: 0, z: 5, radius: 2.4 },
    }
    const run = async (offset: number, radius = 4, available = 31) => {
      const wire = {
        width: 1.2,
        thickness: 1,
        depth: 1,
        gap: 0.2,
        length: 28,
        bend: { offset, span: 24, radius, available },
      }
      return runCadScript({
        jobDir,
        basePath,
        code: '',
        timeoutMs: 90000,
        design: { kind: 'pocket', fit: { ...fit, wire } },
      })
    }
    expect(await run(1)).toMatchObject({ ok: false, message: expect.stringContaining('保护柱') })
    expect(await run(3.8, 20)).toMatchObject({
      ok: false,
      message: expect.stringContaining('半径'),
    })
    expect(await run(3.8, 4, 28)).toMatchObject({
      ok: false,
      message: expect.stringContaining('线长'),
    })
    for (const d of [3.8, -3.8]) {
      const cut = await run(d)
      if (!cut.ok) throw Error(cut.message)
      expect(cut.fitReport?.wireAfter).toBe(0)
      const measured = await runCadScript({
        jobDir,
        code: '',
        basePath: join(jobDir, 'model.step'),
        timeoutMs: 90000,
        design: { kind: 'measure', point: [0, d, 5], axis: '+Z' },
      })
      expect(measured).toMatchObject({ ok: true, sections: [[0, 4]] })
    }
    expect(
      bendMetrics({
        width: 1.2,
        thickness: 1,
        depth: 1,
        gap: 0.2,
        length: 28,
        bend: { offset: 3.8, span: 24, radius: 4 },
      }).length,
    ).toBeGreaterThan(28)
  })
}, 60000)

it('separates a mid-sweep shortage from an opposing STEP lip, rechecks extra slack and reversed travel', async () => {
  await setup(async (jobDir, make) => {
    const basePath = await make('temple.step', 'return makeBaseBox(70,20,5)')
    const lip = await make('lip.step', 'return makeCylinder(0.65,2,[2.996852,7.41747,5.70])')
    const clear = await make('clear.step', 'return makeCylinder(0.65,2,[2.996852,7.41747,6.6])')
    const hinge = hingeSpec.parse({
      path: 'lip.step',
      from: [0, 0, 0],
      to: [0, 0, 5],
      angle: 90,
      gap: 0.2,
      cable: {
        fixed: [-7, -5, 5.6],
        moving: [8, 0, 5.6],
        length: 16.3,
        diameter: 0.9,
        margin: 0.1,
        radius: 3,
        space: 6,
        bow: 'left',
        exitA: 'free',
        exitB: 'free',
      },
    })
    const run = async (
      framePath: string,
      length: number,
      angle = 90,
      radius = 3,
      diameter = 0.9,
    ) => {
      const result = await runCadScript({
        basePath,
        framePath,
        jobDir,
        code: '',
        timeoutMs: 90000,
        design: {
          kind: 'motion',
          hinge: { ...hinge, angle, cable: { ...hinge.cable!, length, radius, diameter } },
        },
      })
      if (!result.ok) throw Error(result.message)
      expect(result.motion?.bands).toEqual([])
      return result.motion!.cable!
    }
    const path = cablePath(hinge, hinge.cable!, 90)
    expect(path.b[1]).toBeCloseTo(8)
    expect(path.b[0]).toBeCloseTo(0)
    let length = 0
    for (let i = 1; i <= 256; i++) length += norm(delta(path.at(i / 256), path.at((i - 1) / 256)))
    expect(length).toBeCloseTo(16.3, 3)
    const both = await run(lip, 16.3)
    expect(both.farthest.angle).toBeCloseTo(35.538, 2)
    expect(both.narrowest?.opening).toBeCloseTo(0.7, 3)
    expect(both.bands.some((b) => b.issue === 'short' && b.from > 0 && b.to < 90)).toBe(true)
    expect(both.bands.some((b) => b.issue === 'pinch' && b.from > 0 && b.to < 90)).toBe(true)
    const longer = await run(lip, 17)
    expect(longer.bands.some((b) => b.issue === 'short')).toBe(false)
    expect(longer.bands.some((b) => b.issue === 'pinch')).toBe(true)
    const ok = await run(clear, 17)
    expect(ok.bands.map((b) => [b.from, b.to, b.issue]).slice(0, 4)).toEqual([])
    const oneSide = await run(clear, 17, 12, 3, 1.25)
    expect(oneSide.bands.some((b) => b.issue === 'rub')).toBe(true)
    expect(oneSide.bands.some((b) => b.issue === 'pinch')).toBe(false)
    const uncertain = await run(clear, 17, 12, 3, 1.09999)
    expect(uncertain.bands.some((b) => b.issue === 'unknown')).toBe(true)
    const reverse = await run(clear, 17, -90)
    expect(reverse.bands.some((b) => b.issue === 'invalid')).toBe(true)
    const tight = await run(clear, 17, 90, 40)
    expect(tight.bands.some((b) => b.issue === 'bend')).toBe(true)
  })
}, 90000)

it.runIf(process.env.CCLINK_CAD_CONNECTOR_STEP)(
  'checks a copy of the connector STEP against a test stop about its Y bore',
  async () => {
    await setup(async (jobDir, make) => {
      const basePath = join(jobDir, 'connector.step')
      await copyFile(process.env.CCLINK_CAD_CONNECTOR_STEP!, basePath)
      // Independent test setup, not the original frame or a measured wiring configuration.
      const framePath = await make(
        'stop.step',
        'return makeCylinder(.3,2,[6.453553,-6.3,9.566043],[0,1,0])',
      )
      const hinge = hingeSpec.parse({
        path: 'stop.step',
        from: [6.1, -3.6, 2],
        to: [6.1, -0.9, 2],
        angle: 90,
        gap: 0.15,
        cable: {
          fixed: [7.066, -4.2, -5.51],
          moving: [1, -4.2, 7.6],
          diameter: 0.9,
          length: 14.85,
          radius: 2,
          space: 5,
          margin: 0.1,
          exitA: 'free',
          exitB: 'free',
          bow: 'left',
        },
      })
      const result = await runCadScript({
        basePath,
        framePath,
        jobDir,
        code: '',
        timeoutMs: 90000,
        design: { kind: 'motion', hinge },
      })
      if (!result.ok) throw Error(result.message)
      expect(result.motion?.bands).toEqual([])
      const report = result.motion!.cable!
      expect(report.farthest.angle).toBeCloseTo(35, 0)
      expect(report.narrowest?.opening).toBeCloseTo(0.7, 3)
      expect(report.bands.some((b) => b.issue === 'short')).toBe(true)
      expect(report.bands.some((b) => b.issue === 'pinch' && b.from < 45 && b.to > 45)).toBe(true)
    })
  },
  90000,
)
