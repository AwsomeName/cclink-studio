import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ClearanceIndex, checkCopperBatch, type NewCopper } from '../../shared/eda/kicad-clearance'
import { parseKicadBoard } from '../../shared/eda/kicad-pcb'
import { computeBoardConnectivity } from '../../shared/eda/kicad-pcb-connectivity'
import { applyBoardEditsWithChange, planFootprintMove } from '../../shared/eda/kicad-pcb-edit'
import { PnsRouter } from '../../shared/eda/kicad-pns'
import { parseBoardRules } from '../../shared/eda/kicad-rules'
import { applyBackward, applyForward } from '../../shared/eda/text-change'

const rules = parseBoardRules(null, null)
const fixture = (name: string) =>
  readFileSync(
    join(__dirname, '../../../scripts/fixtures/kicad-editing-regressions', name + '.kicad_pcb'),
    'utf8',
  )
const cli = process.env.KICAD_CLI
function verify(text: string, opens = 0, violations: string[] = []) {
  expect(computeBoardConnectivity(parseKicadBoard(text)).ratsnest).toHaveLength(opens)
  if (!cli || !existsSync(cli)) return
  const dir = mkdtempSync(join(tmpdir(), 'kicad-copper-'))
  try {
    const file = join(dir, 'probe.kicad_pcb'),
      out = join(dir, 'report.json')
    writeFileSync(file, text)
    execFileSync(cli, ['pcb', 'drc', '--format', 'json', '--severity-error', '-o', out, file], {
      stdio: 'pipe',
    })
    const report = JSON.parse(readFileSync(out, 'utf8'))
    expect(report.unconnected_items).toHaveLength(opens)
    expect(report.violations.map((v: { type: string }) => v.type)).toEqual(violations)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
it('compares the clipped pad and a real gap to KiCad, including a locked trace', () => {
  const s = fixture('chamfer')
  verify(s)
  const move = {
    op: 'move_footprint' as const,
    uuids: [parseKicadBoard(s).footprints[1].uuid],
    dx: 0,
    dy: -2,
  }
  verify(applyBoardEditsWithChange(s, [{ ...move, detach: true }]).text, 1)
  verify(
    applyBoardEditsWithChange(s.replace('chamfer top_right', 'chamfer bottom_left'), [move]).text,
  )
  const locked = fixture('chamfer-lock')
  verify(locked, 1)
  verify(
    applyBoardEditsWithChange(locked, [
      { ...move, uuids: [parseKicadBoard(locked).footprints[0].uuid], dx: -2, dy: 0 },
    ]).text,
    1,
  )
}, 60000)

it.each(['arc-short', 'arc-drag', 'line-drag', 'rect-drag'])(
  'checks %s at the apex against KiCad',
  (name) => {
    let source = fixture(name === 'arc-short' ? name : 'arc-drag')
    if (name === 'rect-drag') source = source.replace('smd circle', 'smd rect')
    if (name === 'line-drag')
      source =
        source.replace('(at 30 9.5008)', '(at 25 9.6008)').trimEnd().slice(0, -1) +
        '(segment (locked yes) (start 25 9.6008) (end 35 9.6008) (width 0.2) (layer "F.Cu") (net "GND") (uuid "' +
        randomUUID() +
        '")))'
    const board = parseKicadBoard(source)
    const dy = name === 'arc-short' ? 3 : -3,
      uuids = board.footprints.slice(0, 2).map((f) => f.uuid)
    const plan = planFootprintMove(board, uuids, 0, dy)
    const edit = applyBoardEditsWithChange(source, [{ op: 'move_footprint', uuids, dx: 0, dy }])
    const after = parseKicadBoard(edit.text),
      arc = after.tracks[0]
    const item: NewCopper = {
      type: 'track',
      net: arc.net,
      layers: [arc.layer],
      a: arc.start,
      b: arc.end,
      mid: arc.mid,
      radius: arc.width / 2,
    }
    const found = checkCopperBatch(after, rules, [item])
    expect(found).toEqual(new ClearanceIndex(after, rules).check(item))
    expect(found).toHaveLength(1)
    expect(found[0].at.x).toBeCloseTo(30, 5)
    expect(found[0].at.y).toBeCloseTo(10, 5)
    expect(found[0].actual).toBeCloseTo(dy > 0 ? 0 : 0.1992, 6)
    for (const mode of ['walk', 'shove'] as const)
      expect(new PnsRouter(after, rules).followPads(plan.tracks, [], mode)).toBeNull()
    expect(applyBackward(edit.text, edit.change)).toBe(source)
    verify(source)
    verify(edit.text, 0, [dy > 0 ? 'shorting_items' : 'clearance'])
  },
  60000,
)

it.each(['walk', 'shove'] as const)(
  'can %s past a locked arc into its concavity',
  (mode) => {
    const source = fixture('arc-walk'),
      board = parseKicadBoard(source)
    const line = {
      net: 'GND',
      layer: 'F.Cu',
      width: 0.2,
      points: [
        { x: 22, y: 24.4 },
        { x: 28, y: 24.4 },
      ],
    }
    const routed = new PnsRouter(board, rules).route(line, mode)
    expect(routed.problems).toEqual([])
    expect(routed.changes).toEqual({ tracks: [], vias: [] })
    expect(routed.points.at(-1)).toEqual(line.points[1])
    const result = applyBoardEditsWithChange(source, [
      {
        op: 'add_route',
        net: line.net,
        width: line.width,
        runs: [{ layer: line.layer, points: routed.points }],
        vias: [],
      },
    ])
    verify(result.text)
    expect(applyBackward(result.text, result.change)).toBe(source)
    expect(applyForward(source, result.change)).toBe(result.text)
  },
  60000,
)

const sample = fixture('arc-walk')
const head = sample.slice(0, sample.indexOf('(footprint'))
const pad = (
  ref: string,
  x: number,
  y: number,
) => `(footprint "Studio:TestPads" (layer "F.Cu") (uuid "${randomUUID()}") (at ${x} ${y})
(property "Reference" "${ref}" (at 0 -2) (layer "F.SilkS"))
(pad "1" smd rect (at 0 0) (size 0.4 0.4) (layers "F.Cu") (net "DQ0") (uuid "${randomUUID()}")))`

it('propagates a fixed joint through 320 moving crossings in one graph traversal', () => {
  const n = 320
  const source =
    head.replace('(end 62 32)', '(end 1625 32)') +
    Array.from({ length: n }, (_, i) => {
      const x = 10 + i * 5,
        y = 10 + (i % 2) * 8,
        z = 28 - y
      return (
        pad('A' + i, x, y) +
        pad('B' + i, x + 8, z) +
        `(segment (start ${x} ${y}) (end ${x + 8} ${z}) (width 0.2) (layer "F.Cu") (net "DQ0") (uuid "${randomUUID()}"))`
      )
    }).join('\n') +
    pad('P1', 12, 12) +
    ')'
  const board = parseKicadBoard(source),
    ids = board.footprints.slice(0, -1).map((f) => f.uuid)
  const start = performance.now()
  const plan = planFootprintMove(board, ids, 1, 0)
  expect(performance.now() - start).toBeLessThan(1000)
  expect(plan.tracks.flatMap((t) => t.joints)).toHaveLength(2 * n - 1)
  expect(plan.tracks.at(-1)?.joints).toHaveLength(1)
  const edit = applyBoardEditsWithChange(source, [
    { op: 'move_footprint', uuids: ids, dx: 1, dy: 0 },
  ])
  expect(applyBackward(edit.text, edit.change)).toBe(source)
  verify(source)
  verify(edit.text)
}, 60000)

it('indexes only the vicinity of 240 concentric arcs, including both ends and the apex', () => {
  const source =
    head.replace('(end 62 32)', '(end 520 280)') +
    Array.from({ length: 240 }, (_, i) => {
      const radius = 120 + i * 0.5
      return `(arc (start ${260 - radius} 260) (mid 260 ${260 - radius}) (end ${260 + radius} 260) (width 0.2) (layer "F.Cu") (net "D${i}") (uuid "${randomUUID()}"))`
    }).join('\n') +
    ')'
  const board = parseKicadBoard(source),
    index = new ClearanceIndex(board, rules)
  const probe = (x: number, y: number) =>
    index.check({
      a: { x, y },
      b: { x, y },
      type: 'track',
      layers: ['F.Cu'],
      radius: 0.1,
      net: 'SIG',
    })
  for (const [x, y] of [
    [140, 260],
    [380, 260],
    [260, 140],
  ])
    expect(probe(x, y)[0]).toMatchObject({ uuid: board.tracks[0].uuid, kind: 'short' })
  expect(probe(260, 211)).toEqual([])
  const entries = [...index['grid'].values()].reduce((sum, bucket) => sum + bucket.length, 0)
  expect(entries).toBeLessThan(300000)
  verify(source)
}, 60000)
