import { describe, expect, it } from 'vitest'
import type { AltiumBoardComponent, AltiumSheetNet, AltiumSheetText } from '@shared/altium-preview'
import { textBox } from './altium-text-overlaps'
import { TIDY_LIMITS, applyTidyToSvg, tidySheetGeometry, tidySheetText } from './altium-text-tidy'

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
const comment = (designator: string) => ({
  owner: { kind: 'component' as const, designator, role: 'parameter' as const, name: 'Comment' },
})
const part = (designator: string, x: number, y: number, width = 10, height = 20) =>
  ({
    designator,
    side: 'unknown',
    x,
    y,
    rotation: 0,
    box: { x, y, width, height },
  }) satisfies AltiumBoardComponent
const bounds = { x1: 0, y1: 0, x2: 2000, y2: 2000 }

function run(
  texts: AltiumSheetText[],
  components: AltiumBoardComponent[],
  nets: AltiumSheetNet[] = [],
) {
  return tidySheetText({
    texts,
    boxes: texts.map((item) => textBox(item, measure)),
    components,
    nets,
    bounds,
  })
}

describe('整理文字 (read-only text tidy)', () => {
  it('separates two stacked comments and keeps each nearer its own part', () => {
    // C79 and C80 sit 30 apart; their 70-wide comments overlap like on power_audio.
    const parts = [part('C79', 470, 400), part('C80', 500, 400)]
    const texts = [
      text('C603/100nF/50V', 470, 440, comment('C79')),
      text('C0603/1uF/16V', 500, 440, comment('C80')),
    ]
    const result = run(texts, parts)
    expect(result.pairsBefore).toBe(1)
    expect(result.pairsAfter).toBe(0)
    expect(result.moves).toHaveLength(1)
    const move = result.moves[0]
    expect(Math.hypot(move.dx, move.dy)).toBeLessThanOrEqual(TIDY_LIMITS.partRadius)
    const moved = texts[move.index]
    const owner = parts.find(
      (item) => item.designator === (moved.owner as { designator: string }).designator,
    )!
    const box = textBox({ ...moved, x: moved.x + move.dx, y: moved.y + move.dy }, measure)
    const gapTo = (item: AltiumBoardComponent) =>
      Math.hypot(
        Math.max(0, item.box!.x - box.x2, box.x1 - (item.box!.x + item.box!.width)),
        Math.max(0, item.box!.y - box.y2, box.y1 - (item.box!.y + item.box!.height)),
      )
    for (const other of parts) if (other !== owner) expect(gapTo(owner)).toBeLessThan(gapTo(other))
  })

  it('never moves pin names or power ports, and keeps what it cannot place', () => {
    const texts = [
      text('GND', 300, 300, {
        owner: { kind: 'component', designator: 'U1', role: 'pin', name: '4 GND' },
      }),
      text('FB2', 305, 300, {
        owner: { kind: 'component', designator: 'U1', role: 'pin', name: '8 FB2' },
      }),
      text('VBUS', 600, 600, { owner: { kind: 'net', role: 'power-port' } }),
      text('L0603', 603, 600, { owner: { kind: 'net', role: 'power-port' } }),
    ]
    const result = run(texts, [part('U1', 280, 280, 60, 60)])
    expect(result.moves).toEqual([])
    expect(result.pairsAfter).toBe(2)
    expect(result.stuck).toEqual([0, 1, 2, 3])
  })

  it('slides a net label only along its own wire', () => {
    const nets: AltiumSheetNet[] = [
      { name: 'DC_EN', named: true, pins: [], segments: [400, 500, 600, 500] },
    ]
    const texts = [
      text('C55', 450, 500, {
        owner: { kind: 'component', designator: 'C55', role: 'designator' },
      }),
      text('DC_EN', 455, 500, { owner: { kind: 'net', role: 'net-label' } }),
    ]
    // C55's part is boxed in, so only the label can give way.
    const parts = [part('C55', 445, 470, 30, 18)]
    const result = run(texts, parts, nets)
    const label = result.moves.find((move) => move.index === 1)
    if (label) {
      expect(label.dy).toBe(0)
      expect(Math.abs(label.dx)).toBeLessThanOrEqual(TIDY_LIMITS.labelSlide)
    }
    expect(result.pairsAfter).toBe(0)
  })

  it('moves text in the SVG by index and leaves every other byte alone', () => {
    const texts = [text('A', 10, 20), text('B', 30, 40)]
    const svg =
      '<svg><text data-text="0" x="0" y="0" transform="translate(10 20) rotate(-90)">A</text>' +
      '<text data-text="1" x="30" y="40">B</text><text x="1" y="1">C</text></svg>'
    const out = applyTidyToSvg(svg, texts, [
      { index: 0, dx: 5, dy: -2.5 },
      { index: 1, dx: 0, dy: 7 },
    ])
    expect(out).toBe(
      '<svg><text data-text="0" x="0" y="0" transform="translate(15 17.5) rotate(-90)">A</text>' +
        '<text data-text="1" x="30" y="47">B</text><text x="1" y="1">C</text></svg>',
    )
  })
})

