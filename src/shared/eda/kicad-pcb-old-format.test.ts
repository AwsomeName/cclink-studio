import { describe, expect, it } from 'vitest'
import { parseKicadBoard } from './kicad-pcb'
import { computeBoardConnectivity } from './kicad-pcb-connectivity'
import { applyBoardEdits, netWriter, zoneFillsFrom } from './kicad-pcb-edit'

/** A KiCad 9 board: numbered net table, pads `(net N "name")`, tracks `(net N)`. */
const OLD = `(kicad_pcb
	(version 20241229)
	(generator "pcbnew")
	(generator_version "9.0")
	(layers
		(0 "F.Cu" signal)
		(2 "B.Cu" signal)
		(25 "Edge.Cuts" user)
	)
	(net 0 "")
	(net 1 "GND")
	(net 2 "VCC")
	(footprint "R:R_0603"
		(layer "F.Cu")
		(uuid "fp-1")
		(at 10 10)
		(property "Reference" "R1" (at 0 0) (layer "F.SilkS"))
		(pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu") (net 1 "GND") (uuid "p1"))
		(pad "2" smd rect (at 1 0) (size 1 1) (layers "F.Cu") (net 2 "VCC") (uuid "p2"))
	)
	(segment (start 9 10) (end 9 14) (width 0.25) (layer "F.Cu") (net 1) (uuid "t1"))
)
`

describe('older (numbered net) boards', () => {
  it('routes on existing and new nets in the board’s own format', () => {
    const text = applyBoardEdits(OLD, [
      {
        op: 'add_route',
        net: 'GND',
        width: 0.25,
        runs: [
          {
            layer: 'F.Cu',
            points: [
              { x: 9, y: 14 },
              { x: 12, y: 14 },
            ],
          },
        ],
        vias: [{ at: { x: 12, y: 14 }, size: 0.6, drill: 0.3 }],
      },
      {
        op: 'add_route',
        net: 'SDA',
        width: 0.2,
        runs: [
          {
            layer: 'B.Cu',
            points: [
              { x: 20, y: 20 },
              { x: 25, y: 20 },
            ],
          },
        ],
        vias: [],
      },
    ])
    expect(text).toContain('(net 3 "SDA")')
    expect(text).not.toMatch(/\(net "/)
    const board = parseKicadBoard(text)
    expect(board.namedNets).toBe(false)
    expect(board.tracks.map((track) => track.net)).toEqual(['GND', 'GND', 'SDA'])
    expect(board.vias[0].net).toBe('GND')
    // The new declaration sits with the others, numbered after them.
    expect(text.indexOf('(net 3 "SDA")')).toBeGreaterThan(text.indexOf('(net 2 "VCC")'))
    expect(text.indexOf('(net 3 "SDA")')).toBeLessThan(text.indexOf('(footprint'))
  })

  it('adds zones with net and net_name, and keeps refilled zones in the same style', () => {
    const text = applyBoardEdits(OLD, [
      {
        op: 'add_zone',
        net: 'GND',
        layer: 'B.Cu',
        outline: [
          { x: 0, y: 0 },
          { x: 30, y: 0 },
          { x: 30, y: 30 },
        ],
      },
    ])
    const zone = parseKicadBoard(text).zones[0]
    expect(zone.net).toBe('GND')
    expect(text).toContain('(net_name "GND")')
    // KiCad writes refilled zones in the current format; they come back in the old one.
    const refilled = text
      .replace('(zone\n\t\t(net 1)', '(zone\n\t\t(net "GND")')
      .replace(/\n\t\t\(net_name "GND"\)/, '')
      .replace(
        '\t)\n)\n',
        '\t\t(filled_polygon (layer "B.Cu") (pts (xy 1 1) (xy 2 1) (xy 2 2)))\n\t)\n)\n',
      )
    const fills = zoneFillsFrom(refilled)
    expect(fills[0].text).toContain('(net "GND")')
    const back = applyBoardEdits(text, [{ op: 'set_zone_fills', zones: fills }])
    expect(back).not.toMatch(/\(zone\s+\(net "/)
    const after = parseKicadBoard(back).zones[0]
    expect(after.net).toBe('GND')
    expect(after.filled).toHaveLength(1)
  })

  it('updates pad nets from the schematic, declaring new nets', () => {
    const text = applyBoardEdits(OLD, [
      {
        op: 'update_board',
        plan: {
          add: [],
          fields: [],
          padNets: [
            { uuid: 'fp-1', pad: '1', net: 'GND' },
            { uuid: 'fp-1', pad: '2', net: '+3V3' },
          ],
        },
      },
    ])
    expect(text).toContain('(net 3 "+3V3")')
    expect(text).toMatch(/\(pad "2"[^\n]*\(net 3 "\+3V3"\)/)
    const board = parseKicadBoard(text)
    expect(board.footprints[0].pads.map((pad) => pad.net)).toEqual(['GND', '+3V3'])
    expect(computeBoardConnectivity(board).itemNet.get('fp-1:2')).toBe('+3V3')
  })

  it('numbers nets in footprints added from the library', () => {
    const footprint = `(footprint "C:C_0603"
	(layer "F.Cu")
	(uuid "fp-2")
	(at 20 10)
	(pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu") (net "GND") (uuid "q1"))
	(pad "2" smd rect (at 1 0) (size 1 1) (layers "F.Cu") (net "AUDIO \\"L\\"") (uuid "q2"))
)`
    const text = applyBoardEdits(OLD, [
      { op: 'update_board', plan: { add: [footprint], fields: [], padNets: [] } },
    ])
    expect(text).toContain('(net 1 "GND") (uuid "q1")')
    expect(text).toContain('(net 3 "AUDIO \\"L\\"")')
    const added = parseKicadBoard(text).footprints.find((fp) => fp.uuid === 'fp-2')!
    expect(added.pads.map((pad) => pad.net)).toEqual(['GND', 'AUDIO "L"'])
  })

  it('writes KiCad 10 boards by name', () => {
    const named = OLD.replace(/\t\(net \d+ "[^"]*"\)\n/g, '')
      .replace(/\(net \d+ ("[^"]*")\)/g, '(net $1)')
      .replace('(net 1)', '(net "GND")')
    const writer = netWriter(parseKicadBoard(named))
    expect(writer.item('X')).toBe('(net "X")')
    expect(writer.declarations(named)).toEqual([])
  })
})
