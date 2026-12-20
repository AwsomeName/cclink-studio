import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { IncrementalBoardParser, parseKicadBoard, type KicadBoard } from './kicad-pcb'
import { applyBoardEdits, blankBoard } from './kicad-pcb-edit'
import { applyEdits, type SNode } from './sexpr'

/** The tree and the models as plain data, offsets included, so two reads can be compared. */
function shape(board: KicadBoard): unknown {
  const node = (item: SNode): unknown =>
    item.kind === 'atom'
      ? [item.start, item.end, item.value, item.quoted]
      : [item.start, item.end, item.head, item.items.map(node)]
  const strip = (value: unknown): unknown =>
    JSON.parse(
      JSON.stringify(value, (key, field) =>
        key === 'node' ? [field.start, field.end] : key === 'root' ? undefined : field,
      ),
    )
  return { root: node(board.root), model: strip(board) }
}

/** `shape` as a digest, for boards too large to hold two plain copies of. */
function digest(board: KicadBoard): string {
  const hash = createHash('sha1')
  let chunk: string[] = []
  const put = (value: string): void => {
    chunk.push(value)
    if (chunk.length > 4096) {
      hash.update(chunk.join('|'))
      chunk = []
    }
  }
  const walk = (item: SNode): void => {
    if (item.kind === 'atom')
      put(`${item.start},${item.end},${item.quoted ? 'q' : ''}${item.value}`)
    else {
      put(`(${item.start},${item.end},${item.head}`)
      for (const child of item.items) walk(child)
      put(')')
    }
  }
  walk(board.root)
  const replacer = (key: string, field: { start: number; end: number }): unknown =>
    key === 'node' ? [field.start, field.end] : field
  for (const group of [board.footprints, board.tracks, board.vias, board.zones, board.graphics])
    for (const entity of group) put(JSON.stringify(entity, replacer as never))
  put(JSON.stringify([board.version, board.layers, board.nets, board.namedNets, board.unsupported]))
  hash.update(chunk.join('|'))
  return hash.digest('hex')
}

const FOOTPRINT = (
  uuid: string,
  x: number,
  ref: string,
): string => `	(footprint "Resistor_SMD:R_0603"
		(layer "F.Cu")
		(uuid "${uuid}")
		(at ${x} 20 90)
		(property "Reference" "${ref}"
			(at 0 -1.4 90)
			(layer "F.SilkS")
			(effects (font (size 1 1) (thickness 0.15)))
		)
		(property "Value" "10k"
			(at 0 1.4 90)
			(layer "F.Fab")
			(effects (font (size 1 1) (thickness 0.15)))
		)
		(fp_line (start -0.8 -0.4) (end 0.8 -0.4) (stroke (width 0.1) (type solid)) (layer "F.SilkS"))
		(pad "1" smd roundrect (at -0.8 0 90) (size 0.8 0.9) (layers "F.Cu" "F.Mask") (net "GND") (uuid "${uuid}-1"))
		(pad "2" smd roundrect (at 0.8 0 90) (size 0.8 0.9) (layers "F.Cu" "F.Mask") (net "VCC") (uuid "${uuid}-2"))
	)
`

function sampleBoard(): string {
  let text = blankBoard()
  text = applyBoardEdits(text, [{ op: 'add_board_outline', x: 0, y: 0, width: 60, height: 40 }])
  const close = text.lastIndexOf(')')
  text = applyEdits(text, [
    {
      start: close,
      end: close,
      text: [1, 2, 3, 4].map((n) => FOOTPRINT(`fp-${n}`, n * 10, `R${n}`)).join(''),
    },
  ])
  text = applyBoardEdits(text, [
    {
      op: 'add_route',
      net: 'GND',
      width: 0.25,
      runs: [
        {
          layer: 'F.Cu',
          points: [
            { x: 10, y: 19.2 },
            { x: 20, y: 19.2 },
          ],
        },
      ],
      vias: [{ at: { x: 20, y: 19.2 }, size: 0.6, drill: 0.3 }],
    },
    {
      op: 'add_zone',
      net: 'GND',
      layer: 'B.Cu',
      outline: [
        { x: 1, y: 1 },
        { x: 59, y: 1 },
        { x: 59, y: 39 },
        { x: 1, y: 39 },
      ],
    },
  ])
  return text
}

function expectSame(parser: IncrementalBoardParser, text: string): void {
  expect(shape(parser.parse(text))).toEqual(shape(parseKicadBoard(text)))
}

