import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { computeConnectivity } from './kicad-connectivity'
import { parseKicadSchematic } from './kicad-schematic'
import { parseKicadBoard } from './kicad-pcb'
import { computeBoardConnectivity } from './kicad-pcb-connectivity'
import { applyBoardEditsWithChange, planFootprintMove, type BoardEditOp } from './kicad-pcb-edit'
import { PnsRouter } from './kicad-pns'
import { meander } from './kicad-pns-tuning'
import { parseBoardRules } from './kicad-rules'
import { applyBackward } from './text-change'
import { list, str } from './sexpr'

const fixture = (name: string) =>
  readFileSync(join(process.cwd(), 'scripts/fixtures/kicad-editing-regressions', name), 'utf8')
const rules = parseBoardRules(null, null)
const tee = fixture('tee.kicad_pcb')
const board = parseKicadBoard(tee)
const track = board.tracks[0]
it('preserves an interior T joint when dragging to either side and undoes the complete change', () => {
  const router = new PnsRouter(board, rules)
  expect(router.dragSegment(track.uuid, track.start, 'shove')?.changes).toEqual({
    tracks: [],
    vias: [],
  })
  for (const y of [20, 26]) {
    const result = router.dragSegment(track.uuid, { x: 18, y }, 'shove')!
    expect(result.points).toContainEqual(board.tracks[1].start)
    expect(result.points.some((p) => p.y === y)).toBe(true)
    const edit = applyBoardEditsWithChange(tee, [{ op: 'reshape_copper', ...result.changes }])
    expect(applyBackward(edit.text, edit.change)).toBe(tee)
  }
})
it('merges corresponding members of touching bus vectors but keeps disconnected buses separate', () => {
  const source = fixture('alias.kicad_sch')
  const groups = (text: string) =>
    computeConnectivity(parseKicadSchematic(text))
      .nets.filter((n) => n.pins.length)
      .map((n) => n.pins.map((p) => p.number).sort())
  expect(groups(source)).toEqual([['1', '2']])
  expect(
    groups(
      source.replace('(label "X[0..3]"\n\t\t(at 38.1 25.4', '(label "X[0..3]"\n\t\t(at 38.1 30.48'),
    ),
  ).toEqual([['1'], ['2']])
  expect(groups(source.replace('(label "X0"', '(label "X1"'))).toEqual([['1'], ['2']])
})
it('respects inherited group locks during planning and writing, and preserves unlocked group membership', () => {
  const group = '79d8d643-2249-4f27-a2dc-34b16a724963'
  const subgroup = '(group "copper" (uuid "' + group + '") (members "' + track.uuid + '"))'
  const enclosing =
    '(group "locked" (uuid "acc1abbc-dc6d-4e25-9928-4da23a5532e9") (locked yes) (members "' +
    group +
    '"))'
  const inGroup = (groups: string) => tee.trimEnd().slice(0, -1) + groups + ')'
  const locked = parseKicadBoard(inGroup(subgroup + enclosing))
  expect(() => meander(locked, rules, locked.tracks[0], { x: 21, y: 26 }, 35, 38.5)).toThrow('锁定')
  const op = meander(board, rules, track, { x: 21, y: 26 }, 35, 38.5).op
  expect(() => applyBoardEditsWithChange(inGroup(subgroup + enclosing), [op])).toThrow('锁定')
  const original = inGroup(subgroup)
  const edit = applyBoardEditsWithChange(original, [op])
  const after = parseKicadBoard(edit.text)
  const members = list(list(after.root, 'group'), 'members')!
  expect(
    members.items
      .slice(1)
      .map((_, i) => str(members, i + 1))
      .sort(),
  ).toEqual(
    after.tracks
      .filter((t) => t.uuid !== board.tracks[1].uuid)
      .map((t) => t.uuid)
      .sort(),
  )
  expect(applyBackward(edit.text, edit.change)).toBe(original)
})

