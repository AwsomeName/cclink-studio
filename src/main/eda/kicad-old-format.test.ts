/**
 * P1 parity for older boards: on KiCad's own KiCad 9 demo board (ecc83, numbered net table)
 * Studio updates from the schematic, routes a new net, adds a zone and takes KiCad's fill back,
 * all written in the board's own format. KiCad must load the result, keep the board in step
 * with the schematic, and the upgrade to the current format must load too.
 * Runs when KICAD_CLI and KICAD_DEMOS are set.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseNetlist, planBoardUpdate } from '../../shared/eda/kicad-board-update'
import { parseKicadBoard } from '../../shared/eda/kicad-pcb'
import { applyBoardEdits, zoneFillsFrom } from '../../shared/eda/kicad-pcb-edit'
import { summarizeDrc } from '../kicad/kicad-cli'
import { KicadFootprintLibraries } from './kicad-footprint-library'

const cli = process.env.KICAD_CLI ?? ''
const demos = process.env.KICAD_DEMOS ?? ''
const shared = cli ? join(dirname(dirname(cli)), 'SharedSupport') : ''
const enabled =
  cli !== '' &&
  existsSync(cli) &&
  demos !== '' &&
  existsSync(join(demos, 'ecc83', 'ecc83-pp.kicad_pcb'))

function drc(
  board: string,
  dir: string,
): ReturnType<typeof summarizeDrc> & { parity: string[]; json: string } {
  const report = join(dir, `drc-${Date.now()}.json`)
  execFileSync(cli, ['pcb', 'drc', '--schematic-parity', '--format', 'json', '-o', report, board], {
    stdio: 'pipe',
  })
  const json = readFileSync(report, 'utf8')
  const parsed = JSON.parse(json) as {
    schematic_parity?: Array<{ description?: string; items?: Array<{ description?: string }> }>
  }
  const parity = (parsed.schematic_parity ?? []).map(
    (issue) =>
      `${issue.description} ${(issue.items ?? []).map((item) => item.description).join(' / ')}`,
  )
  return { ...summarizeDrc(json), parity, json }
}

describe.skipIf(!enabled)('older boards edited by Studio, checked by KiCad', () => {
  it('updates, routes and fills a KiCad 9 board in its own format', async () => {
    const project = mkdtempSync(join(tmpdir(), 'cclink-old-'))
    try {
      cpSync(join(demos, 'ecc83'), project, { recursive: true })
      const boardPath = join(project, 'ecc83-pp.kicad_pcb')
      const original = readFileSync(boardPath, 'utf8')
      expect(parseKicadBoard(original).namedNets).toBe(false)
      const before = drc(boardPath, project)

      // A footprint deleted from the board comes back from the schematic.
      const removed = parseKicadBoard(original).footprints.find(
        (fp) => !fp.locked && fp.reference.startsWith('C'),
      )!
      let board = applyBoardEdits(original, [{ op: 'delete_board_items', uuids: [removed.uuid] }])
      execFileSync(
        cli,
        [
          'sch',
          'export',
          'netlist',
          '-o',
          join(project, 'ecc83.net'),
          join(project, 'ecc83-pp.kicad_sch'),
        ],
        { stdio: 'pipe' },
      )
      const footprints = new KicadFootprintLibraries(async () => [join(shared, 'footprints')])
      const update = await planBoardUpdate(
        board,
        parseNetlist(readFileSync(join(project, 'ecc83.net'), 'utf8')),
        (libId) => footprints.getFootprint(project, libId),
        'ecc83-pp.kicad_sch',
      )
      expect(update.summary.added).toEqual([removed.reference])
      board = applyBoardEdits(board, [{ op: 'update_board', plan: update.plan }])

      // A new net and a GND zone over the whole board.
      const bounds = parseKicadBoard(board).graphics.filter((g) => g.layer === 'Edge.Cuts')
      const xs = bounds.flatMap((g) => g.points.map((p) => p.x))
      const ys = bounds.flatMap((g) => g.points.map((p) => p.y))
      const [minX, maxX, minY, maxY] = [
        Math.min(...xs),
        Math.max(...xs),
        Math.min(...ys),
        Math.max(...ys),
      ]
      board = applyBoardEdits(board, [
        {
          op: 'add_route',
          net: 'STUDIO_TEST',
          width: 0.25,
          runs: [
            {
              layer: 'F.Cu',
              points: [
                // Clear of any copper (just outside the outline), so KiCad keeps its net.
                { x: maxX + 3, y: minY + 2 },
                { x: maxX + 7, y: minY + 2 },
              ],
            },
          ],
          vias: [],
        },
        {
          op: 'add_zone',
          net: 'GND',
          layer: 'F.Cu',
          outline: [
            { x: minX + 0.5, y: minY + 0.5 },
            { x: maxX - 0.5, y: minY + 0.5 },
            { x: maxX - 0.5, y: maxY - 0.5 },
            { x: minX + 0.5, y: maxY - 0.5 },
          ],
        },
      ])
      expect(board).not.toMatch(/\(net "/)
      writeFileSync(boardPath, board)

      // KiCad fills the zone on a copy; the fill comes back in the old style.
      const copy = join(project, 'refill.kicad_pcb')
      writeFileSync(copy, board)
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
          join(project, 'refill.json'),
          copy,
        ],
        { stdio: 'pipe' },
      )
      board = applyBoardEdits(board, [
        { op: 'set_zone_fills', zones: zoneFillsFrom(readFileSync(copy, 'utf8')) },
      ])
      expect(board).not.toMatch(/\(net "/)
      const parsed = parseKicadBoard(board)
      expect(parsed.namedNets).toBe(false)
      expect(parsed.zones.every((zone) => zone.net)).toBe(true)
      expect(parsed.zones.some((zone) => zone.filled.length > 0)).toBe(true)
      writeFileSync(boardPath, board)

      // KiCad loads it; the board still matches the schematic as well as before.
      const after = drc(boardPath, project)
      // No new mismatch (the update may also clear ones the demo board already had).
      expect(after.parity.filter((issue) => !before.parity.includes(issue))).toEqual([])

      // The explicit upgrade loads in KiCad and keeps every net.
      const upgraded = join(project, 'upgraded.kicad_pcb')
      writeFileSync(upgraded, board)
      execFileSync(cli, ['pcb', 'upgrade', '--force', upgraded], { stdio: 'pipe' })
      const upgradedBoard = parseKicadBoard(readFileSync(upgraded, 'utf8'))
      expect(upgradedBoard.namedNets).toBe(true)
      expect(upgradedBoard.nets).toEqual(parsed.nets)
    } finally {
      rmSync(project, { recursive: true, force: true })
    }
  }, 180_000)
})