describe('IncrementalBoardParser', () => {
  it('reads every kind of change exactly like a full read', () => {
    const parser = new IncrementalBoardParser()
    let text = sampleBoard()
    expectSame(parser, text)
    const steps: Array<(current: string) => string> = [
      (t) => applyBoardEdits(t, [{ op: 'move_footprint', uuids: ['fp-2'], dx: 1.5, dy: -2 }]),
      (t) => applyBoardEdits(t, [{ op: 'rotate_footprint', uuid: 'fp-1', degrees: 90 }]),
      (t) => applyBoardEdits(t, [{ op: 'flip_footprint', uuid: 'fp-3' }]),
      (t) =>
        applyBoardEdits(t, [
          { op: 'set_footprint_field', uuid: 'fp-4', field: 'Value', value: 'a "q" \\ b' },
        ]),
      // Two edits far apart in one change.
      (t) =>
        applyBoardEdits(t, [{ op: 'move_footprint', uuids: ['fp-1', 'fp-4'], dx: 0.25, dy: 0.25 }]),
      (t) => applyBoardEdits(t, [{ op: 'delete_board_items', uuids: ['fp-2'] }]),
      // Appended right before the root's closing parenthesis.
      (t) =>
        applyBoardEdits(t, [
          {
            op: 'add_route',
            net: 'VCC',
            width: 0.3,
            runs: [
              {
                layer: 'B.Cu',
                points: [
                  { x: 30, y: 10 },
                  { x: 40, y: 10 },
                ],
              },
            ],
            vias: [],
          },
        ]),
      // The root's own head changes: falls back to a full read.
      (t) => t.replace('(version 20260206)', '(version 20260207)'),
      // A change that only touches whitespace between items.
      (t) => t.replace('\t(paper "A4")', '\t\t(paper "A4")'),
      // Text that is not a board item any more (unbalanced) then back.
      (t) => t.replace('(paper "A4")', '(paper "A3")'),
    ]
    for (const step of steps) {
      text = step(text)
      expectSame(parser, text)
    }
    // A different board altogether (new uuids everywhere).
    expectSame(parser, sampleBoard())
  })

  it('agrees with a full read under random small text changes', () => {
    let seed = 7
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed / 2147483648
    }
    const pieces = ['(', ')', '"', ' ', '\t', '\n', 'a', '1', '.', '(at 1 2)', '\\', 'x"y']
    const parser = new IncrementalBoardParser()
    let text = sampleBoard()
    parser.parse(text)
    let partial = 0
    for (let round = 0; round < 400; round += 1) {
      const at = Math.floor(random() * text.length)
      const cut = random() < 0.4 ? Math.floor(random() * 6) : 0
      const insert = random() < 0.8 ? pieces[Math.floor(random() * pieces.length)] : ''
      const next = text.slice(0, at) + insert + text.slice(at + cut)
      let full: KicadBoard | null = null
      try {
        full = parseKicadBoard(next)
      } catch {
        full = null
      }
      if (!full) {
        expect(() => parser.parse(next)).toThrow()
        continue
      }
      expect(shape(parser.parse(next))).toEqual(shape(full))
      if (parser.lastRead.mode === 'partial') partial += 1
      text = next
    }
    expect(partial).toBeGreaterThan(20)
  })

  it('re-parses only the changed item and keeps the models of the others', () => {
    const parser = new IncrementalBoardParser()
    const text = sampleBoard()
    const before = parser.parse(text)
    const kept = before.footprints.find((fp) => fp.uuid === 'fp-4')!
    const next = parser.parse(
      // Footprint alone (detach), so exactly one top-level item changes.
      applyBoardEdits(text, [
        { op: 'move_footprint', uuids: ['fp-2'], dx: 1, dy: 0, detach: true },
      ]),
    )
    expect(parser.lastRead).toEqual({ mode: 'partial', reparsed: 1 })
    expect(next.footprints.find((fp) => fp.uuid === 'fp-4')).toBe(kept)
    expect(next.footprints.find((fp) => fp.uuid === 'fp-2')!.at.x).toBe(21)
  })

  it('keeps untouched models between a footprint move and a distant segment insertion, including undo', () => {
    const parser = new IncrementalBoardParser()
    const text = readFileSync(
      join(process.cwd(), 'scripts/fixtures/kicad-editing-regressions/tee.kicad_pcb'),
      'utf8',
    )
    const b = parser.parse(text),
      kept = b.footprints[1]
    const edit = applyBoardEdits(
      text,
      [{ op: 'move_footprint', uuids: [b.footprints[0].uuid], dx: 0, dy: -3 }],
      (s) => parser.parse(s),
    )
    expectSame(parser, edit)
    expect(parser.lastRead.reparsed).toBe(3)
    expect(parser.parse(edit).footprints[1]).toBe(kept)
    expectSame(parser, text)
    expect(parser.lastRead.reparsed).toBe(2)
    expect(parser.parse(text).footprints[1]).toBe(kept)
  })

  it('drops kept models when an older board’s net table changes', () => {
    const old = `(kicad_pcb (version 20221018) (generator pcbnew)
  (net 0 "")
  (net 1 "GND")
  (segment (start 0 0) (end 1 0) (width 0.25) (layer "F.Cu") (net 1) (tstamp "t1"))
)
`
    const parser = new IncrementalBoardParser()
    expect(parser.parse(old).tracks[0].net).toBe('GND')
    const renamed = old.replace('(net 1 "GND")', '(net 1 "AGND")')
    expect(parser.parse(renamed).tracks[0].net).toBe('AGND')
    expectSame(parser, renamed)
  })

  it('falls back to a full read for text that does not parse partially', () => {
    const parser = new IncrementalBoardParser()
    const text = sampleBoard()
    parser.parse(text)
    expect(() => parser.parse(text.replace('(paper "A4")', '(paper "A4"'))).toThrow()
    expectSame(parser, text)
  })
})

