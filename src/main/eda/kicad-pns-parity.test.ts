import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import {
  applyBoardEdits,
  applyBoardEditsWithChange,
  blankBoard,
  type BoardEditOp,
} from '../../shared/eda/kicad-pcb-edit'
import { parseKicadBoard } from '../../shared/eda/kicad-pcb'
import { PnsRouter } from '../../shared/eda/kicad-pns'
import { parseBoardRules } from '../../shared/eda/kicad-rules'
import { applyBackward } from '../../shared/eda/text-change'
const cli = process.env.KICAD_CLI
describe.skipIf(!cli)('PNS trace and via displacement against KiCad DRC', () => {
  it('moves a through via and attached traces together, preserving legacy net IDs and undo bytes', () => {
    const work = mkdtempSync(join(tmpdir(), 'kicad-pns-parity-'))
    try {
      const base = blankBoard()
        .replace(/\(version \d+\)/, '(version 20241229)')
        .replace('(general', '(net 0 "") (net 1 "SIG") (net 2 "CLK") (general')
      const endpoints = [
        [10, 10.5, 'F.Cu', 1, 'SIG'],
        [20, 10.5, 'F.Cu', 1, 'SIG'],
        [18, 5, 'F.Cu', 2, 'CLK'],
        [18, 14, 'B.Cu', 2, 'CLK'],
      ] as const
      const endPads = endpoints
        .map(
          ([x, y, layer, id, net], i) =>
            `(footprint "Probe:P" (layer "${layer}") (uuid "${crypto.randomUUID()}") (at ${x} ${y}) (property "Reference" "J${i + 1}" (at 0 0) (layer "F.SilkS")) (pad "1" smd rect (at 0 0) (size 0.5 0.5) (layers "${layer}") (net ${id} "${net}") (uuid "${crypto.randomUUID()}")))`,
        )
        .join('\n')
      const withPads = base.trimEnd().slice(0, -1) + endPads + ')\n'
      const start = { x: 10, y: 10.5 },
        end = { x: 20, y: 10.5 },
        at = { x: 18, y: 10 }
      const original = applyBoardEdits(withPads, [
        { op: 'add_board_outline', x: 4, y: 2, width: 22, height: 18 },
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
      ])
      const board = parseKicadBoard(original)
      expect(board.namedNets).toBe(false)
      const line = { layer: 'F.Cu', width: 0.25, net: 'SIG', points: [start, end] }
      const result = new PnsRouter(board, parseBoardRules(null, null)).route(line, 'shove')
      expect(result.changes.vias).toHaveLength(1)
      const route: BoardEditOp = {
        op: 'add_route',
        net: 'SIG',
        width: 0.25,
        runs: [{ layer: 'F.Cu', points: result.points }],
        vias: [],
      }
      const drc = (text: string) => {
        const pcb = join(work, 'probe.kicad_pcb'),
          out = join(work, 'report.json')
        writeFileSync(pcb, text)
        execFileSync(cli!, ['pcb', 'drc', '--format', 'json', '-o', out, pcb], { stdio: 'pipe' })
        return (JSON.parse(readFileSync(out, 'utf8')).violations as Array<{ type: string }>).filter(
          (v) => ['clearance', 'shorting_items', 'hole_clearance'].includes(v.type),
        )
      }
      expect(drc(applyBoardEdits(original, [route])).length).toBeGreaterThan(0)
      const edited = applyBoardEditsWithChange(original, [
        { op: 'reshape_copper', ...result.changes },
        route,
      ])
      expect(applyBackward(edited.text, edited.change)).toBe(original)
      expect(drc(edited.text)).toEqual([])
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})
