/**
 * P2: moving footprints keeps their tracks connected (tracks ending on their pads follow, vias
 * in pads move along). On KiCad's pic_programmer demo board KiCad must find exactly as many
 * unconnected items after moving parts as before; moving them detached leaves more.
 * Runs when KICAD_CLI is set.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseKicadBoard } from '../../shared/eda/kicad-pcb'
import { computeBoardConnectivity } from '../../shared/eda/kicad-pcb-connectivity'
import { applyBoardEdits, planFootprintMove } from '../../shared/eda/kicad-pcb-edit'

const cli = process.env.KICAD_CLI ?? ''
const FIXTURE = join(__dirname, '../../../scripts/fixtures/kicad-demos/pic_programmer')

function unconnected(path: string, dir: string): number {
  const report = join(dir, `drc-${Math.random().toString(36).slice(2)}.json`)
  execFileSync(cli, ['pcb', 'drc', '--refill-zones', '--format', 'json', '-o', report, path], {
    stdio: 'pipe',
  })
  return (JSON.parse(readFileSync(report, 'utf8')) as { unconnected_items?: unknown[] })
    .unconnected_items!.length
}

describe('moving footprints with their tracks', () => {
  const text = readFileSync(join(FIXTURE, 'pic_programmer.kicad_pcb'), 'utf8')
  const board = parseKicadBoard(text)
  const routed = board.footprints.filter(
    (fp) => !fp.locked && planFootprintMove(board, [fp.uuid], 1, 0).tracks.length >= 2,
  )
  const moves = routed.slice(0, 6).map((fp) => ({
    op: 'move_footprint' as const,
    uuids: [fp.uuid],
    // Far enough that track ends leave the pads when they do not follow.
    dx: 2.54,
    dy: -1.27,
  }))

  it('keeps Studio’s ratsnest unchanged; detached moves break connections', () => {
    expect(moves.length).toBe(6)
    // Without zones: their fills are only valid until KiCad refills them after a move.
    const bare = applyBoardEdits(text, [
      { op: 'delete_board_items', uuids: board.zones.map((zone) => zone.uuid) },
    ])
    const before = computeBoardConnectivity(parseKicadBoard(bare)).ratsnest.length
    const followed = applyBoardEdits(bare, moves)
    expect(computeBoardConnectivity(parseKicadBoard(followed)).ratsnest.length).toBe(before)
    const detached = applyBoardEdits(
      bare,
      moves.map((move) => ({ ...move, detach: true })),
    )
    expect(computeBoardConnectivity(parseKicadBoard(detached)).ratsnest.length).toBeGreaterThan(
      before,
    )
  })

  it.skipIf(!cli || !existsSync(cli))(
    'keeps KiCad’s unconnected count unchanged',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'cclink-drag-board-'))
      try {
        cpSync(FIXTURE, dir, { recursive: true })
        const path = join(dir, 'pic_programmer.kicad_pcb')
        const before = unconnected(path, dir)
        writeFileSync(path, applyBoardEdits(text, moves))
        expect(unconnected(path, dir)).toBe(before)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    120_000,
  )
})