const demos = process.env.KICAD_DEMOS ?? ''

describe.skipIf(!demos || !existsSync(demos))('IncrementalBoardParser on KiCad demo boards', () => {
  const boards: string[] = []
  if (demos && existsSync(demos)) {
    for (const project of readdirSync(demos)) {
      const dir = join(demos, project)
      if (!statSync(dir).isDirectory()) continue
      for (const file of readdirSync(dir))
        if (file.endsWith('.kicad_pcb')) boards.push(join(project, file))
    }
  }
  it.each(boards)(
    '%s',
    (board) => {
      let text = readFileSync(join(demos, board), 'utf8')
      // One tree at a time: the largest demo board takes about 2 GB of heap per tree.
      const incremental = ((): string => {
        const parser = new IncrementalBoardParser()
        const read = (current: string) => parser.parse(current)
        const first = parser.parse(text)
        const count = first.footprints.length
        const movable = first.footprints.filter((fp) => !fp.locked)
        const uuids = [movable[0], movable[Math.floor(movable.length / 2)], movable.at(-1)]
          .filter(Boolean)
          .map((fp) => fp!.uuid)
        for (const uuid of uuids) {
          text = applyBoardEdits(
            text,
            [{ op: 'move_footprint', uuids: [uuid], dx: 0.5, dy: 0 }],
            read,
          )
          expect(parser.parse(text).footprints.length).toBe(count)
          expect(parser.lastRead.mode).toBe('partial')
        }
        return digest(parser.parse(text))
      })()
      expect(incremental).toBe(digest(parseKicadBoard(text)))
    },
    300_000,
  )
})

it('leaves the last good offsets intact when a late range fails after reuse and insertion', () => {
  const source = readFileSync(
    join(process.cwd(), 'scripts/fixtures/kicad-editing-regressions/tee.kicad_pcb'),
    'utf8',
  )
  const parser = new IncrementalBoardParser()
  const original = parser.parse(source)
  const expected = shape(original)
  const bad = source
    .replace('(at 10 23)', '(at 10000 23)')
    .replace('(segment', '('.repeat(260) + 'x' + ')'.repeat(260) + ' (segment (locked yes)')
  expect(() => parser.parse(bad)).toThrow('嵌套')
  expect(shape(original)).toEqual(expected)
  expect(shape(parser.parse(source))).toEqual(expected)
  const op = { op: 'move_footprint' as const, uuids: [original.footprints[1].uuid], dx: 1, dy: 0 }
  const updated = applyBoardEdits(source, [op], (text) => parser.parse(text))
  expect(shape(parser.parse(updated))).toEqual(shape(parseKicadBoard(updated)))
  expect(parser.parse(updated).footprints[1].at).toEqual({ x: 46, y: 23 })
  expect(shape(parser.parse(source))).toEqual(expected)
})