const move = { op: 'move_footprint' as const, uuids: [board.footprints[0].uuid], dx: 0, dy: -3 }
function checkEdit(source: string, ops: BoardEditOp[]) {
  const edit = applyBoardEditsWithChange(source, ops)
  expect(edit.text).not.toBe(source)
  expect(computeBoardConnectivity(parseKicadBoard(edit.text)).ratsnest).toEqual([])
  expect(applyBackward(edit.text, edit.change)).toBe(source)
}
it('keeps DQ0 intact while connecting the last open S pair, even when the total opens could stay constant', () => {
  const source = fixture('shove-tee.kicad_pcb')
  const b = parseKicadBoard(source)
  expect(computeBoardConnectivity(b).ratsnest.map((r) => r.net)).toEqual(['S'])
  const line = {
    net: 'S',
    layer: 'F.Cu',
    width: 0.3,
    points: [
      { x: 23, y: 23.4 },
      { x: 27, y: 23.4 },
    ],
  }
  const r = new PnsRouter(b, rules).route(line, 'shove')
  expect(r.problems).toEqual([])
  expect(r.points.at(-1)).toEqual(line.points[1])
  const route: BoardEditOp = {
    op: 'add_route',
    net: 'S',
    width: 0.3,
    runs: [{ layer: line.layer, points: r.points }],
    vias: [],
  }
  checkEdit(source, [{ op: 'reshape_copper', ...r.changes }, route])
  const branch = b.tracks[1]
  const bad: BoardEditOp = {
    op: 'reshape_copper',
    tracks: [{ uuid: branch.uuid, points: [{ x: 25, y: 24 }, branch.end] }],
    vias: [],
  }
  expect(() => applyBoardEditsWithChange(source, [bad, route])).toThrow('DQ0')
  expect(() => applyBoardEditsWithChange(source, [route, bad])).toThrow('DQ0')
})
it('preserves a flank contact 0.1 mm off centre during drag', () => {
  const off = tee.replace('(start 25 23)', '(start 25 23.1)')
  const b = parseKicadBoard(off)
  const r = new PnsRouter(b, rules).dragSegment(track.uuid, { x: 18, y: 20 }, 'shove')!
  expect(r.points).toContainEqual({ x: 25, y: 23 })
  expect(r.points.some((p) => p.y === 20)).toBe(true)
  checkEdit(off, [{ op: 'reshape_copper', ...r.changes }])
})
it('rejects severing a flank joint even when the branch endpoint is in a neighbouring grid cell', () => {
  const source = tee.replaceAll(' 23)', ' 23.85)').replace('(start 25 23.85)', '(start 25 24.05)')
  expect(computeBoardConnectivity(parseKicadBoard(source)).ratsnest).toEqual([])
  const branch = board.tracks[1]
  expect(() =>
    applyBoardEditsWithChange(source, [
      {
        op: 'reshape_copper',
        tracks: [{ uuid: branch.uuid, points: [{ x: 25, y: 25 }, branch.end] }],
        vias: [],
      },
    ]),
  ).toThrow('DQ0')
})
it('protects a midspan tee through meanders, ordinary moves, and PNS pad following', () => {
  const tune = meander(board, rules, track, { x: 21, y: 21 }, 40, null)
  checkEdit(tee, [tune.op])
  checkEdit(tee, [move])
  const plan = planFootprintMove(board, move.uuids, move.dx, move.dy)
  const dest = {
    ...board,
    footprints: board.footprints.map((f, i) => (i ? f : { ...f, at: { x: 10, y: 20 } })),
  }
  const changes = new PnsRouter(dest, rules).followPads(plan.tracks, [], 'shove')
  expect(changes).not.toBeNull()
  checkEdit(tee, [move, { op: 'reshape_copper', ...changes! }])
  expect(() =>
    applyBoardEditsWithChange(tee, [
      move,
      {
        op: 'reshape_copper',
        tracks: [{ uuid: track.uuid, points: [{ x: 10, y: 20 }, track.end] }],
        vias: [],
      },
    ]),
  ).toThrow('DQ0')
})
const alias = fixture('alias.kicad_sch')
const globalize = (source: string, name: string) =>
  source.replace('(label "' + name + '"', '(global_label "' + name + '" (shape input)')
