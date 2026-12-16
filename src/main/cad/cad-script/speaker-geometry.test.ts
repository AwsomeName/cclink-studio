import { it, expect } from 'vitest'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runCadScript } from './runner'
import type { SpeakerFit } from '../../../shared/cad/speaker-fit'
it('cuts a measured speaker pocket, verifies reimport and refuses thin floors', async () => {
  const jobDir = await mkdtemp(join(tmpdir(), 'studio-fit-'))
  try {
    const job = { jobDir, code: 'return makeBaseBox(50,30,8)', timeoutMs: 90000 }
    expect((await runCadScript(job)).ok).toBe(true)
    const fit: SpeakerFit = {
      shape: 'round',
      width: 10,
      length: 10,
      height: 4,
      x: 0,
      y: 0,
      z: 8,
      axis: '+Z',
      turn: 0,
      clearance: 0.2,
      depth: 3,
      minWall: 1,
      cover: 2,
      source: '卡尺',
    }
    const run = (d: number) =>
      runCadScript({
        ...job,
        basePath: join(jobDir, 'model.step'),
        design: { kind: 'pocket', fit: { ...fit, depth: d } },
      })
    expect(await run(7.5)).toMatchObject({ ok: false, message: expect.stringContaining('槽底') })
    const result = await run(3)
    expect(result).toMatchObject({
      ok: true,
      fitReport: {
        wall: 5,
        coverGap: 1,
        overlapAfter: 0,
        sections: [[0, 8]],
        afterSections: [[0, 5]],
      },
    })
  } finally {
    await rm(jobDir, { recursive: true, force: true })
  }
}, 60000)

it('measures interference, enlarges an existing recess in a thin wall, and checks a reversed axis', async () => {
  const jobDir = await mkdtemp(join(tmpdir(), 'studio-fit-shell-'))
  try {
    const job = {
      jobDir,
      code: 'return makeBaseBox(60,14,4).cut(makeCylinder(4,3,[0,0,2]))',
      timeoutMs: 90000,
    }
    expect((await runCadScript(job)).ok).toBe(true)
    const fit: SpeakerFit = {
      shape: 'round',
      width: 9,
      length: 9,
      height: 2.2,
      x: 0,
      y: 0,
      z: 4,
      axis: '+Z',
      turn: 0,
      clearance: 0.1,
      depth: 2,
      minWall: 1,
      cover: 0.5,
      source: '试配数据',
    }
    const run = (f: SpeakerFit, kind: 'pocket' | 'check' = 'pocket') =>
      runCadScript({ ...job, basePath: join(jobDir, 'model.step'), design: { kind, fit: f } })
    expect(
      await runCadScript({
        ...job,
        basePath: join(jobDir, 'model.step'),
        design: { kind: 'measure', point: [0, 0, 3], axis: '+Y' },
      }),
    ).toMatchObject({
      sections: [
        [-7, -4],
        [4, 7],
      ],
    })
    expect(await run({ ...fit, guard: { x: 5, y: 0, z: 8, radius: 1 } })).toMatchObject({
      ok: false,
      message: expect.stringContaining('保护柱'),
    })
    const contact = await run(fit, 'check')
    expect(contact.ok && contact.contact?.overlap).toBeGreaterThan(0)
    expect(await run({ ...fit, y: 2 })).toMatchObject({
      ok: false,
      message: expect.stringContaining('侧壁'),
    })
    expect(await run({ ...fit, cover: 0 })).toMatchObject({
      ok: false,
      message: expect.stringContaining('合盖'),
    })
    expect(await run(fit)).toMatchObject({
      ok: true,
      fitReport: { wall: 2, overlapAfter: 0, coverGap: 0.3 },
    })
    expect(await run(fit, 'check')).toMatchObject({
      ok: true,
      contact: { overlap: 0, distance: 0 },
    })
    expect(
      await run({ ...fit, x: 15, z: 0, axis: '-Z', guard: { x: 24, y: 0, z: -3, radius: 1 } }),
    ).toMatchObject({
      ok: true,
      fitReport: { wall: 2, overlapAfter: 0 },
    })
  } finally {
    await rm(jobDir, { recursive: true, force: true })
  }
}, 60000)

