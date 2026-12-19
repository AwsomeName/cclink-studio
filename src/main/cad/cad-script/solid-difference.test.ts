import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { beforeAll, expect, it, vi } from 'vitest'
import { replicadWasmPath } from './runner'
import { boundaryDifference } from './boundary-difference'
import { partitionSolids, solidDifference } from './solid-difference'

const require = createRequire(import.meta.url)

const r = require('replicad')
beforeAll(async () => {
  const oc = await require('replicad-opencascadejs')({
    wasmBinary: await readFile(replicadWasmPath()),
    print: () => undefined,
    printErr: () => undefined,
  })
  r.setOC(oc)
}, 30000)
it('keeps both changes when net volume is zero and falls back for disjoint operands', async () => {
  const box = (x: number) => r.makeBox([x, 0, 0], [x + 10, 4, 4])
  const before = box(0)
  const after = box(1)
  const split = partitionSolids(r, before, after)
  if (!split) throw Error('expected a shared partition')
  expect(r.measureVolume(split.added)).toBeCloseTo(16)
  expect(r.measureVolume(split.removed)).toBeCloseTo(16)
  expect(split.added.boundingBox.bounds[0][0]).toBeCloseTo(10)
  expect(split.removed.boundingBox.bounds[1][0]).toBeCloseTo(1)
  expect(r.measureVolume(before)).toBeCloseTo(160)
  const distant = box(20)
  expect(partitionSolids(r, before, distant)).toBeNull()
  const next = vi.fn()
  const fallback = solidDifference(r, before, distant, distant, next)
  expect(next).toHaveBeenCalledTimes(1)
  expect(r.measureVolume(fallback.added)).toBeCloseTo(160)
  expect(r.measureVolume(fallback.removed)).toBeCloseTo(160)
}, 30000)

it('checks oriented readback of a local change and rejects a second island, including a remote change of equal volume', async () => {
  const holes = r.makeCompound(
    Array.from({ length: 20 }, (_, i) => r.makeCylinder(0.5, 6, [i * 3 + 2, 2, -1])),
  )
  const source = r.makeBox([0, 0, 0], [64, 16, 4]).cut(holes)
  const base = await r.importSTEP(await source.blobSTEP())
  const tool = (x: number) => r.makeCylinder(2, 2, [x, 10, 3])
  const model = base.cut(tool(10), { simplify: false })
  const read = await r.importSTEP(await model.blobSTEP())
  const check = boundaryDifference(r, base, read, model)
  expect(check).not.toBeNull()
  expect(r.measureVolume(check!.removed)).toBeCloseTo(4 * Math.PI, 5)
  expect(r.measureVolume(check!.added)).toBe(0)
  expect(() =>
    solidDifference(r, base, read, model, () => {
      throw Error('interrupted')
    }),
  ).toThrow('interrupted')
  const raised = base.fuse(tool(10), { simplify: false })
  const add = boundaryDifference(r, base, await r.importSTEP(await raised.blobSTEP()), raised)
  expect(add).not.toBeNull()
  expect(r.measureVolume(add!.added)).toBeCloseTo(4 * Math.PI, 5)
  for (const changed of [model.cut(tool(40)), model.fuse(tool(40))]) {
    const bad = await r.importSTEP(await changed.blobSTEP())
    expect(boundaryDifference(r, base, bad, model)).toBeNull()
    const fallback = solidDifference(r, base, bad, model)
    expect(r.measureVolume(fallback.removed) + r.measureVolume(fallback.added)).toBeCloseTo(
      8 * Math.PI,
      5,
    )
  }
}, 60000)