it.each([
  [globalize(globalize(alias, 'D0'), 'X0'), ['D0:1', 'X0:2']],
  [globalize(alias, 'D0'), ['D0:1', 'D0:2']],
  [globalize(alias, 'X0'), ['X0:12']],
  [globalize(alias.replace('(label "X0"', '(label "D0"'), 'D0'), ['D0:12']],
  [
    alias
      .replace('(label "D0"', '(label "TEMP"')
      .replace('(label "X0"', '(label "D0"')
      .replace('(label "TEMP"', '(label "X0"'),
    ['D0:12'],
  ],
  [globalize(alias, 'X[0..3]'), ['X0:12']],
  [alias.replaceAll('"D', '"Z'), ['X0:12']],
] as const)('resolves bus driver scope and name %#', (source, expected) => {
  const nets = computeConnectivity(parseKicadSchematic(source)).nets.filter((n) => n.pins.length)
  expect(
    nets.map(
      (n) =>
        n.name +
        ':' +
        n.pins
          .map((p) => p.number)
          .sort()
          .join(''),
    ),
  ).toEqual(expected)
})
const nested = (uuid: string, locked = true) =>
  tee.trimEnd().slice(0, -1) +
  '(group "inner" (id "inner") (members "' +
  uuid +
  '"))(group "outer" (uuid "outer") (locked ' +
  (locked ? 'yes' : 'no') +
  ') (members "inner")))'
it('checks direct and inherited locks for bulk delete, following and placement edits', () => {
  const del: BoardEditOp = { op: 'delete_board_items', uuids: [board.tracks[1].uuid, track.uuid] }
  for (const source of [
    nested(track.uuid),
    tee.replace('(segment ', '(segment (locked yes) '),
    tee.replace('(segment ', '(segment locked '),
  ]) {
    for (const op of [del, move])
      expect(() => applyBoardEditsWithChange(source, [op])).toThrow('锁定')
    const detached = applyBoardEditsWithChange(source, [{ ...move, detach: true }])
    expect(parseKicadBoard(detached.text).tracks[0].start).toEqual(track.start)
  }
  const uuid = move.uuids[0]
  const ops: BoardEditOp[] = [
    { ...move, detach: true },
    { op: 'rotate_footprint', uuid },
    { op: 'flip_footprint', uuid },
  ]
  for (const op of ops) expect(() => applyBoardEditsWithChange(nested(uuid), [op])).toThrow('锁定')
})
it('prunes deleted members and empty groups without losing siblings or changing undo bytes', () => {
  const source = nested(track.uuid, false)
  const both = source.replace(
    '(members "inner")',
    '(members "inner" "' + board.tracks[1].uuid + '")',
  )
  for (const original of [source, both]) {
    const edit = applyBoardEditsWithChange(original, [
      { op: 'delete_board_items', uuids: [track.uuid] },
    ])
    expect(edit.text).not.toContain(track.uuid)
    expect(edit.text).not.toContain('"inner"')
    expect(edit.text.includes('"outer"')).toBe(original === both)
    expect(applyBackward(edit.text, edit.change)).toBe(original)
  }
})

it('follows edge contacts and the opposite layer of a via in pad, respecting via locks', () => {
  const edge = tee.replace('(start 10 23)', '(start 10.25 23)')
  checkEdit(edge, [move])
  const second = tee.indexOf('(footprint', tee.indexOf('(footprint') + 1)
  const through =
    tee.slice(0, second) +
    tee.slice(second).replaceAll('"F.Cu"', '"B.Cu"').replaceAll('"F.Mask"', '"B.Mask"')
  const via =
    through.trimEnd().slice(0, -1) +
    '(via (at 10 23) (size 0.7) (drill 0.3) (layers "F.Cu" "B.Cu") (net "DQ0") (uuid "ef5ad5ea-8452-5654-b4e7-51d6ca669518")))'
  const plan = planFootprintMove(parseKicadBoard(via), move.uuids, 0, -3)
  expect(plan.tracks[0].start).toEqual({ x: 10, y: 20 })
  expect(plan.vias).toHaveLength(1)
  checkEdit(via, [move])
  // Jetson C276: only the rim of a via overlaps the pad.
  const rim = via
    .replace('(via (at 10 23)', '(via (at 10.4 23)')
    .replace('(start 10 23)', '(start 10.4 23)')
  const follow = planFootprintMove(parseKicadBoard(rim), move.uuids, 0, -3)
  expect(follow.vias).toEqual(plan.vias)
  expect(follow.tracks[0].start).toEqual({ x: 10.4, y: 20 })
  checkEdit(rim, [move])
  expect(() =>
    applyBoardEditsWithChange(rim.replace('(via ', '(via (locked yes) '), [move]),
  ).toThrow('锁定')
  expect(() =>
    applyBoardEditsWithChange(via.replace('(via ', '(via (locked yes) '), [move]),
  ).toThrow('锁定')
})

