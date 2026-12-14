/**
 * MVP-3 parity: a board Studio creates and updates from a Studio-built schematic must pass
 * KiCad's schematic-parity check, and after moving, rotating and flipping footprints KiCad must
 * still load it and count the same unconnected items as Studio's ratsnest. Runs when KICAD_CLI
 * points at a working kicad-cli with its bundled libraries.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseNetlist, planBoardUpdate } from '../../shared/eda/kicad-board-update'
import { placedPins } from '../../shared/eda/kicad-connectivity'
import { parseKicadBoard } from '../../shared/eda/kicad-pcb'
import { computeBoardConnectivity } from '../../shared/eda/kicad-pcb-connectivity'
import { applyBoardEdits, blankBoard } from '../../shared/eda/kicad-pcb-edit'
import { parseKicadSchematic, type Point } from '../../shared/eda/kicad-schematic'
import { blankSchematic } from '../../shared/eda/kicad-schematic-create'
import { applySchematicEdits, type SchematicEditOp } from '../../shared/eda/kicad-schematic-edit'
import { KicadFootprintLibraries } from './kicad-footprint-library'
import { KicadSymbolLibraries } from './kicad-symbol-library'

const cli = process.env.KICAD_CLI ?? ''
const shared = cli ? join(dirname(dirname(cli)), 'SharedSupport') : ''
const enabled = cli !== '' && existsSync(cli) && existsSync(join(shared, 'footprints'))

function drc(board: string): {
  violations: Array<{ type: string; description: string }>
  unconnected: number
  parity: Array<{ type: string; description: string }>
} {
  const out = join(dirname(board), 'drc.json')
  execFileSync(cli, ['pcb', 'drc', '--format', 'json', '--schematic-parity', '-o', out, board], {
    stdio: 'pipe',
  })
  const report = JSON.parse(readFileSync(out, 'utf8'))
  return {
    violations: report.violations ?? [],
    unconnected: (report.unconnected_items ?? []).length,
    parity: report.schematic_parity ?? [],
  }
}

describe.skipIf(!enabled)('Studio board from a Studio schematic, checked by KiCad', () => {
  it('updates a blank board from the schematic, then places parts', async () => {
    const project = mkdtempSync(join(tmpdir(), 'cclink-board-'))
    try {
      const symbols = new KicadSymbolLibraries(async () => [join(shared, 'symbols')])
      const footprints = new KicadFootprintLibraries(async () => [join(shared, 'footprints')])
      const place = async (libId: string, at: Point, footprint: string, value?: string) =>
        ({
          op: 'place_symbol',
          libId,
          symbolText: (await symbols.getSymbol(project, libId)).text,
          at,
          footprint,
          ...(value ? { value } : {}),
          project: 'ring',
        }) as SchematicEditOp
      let sch = blankSchematic()
      sch = applySchematicEdits(sch, [
        await place('Device:R', { x: 101.6, y: 76.2 }, 'Resistor_SMD:R_0603_1608Metric', '1k'),
        await place('Device:LED', { x: 101.6, y: 96.52 }, 'LED_SMD:LED_0603_1608Metric'),
        await place('Device:C', { x: 127, y: 88.9 }, 'Capacitor_SMD:C_0603_1608Metric', '100nF'),
        await place('power:+3V3', { x: 101.6, y: 63.5 }, ''),
        await place('power:GND', { x: 101.6, y: 114.3 }, ''),
      ])
      const pin = (reference: string, number: string): Point => {
        const schematic = parseKicadSchematic(sch)
        const symbol = schematic.symbols.find((candidate) => candidate.reference === reference)!
        return placedPins(schematic, symbol).find((candidate) => candidate.number === number)!.at
      }
      sch = applySchematicEdits(sch, [
        { op: 'add_wire', points: [pin('#PWR1', '1'), pin('R1', '1')] },
        { op: 'add_wire', points: [pin('R1', '2'), pin('D1', '2')] },
        { op: 'add_wire', points: [pin('D1', '1'), pin('#PWR2', '1')] },
        { op: 'add_label', text: '+3V3', at: pin('C1', '1'), kind: 'global_label' },
        { op: 'add_label', text: 'GND', at: pin('C1', '2'), kind: 'global_label' },
      ])
      const schematicPath = join(project, 'ring.kicad_sch')
      writeFileSync(schematicPath, sch)
      const netlistPath = join(project, 'ring.net')
      execFileSync(cli, ['sch', 'export', 'netlist', '-o', netlistPath, schematicPath], {
        stdio: 'pipe',
      })
      const netlist = parseNetlist(readFileSync(netlistPath, 'utf8'))

      // Blank board with an outline, then Update from schematic.
      let board = applyBoardEdits(blankBoard(), [
        { op: 'add_board_outline', x: 100, y: 80, width: 30, height: 20 },
      ])
      const update = await planBoardUpdate(
        board,
        netlist,
        (libId) => footprints.getFootprint(project, libId),
        'ring.kicad_sch',
      )
      expect(update.summary.added.sort()).toEqual(['C1', 'D1', 'R1'])
      expect(update.summary.issues).toEqual([])
      board = applyBoardEdits(board, [{ op: 'update_board', plan: update.plan }])
      const boardPath = join(project, 'ring.kicad_pcb')
      writeFileSync(boardPath, board)

      const first = drc(boardPath)
      expect(first.parity).toEqual([])
      const ours = computeBoardConnectivity(parseKicadBoard(board))
      expect(ours.ratsnest.length).toBe(first.unconnected)
      expect(first.unconnected).toBeGreaterThan(0)

      // A second update finds nothing to do.
      const again = await planBoardUpdate(
        board,
        netlist,
        (libId) => footprints.getFootprint(project, libId),
        'ring.kicad_sch',
      )
      expect(again.plan).toEqual({ add: [], fields: [], padNets: [], links: [] })

      // Place parts onto the board: move, rotate, flip.
      const parsed = parseKicadBoard(board)
      const uuid = (reference: string): string =>
        parsed.footprints.find((footprint) => footprint.reference === reference)!.uuid
      const r1 = parsed.footprints.find((footprint) => footprint.reference === 'R1')!
      board = applyBoardEdits(board, [
        { op: 'move_footprint', uuids: [uuid('R1')], dx: 105 - r1.at.x, dy: 85 - r1.at.y },
        { op: 'rotate_footprint', uuid: uuid('D1') },
        { op: 'flip_footprint', uuid: uuid('C1') },
      ])
      writeFileSync(boardPath, board)
      const second = drc(boardPath)
      expect(second.parity).toEqual([])
      const moved = parseKicadBoard(board)
      expect(moved.footprints.find((footprint) => footprint.reference === 'R1')!.at).toEqual({
        x: 105,
        y: 85,
      })
      expect(moved.footprints.find((footprint) => footprint.reference === 'C1')!.layer).toBe('B.Cu')
      expect(computeBoardConnectivity(moved).ratsnest.length).toBe(second.unconnected)

      // Flipping twice and rotating four times return the original text.
      const flipped = applyBoardEdits(board, [
        { op: 'flip_footprint', uuid: uuid('R1') },
        { op: 'flip_footprint', uuid: uuid('R1') },
      ])
      expect(flipped).toBe(board)
      const turned = applyBoardEdits(
        board,
        Array.from({ length: 4 }, () => ({ op: 'rotate_footprint' as const, uuid: uuid('R1') })),
      )
      expect(
        parseKicadBoard(turned).footprints.find((footprint) => footprint.reference === 'R1')!.angle,
      ).toBe(0)
    } finally {
      rmSync(project, { recursive: true, force: true })
    }
  }, 120_000)
})
