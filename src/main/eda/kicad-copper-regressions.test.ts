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
import { PnsRouter, posture } from '../../shared/eda/kicad-pns'
import { lineLength } from '../../shared/eda/kicad-pns-geometry'
import { parseBoardRules } from '../../shared/eda/kicad-rules'
import { applyBackward, applyForward } from '../../shared/eda/text-change'

const rules = parseBoardRules(null, null)
const fixture = (name: string) =>
  readFileSync(
    join(__dirname, '../../../scripts/fixtures/kicad-editing-regressions', name + '.kicad_pcb'),
    'utf8',
  )
const cli = process.env.KICAD_CLI
function verify(
  text: string,
  opens = 0,
  violations: string[] = [],
  refill = false,
  project?: string,
) {
  expect(computeBoardConnectivity(parseKicadBoard(text)).ratsnest).toHaveLength(opens)
  if (!cli || !existsSync(cli)) return
  const dir = mkdtempSync(join(tmpdir(), 'kicad-copper-'))
  try {
    const file = join(dir, 'probe.kicad_pcb'),
      out = join(dir, 'report.json')
    writeFileSync(file, text)
    if (project) writeFileSync(join(dir, 'probe.kicad_pro'), project)
    execFileSync(
      cli,
      [
        'pcb',
        'drc',
        ...(refill ? ['--refill-zones', '--save-board'] : []),
        '--format',
        'json',
        '--severity-error',
        '-o',
        out,
        file,
      ],
      {
        stdio: 'pipe',
      },
    )
    const report = JSON.parse(readFileSync(out, 'utf8'))
    expect(report.unconnected_items).toHaveLength(opens)
    expect(report.violations.map((v: { type: string }) => v.type)).toEqual(violations)
    if (refill) {
      const refilled = parseKicadBoard(readFileSync(file, 'utf8'))
      expect(computeBoardConnectivity(refilled).ratsnest).toHaveLength(opens)
      return refilled
    }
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
  'can %s around both sides of a locked arc and into its concavity',
  (mode) => {
    for (const [name, x, y] of [
      ['arc-walk', 28, 24.4],
      ['arc-across', 38, 22],
    ] as const) {
      const source = fixture(name),
        board = parseKicadBoard(source)
      const line = {
        net: 'GND',
        layer: 'F.Cu',
        width: 0.2,
        points: [
          { x: 22, y },
          { x, y },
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
    }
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

it('uses the KiCad default chamfer to protect a locked contact', () => {
  const s = fixture('default-cut')
  const move = {
    op: 'move_footprint' as const,
    uuids: [parseKicadBoard(s).footprints[0].uuid],
    dx: -2,
    dy: 0,
  }
  verify(s)
  expect(() => applyBoardEditsWithChange(s, [move])).toThrow('锁定')
  verify(applyBoardEditsWithChange(s, [{ ...move, detach: true }]).text, 1)
  const explicit = s.replace('(chamfer top_right)', '(chamfer_ratio 0.2) (chamfer top_right)')
  expect(parseKicadBoard(s).footprints[0].pads[0].chamfer).toEqual(
    parseKicadBoard(explicit).footprints[0].pads[0].chamfer,
  )
}, 60000)

it('checks actual zone edges between pad vertices and preserves a true gap after refill', () => {
  const source = fixture('cut-zone')
  verify(source, 0, [], true)
  verify(source.replaceAll('11.8', '12.1'), 1, [], true)
  // Only the cut-away area lies inside the zone.
  verify(
    source
      .replaceAll('11.8', '11.7')
      .replaceAll('14.8', '13.1')
      .replaceAll('15.2', '13.5')
      .replace('30 15', '30 13.3'),
    1,
    [],
    true,
  )
}, 60000)

it('keeps the full 0.6 cut and default 0.2 cut clear of nearby locked ends', () => {
  for (const s of [
    fixture('wide-cut'),
    fixture('default-cut')
      .replace('rratio 0.5', 'rratio 0.25')
      .replace('11.58', '11.72')
      .replaceAll('13.42', '13.28'),
  ]) {
    verify(s, 1)
    const edit = applyBoardEditsWithChange(s, [
      { op: 'move_footprint', uuids: [parseKicadBoard(s).footprints[0].uuid], dx: -2, dy: 0 },
    ])
    expect(edit.text).toBe(s.replace('(at 10 15)', '(at 8 15)'))
    expect(applyBackward(edit.text, edit.change)).toBe(s)
    verify(edit.text, 1)
  }
}, 60000)

it('locates a keepout collision on a swept arc without rescanning 2048 edges per candidate', () => {
  const pts = Array.from({ length: 2048 }, (_, i) => {
    const angle = (i * Math.PI) / 1024
    return `(xy ${(30 + Math.cos(angle)).toFixed(6)} ${(19.05 + Math.sin(angle)).toFixed(6)})`
  }).join(' ')
  const zone = `(zone (net "") (layer "F.Cu") (uuid "${randomUUID()}") (hatch edge 0.5)
    (keepout (tracks not_allowed) (vias allowed) (pads allowed) (copperpour allowed) (footprints allowed)) (polygon (pts ${pts})))`
  const source = sample.replace('28 24.4', '38 24.4').trimEnd().slice(0, -1) + zone + ')'
  const b = parseKicadBoard(source),
    t = b.tracks[0],
    index = new ClearanceIndex(b, rules)
  const begin = performance.now()
  const hit = index.check({
    type: 'track',
    net: t.net,
    layers: [t.layer],
    a: t.start,
    mid: t.mid,
    b: t.end,
    radius: t.width / 2,
  })
  expect(performance.now() - begin).toBeLessThan(250)
  expect(hit).toHaveLength(1)
  expect(hit[0].kind).toBe('keepout')
  const { x, y } = hit[0].at
  expect(Math.hypot(x - 30, y - 25)).toBeCloseTo(5, 5)
  expect(Math.hypot(x - 30, y - 19.05)).toBeLessThanOrEqual(1.000001)
  verify(source, 1, ['items_not_allowed'])
}, 60000)

it('translates a dense 2000-way crossing without constructing pairwise adjacency', () => {
  const endpoints = (pad('A1', 12, 16) + pad('A2', 48, 16))
    .replaceAll('smd rect', 'smd circle')
    .replaceAll('size 0.4 0.4', 'size 12 12')
  const source =
    head +
    endpoints +
    Array.from({ length: 2000 }, (_, i) => {
      const y = 11 + i / 200
      return `(segment (start 12 ${y.toFixed(3)}) (end 48 ${(32 - y).toFixed(3)}) (width 0.2) (layer "F.Cu") (net "DQ0") (uuid "${randomUUID()}"))`
    }).join('\n') +
    ')'
  const b = parseKicadBoard(source),
    ids = b.footprints.map((f) => f.uuid)
  const begin = performance.now()
  const plan = planFootprintMove(b, ids, 1, 0)
  expect(performance.now() - begin).toBeLessThan(500)
  expect(plan.tracks).toHaveLength(2000)
  expect(plan.tracks.every((t) => !t.joints.length && t.start.x === 13 && t.end.x === 49)).toBe(
    true,
  )
  const edited = applyBoardEditsWithChange(source, [
    { op: 'move_footprint', uuids: ids, dx: 1, dy: 0 },
  ])
  expect(applyBackward(edited.text, edited.change)).toBe(source)
  verify(edited.text)
}, 60000)

it('does not let a tangent to two 60% cuts hide a broken connection in any drag mode', () => {
  const source = fixture('tangent-drag')
  const board = parseKicadBoard(source)
  const third = board.footprints.find((f) => f.reference === 'A3')!
  const move = { op: 'move_footprint' as const, uuids: [third.uuid], dx: -2, dy: 0 }
  verify(source)
  const destination = {
    ...board,
    footprints: board.footprints.map((f) =>
      f === third ? { ...f, at: { x: f.at.x - 2, y: f.at.y } } : f,
    ),
  }
  const plan = planFootprintMove(board, move.uuids, move.dx, 0)
  expect(() => applyBoardEditsWithChange(source, [move])).toThrow('DQ0')
  for (const mode of ['walk', 'shove'] as const) {
    const follow = new PnsRouter(destination, rules).followPads(plan.tracks, [], mode)
    expect(follow).not.toBeNull()
    expect(() =>
      applyBoardEditsWithChange(source, [move, { op: 'reshape_copper', ...follow! }]),
    ).toThrow('DQ0')
  }
  // The formerly accepted result kept the trace on A3 but separated A1.
  verify(source.replaceAll('7.85 15', '5.85 15'), 1)
}, 60000)

it('distinguishes a locked tangent from 1 nm of copper across adjacent chamfers', () => {
  const source = fixture('tangent-lock')
  const move = {
    op: 'move_footprint' as const,
    uuids: [parseKicadBoard(source).footprints[0].uuid],
    dx: -2,
    dy: 0,
  }
  for (const text of [source, source.replace('start 12 14.5', 'start 11.75 14.5')]) {
    verify(text, 1)
    const step = applyBoardEditsWithChange(text, [move])
    expect(step.text).toBe(text.replace('(at 10 15)', '(at 8 15)'))
    expect(applyBackward(step.text, step.change)).toBe(text)
    verify(step.text, 1)
  }
  for (const y of ['14.500001', '14.8']) {
    const contact = source.replaceAll('14.5', y)
    verify(contact)
    expect(() => applyBoardEditsWithChange(contact, [move])).toThrow('锁定')
  }
}, 60000)

const projectEdge = (value: number) =>
  JSON.stringify({ board: { design_settings: { rules: { min_copper_edge_clearance: value } } } })

it('uses KiCad’s standalone board edge clearance but respects an explicit zero', () => {
  const trace = {
    type: 'track' as const,
    layers: ['F.Cu'],
    net: 'GND',
    radius: 0.1,
    a: { x: 10, y: 4.49 },
    b: { x: 30, y: 4.49 },
  }
  const bare = head + ')'
  const probe = (project: string | null) =>
    new ClearanceIndex(parseKicadBoard(bare), parseBoardRules(project, null)).check(trace)
  expect(probe(null)[0]).toMatchObject({ kind: 'edge', required: 0.5 })
  expect(probe(projectEdge(0))).toEqual([])
  const withTrace = applyBoardEditsWithChange(bare, [
    {
      op: 'add_route',
      net: trace.net,
      width: 0.2,
      runs: [{ layer: 'F.Cu', points: [trace.a, trace.b] }],
      vias: [],
    },
  ]).text
  verify(withTrace, 0, ['copper_edge_clearance'])
  verify(withTrace, 0, [], false, projectEdge(0))
}, 60000)

it.each(['walk', 'shove'] as const)(
  'can %s past the end of a locked arc beside a board edge',
  (mode) => {
    const source = fixture('arc-edge'),
      board = parseKicadBoard(source)
    const from = { x: 22, y: 24.4 },
      to = { x: 28, y: 27 }
    const line = { net: 'GND', layer: 'F.Cu', width: 0.2, points: posture(from, to) }
    for (const project of [undefined, projectEdge(0.5)]) {
      const routed = new PnsRouter(board, parseBoardRules(project ?? null, null)).route(line, mode)
      expect(routed.problems).toEqual([])
      expect(routed.points.at(-1)).toEqual(to)
      expect(lineLength(routed.points)).toBeLessThan(11)
      expect(routed.changes).toEqual({ tracks: [], vias: [] })
      const result = applyBoardEditsWithChange(source, [
        {
          op: 'add_route',
          net: line.net,
          width: line.width,
          runs: [{ layer: line.layer, points: routed.points }],
          vias: [],
        },
      ])
      verify(result.text, 0, [], false, project)
      expect(applyBackward(result.text, result.change)).toBe(source)
    }
  },
  60000,
)

it('bounds long pad checks against a comb fill before and after a KiCad refill', () => {
  const points = ['(xy 11.3 10)']
  for (let i = 0; i < 150; i++) {
    const x = 11.3 + i * 0.4
    points.push(
      `(xy ${x.toFixed(1)} 160) (xy ${(x + 0.2).toFixed(1)} 160) (xy ${(x + 0.2).toFixed(1)} 10) (xy ${(x + 0.4).toFixed(1)} 10)`,
    )
  }
  points.push('(xy 71.3 8) (xy 11.3 8)')
  const source = fixture('cut-zone')
    .replace('(at 10 15)', '(at 10 85)')
    .replace('(size 4 4)', '(size 2 150)')
    .replace('(at 30 15)', '(at 30 9)')
    .replace('(end 62 32)', '(end 185 190)')
    .replaceAll('(xy 11.8 14.8) (xy 31 14.8) (xy 31 15.2) (xy 11.8 15.2)', points.join(' '))
  const check = (board: ReturnType<typeof parseKicadBoard>) => {
    expect(board.zones[0].filled[0].points.length).toBeGreaterThan(600)
    const start = performance.now()
    const result = computeBoardConnectivity(board)
    expect(performance.now() - start).toBeLessThan(250)
    expect(result.ratsnest).toHaveLength(1)
  }
  check(parseKicadBoard(source))
  const filled = verify(source, 1, [], true)
  if (filled) check(filled)
}, 60000)