it('does not pin the moving pad centre or its fanout to the old position', () => {
  const source = tee.replace('(start 10 23)', '(start 9.9 23)')
  const b = parseKicadBoard(source)
  const plan = planFootprintMove(b, move.uuids, move.dx, move.dy)
  expect(plan.tracks[0].joints).toEqual([{ x: 25, y: 23 }])
  checkEdit(source, [move])
})

it('keeps the stationary pad centre fixed when a moving pad touches the same short trace', () => {
  const source =
    tee.trimEnd().slice(0, -1) +
    '(footprint "test" (layer "F.Cu") (uuid "fixed") (at 10.25 23) (pad "1" smd rect (at 0 0) (size 0.08 0.08) (layers "F.Cu") (net "DQ0") (uuid "pin")))' +
    '(segment (start 10 23) (end 10.25 23) (width 0.2) (layer "F.Cu") (net "DQ0") (uuid "bridge")))'
  const b = parseKicadBoard(source)
  const plan = planFootprintMove(b, move.uuids, move.dx, move.dy)
  expect(plan.tracks.find((t) => t.uuid === 'bridge')?.end).toEqual({ x: 10.25, y: 23 })
  checkEdit(source, [move])
})

const edgePad = fixture('edge-pad.kicad_pcb')
const moveJ3 = { ...move, uuids: [board.footprints[2].uuid] }
const crossing = tee.replace('(start 25 23)', '(start 25 22)')
const offsetVia = fixture('offset-via.kicad_pcb')
it.each([
  [edgePad, moveJ3, { x: 32, y: 28 }],
  [crossing, { ...move, dy: -4 }, { x: 25, y: 23 }],
] as const)(
  'keeps full-span pad and track contacts during both kinds of drag %#',
  (source, op, expected) => {
    const b = parseKicadBoard(source)
    expect(computeBoardConnectivity(b).ratsnest).toEqual([])
    const plan = planFootprintMove(b, op.uuids, op.dx, op.dy)
    expect(plan.tracks.flatMap((t) => t.joints)).toContainEqual(expected)
    checkEdit(source, [op])
    const dest = {
      ...b,
      footprints: b.footprints.map((f) =>
        op.uuids.includes(f.uuid) ? { ...f, at: { x: f.at.x, y: f.at.y + op.dy } } : f,
      ),
    }
    const changes = new PnsRouter(dest, rules).followPads(plan.tracks, [], 'shove')
    expect(changes).not.toBeNull()
    checkEdit(source, [op, { op: 'reshape_copper', ...changes! }])
    const lost = plan.tracks.find((t) => t.joints.length)!
    expect(() =>
      applyBoardEditsWithChange(source, [
        op,
        {
          op: 'reshape_copper',
          tracks: [{ uuid: lost.uuid, points: [lost.start, lost.end] }],
          vias: [],
        },
      ]),
    ).toThrow('DQ0')
  },
)
it('protects the annulus of an off-centre via against midspan disconnection', () => {
  const b = parseKicadBoard(offsetVia)
  expect(computeBoardConnectivity(b).ratsnest).toEqual([])
  expect(() => applyBoardEditsWithChange(offsetVia, [{ ...moveJ3, dy: 3 }])).toThrow('DQ0')
  checkEdit(offsetVia, [move])
})
it('normalizes UUIDs at each group boundary including removal and nested locks', () => {
  const inner = '79d8d643-2249-4f27-a2dc-34b16a724963'
  const source = nested(track.uuid.toUpperCase())
    .replace('(id "inner")', '(id "' + inner + '")')
    .replace('(members "inner")', '(members "' + inner.toUpperCase() + '")')
  const del = { op: 'delete_board_items' as const, uuids: [track.uuid] }
  for (const op of [move, del])
    expect(() => applyBoardEditsWithChange(source, [op])).toThrow('锁定')
  const unlocked = source.replace('(locked yes)', '(locked no)')
  const edit = applyBoardEditsWithChange(unlocked, [del])
  expect(edit.text).not.toContain('(group ')
  expect(applyBackward(edit.text, edit.change)).toBe(unlocked)
})
const scoped = fixture('scopes.kicad_sch')
it.each([
  [scoped, ['D0:R1.1,R2.1', 'X0:R1.2,R2.2']],
  [
    scoped.replace('(global_label "X0" (shape input)', '(label "X0"'),
    ['D0:R1.1,R2.1', 'D0:R1.2,R2.2'],
  ],
  [alias.replaceAll('"D', '"Z').replaceAll('"X', '"a'), ['Z0:R1.1,R1.2']],
  [alias.replaceAll('"X', '"d'), ['D0:R1.1,R1.2']],
  [alias.replaceAll('"D', '"A').replaceAll('"X', '"A_'), ['A0:R1.1,R1.2']],
] as const)(
  'keeps local members attached to their own global scalar and orders vector drivers like KiCad %#',
  (source, expected) => {
    const nets = computeConnectivity(parseKicadSchematic(source)).nets.filter((n) => n.pins.length)
    expect(
      nets
        .map(
          (n) =>
            n.name +
            ':' +
            n.pins
              .map((p) => p.reference + '.' + p.number)
              .sort()
              .join(','),
        )
        .sort(),
    ).toEqual(expected)
  },
)
it('does not catch an unrelated locked round track end beyond a rectangular pad corner', () => {
  const source = edgePad.slice(0, edgePad.lastIndexOf('(footprint')) + ')'
  const locked = source
    .replace('(segment (start 25.25 28)', '(segment (locked yes) (start 25.34 28.34)')
    .replaceAll('45 28)', '45 28.34)')
  const op = { ...moveJ3, dx: -3, dy: 0 }
  expect(planFootprintMove(parseKicadBoard(locked), op.uuids, -3, 0).tracks).toHaveLength(1)
  checkEdit(locked, [op])
  expect(() =>
    applyBoardEditsWithChange(locked.replace('25.34 28.34', '25.30 28.30'), [op]),
  ).toThrow('锁定')
})

