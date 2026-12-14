import { describe, expect, it } from 'vitest'
import { footprintForBoard, planBoardUpdate, type Netlist } from './kicad-board-update'
import { parseKicadBoard } from './kicad-pcb'
import { applyBoardEdits, blankBoard } from './kicad-pcb-edit'
import { applyEdits } from './sexpr'

const footprint = (uuid: string, reference: string, path: string): string => `	(footprint "R:R_0603"
		(layer "F.Cu")
		(uuid "${uuid}")
		(at 10 10)
		(property "Reference" "${reference}" (at 0 0) (layer "F.SilkS"))
		(property "Value" "10k" (at 0 1) (layer "F.Fab"))
${path ? `		(path "${path}")\n` : ''}		(attr smd)
		(pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu") (net "A") (uuid "${uuid}-1"))
		(pad "2" smd rect (at 1 0) (size 1 1) (layers "F.Cu") (net "B") (uuid "${uuid}-2"))
	)
`

function boardWith(...footprints: string[]): string {
  const text = blankBoard()
  const at = text.indexOf('\t(embedded_fonts')
  return applyEdits(text, [{ start: at, end: at, text: footprints.join('') }])
}

const component = (reference: string, path: string) => ({
  reference,
  value: '10k',
  footprint: 'R:R_0603',
  path,
  sheetName: '/',
  sheetFile: 'demo.kicad_sch',
  fields: [],
})

const nets = (entries: Array<[string, string]>): Map<string, string> => new Map(entries)

describe('planBoardUpdate', () => {
  it('links a footprint found by reference to its symbol, as KiCad does', async () => {
    const text = boardWith(footprint('fp-1', 'R1', ''))
    const netlist: Netlist = {
      components: [component('R1', '/sym-1')],
      pinNets: nets([
        ['R1:1', 'A'],
        ['R1:2', 'B'],
      ]),
    }
    const { plan } = await planBoardUpdate(text, netlist, async () => '', 'demo.kicad_sch')
    expect(plan.links).toEqual([
      { uuid: 'fp-1', path: '/sym-1', sheetname: '/', sheetfile: 'demo.kicad_sch' },
    ])
    const updated = parseKicadBoard(applyBoardEdits(text, [{ op: 'update_board', plan }]))
    expect(updated.footprints[0].path).toBe('/sym-1')
    // Linked now: a second update has nothing left to do.
    const again = await planBoardUpdate(
      applyBoardEdits(text, [{ op: 'update_board', plan }]),
      netlist,
      async () => '',
      'demo.kicad_sch',
    )
    expect(again.plan.links).toEqual([])
    expect(again.summary.updated).toEqual([])
  })

  it('never lets a second symbol take a footprint linked to another symbol', async () => {
    // R1 on the board belongs to /sym-1; the schematic now has /sym-1 as R2 and a new R1.
    const text = boardWith(footprint('fp-1', 'R1', '/sym-1'))
    const netlist: Netlist = {
      components: [component('R1', '/sym-new'), component('R2', '/sym-1')],
      pinNets: nets([]),
    }
    const { plan, summary } = await planBoardUpdate(
      text,
      netlist,
      async () => {
        throw new Error('library not available')
      },
      'demo.kicad_sch',
    )
    expect(plan.links).toEqual([])
    expect(plan.fields).toContainEqual({ uuid: 'fp-1', field: 'Reference', value: 'R2' })
    expect(summary.issues.some((issue) => issue.startsWith('R1：'))).toBe(true)
  })
})

describe('footprintForBoard', () => {
  it('sets reference and value in older library footprints (fp_text)', () => {
    const library = `(footprint "R_0603"
	(layer "F.Cu")
	(fp_text reference "REF**" (at 0 -1) (layer "F.SilkS"))
	(fp_text value "R_0603" (at 0 1) (layer "F.Fab"))
	(attr smd)
	(pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu"))
)`
    const text = footprintForBoard(
      library,
      component('R7', '/sym-7'),
      { x: 5, y: 5 },
      () => 'GND',
      'demo.kicad_sch',
    )
    expect(text).toContain('(fp_text reference "R7"')
    expect(text).toContain('(fp_text value "10k"')
    expect(text).toContain('(net "GND")')
  })
})

describe('board items added to a file not written line by line', () => {
  it('still produces a board KiCad-style readers accept', () => {
    const single =
      '(kicad_pcb (version 20260206) (generator "pcbnew") (layers (0 "F.Cu" signal) (25 "Edge.Cuts" user)))'
    const text = applyBoardEdits(single, [
      { op: 'add_board_outline', x: 0, y: 0, width: 10, height: 5 },
    ])
    const board = parseKicadBoard(text)
    expect(board.graphics.filter((graphic) => graphic.layer === 'Edge.Cuts')).toHaveLength(4)
    expect(text.startsWith('(kicad_pcb')).toBe(true)
  })
})
