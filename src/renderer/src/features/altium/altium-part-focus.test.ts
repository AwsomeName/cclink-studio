import { describe, expect, it } from 'vitest'
import {
  computeAdaptivePartView,
  computeCalloutBadgePosition,
  computeComponentFocusGeometry,
} from './altium-part-focus'

describe('altium-part-focus adaptive bounding-box zoom & text geometry', () => {
  const board = { width: 1200, height: 800 }

  const lw2Measure = (text: string): number => text.length * 6
  it('zooms closer on small passives (LW2/R35) than on a large 25-pin IC (U6) and centers accurately', () => {
    const u6Geo = computeComponentFocusGeometry(
      {
        designator: 'U6',
        comment: 'EA3059C',
        side: 'unknown',
        x: 420,
        y: 340,
        rotation: 0,
        box: { x: 340, y: 240, width: 160, height: 200 },
      },
      board,
      'schematic',
      { texts: [], measure: lw2Measure },
    )
    const lw2Geo = computeComponentFocusGeometry(
      {
        designator: 'LW2',
        comment: '1.5uH',
        side: 'unknown',
        x: 600,
        y: 500,
        rotation: 0,
        box: { x: 580, y: 492, width: 40, height: 16 },
      },
      board,
      'schematic',
      {
        texts: [
          {
            text: 'LW2',
            x: 588,
            y: 486,
            rotation: 0,
            size: 10,
            anchor: 'start',
            baseline: 'text-after-edge',
            font: 'Arial',
            owner: { kind: 'component', designator: 'LW2', role: 'designator' },
          },
          {
            text: '1.5uH',
            x: 586,
            y: 522,
            rotation: 0,
            size: 10,
            anchor: 'start',
            baseline: 'text-after-edge',
            font: 'Arial',
            owner: { kind: 'component', designator: 'LW2', role: 'parameter', name: 'Comment' },
          },
        ],
        measure: lw2Measure,
      },
    )

    expect(u6Geo.hasVisibleLabels).toBe(false)
    expect(lw2Geo.hasVisibleLabels).toBe(true)
    expect(lw2Geo.labelBoxes.map((b) => ({ kind: b.kind, text: b.text }))).toEqual([
      { kind: 'designator', text: 'LW2' },
      { kind: 'comment', text: '1.5uH' },
    ])
    expect(lw2Geo.focusBox.height).toBeGreaterThan(16)

    const u6View = computeAdaptivePartView({
      focusBox: u6Geo.focusBox,
      board,
      stageWidth: 900,
      stageHeight: 600,
      documentKind: 'schematic',
    })
    const lw2View = computeAdaptivePartView({
      focusBox: lw2Geo.focusBox,
      board,
      stageWidth: 900,
      stageHeight: 600,
      documentKind: 'schematic',
    })

    expect(u6View.scale).toBeGreaterThanOrEqual(1.6)
    expect(u6View.scale).toBeLessThan(lw2View.scale)
    expect(lw2View.scale).toBeLessThanOrEqual(6.5)

    // Verify exact centering: screenCenter + (focusCenter - boardCenter) * fitScale * scale + view.x === screenCenter
    const cx = lw2Geo.focusBox.x + lw2Geo.focusBox.width / 2
    const cy = lw2Geo.focusBox.y + lw2Geo.focusBox.height / 2
    expect((cx - board.width / 2) * lw2View.fitScale * lw2View.scale + lw2View.x).toBeCloseTo(0, 5)
    expect((cy - board.height / 2) * lw2View.fitScale * lw2View.scale + lw2View.y).toBeCloseTo(0, 5)
  })

  it('prevents clipping when an oversized symbol exceeds 92% of the viewport at minScale', () => {
    const view = computeAdaptivePartView({
      focusBox: { x: 100, y: 100, width: 900, height: 650 },
      board,
      stageWidth: 900,
      stageHeight: 600,
      documentKind: 'schematic',
    })
    expect(view.scale).toBeLessThan(1.6)
    expect(view.scale).toBeGreaterThanOrEqual(1)
  })

  it('uses the rendered owner and measured boxes, excluding pins and distant labels', () => {
    const component = {
      designator: 'R35',
      comment: '430K',
      side: 'unknown' as const,
      x: 650,
      y: 890,
      rotation: 0,
      box: { x: 640, y: 880, width: 24, height: 14 },
    }
    const texts = [
      {
        text: 'R35',
        x: 643,
        y: 897,
        rotation: 0,
        size: 10,
        anchor: 'start' as const,
        baseline: 'text-after-edge',
        font: 'Arial',
        owner: { kind: 'component' as const, designator: 'R35', role: 'designator' as const },
      },
      {
        text: '430K',
        x: 668,
        y: 895,
        rotation: -90,
        size: 10,
        anchor: 'start' as const,
        baseline: 'text-after-edge',
        font: 'Arial',
        owner: {
          kind: 'component' as const,
          designator: 'R35',
          role: 'parameter' as const,
          name: 'Comment',
        },
      },
      {
        text: 'FAR_FLYTEXT',
        x: 40,
        y: 40,
        rotation: 0,
        size: 10,
        anchor: 'start' as const,
        baseline: 'text-after-edge',
        font: 'Arial',
        owner: { kind: 'component' as const, designator: 'R35', role: 'parameter' as const },
      },
      {
        text: '1',
        x: 640,
        y: 885,
        rotation: 0,
        size: 10,
        anchor: 'start' as const,
        baseline: 'central',
        font: 'Arial',
        owner: { kind: 'component' as const, designator: 'R35', role: 'pin' as const },
      },
    ]
    const measure = (text: string): number => text.length * 6

    const reused = computeComponentFocusGeometry(component, board, 'schematic', {
      texts,
      measure,
    })
    // Pin text & flyaway text excluded; R35 designator + rotated -90deg 430K parameter included via textBox()!
    expect(reused.labelBoxes).toHaveLength(2)
    expect(reused.labelBoxes[0].x).toBeCloseTo(641.5, 3)
    expect(reused.labelBoxes[1].height).toBeGreaterThan(reused.labelBoxes[1].width)

    const moved = computeComponentFocusGeometry(component, board, 'schematic', {
      texts: [texts[0]],
      boxes: [{ x1: 660, y1: 900, x2: 680, y2: 910 }],
    })
    expect(moved.labelBoxes[0]).toMatchObject({ text: 'R35', x: 658.5, y: 898.5 })
  })

  it('flips floating L3 callout badge below the component when near the top of the stage', () => {
    const posTop = computeCalloutBadgePosition({
      focusBox: { x: 500, y: 10, width: 80, height: 60 },
      board: { width: 1000, height: 800 },
      stageWidth: 1000,
      stageHeight: 800,
      view: { scale: 1, x: 0, y: 0 },
    })
    expect(posTop?.placement).toBe('below')

    const posMid = computeCalloutBadgePosition({
      focusBox: { x: 500, y: 350, width: 80, height: 60 },
      board: { width: 1000, height: 800 },
      stageWidth: 1000,
      stageHeight: 800,
      view: { scale: 1, x: 0, y: 0 },
    })
    expect(posMid?.placement).toBe('above')
  })
})