const oval = fixture('oval.kicad_pcb')
const arc = fixture('arc.kicad_pcb')
const cross = fixture('cross.kicad_pcb')
const dragFirst = (source: string, dx: number, dy: number) => ({
  op: 'move_footprint' as const,
  uuids: [parseKicadBoard(source).footprints[0].uuid],
  dx,
  dy,
})
it('follows a 7 µm oval contact and refuses a locked end, including rounded rectangles', () => {
  for (const source of [
    oval,
    oval
      .replace('smd oval', 'smd roundrect')
      .replace('(size 6 4)', '(size 6 4) (roundrect_rratio 0.5)'),
  ]) {
    const op = dragFirst(source, -2, 0)
    expect(computeBoardConnectivity(parseKicadBoard(source)).ratsnest).toEqual([])
    expect(() => applyBoardEditsWithChange(source, [op])).toThrow('锁定')
    checkEdit(source.replace('(locked yes)', ''), [op])
    const gap = source.replace('13.075094', '13.095094')
    expect(computeBoardConnectivity(parseKicadBoard(gap)).ratsnest).toHaveLength(1)
    expect(planFootprintMove(parseKicadBoard(gap), op.uuids, -2, 0).tracks).toHaveLength(0)
  }
})
it('protects an arc contact between chord samples without bridging a real gap', () => {
  expect(computeBoardConnectivity(parseKicadBoard(arc)).ratsnest).toEqual([])
  expect(() => applyBoardEditsWithChange(arc, [dragFirst(arc, 0, 3)])).toThrow('DQ0')
  expect(
    computeBoardConnectivity(parseKicadBoard(arc.replace('6.831911', '6.801911'))).ratsnest,
  ).toHaveLength(1)
})
it('translates a complete crossing, retaining a fixed crossing when a third pad anchors it', () => {
  const b = parseKicadBoard(cross)
  const op = { ...dragFirst(cross, 3, 3), uuids: b.footprints.slice(0, 4).map((f) => f.uuid) }
  const edited = applyBoardEditsWithChange(cross, [op])
  const after = parseKicadBoard(edited.text)
  expect(after.tracks.map((t) => [t.start, t.end])).toEqual([
    [
      { x: 23, y: 18 },
      { x: 33, y: 18 },
    ],
    [
      { x: 28, y: 13 },
      { x: 28, y: 23 },
    ],
  ])
  expect(computeBoardConnectivity(after).ratsnest).toEqual([])
  expect(applyBackward(edited.text, edited.change)).toBe(cross)
  const fixed = parseKicadBoard(cross.replace('29 16.5', '27 15').replace('"GND"', '"DQ0"'))
  for (const t of planFootprintMove(fixed, op.uuids, 3, 3).tracks)
    expect(t.joints).toContainEqual({ x: 25, y: 15 })
})

