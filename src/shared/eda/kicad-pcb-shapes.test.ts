import { describe, expect, it } from 'vitest'
import { parseKicadBoard } from './kicad-pcb'
import { applyBoardEdits, blankBoard } from './kicad-pcb-edit'
import { renderBoard } from './kicad-pcb-render'
import { arcDistance, graphicDistance, outlineGaps } from './kicad-pcb-shapes'

const NO_TRACKS = { tracks: true, vias: true, pads: false, copperpour: true, footprints: false }

describe('board shapes', () => {
  it('writes KiCad rectangles, circles, polygons and arcs on Edge.Cuts', () => {
    const text = applyBoardEdits(blankBoard(), [
      {
        op: 'add_board_shape',
        shape: 'rect',
        points: [
          { x: 0, y: 0 },
          { x: 40, y: 30 },
        ],
      },
      {
        op: 'add_board_shape',
        shape: 'circle',
        points: [
          { x: 10, y: 10 },
          { x: 12, y: 10 },
        ],
      },
      {
        op: 'add_board_shape',
        shape: 'polygon',
        points: [
          { x: 50, y: 0 },
          { x: 70, y: 0 },
          { x: 60, y: 15 },
        ],
      },
      {
        op: 'add_board_shape',
        shape: 'arc',
        points: [
          { x: 80, y: 0 },
          { x: 85, y: 5 },
          { x: 90, y: 0 },
        ],
      },
    ])
    const graphics = parseKicadBoard(text).graphics
    expect(graphics.map((graphic) => [graphic.kind, graphic.layer])).toEqual([
      ['rect', 'Edge.Cuts'],
      ['circle', 'Edge.Cuts'],
      ['poly', 'Edge.Cuts'],
      ['arc', 'Edge.Cuts'],
    ])
    expect(text).toContain('(gr_rect\n\t\t(start 0 0)\n\t\t(end 40 30)')
    expect(text).toMatch(/\(gr_circle\n\t\t\(center 10 10\)\n\t\t\(end 12 10\)/)
    expect(text).toContain('(gr_arc\n\t\t(start 80 0)\n\t\t(mid 85 5)\n\t\t(end 90 0)')
  })

  it('refuses shapes with the wrong points', () => {
    expect(() =>
      applyBoardEdits(blankBoard(), [
        {
          op: 'add_board_shape',
          shape: 'rect',
          points: [
            { x: 0, y: 0 },
            { x: 0, y: 5 },
          ],
        },
      ]),
    ).toThrow('矩形')
    expect(() =>
      applyBoardEdits(blankBoard(), [
        {
          op: 'add_board_shape',
          shape: 'polygon',
          points: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
        },
      ]),
    ).toThrow('点数')
  })

  it('adds rule areas KiCad-style and draws them hatched without copper', () => {
    const text = applyBoardEdits(blankBoard(), [
      {
        op: 'add_zone',
        net: '',
        layer: 'F.Cu',
        layers: ['F.Cu', 'B.Cu'],
        keepout: NO_TRACKS,
        outline: [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 10 },
          { x: 0, y: 10 },
        ],
      },
    ])
    expect(text).toContain('(layers "F.Cu" "B.Cu")')
    expect(text).toContain('(tracks not_allowed)')
    expect(text).toContain('(pads allowed)')
    const zone = parseKicadBoard(text).zones[0]
    expect(zone.keepout).toEqual(NO_TRACKS)
    const item = renderBoard(parseKicadBoard(text))[0]
    expect(item.primitives.some((entry) => entry.primitive.kind === 'polygon')).toBe(false)
    expect(item.primitives.filter((entry) => entry.layer === 'F.Cu').length).toBeGreaterThan(10)
  })

  it('reshapes zones (dropping the stale fill) and each kind of shape', () => {
    let text = applyBoardEdits(blankBoard(), [
      {
        op: 'add_zone',
        net: 'GND',
        layer: 'F.Cu',
        outline: [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 10 },
        ],
      },
      {
        op: 'add_board_shape',
        shape: 'circle',
        points: [
          { x: 5, y: 5 },
          { x: 7, y: 5 },
        ],
      },
      {
        op: 'add_board_shape',
        shape: 'arc',
        points: [
          { x: 0, y: 0 },
          { x: 5, y: 5 },
          { x: 10, y: 0 },
        ],
      },
    ])
    // A fill KiCad would have computed, now stale.
    text = text.replace(
      '\t\t(polygon',
      '\t\t(filled_polygon (layer "F.Cu") (pts (xy 1 1) (xy 9 1) (xy 9 9)))\n\t\t(polygon',
    )
    const board = parseKicadBoard(text)
    const [zone] = board.zones
    const [circle, arc] = board.graphics
    text = applyBoardEdits(text, [
      {
        op: 'set_shape_points',
        uuid: zone.uuid,
        points: [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
          { x: 20, y: 20 },
          { x: 0, y: 20 },
        ],
      },
      {
        op: 'set_shape_points',
        uuid: circle.uuid,
        points: [
          { x: 5, y: 5 },
          { x: 9, y: 5 },
        ],
      },
      {
        op: 'set_shape_points',
        uuid: arc.uuid,
        points: [
          { x: 0, y: 0 },
          { x: 5, y: -5 },
          { x: 10, y: 0 },
        ],
      },
    ])
    const after = parseKicadBoard(text)
    expect(after.zones[0].outline).toHaveLength(4)
    expect(after.zones[0].filled).toEqual([])
    expect(after.graphics[0].points[1]).toEqual({ x: 9, y: 5 })
    expect(after.graphics[1].points[1]).toEqual({ x: 5, y: -5 })
  })

  it('finds open ends of an outline made of lines and arcs', () => {
    const closed = applyBoardEdits(blankBoard(), [
      { op: 'add_board_outline', x: 0, y: 0, width: 20, height: 10 },
    ])
    expect(outlineGaps(parseKicadBoard(closed))).toEqual([])
    // Replace one side with an arc that stops short.
    const board = parseKicadBoard(closed)
    const side = board.graphics[1]
    const open = applyBoardEdits(closed, [
      { op: 'delete_board_items', uuids: [side.uuid] },
      {
        op: 'add_board_shape',
        shape: 'arc',
        points: [
          { x: 20, y: 0 },
          { x: 23, y: 5 },
          { x: 20, y: 9 },
        ],
      },
    ])
    expect(outlineGaps(parseKicadBoard(open)).sort((a, b) => a.y - b.y)).toEqual([
      { x: 20, y: 9 },
      { x: 20, y: 10 },
    ])
  })

  it('measures distance to strokes for picking', () => {
    expect(
      arcDistance({ x: 5, y: 5 }, { x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }),
    ).toBeCloseTo(0)
    // The same circle's far side is not on this arc.
    expect(
      arcDistance({ x: 5, y: -5 }, { x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }),
    ).toBeGreaterThan(5)
    const rect = parseKicadBoard(
      applyBoardEdits(blankBoard(), [
        {
          op: 'add_board_shape',
          shape: 'rect',
          points: [
            { x: 0, y: 0 },
            { x: 40, y: 30 },
          ],
        },
      ]),
    ).graphics[0]
    expect(graphicDistance(rect, { x: 20, y: 15 })).toBe(15)
    expect(graphicDistance(rect, { x: 20, y: 0.05 })).toBeCloseTo(0.05)
  })
})
