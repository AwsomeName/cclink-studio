import { randomUUID } from 'node:crypto'
import { exportDsn } from '../../shared/eda/kicad-specctra'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ClearanceIndex, checkCopperBatch } from '../../shared/eda/kicad-clearance'
import { parseKicadBoard as parse } from '../../shared/eda/kicad-pcb'
import {
  applyBoardEditsWithChange,
  planFootprintMove,
  type BoardEditOp,
} from '../../shared/eda/kicad-pcb-edit'
import {
  computeBoardConnectivity as connectivity,
  createBoardConnectivityCache,
} from '../../shared/eda/kicad-pcb-connectivity'
import { PnsRouter, posture, type RoutingMode } from '../../shared/eda/kicad-pns'
import { parseBoardRules } from '../../shared/eda/kicad-rules'
import { applyBackward, applyForward } from '../../shared/eda/text-change'

const data = (name: string) =>
  readFileSync(join(__dirname, '../../../scripts/fixtures/kicad-audit', name), 'utf8')
const board = (name: string) => data(name + '.kicad_pcb')
const rows = (name: string) =>
  data(name + '.csv')
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => line.split(','))
const rules = parseBoardRules(null, null)
const cli = process.env.KICAD_CLI
function drc(source: string, refill = false) {
  if (!cli) return
  const dir = mkdtempSync(join(tmpdir(), 'eda-audit-'))
  try {
    const file = join(dir, 'test.kicad_pcb'),
      out = join(dir, 'result.json')
    writeFileSync(file, source)
    execFileSync(cli, [
      'pcb',
      'drc',
      '--format',
      'json',
      '--severity-error',
      ...(refill ? ['--refill-zones', '--save-board'] : []),
      '-o',
      out,
      file,
    ])
    const result = JSON.parse(readFileSync(out, 'utf8')) as {
      unconnected_items: { items: { description: string }[] }[]
      violations: { type: string }[]
    }
    return { ...result, text: readFileSync(file, 'utf8') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
function verify(source: string, opens = 0) {
  expect(connectivity(parse(source)).ratsnest).toHaveLength(opens)
  const result = drc(source)
  if (result) {
    expect(result.unconnected_items).toHaveLength(opens)
    expect(result.violations).toEqual([])
  }
}
function edit(source: string, ops: BoardEditOp[]) {
  const { text, change } = applyBoardEditsWithChange(source, ops)
  expect(applyBackward(text, change)).toBe(source)
  expect(applyForward(source, change)).toBe(text)
  return text
}
// Compare by net, so fixing a different net cannot cancel a new discrepancy.
// Frozen columns are the original audit and KiCad 10.0.8. Recheck the oracle
// itself when the CLI is installed. Each board stays under KiCad's report cap.
function matrix(name: string, sets: { source: string; cases: string[][]; refill?: boolean }[]) {
  const fixed: string[] = [],
    added: string[] = [],
    remaining: string[] = []
  let total = 0
  for (const { source, cases, refill } of sets) {
    const native = drc(source, refill)
    const actual = new Set(connectivity(parse(native?.text ?? source)).ratsnest.map((r) => r.net))
    const expected = cases
      .filter((c) => c[6] === '1')
      .map((c) => c[1])
      .sort()
    if (native) {
      expect(native.violations).toEqual([])
      expect(
        native.unconnected_items.map((i) => i.items[0].description.match(/\[(N\d+)\]/)?.[1]).sort(),
      ).toEqual(expected)
    }
    expect(new Set(cases.map((c) => c[1])).size).toBe(cases.length)
    for (const c of cases) {
      total++
      const prior = c[6] !== c[11],
        diff = Number(actual.has(c[1])) !== Number(c[6]),
        id = c.slice(0, 6).join('/')
      if (prior && !diff) fixed.push(id)
      if (diff) (prior ? remaining : added).push(id)
    }
    expect([...actual].every((net) => cases.some((c) => c[1] === net))).toBe(true)
  }
  console.log(name, {
    total,
    fixed: fixed.length,
    added: added.length,
    remaining: remaining.length,
  })
  expect({ added, remaining }).toEqual({ added: [], remaining: [] })
  return fixed.length
}
it('checks all 1456 contact outcomes against the per-net baseline', () => {
  const cases = rows('contacts')
  expect(cases).toHaveLength(1456)
  expect(
    matrix(
      'contacts',
      [1, 2, 3, 4].map((i) => ({
        source: board('matrix-' + i),
        cases: cases.filter((r) => Number(r[0]) === i),
      })),
    ),
  ).toBe(160)
}, 120000)

it.each(['rect-tangent', 'pad-pair', 'trap-move', 'cut-arc', 'lock-tangent'])(
  'preserves actual components when dragging %s',
  (name) => {
    const source = board(name === 'lock-tangent' ? name : name + '-before'),
      model = parse(source)
    const split = name === 'rect-tangent' || name === 'pad-pair',
      locked = name === 'lock-tangent'
    const moving = model.footprints[split ? 2 : 0],
      uuids = [moving.uuid],
      dx = -2
    const op: BoardEditOp = { op: 'move_footprint', uuids, dx, dy: 0 }
    const plan = planFootprintMove(model, uuids, dx, 0)
    expect(plan.tracks.length).toBe(locked ? 0 : 1)
    verify(source, locked ? 1 : 0)
    const dest = {
      ...model,
      footprints: model.footprints.map((p) =>
        p === moving ? { ...p, at: { ...p.at, x: p.at.x + dx } } : p,
      ),
      tracks: model.tracks.map((t) => ({
        ...t,
        ...plan.tracks.find((q) => q.mid && q.uuid === t.uuid),
      })),
    }
    const outputs = new Set<string>()
    for (const mode of ['walk', 'shove', 'highlight'] as const) {
      const ops = [op] as BoardEditOp[]
      if (mode !== 'highlight' && plan.tracks.length) {
        const result = new PnsRouter(dest, rules).followPads(plan.tracks, [], mode)
        expect(result).toBeTruthy()
        ops.push({ op: 'reshape_copper', ...result! })
      }
      if (split) expect(() => edit(source, ops)).toThrow(/断开网络/)
      else {
        const text = edit(source, ops)
        const after = parse(text)
        expect(after.footprints[0].at.x).toBe(moving.at.x + dx)
        expect(after.tracks[0].start.x).toBeCloseTo(model.tracks[0].start.x + (locked ? 0 : dx), 6)
        outputs.add(text)
      }
    }
    for (const text of outputs) verify(text, locked ? 1 : 0)
  },
  60000,
)

it.each(['trap', 'roundhole', 'slot'])(
  'finds and avoids %s copper and hole obstacles',
  (name) => {
    const source = board(name + '-before'),
      b = parse(source),
      points = b.footprints.slice(-2).map((p) => p.at)
    const line = { net: 'SIG', points, width: 0.2, layer: 'F.Cu' }
    const copper = {
      net: line.net,
      type: 'track' as const,
      a: points[0],
      b: points[1],
      layers: [line.layer],
      radius: 0.1,
    }
    verify(source, 1)
    for (const settings of [
      rules,
      parseBoardRules('{"board":{"design_settings":{"rules":{"min_hole_clearance":0.25}}}}', null),
    ]) {
      const problems = new ClearanceIndex(b, settings).check(copper)
      expect(problems.map((p) => p.kind)).toContain(name === 'trap' ? 'short' : 'hole')
      expect(checkCopperBatch(b, settings, [copper])).toEqual(problems)
    }
    const router = new PnsRouter(b, rules)
    expect(router.route(line, 'highlight').problems.length).toBeGreaterThan(0)
    for (const mode of ['walk', 'shove'] as const) {
      const result = router.route(line, mode)
      expect(result.problems).toEqual([])
      expect(result.points.length).toBeGreaterThan(2)
      verify(
        edit(source, [
          {
            op: 'add_route',
            net: line.net,
            width: line.width,
            runs: [{ layer: line.layer, points: result.points }],
            vias: [],
          },
        ]),
      )
    }
  },
  60000,
)

it.each([false, true])(
  'compares all 32 fill contacts (refill %s)',
  (refill) => {
    const cases = rows('zone-matrix').map(([net, shape, y, x, native, old]) => [
      'zone',
      net,
      shape,
      'fill',
      x,
      y,
      native,
      '',
      '',
      '',
      '',
      old,
    ])
    expect(cases).toHaveLength(32)
    expect(matrix('zones', [{ source: board('zone-matrix'), cases, refill }])).toBe(9)
  },
  60000,
)
it('distinguishes an off-centre connection from a 10 µm gap', () => {
  verify(board('zone-gap'), 1)
  verify(board('zone-offset'))
})

const explicit = parseBoardRules(
  '{"board":{"design_settings":{"rules":{"min_copper_edge_clearance":0.5,"min_track_width":0.2}}}}',
  null,
)
it.each(['inner', 'inner-grid', 'fp'])(
  'checks exact Edge.Cuts distances on %s',
  (name) => {
    const source = board(name + '-before'),
      b = parse(source),
      points = b.footprints.slice(-2).map((p) => p.at)
    const line = { net: 'SIG', points, width: 0.2, layer: 'F.Cu' }
    const copper = {
      net: line.net,
      type: 'track' as const,
      a: points[0],
      b: points[1],
      layers: [line.layer],
      radius: 0.1,
    }
    const route = (p: typeof points) =>
      edit(source, [
        {
          op: 'add_route',
          net: line.net,
          width: line.width,
          runs: [{ layer: line.layer, points: p }],
          vias: [],
        },
      ])
    verify(source, 1)
    if (cli)
      expect(drc(route(points))?.violations.map((v) => v.type)).toContain('copper_edge_clearance')
    for (const settings of [rules, explicit]) {
      const problems = new ClearanceIndex(b, settings).check(copper)
      expect(problems[0].kind).toBe('edge')
      expect(problems[0].actual).toBeCloseTo(name === 'fp' ? 0.2 : 0.47, 3)
      expect(checkCopperBatch(b, settings, [copper])).toEqual(problems)
      const router = new PnsRouter(b, settings)
      for (const mode of ['highlight', 'walk', 'shove'] as const) {
        const result = router.route(line, mode)
        if (result.problems.length) expect(result.problems[0].kind).toBe('edge')
        else {
          expect(mode).not.toBe('highlight')
          verify(route(result.points))
        }
      }
    }
  },
  60000,
)

it('checks selected widths including explicit smaller minima', () => {
  const b = parse(board('width-before'))
  const line = {
    net: 'GND',
    points: posture(b.footprints[2].at, b.footprints[3].at),
    width: 0.15,
    layer: 'F.Cu',
  }
  for (const mode of ['walk', 'shove', 'highlight'] as const)
    expect(new PnsRouter(b, rules).route(line, mode).problems[0]).toMatchObject({
      kind: 'width',
      required: 0.2,
    })
  const permissive = parseBoardRules(
    '{"board":{"design_settings":{"rules":{"min_track_width":0.1}}}}',
    null,
  )
  expect(new PnsRouter(b, permissive).route(line, 'shove').problems).toEqual([])
})

it('checks both directions and every locked-arc route against the 48 previous outcomes', async () => {
  const cases = rows('arc-routes')
  expect(cases).toHaveLength(48)
  let fixed = 0
  const added: string[] = [],
    remaining: string[] = []
  for (const [name, mode, x, y, w, old, , violation] of cases) {
    // Let Vitest process worker messages between synchronous CLI invocations.
    await new Promise<void>((resolve) => setImmediate(resolve))
    const prior = old === 'stopped' || !!violation
    try {
      const source =
        name === 'arc-edge'
          ? board('arc-edge-before')
          : data('../kicad-editing-regressions/' + name + '.kicad_pcb')
      const b = parse(source),
        pads = b.footprints.slice(-2).map((p) => p.at)
      if (pads[0].x !== Number(x)) pads.reverse()
      expect(pads[0]).toMatchObject({ x: Number(x), y: Number(y) })
      const line = {
        net: 'GND',
        points: posture(pads[0], pads[1]),
        width: Number(w),
        layer: 'F.Cu',
      }
      const outputs = new Set<string>()
      for (const settings of [rules, explicit]) {
        const result = new PnsRouter(b, settings).route(line, mode as RoutingMode)
        if (line.width < 0.2) {
          expect(result.problems[0]).toMatchObject({ kind: 'width', required: 0.2 })
          continue
        }

        expect(result.problems, [name, mode, x, y, w].join('/')).toEqual([])
        expect(result.changes).toEqual({ tracks: [], vias: [] })
        const text = edit(source, [
          {
            op: 'add_route',
            net: line.net,
            width: line.width,
            runs: [{ layer: line.layer, points: result.points }],
            vias: [],
          },
        ])
        for (const { node } of b.tracks) expect(text).toContain(source.slice(node.start, node.end))
        outputs.add(text)
      }
      for (const text of outputs) verify(text)
      if (prior) fixed++
    } catch (error) {
      ;(prior ? remaining : added).push([name, mode, x, y, w, String(error)].join('/'))
    }
  }
  console.log('routes', {
    total: cases.length,
    fixed,
    added: added.length,
    remaining: remaining.length,
  })
  expect({ fixed, added, remaining }).toEqual({ fixed: 16, added: [], remaining: [] })
}, 120000)

it('reuses nearest cluster distances on one isolated 640-pad net', () => {
  const source = board('gnd-640'),
    b = parse(source)
  for (const count of [80, 160, 320, 640]) {
    const sub = { ...b, footprints: b.footprints.slice(0, count) },
      cache = createBoardConnectivityCache()
    const initial = connectivity(sub, cache).ratsnest
    const start = performance.now(),
      warm = connectivity(sub, cache).ratsnest,
      elapsed = performance.now() - start
    console.log('isolated', count, elapsed)
    expect(initial).toHaveLength(count - 1)
    expect(warm).toEqual(initial)
    if (count === 640) expect(elapsed).toBeLessThan(1200)
    if (count === 320)
      verify(source.split('(footprint').slice(0, 321).join('(footprint') + ')', 319)
  }
}, 30000)

it('checks 60 self, group, nested and unlocked edits plus six DSN exclusions', () => {
  const f = (name: string) => data('../kicad-editing-regressions/' + name + '.kicad_pcb')
  const xy = (x: number, y: number) => ({ x, y })
  function locked(s: string, prefix: string, id: string, kind: string) {
    const grp = (id: string, parent: string, lock: boolean) =>
      '(group "g' +
      parent +
      '" (uuid "' +
      parent +
      '") ' +
      (lock ? '(locked yes)' : '') +
      ' (members "' +
      id +
      '"))'
    const sub = randomUUID(),
      top = randomUUID()
    return kind === 'self'
      ? s.replace('(' + prefix + ' ', '(' + prefix + ' (locked yes) ')
      : kind === 'none'
        ? s
        : s.trimEnd().slice(0, -1) +
          grp(id.toUpperCase(), sub, kind === 'group') +
          (kind === 'nested' ? grp(sub.toUpperCase(), top, true) : '') +
          ')'
  }
  let blocked = 0,
    allowed = 0,
    dsn = 0
  const s = board('lock-matrix')
  for (const type of ['footprint', 'segment', 'via', 'zone', 'gr_rect'] as const) {
    const orig = type === 'zone' ? f('cut-zone') : s,
      b = parse(orig)
    const id = {
      footprint: b.footprints[0],
      segment: b.tracks[0],
      via: b.vias[0],
      zone: b.zones[0],
      gr_rect: b.graphics[0],
    }[type].uuid
    const ops: BoardEditOp[] = [{ op: 'delete_board_items', uuids: [id] }]
    const move: Extract<BoardEditOp, { op: 'move_footprint' }> = {
      op: 'move_footprint',
      uuids: [b.footprints[0].uuid],
      dx: 0,
      dy: 1,
    }
    if (type === 'footprint')
      ops.push(
        move,
        { ...move, detach: true },
        { op: 'flip_footprint', uuid: id },
        { op: 'rotate_footprint', uuid: id },
      )
    if (type === 'segment' || type === 'via')
      ops.push(move, {
        op: 'reshape_copper',
        tracks:
          type === 'segment' ? [{ uuid: id, points: [xy(10, 15), xy(12, 14), xy(30, 15)] }] : [],
        vias: type === 'via' ? [{ uuid: id, at: xy(10.1, 15) }] : [],
      })
    if (type === 'zone' || type === 'gr_rect')
      ops.push({
        op: 'set_shape_points',
        uuid: id,
        points:
          type === 'zone'
            ? [xy(10, 14), xy(31, 14), xy(31, 16), xy(10, 16)]
            : [xy(4, 4), xy(63, 32)],
      })
    for (const kind of ['self', 'group', 'nested', 'none']) {
      const text = locked(orig, type, id, kind)
      for (const op of ops) {
        if (kind === 'none') {
          expect(edit(text, [op])).not.toBe(text)
          allowed++
        } else {
          expect(() => edit(text, [op])).toThrow(/锁定/)
          blocked++
        }
      }
      if ((type === 'segment' || type === 'via') && kind !== 'none') {
        const design = exportDsn(parse(text), rules, {
          scope: 'nets',
          selection: ['DQ0'],
          layers: ['F.Cu', 'B.Cu'],
          keep: false,
        })
        if (!design.remove.includes(id)) dsn++
      }
    }
  }

  expect({ blocked, allowed, dsn }).toEqual({ blocked: 45, allowed: 15, dsn: 6 })
})

const oldDrops: [string, number, string[]][] = [
  ['cut-arc', 1, []],
  ['rect-tangent', 1, []],
  ['pad-pair', 1, []],
  ['trap-move', 1, []],
  ['trap', 0, ['shorting_items']],
  ['slot', 0, ['copper_edge_clearance', 'hole_clearance']],
  ['roundhole', 0, ['hole_clearance']],
  ['inner', 0, ['copper_edge_clearance']],
  ['inner-grid', 0, ['copper_edge_clearance']],
  ['fp', 0, ['copper_edge_clearance']],
  ['width', 0, Array(5).fill('track_width')],
]
it.each(oldDrops)(
  'detects the original bad drop on %s',
  (name, opens, violations) => {
    const text = board(name + '-after')
    const model = parse(text)
    expect(connectivity(model).ratsnest).toHaveLength(opens)
    const result = drc(text)
    if (result) {
      expect(result.unconnected_items).toHaveLength(opens)
      expect(result.violations.map((v) => v.type).sort()).toEqual(violations)
    }
  },
  30000,
)
