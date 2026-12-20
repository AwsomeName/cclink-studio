/**
 * P2: moving footprints keeps their tracks connected (tracks ending on their pads follow, vias
 * in pads move along). On KiCad's pic_programmer demo board KiCad must find exactly as many
 * unconnected items after moving parts as before; moving them detached leaves more.
 * Runs when KICAD_CLI is set.
 */
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseKicadBoard } from '../../shared/eda/kicad-pcb'
import {
  computeBoardConnectivity,
  createBoardConnectivityCache,
} from '../../shared/eda/kicad-pcb-connectivity'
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

describe.skipIf(!cli || !existsSync(cli))('physical contacts and KiCad group IDs', () => {
  const fixture = (name: string) =>
    readFileSync(join(FIXTURE, '../../kicad-editing-regressions', name + '.kicad_pcb'), 'utf8')
  const tee = fixture('tee')
  const edge = fixture('edge-pad')
  const old = edge
    .replace('(version 20260206)', '(version 20241229)')
    .replace('(gr_rect', '(net 0 "") (net 1 "DQ0") (gr_rect')
    .replaceAll('(net "DQ0")', '(net 1 "DQ0")')
    .replaceAll('(layer "F.Cu") (net 1 "DQ0")', '(layer "F.Cu") (net 1)')
  it.each([
    [edge, 'J3', -3],
    [old, 'J3', -3],
    [tee.replace('(start 25 23)', '(start 25 22)'), 'DDR1', -4],
    [fixture('offset-via'), 'DDR1', -3],
  ] as const)(
    'matches the actual KiCad open count before and after following %#',
    (text, ref, dy) => {
      const board = parseKicadBoard(text)
      const uuid = board.footprints.find((f) => f.reference === ref)!.uuid
      const edited = applyBoardEdits(text, [{ op: 'move_footprint', uuids: [uuid], dx: 0, dy }])
      const dir = mkdtempSync(join(tmpdir(), 'cclink-physical-'))
      try {
        const path = join(dir, 'contact.kicad_pcb')
        for (const source of [text, edited]) {
          writeFileSync(path, source)
          expect(unconnected(path, dir)).toBe(0)
          expect(computeBoardConnectivity(parseKicadBoard(source)).ratsnest).toEqual([])
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    60_000,
  )
  it('resolves the same mixed-case member as KiCad before and after a native round trip', () => {
    const id = parseKicadBoard(tee).tracks[0].uuid
    const text =
      tee.trimEnd().slice(0, -1) +
      '(group "hold" (uuid "79d8d643-2249-4f27-a2dc-34b16a724963") (locked yes) (members "' +
      id.toUpperCase() +
      '")))'
    const dir = mkdtempSync(join(tmpdir(), 'cclink-group-'))
    try {
      const path = join(dir, 'mixed.kicad_pcb')
      writeFileSync(path, text)
      execFileSync(
        cli,
        ['pcb', 'drc', '--refill-zones', '--save-board', '-o', join(dir, 'mixed.txt'), path],
        { stdio: 'pipe' },
      )
      const saved = readFileSync(path, 'utf8')
      expect(saved).toContain('(members "' + id + '")')
      for (const source of [text, saved])
        expect(() => applyBoardEdits(source, [{ op: 'delete_board_items', uuids: [id] }])).toThrow(
          '锁定',
        )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})

function diagonalBoard(count: number) {
  const tee = readFileSync(join(FIXTURE, '../../kicad-editing-regressions/tee.kicad_pcb'), 'utf8')
  const head = tee.slice(0, tee.indexOf('(footprint')).replace('(end 62 32)', '(end 205 380)')
  return (
    head +
    Array.from({ length: count }, (_, i) => {
      const y = 10 + i * 0.8
      const pad = (
        name: string,
        x: number,
        y: number,
      ) => `(footprint "Studio:TestPads" (layer "F.Cu") (uuid "${randomUUID()}") (at ${x} ${y})
      (property "Reference" "${name}${i + 1}" (at 0 -2) (layer "F.SilkS"))
      (pad "1" smd circle (at 0 0) (size 0.38 0.38) (layers "F.Cu") (net "D${i}") (uuid "${randomUUID()}")))`
      return (
        pad('J', 10, y) +
        pad('R', 160, y + 150) +
        `(segment (start 10 ${y}) (end 160 ${150 + y}) (width 0.25) (layer "F.Cu") (net "D${i}") (uuid "${randomUUID()}"))`
      )
    }).join('\n') +
    ')'
  )
}
it.each([60, 120, 240])(
  'indexes %i long diagonal tracks without scanning the full rectangle',
  (count) => {
    const text = diagonalBoard(count),
      board = parseKicadBoard(text)
    const cache = createBoardConnectivityCache()
    expect(computeBoardConnectivity(board, cache).ratsnest).toEqual([])
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now()
      const { ratsnest } = computeBoardConnectivity(board, cache)
      const elapsed = performance.now() - start
      expect(ratsnest).toEqual([])
      return elapsed
    }).sort((a, b) => a - b)
    expect(times[2]).toBeLessThan(200)
    if (!cli || !existsSync(cli)) return
    const dir = mkdtempSync(join(tmpdir(), 'cclink-diagonals-'))
    try {
      const path = join(dir, 'dense.kicad_pcb'),
        report = join(dir, 'drc.json')
      writeFileSync(path, text)
      execFileSync(
        cli,
        ['pcb', 'drc', '--format', 'json', '--severity-error', '-o', report, path],
        { stdio: 'pipe' },
      )
      expect(JSON.parse(readFileSync(report, 'utf8'))).toMatchObject({
        violations: [],
        unconnected_items: [],
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
  60000,
)