it('leaves unassigned vias and track ends alone whether locked or unlocked', () => {
  const original = fixture('unassigned.kicad_pcb')
  const trace =
    original.trimEnd().slice(0, -1) +
    '(segment (locked yes) (start 10 23) (end 10 25) (width 0.2) (layer "F.Cu") (uuid "empty")))'
  for (const source of [
    original,
    trace,
    trace.replaceAll('(locked yes)', ''),
    original.replace('(locked yes)', ''),
  ]) {
    const op = dragFirst(source, -1, 0)
    expect(planFootprintMove(parseKicadBoard(source), op.uuids, -1, 0)).toEqual({
      tracks: [],
      vias: [],
    })
    const edited = applyBoardEditsWithChange(source, [op])
    expect(edited.text).toBe(source.replace('(at 10 23)', '(at 9 23)'))
    expect(applyBackward(edited.text, edited.change)).toBe(source)
  }
})

const chamfer = fixture('chamfer.kicad_pcb')
const uncut = (s: string) => s.replace('(chamfer top_right)', '(chamfer top_left)')
it('protects the clipped corner while retaining analytic contact on the other corners', () => {
  const op = { ...dragFirst(chamfer, 0, -2), uuids: [parseKicadBoard(chamfer).footprints[1].uuid] }
  expect(() => applyBoardEditsWithChange(chamfer, [op])).toThrow('DQ0')
  const detached = applyBoardEditsWithChange(chamfer, [{ ...op, detach: true }])
  expect(computeBoardConnectivity(parseKicadBoard(detached.text)).ratsnest).toHaveLength(1)
  checkEdit(uncut(chamfer), [op])
  const flip = { op: 'flip_footprint' as const, uuid: parseKicadBoard(chamfer).footprints[0].uuid }
  const flipped = applyBoardEditsWithChange(chamfer, [flip])
  expect(flipped.text).toContain('(chamfer bottom_right)')
  expect(applyBackward(flipped.text, flipped.change)).toBe(chamfer)
})
it('allows a locked end beyond a clipped corner but refuses contact at a round one', () => {
  const source = fixture('chamfer-lock.kicad_pcb')
  const op = dragFirst(source, -2, 0)
  const result = applyBoardEditsWithChange(source, [op])
  expect(result.text).toBe(source.replace('(at 10 15)', '(at 8 15)'))
  expect(applyBackward(result.text, result.change)).toBe(source)
  expect(() => applyBoardEditsWithChange(uncut(source), [op])).toThrow('锁定')
})
const dragArc = fixture('arc-drag.kicad_pcb')
it.each(['walk', 'shove'] as const)('checks true arc clearance in %s mode', (mode) => {
  for (const [source, blocked] of [
    [dragArc, true],
    [dragArc.replace('smd circle', 'smd rect'), true],
    [dragArc.replace('9.5008', '9.5'), false],
  ] as const) {
    const b = parseKicadBoard(source)
    const op = { ...dragFirst(source, 0, -3), uuids: b.footprints.slice(0, 2).map((f) => f.uuid) }
    const plan = planFootprintMove(b, op.uuids, 0, -3)
    const dest = parseKicadBoard(applyBoardEditsWithChange(source, [op]).text)
    expect(new PnsRouter(dest, rules).followPads(plan.tracks, [], mode) === null).toBe(blocked)
  }
})
