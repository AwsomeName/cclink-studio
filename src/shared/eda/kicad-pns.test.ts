import { describe, it, expect } from 'vitest'
import { applyBoardEdits, blankBoard } from './kicad-pcb-edit'
import { parseKicadBoard } from './kicad-pcb'
import { parseBoardRules } from './kicad-rules'
import { PnsRouter } from './kicad-pns'

const start = { x: 10, y: 10 },
  end = { x: 20, y: 10 }
const head = { net: 'SIG', layer: 'F.Cu', width: 0.25, points: [start, end] }
const rules = parseBoardRules(null, null)
function crossing(locked = false) {
  let board = applyBoardEdits(blankBoard(), [
    {
      op: 'add_route',
      net: 'CLK',
      width: 0.3,
      runs: [
        {
          layer: 'F.Cu',
          points: [
            { x: 18, y: 6 },
            { x: 18, y: 14 },
          ],
        },
      ],
      vias: [],
    },
  ])
  if (locked) board = board.replace('(segment', '(segment (locked yes)')
  return parseKicadBoard(board)
}
describe('PNS interactive routing', () => {
  it('walks either side of a fixed hull and keeps both ends', () => {
    const result = new PnsRouter(crossing(true), rules).route(head, 'walk')
    expect(result.problems).toEqual([])
    expect(result.points.length).toBeGreaterThan(2)
    expect(result.points[0]).toEqual(start)
    expect(result.points.at(-1)).toEqual(end)
    expect(result.changes.tracks).toHaveLength(0)
  })
  it('shoves a track with both endpoints connected, and walks around locked copper', () => {
    const board = crossing(),
      moved = new PnsRouter(board, rules).route(head, 'shove')
    expect(moved.problems).toEqual([])
    expect(moved.points).toEqual(head.points)
    expect(moved.changes.tracks).toHaveLength(1)
    const points = moved.changes.tracks[0].points
    expect(points[0]).toEqual(board.tracks[0].start)
    expect(points.at(-1)).toEqual(board.tracks[0].end)
    const locked = new PnsRouter(crossing(true), rules).route(head, 'shove')
    expect(locked.problems).toEqual([])
    expect(locked.changes.tracks).toHaveLength(0)
    expect(locked.points.length).toBeGreaterThan(2)
  })
  it('stops before locked copper when the requested endpoint is inside the hull', () => {
    const router = new PnsRouter(crossing(true), rules)
    const target = { x: 18, y: 10 }
    const result = router.route({ ...head, points: [start, target] }, 'walk')
    expect(result.problems.length).toBeGreaterThan(0)
    expect(result.points.at(-1)!.x).toBeGreaterThan(start.x)
    expect(result.points.at(-1)!.x).toBeLessThan(target.x)
    expect(router.route({ ...head, points: result.points }, 'highlight').problems).toEqual([])
  })
  it('moves a via with its traces on both layers', () => {
    const at = { x: 18, y: 10 }
    const board = parseKicadBoard(
      applyBoardEdits(blankBoard(), [
        {
          op: 'add_route',
          net: 'CLK',
          width: 0.3,
          runs: [
            { layer: 'F.Cu', points: [at, { x: 18, y: 5 }] },
            { layer: 'B.Cu', points: [at, { x: 18, y: 14 }] },
          ],
          vias: [{ at, size: 0.7, drill: 0.3 }],
        },
      ]),
    )
    const result = new PnsRouter(board, rules).route(head, 'shove')
    expect(result.problems).toEqual([])
    expect(result.changes.vias).toHaveLength(1)
    expect(result.changes.tracks).toHaveLength(2)
    for (const track of result.changes.tracks)
      expect(track.points[0]).toEqual(result.changes.vias[0].at)
  })
})
