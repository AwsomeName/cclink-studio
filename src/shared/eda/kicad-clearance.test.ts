import { describe, expect, it } from 'vitest'
import { ClearanceIndex, describeViolation } from './kicad-clearance'
import { parseKicadBoard } from './kicad-pcb'
import { applyBoardEdits, blankBoard } from './kicad-pcb-edit'
import { applyEdits } from './sexpr'
import { parseBoardRules } from './kicad-rules'

const project = JSON.stringify({
  board: {
    design_settings: {
      rules: { min_clearance: 0.1, min_copper_edge_clearance: 0.5, min_hole_clearance: 0.25 },
    },
  },
  net_settings: {
    classes: [
      { name: 'Default', clearance: 0.2, track_width: 0.2, priority: 2147483647 },
      { name: 'HV', clearance: 1, track_width: 0.5, priority: 0 },
    ],
    netclass_patterns: [{ netclass: 'HV', pattern: 'HV*' }],
  },
})

/** A 40 × 30 board with an SMD pad (net A, local clearance 0.6), an NPTH hole and a rule area. */
function board() {
  let text = applyBoardEdits(blankBoard(), [
    { op: 'add_board_outline', x: 0, y: 0, width: 40, height: 30 },
    {
      op: 'add_route',
      net: 'B',
      width: 0.2,
      runs: [
        {
          layer: 'F.Cu',
          points: [
            { x: 5, y: 10 },
            { x: 15, y: 10 },
          ],
        },
      ],
      vias: [],
    },
    {
      op: 'add_zone',
      net: '',
      layer: 'F.Cu',
      keepout: { tracks: true, vias: true, pads: false, copperpour: true, footprints: false },
      outline: [
        { x: 25, y: 20 },
        { x: 30, y: 20 },
        { x: 30, y: 25 },
        { x: 25, y: 25 },
      ],
    },
  ])
  const at = text.indexOf('\t(embedded_fonts')
  text = applyEdits(text, [
    {
      start: at,
      end: at,
      text: `\t(footprint "X:Y"
		(layer "F.Cu")
		(uuid "fp")
		(at 20 15)
		(property "Reference" "U1" (at 0 0) (layer "F.SilkS"))
		(pad "1" smd rect (at 0 0) (size 2 1) (layers "F.Cu") (net "A") (clearance 0.6) (uuid "pad-1"))
		(pad "" np_thru_hole circle (at 10 0) (size 2 2) (drill 2) (layers "*.Cu") (uuid "hole"))
	)
`,
    },
  ])
  return parseKicadBoard(text)
}

const check = (
  index: ClearanceIndex,
  net: string,
  a: { x: number; y: number },
  b: { x: number; y: number },
) => index.check({ type: 'track', net, layers: ['F.Cu'], a, b, radius: 0.1 })

describe('ClearanceIndex', () => {
  const index = new ClearanceIndex(board(), parseBoardRules(project, null))

  it('uses net class clearances and ignores copper of the same net', () => {
    // 0.3 mm from track B's edge: fine for Default (0.2), too close for HV (1.0).
    expect(check(index, 'C', { x: 5, y: 10.5 }, { x: 15, y: 10.5 })).toEqual([])
    const [hv] = check(index, 'HV1', { x: 5, y: 10.5 }, { x: 15, y: 10.5 })
    expect(hv).toMatchObject({ kind: 'clearance', required: 1, source: '网络类 HV' })
    expect(hv.actual).toBeCloseTo(0.3)
    expect(check(index, 'B', { x: 5, y: 10.2 }, { x: 15, y: 10.2 })).toEqual([])
    expect(check(index, 'C', { x: 10, y: 9 }, { x: 10, y: 11 })[0].kind).toBe('short')
  })

  it('honours a pad’s own clearance, the board edge, holes and rule areas', () => {
    const [pad] = check(index, 'C', { x: 21.5, y: 14 }, { x: 21.5, y: 16 })
    expect(pad).toMatchObject({ kind: 'clearance', required: 0.6, source: '焊盘自身间距' })
    const [edge] = check(index, 'C', { x: 0.3, y: 5 }, { x: 0.3, y: 8 })
    expect(edge).toMatchObject({ kind: 'edge', required: 0.5 })
    expect(describeViolation(edge)).toContain('离板框')
    const [hole] = check(index, 'C', { x: 31.2, y: 12 }, { x: 31.2, y: 18 })
    expect(hole).toMatchObject({ kind: 'hole', required: 0.25 })
    const [keepout] = check(index, 'C', { x: 26, y: 22 }, { x: 28, y: 22 })
    expect(keepout.kind).toBe('keepout')
  })
})
