import { describe, expect, it } from 'vitest'
import type { AltiumSheetText } from '@shared/altium-preview'
import { describeOwner, findOverlapClusters, textBox } from './altium-text-overlaps'

// Every glyph half a font size wide: predictable boxes without a canvas.
const measure = (text: string, font: string): number => text.length * 0.5 * Number.parseFloat(font)
const text = (value: string, x: number, y: number, extra: Partial<AltiumSheetText> = {}) =>
  ({
    text: value,
    x,
    y,
    rotation: 0,
    size: 10,
    anchor: 'start',
    baseline: 'text-after-edge',
    font: 'Times New Roman',
    ...extra,
  }) satisfies AltiumSheetText

describe('overlapping sheet text', () => {
  it('boxes text by anchor, baseline and rotation', () => {
    expect(textBox(text('ABCD', 100, 50), measure)).toEqual({
      x1: 100,
      y1: 41.5,
      x2: 120,
      y2: 48.5,
    })
    expect(textBox(text('ABCD', 100, 50, { anchor: 'end' }), measure).x1).toBe(80)
    // A pinned width (fixed half-width CJK font) wins over measuring.
    expect(textBox(text('ABCD', 100, 50, { width: 40 }), measure).x2).toBe(140)
    const vertical = textBox(text('ABCD', 100, 50, { rotation: -90 }), measure)
    expect(vertical.y1).toBeCloseTo(30)
    expect(vertical.y2).toBeCloseTo(50)
    // rotate(-90) reads bottom to top, so the glyphs sit left of the anchor.
    expect(vertical.x1).toBeCloseTo(91.5)
    expect(vertical.x2).toBeCloseTo(98.5)
  })

  it('groups texts that overlap but not neighbours one font size apart', () => {
    const texts = [
      // Two comments 30 units apart, each 70 wide: the power_audio C0603 stack.
      text('C603/100nF/50V', 580, 1446),
      text('C0603/1uF/16V', 610, 1446),
      // Pin names on a 10-unit pitch must stay separate.
      text('GND3', 300, 300),
      text('FB3', 300, 310),
      // Grazing by less than the threshold is not an overlap.
      text('AB', 400, 400),
      text('CD', 409, 400),
    ]
    const { clusters } = findOverlapClusters(texts, measure)
    expect(clusters).toHaveLength(1)
    expect(clusters[0].members.sort()).toEqual([0, 1])
  })

  it('merges chains of overlaps into one cluster and orders clusters top to bottom', () => {
    const texts = [
      text('LOWER', 100, 900),
      text('LOWER2', 110, 900),
      text('A_LONG_LABEL', 100, 100),
      text('B', 150, 100),
      text('C_LABEL', 152, 100),
    ]
    const { clusters } = findOverlapClusters(texts, measure)
    expect(clusters.map((cluster) => cluster.members.length)).toEqual([3, 2])
  })

  it('names who each text belongs to', () => {
    expect(describeOwner({ kind: 'component', designator: 'C62', role: 'designator' })).toBe(
      'C62 位号',
    )
    expect(
      describeOwner({ kind: 'component', designator: 'C62', role: 'parameter', name: 'Comment' }),
    ).toBe('C62 参数 Comment')
    expect(describeOwner({ kind: 'component', designator: 'U5', role: 'pin', name: '3 FB2' })).toBe(
      'U5 引脚 3 FB2',
    )
    expect(describeOwner({ kind: 'net', role: 'power-port' })).toBe('电源端口')
    expect(describeOwner(undefined)).toBe('归属未知')
  })
})
