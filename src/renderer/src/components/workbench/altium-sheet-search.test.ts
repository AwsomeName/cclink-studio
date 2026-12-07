import { describe, expect, it } from 'vitest'
import type { AltiumBoardComponent, AltiumSheetNet } from '@shared/altium-preview'
import { netBounds, pinsOf, searchSheet } from './altium-sheet-search'

const part = (designator: string, comment?: string): AltiumBoardComponent => ({
  designator,
  ...(comment ? { comment } : {}),
  side: 'unknown',
  x: 0,
  y: 0,
  rotation: 0,
})
const components = [part('C62', 'C0603/22uF/10V'), part('C6', '100nF'), part('U6', 'PMIC_10W')]
const nets: AltiumSheetNet[] = [
  {
    name: 'VCC18_OLED',
    named: true,
    pins: [
      { designator: 'C62', pin: '2' },
      { designator: 'LW3', pin: '1' },
    ],
    segments: [10, 20, 30, 20, 30, 20, 30, 60],
  },
  {
    name: 'GND',
    named: true,
    aliases: ['AGND'],
    pins: [
      { designator: 'C62', pin: '1' },
      { designator: 'U6', pin: '4', name: 'AGND' },
    ],
    segments: [],
  },
]

describe('sheet search', () => {
  it('ranks exact designators before prefixes and comment matches', () => {
    expect(
      searchSheet('c6', components, nets).map((hit) => hit.kind === 'component' && hit.designator),
    ).toEqual(['C6', 'C62'])
    expect(searchSheet('pmic', components, nets)).toEqual([
      { kind: 'component', designator: 'U6', detail: 'PMIC_10W' },
    ])
  })

  it('finds nets by name or alias and ignores blank queries', () => {
    expect(searchSheet('vcc18', components, nets)).toEqual([
      { kind: 'net', index: 0, name: 'VCC18_OLED', detail: '2 个引脚' },
    ])
    expect(searchSheet('agnd', components, nets)).toEqual([
      { kind: 'net', index: 1, name: 'GND', detail: '2 个引脚' },
    ])
    expect(searchSheet('  ', components, nets)).toEqual([])
  })

  it('lists a part’s pins with their nets and bounds a net’s wires', () => {
    expect(pinsOf('C62', nets)).toEqual([
      { pin: '1', net: 1 },
      { pin: '2', net: 0 },
    ])
    expect(netBounds(nets[0])).toEqual({ x1: 10, y1: 20, x2: 30, y2: 60 })
    expect(netBounds(nets[1])).toBeNull()
  })
})