describe('整理后的归属与安全回退', () => {
  it('在交叉线段上按网名与别名选择支撑线，找不到匹配网络就留在原位', () => {
    const texts = [
      text('DC_EN', 100, 100, { owner: { kind: 'net', role: 'net-label' } }),
      text('固定', 100, 100, { owner: { kind: 'note' } }),
    ]
    const foreign = { name: 'VCC', named: true, pins: [], segments: [100, 50, 100, 150] }
    const own = {
      name: 'ENABLE',
      aliases: ['DC_EN'],
      named: true,
      pins: [],
      segments: [50, 100, 180, 100],
    }
    const result = run(texts, [], [foreign, own])
    expect(result.moves).toHaveLength(1)
    expect(result.moves[0].dy).toBe(0)
    expect(Math.abs(result.moves[0].dx)).toBeLessThanOrEqual(40)
    expect(run(texts, [], [foreign]).moves).toEqual([])
  })

  it('密集电容参数保留可见长度的引导线，终点位于自身外框', () => {
    const first = part('C35', 125, 95, 16, 16),
      second = part('C36', 125, 115, 16, 16)
    const result = run(
      [
        text('220nF', 103, 113, comment('C35')),
        text('C36', 120, 112, {
          owner: { kind: 'component', designator: 'C36', role: 'designator' },
        }),
      ],
      [first, second],
    )
    expect(result.moves).toHaveLength(1)
    const { index, leader } = result.moves[0]
    expect(index).toBe(0)
    expect(leader).toBeDefined()
    const [x1, y1, x2, y2] = leader!
    expect(Math.hypot(x2 - x1, y2 - y1)).toBeGreaterThanOrEqual(4)
    expect(x2).toBeGreaterThanOrEqual(125)
    expect(x2).toBeLessThanOrEqual(141)
    expect(y2).toBeGreaterThanOrEqual(95)
    expect(y2).toBeLessThanOrEqual(111)
    expect(x2 === 125 || x2 === 141 || y2 === 95 || y2 === 111).toBe(true)
  })

  it('同文同坐标、缺失元件或纸内没有空位时保留原位', () => {
    const value = text('1/08/1993', 110, 110, comment('C35'))
    const dup = run(
      [value, { ...value, ...comment('C36') }],
      [part('C35', 105, 115), part('C36', 140, 115)],
    )
    expect(dup.moves).toEqual([])
    expect(dup.stuck).toEqual([0, 1])
    expect(run([value, text('另一段', 110, 110)], []).moves).toEqual([])
    const texts = [value, text('另一段', 110, 110)]
    const input = {
      texts,
      boxes: texts.map((t) => textBox(t, measure)),
      components: [part('C35', 105, 115)],
      nets: [],
      bounds: { x1: 0, y1: 0, x2: 10, y2: 10 },
    }
    expect(tidySheetText(input).moves).toEqual([])
    let clock = 0
    expect(tidySheetText({ ...input, now: () => (clock += 3001) })).toMatchObject({
      degraded: true,
      moves: [],
    })
  })
})

it('以实际纸框限制避让，并保留未列入网表的导线和引脚作为障碍', () => {
  const svg =
    '<clipPath id="altium-sheet-paper"><rect x="10" y="20" width="500" height="300"/></clipPath>' +
    '<polyline data-record="27" points="10,20 20,20 20,40"/><g data-record="2"><line x1="51" y1="52" x2="61" y2="52"/></g>'
  expect(tidySheetGeometry(svg)).toEqual({
    bounds: { x1: 10, y1: 20, x2: 510, y2: 320 },
    drawnSegments: [
      [10, 20, 20, 20],
      [20, 20, 20, 40],
      [51, 52, 61, 52],
    ],
  })
  expect(tidySheetGeometry('<svg/>')).toBeNull()
})
