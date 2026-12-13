/**
 * MVP-4 parity: tracks, vias and a GND zone Studio adds (the zone filled by KiCad) must connect
 * every net in KiCad's DRC, with no new rule violations, and Studio's ratsnest must agree.
 * Runs when KICAD_CLI points at a working kicad-cli with its bundled libraries.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseNetlist, planBoardUpdate } from '../../shared/eda/kicad-board-update'
import { placedPins } from '../../shared/eda/kicad-connectivity'
import { parseKicadBoard } from '../../shared/eda/kicad-pcb'
import { computeBoardConnectivity, placedPads } from '../../shared/eda/kicad-pcb-connectivity'
import { applyBoardEdits, blankBoard, zoneFillsFrom } from '../../shared/eda/kicad-pcb-edit'
import { parseKicadSchematic, type Point } from '../../shared/eda/kicad-schematic'
import { blankSchematic } from '../../shared/eda/kicad-schematic-create'
import { applySchematicEdits, type SchematicEditOp } from '../../shared/eda/kicad-schematic-edit'
import { KicadFootprintLibraries } from './kicad-footprint-library'
import { KicadSymbolLibraries } from './kicad-symbol-library'

const cli = process.env.KICAD_CLI ?? ''
const shared = cli ? join(dirname(dirname(cli)), 'SharedSupport') : ''
const enabled = cli !== '' && existsSync(cli) && existsSync(join(shared, 'footprints'))

describe.skipIf(!enabled)('Studio routing and zones, checked by KiCad', () => {
  it('routes a small board and fills a GND zone; KiCad finds every net connected', async () => {
    const project = mkdtempSync(join(tmpdir(), 'cclink-route-'))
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
      let sch = applySchematicEdits(blankSchematic(), [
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
      execFileSync(
        cli,
        ['sch', 'export', 'netlist', '-o', join(project, 'ring.net'), schematicPath],
        {
          stdio: 'pipe',
        },
      )
      const netlist = parseNetlist(readFileSync(join(project, 'ring.net'), 'utf8'))

      let board = applyBoardEdits(blankBoard(), [
        { op: 'add_board_outline', x: 100, y: 80, width: 30, height: 20 },
      ])
      const update = await planBoardUpdate(
        board,
        netlist,
        (libId) => footprints.getFootprint(project, libId),
        'ring.kicad_sch',
      )
      board = applyBoardEdits(board, [{ op: 'update_board', plan: update.plan }])
      const at = (reference: string) =>
        parseKicadBoard(board).footprints.find((fp) => fp.reference === reference)!
      const moveTo = (reference: string, x: number, y: number) => {
        const footprint = at(reference)
        return {
          op: 'move_footprint' as const,
          uuids: [footprint.uuid],
          dx: x - footprint.at.x,
          dy: y - footprint.at.y,
        }
      }
      board = applyBoardEdits(board, [
        moveTo('R1', 108, 85),
        moveTo('D1', 116, 85),
        moveTo('C1', 112, 94),
      ])
      const pad = (reference: string, number: string): Point =>
        placedPads(parseKicadBoard(board)).find(
          (placed) => placed.footprint.reference === reference && placed.pad.number === number,
        )!.center
      const net = (reference: string, number: string): string =>
        placedPads(parseKicadBoard(board)).find(
          (placed) => placed.footprint.reference === reference && placed.pad.number === number,
        )!.pad.net
      expect(computeBoardConnectivity(parseKicadBoard(board)).ratsnest.length).toBe(3)

      // R1.2 → D1.2 above the parts; +3V3 from R1.1 down to C1.1; GND pads to vias into a B.Cu zone.
      const r12 = pad('R1', '2')
      const d12 = pad('D1', '2')
      const r11 = pad('R1', '1')
      const c11 = pad('C1', '1')
      const d11 = pad('D1', '1')
      const c12 = pad('C1', '2')
      const viaD = { x: d11.x, y: d11.y + 2.5 }
      const viaC = { x: c12.x, y: c12.y + 2.5 }
      board = applyBoardEdits(board, [
        {
          op: 'add_route',
          net: net('R1', '2'),
          width: 0.25,
          runs: [{ layer: 'F.Cu', points: [r12, { x: r12.x, y: 83 }, { x: d12.x, y: 83 }, d12] }],
          vias: [],
        },
        {
          op: 'add_route',
          net: net('R1', '1'),
          width: 0.25,
          runs: [{ layer: 'F.Cu', points: [r11, { x: r11.x, y: c11.y }, c11] }],
          vias: [],
        },
        {
          op: 'add_route',
          net: 'GND',
          width: 0.25,
          runs: [
            { layer: 'F.Cu', points: [d11, viaD] },
            { layer: 'F.Cu', points: [c12, viaC] },
          ],
          vias: [
            { at: viaD, size: 0.6, drill: 0.3 },
            { at: viaC, size: 0.6, drill: 0.3 },
          ],
        },
        {
          op: 'add_zone',
          net: 'GND',
          layer: 'B.Cu',
          outline: [
            { x: 100.5, y: 80.5 },
            { x: 129.5, y: 80.5 },
            { x: 129.5, y: 99.5 },
            { x: 100.5, y: 99.5 },
          ],
        },
      ])
      // Before filling, the GND zone connects nothing.
      expect(computeBoardConnectivity(parseKicadBoard(board)).ratsnest.length).toBe(1)

      // KiCad fills the zone on a copy; only the zone node comes back.
      const boardPath = join(project, 'ring.kicad_pcb')
      writeFileSync(boardPath, board)
      execFileSync(
        cli,
        [
          'pcb',
          'drc',
          '--refill-zones',
          '--save-board',
          '--format',
          'json',
          '-o',
          join(project, 'fill.json'),
          boardPath,
        ],
        { stdio: 'pipe' },
      )
      const fills = zoneFillsFrom(readFileSync(boardPath, 'utf8'))
      expect(fills).toHaveLength(1)
      const before = board
      board = applyBoardEdits(board, [{ op: 'set_zone_fills', zones: fills }])
      expect(board.length).toBeGreaterThan(before.length)
      writeFileSync(boardPath, board)

      const report = join(project, 'drc.json')
      execFileSync(
        cli,
        ['pcb', 'drc', '--format', 'json', '--schematic-parity', '-o', report, boardPath],
        {
          stdio: 'pipe',
        },
      )
      const drc = JSON.parse(readFileSync(report, 'utf8'))
      const errors = (drc.violations ?? []).filter(
        (item: { severity: string }) => item.severity === 'error',
      )
      expect(errors.map((item: { description: string }) => item.description)).toEqual([])
      expect(drc.unconnected_items ?? []).toEqual([])
      expect(drc.schematic_parity ?? []).toEqual([])
      expect(computeBoardConnectivity(parseKicadBoard(board)).ratsnest.length).toBe(0)
    } finally {
      rmSync(project, { recursive: true, force: true })
    }
  }, 120_000)
})
