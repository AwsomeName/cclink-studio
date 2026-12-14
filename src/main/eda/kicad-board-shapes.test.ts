/**
 * P1 parity for shapes: a board outline drawn as a polygon with a round
 * cut-out, a polygon copper zone and a rule area drawn by Studio. KiCad must accept the outline,
 * and its zone fill must stay out of the rule area and the cut-out. An outline with a gap is
 * reported by Studio and by KiCad alike. Runs when KICAD_CLI is set.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseKicadBoard } from '../../shared/eda/kicad-pcb'
import { insidePolygon } from '../../shared/eda/kicad-pcb-connectivity'
import { applyBoardEdits, blankBoard, zoneFillsFrom } from '../../shared/eda/kicad-pcb-edit'
import { outlineGaps } from '../../shared/eda/kicad-pcb-shapes'

const cli = process.env.KICAD_CLI ?? ''
const enabled = cli !== '' && existsSync(cli)

function drcTypes(board: string, dir: string, refill = false): string[] {
  const report = join(dir, `drc-${Math.random().toString(36).slice(2)}.json`)
  execFileSync(
    cli,
    [
      'pcb',
      'drc',
      ...(refill ? ['--refill-zones', '--save-board'] : []),
      '--format',
      'json',
      '-o',
      report,
      board,
    ],
    { stdio: 'pipe' },
  )
  const json = JSON.parse(readFileSync(report, 'utf8')) as { violations?: Array<{ type: string }> }
  return (json.violations ?? []).map((violation) => violation.type)
}

describe.skipIf(!enabled)('board shapes drawn in Studio, checked by KiCad', () => {
  it('accepts a free-form outline and fills around rule areas and cut-outs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cclink-shapes-'))
    try {
      // Outline: a polygon with a cut corner, and a round hole inside.
      let board = applyBoardEdits(blankBoard(), [
        {
          op: 'add_board_shape',
          shape: 'polygon',
          points: [
            { x: 100, y: 100 },
            { x: 140, y: 100 },
            { x: 140, y: 120 },
            { x: 120, y: 130 },
            { x: 100, y: 130 },
          ],
        },
        {
          op: 'add_board_shape',
          shape: 'circle',
          points: [
            { x: 108, y: 108 },
            { x: 110, y: 108 },
          ],
        },
      ])
      expect(outlineGaps(parseKicadBoard(board))).toEqual([])
      board = applyBoardEdits(board, [
        {
          op: 'add_zone',
          net: 'GND',
          layer: 'F.Cu',
          outline: [
            { x: 101, y: 101 },
            { x: 139, y: 101 },
            { x: 139, y: 119 },
            { x: 119.5, y: 129 },
            { x: 101, y: 129 },
          ],
        },
        {
          op: 'add_zone',
          net: '',
          layer: 'F.Cu',
          keepout: { tracks: true, vias: true, pads: false, copperpour: true, footprints: false },
          outline: [
            { x: 125, y: 104 },
            { x: 135, y: 104 },
            { x: 135, y: 112 },
            { x: 125, y: 112 },
          ],
        },
      ])
      const path = join(dir, 'shapes.kicad_pcb')
      writeFileSync(path, board)
      expect(drcTypes(path, dir).filter((type) => type === 'invalid_outline')).toEqual([])

      const refilled = join(dir, 'refilled.kicad_pcb')
      writeFileSync(refilled, board)
      drcTypes(refilled, dir, true)
      board = applyBoardEdits(board, [
        { op: 'set_zone_fills', zones: zoneFillsFrom(readFileSync(refilled, 'utf8')) },
      ])
      const zones = parseKicadBoard(board).zones
      const copper = zones.find((zone) => !zone.keepout)!
      expect(copper.filled.length).toBeGreaterThan(0)
      const filledAt = (point: { x: number; y: number }): boolean =>
        copper.filled.some((island) => insidePolygon(point, island.points))
      expect(filledAt({ x: 105, y: 120 })).toBe(true)
      // Not inside the rule area, not inside the round cut-out.
      expect(filledAt({ x: 130, y: 108 })).toBe(false)
      expect(filledAt({ x: 108, y: 108 })).toBe(false)
      expect(zones.find((zone) => zone.keepout)!.filled).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)

  it('reports an outline with a gap, as KiCad does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cclink-shapes-'))
    try {
      const closed = applyBoardEdits(blankBoard(), [
        { op: 'add_board_outline', x: 0, y: 0, width: 30, height: 20 },
      ])
      const side = parseKicadBoard(closed).graphics[1]
      const open = applyBoardEdits(closed, [
        { op: 'delete_board_items', uuids: [side.uuid] },
        {
          op: 'add_board_shape',
          shape: 'arc',
          points: [
            { x: 30, y: 0 },
            { x: 35, y: 10 },
            { x: 30, y: 19 },
          ],
        },
      ])
      expect(outlineGaps(parseKicadBoard(open))).toHaveLength(2)
      const path = join(dir, 'open.kicad_pcb')
      writeFileSync(path, open)
      expect(drcTypes(path, dir)).toContain('invalid_outline')
      // Closing the gap: Studio and KiCad both accept it.
      const arc = parseKicadBoard(open).graphics.find((graphic) => graphic.kind === 'arc')!
      const fixed = applyBoardEdits(open, [
        {
          op: 'set_shape_points',
          uuid: arc.uuid,
          points: [
            { x: 30, y: 0 },
            { x: 35, y: 10 },
            { x: 30, y: 20 },
          ],
        },
      ])
      expect(outlineGaps(parseKicadBoard(fixed))).toEqual([])
      writeFileSync(path, fixed)
      expect(drcTypes(path, dir)).not.toContain('invalid_outline')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)
})