it('fits an oblique curved temple, a real wire groove and an independent closed lid', async () => {
  const jobDir = await mkdtemp(join(tmpdir(), 'studio-curved-fit-'))
  try {
    const job = { jobDir, code: '', timeoutMs: 90000 }
    const make = async (name: string, code: string) => {
      const path = join(jobDir, name + '.step')
      expect(await runCadScript({ ...job, code })).toMatchObject({ ok: true })
      await copyFile(join(jobDir, 'model.step'), path)
      return path
    }
    const tilt = '.rotate(12,[0,0,0],[1,0,0])'
    const basePath = await make(
      'temple',
      'return makeCylinder(40,70,[-35,0,-40],[1,0,0]).cut(makeCylinder(34,72,[-36,0,-40],[1,0,0])).intersect(makeBox([-35,-10,-10],[35,10,2]))' +
        tilt,
    )
    const lidPath = await make('lid', 'return makeBox([-30,-9,1.4],[30,9,2.4])' + tilt)
    const bad = await make(
      'pinch',
      'return makeBox([-30,-9,1.4],[30,9,2.4]).fuse(makeBox([7,-2,0.2],[10,2,1.6]))' + tilt,
    )
    const snap = await runCadScript({
      ...job,
      basePath,
      design: {
        kind: 'surface',
        point: [0, 0.012 * Math.sin(Math.PI / 15), -0.012 * Math.cos(Math.PI / 15)],
      },
    })
    if (!snap.ok || !snap.surface) throw Error(JSON.stringify(snap))
    const { normal, point } = snap.surface
    expect(normal[1]).toBeCloseTo(-0.207912, 5)
    const fit: SpeakerFit = {
      x: point[0],
      y: point[1],
      z: point[2],
      axis: '+Z',
      turn: 0,
      shape: 'round',
      width: 8,
      height: 4,
      length: 8,
      depth: 3,
      minWall: 1,
      clearance: 0.2,
      cover: null,
      source: '已知曲面',
      curve: { normal, relief: 0.5 },
      wire: { length: 10, width: 1.2, thickness: 1.6, gap: 0.2, depth: 1 },
      lid: { path: 'lid.step', gap: 0.2 },
    }
    const run = (f = fit, lid = lidPath, kind: 'check' | 'pocket' = 'pocket') =>
      runCadScript({ ...job, basePath, lidPath: lid, design: { kind, fit: f } })
    const good = await run()
    if (!good.ok) throw Error(good.message)
    expect(good).toMatchObject({
      ok: true,
      fitReport: {
        wall: 3,
        wireAfter: 0,
        overlapAfter: 0,
        closure: { issues: [], speaker: { distance: 0.4 }, wire: { distance: 0.8 } },
      },
    })
    const cut = join(jobDir, 'model.step')
    const ch = await runCadScript({
      ...job,
      basePath: cut,
      lidPath,
      design: { kind: 'measure', point: [9, 0, 0], axis: '+Z' },
    })
    if (!ch.ok) throw Error(ch.message)
    expect(ch.sections?.[0][1]).toBeCloseTo(-1 / Math.cos(Math.PI / 15), 4)
    const misplaced = await make('shifted', 'return makeBox([15,-4,1.4],[20,4,2.4])' + tilt)
    expect(await run(fit, misplaced)).toMatchObject({
      ok: false,
      message: expect.stringContaining('未覆盖喇叭中心'),
    })
    const low = await make('low', 'return makeBox([-30,-9,0.9],[30,9,2.4])' + tilt)
    expect(await run(fit, low)).toMatchObject({
      ok: false,
      message: expect.stringContaining('盖板压住喇叭'),
    })
    expect(await run({ ...fit, turn: 90 })).toMatchObject({
      ok: false,
      message: expect.stringContaining('线槽底部或侧壁'),
    })
    expect(await run({ ...fit, shape: 'box', turn: 180 })).toMatchObject({
      ok: true,
      fitReport: { wireAfter: 0, overlapAfter: 0 },
    })
    expect(await run(fit, bad, 'check')).toMatchObject({
      ok: true,
      contact: {
        closure: { issues: [expect.stringContaining('压住线束')], speaker: { overlap: 0 } },
      },
    })
    expect(await run(fit, bad)).toMatchObject({
      ok: false,
      message: expect.stringContaining('压住线束'),
    })
    expect(await run({ ...fit, lid: { path: 'lid.step', gap: 0.5 } })).toMatchObject({
      ok: false,
      message: expect.stringContaining('低于要求'),
    })
    expect(await run({ ...fit, guard: { x: 10, y: 0, z: 2, radius: 1 } })).toMatchObject({
      ok: false,
      message: expect.stringContaining('保护柱'),
    })
    expect(await run({ ...fit, cover: 0.5, height: 3 })).toMatchObject({
      ok: false,
      message: expect.stringContaining('压线'),
    })
    expect(await run({ ...fit, curve: { normal, relief: 0.1 } })).toMatchObject({
      ok: false,
      message: expect.stringContaining('侧壁'),
    })
    expect(await run({ ...fit, curve: { normal: [0, 0, 1], relief: 0.5 } })).toMatchObject({
      ok: false,
      message: expect.stringContaining('安装基准'),
    })
  } finally {
    await rm(jobDir, { recursive: true, force: true })
  }
}, 60000)
