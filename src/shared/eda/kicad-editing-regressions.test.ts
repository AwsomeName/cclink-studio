import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { computeConnectivity } from './kicad-connectivity'
import { parseKicadSchematic } from './kicad-schematic'
import { parseKicadBoard } from './kicad-pcb'
import { applyBoardEditsWithChange } from './kicad-pcb-edit'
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
