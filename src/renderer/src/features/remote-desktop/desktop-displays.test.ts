import { describe, expect, it } from 'vitest'
import {
  combinedSize,
  displayOptions,
  displayRole,
  layoutBoxes,
  resolveDisplay,
  sanitizeDisplays,
  type RemoteDisplay,
} from './desktop-displays'

// As reported by a MacBook with a 4K display on its right (2026-12-11, this Mac).
const builtIn: RemoteDisplay = {
  id: 1,
  main: true,
  scale: 2,
  x: 0,
  y: 0,
  width: 2880,
  height: 1800,
}
const right4k: RemoteDisplay = {
  id: 2,
  main: false,
  scale: 2,
  x: 1440,
  y: 0,
  width: 3840,
  height: 2160,
}
const pair = [builtIn, right4k]

describe('resolveDisplay', () => {
  it('shows the main display by default and everything when asked', () => {
    expect(resolveDisplay(pair, undefined)).toEqual({ id: 1, fellBack: false })
    expect(resolveDisplay(pair, 'all')).toEqual({ id: null, fellBack: false })
  })

  it('finds a display again by its role after the ids change', () => {
    const renumbered = [
      { ...builtIn, id: 7 },
      { ...right4k, id: 9 },
    ]
    const role = displayRole(pair, 2)
    expect(role).toEqual({ main: false, rank: 0 })
    expect(resolveDisplay(renumbered, role!)).toEqual({ id: 9, fellBack: false })
  })

  it('falls back to the main display when the chosen one is gone', () => {
    const three = [builtIn, right4k, { ...right4k, id: 3, x: 3360 }]
    expect(resolveDisplay(three, { main: false, rank: 1 })).toEqual({ id: 3, fellBack: false })
    expect(resolveDisplay(pair, { main: false, rank: 1 })).toEqual({ id: 1, fellBack: true })
  })

  it('shows everything when there is nothing to choose or no main display', () => {
    expect(resolveDisplay([builtIn], { main: true, rank: 0 })).toEqual({
      id: null,
      fellBack: false,
    })
    const unmarked = pair.map((d) => ({ ...d, main: false }))
    expect(resolveDisplay(unmarked, undefined)).toEqual({ id: null, fellBack: false })
  })
})

describe('displayOptions', () => {
  it('names displays by where they sit next to the main display', () => {
    expect(displayOptions(pair).map((o) => [o.label, o.mark, o.width, o.height])).toEqual([
      ['主屏', '主', 2880, 1800],
      ['右侧屏', '右', 3840, 2160],
    ])
    const left = { ...right4k, x: -1920 }
    const above = { ...right4k, id: 3, x: 0, y: -1080 }
    expect(displayOptions([builtIn, left, above]).map((o) => o.label)).toEqual([
      '左侧屏',
      '上方屏',
      '主屏',
    ])
  })

  it('numbers several displays on the same side from left to right', () => {
    const second = { ...right4k, id: 3, x: 3360 }
    expect(displayOptions([builtIn, second, right4k]).map((o) => o.label)).toEqual([
      '主屏',
      '右侧屏 1',
      '右侧屏 2',
    ])
  })

  it('offers nothing for a single display and numbers displays without a main one', () => {
    expect(displayOptions([builtIn])).toEqual([])
    const unmarked = pair.map((d) => ({ ...d, main: false }))
    expect(displayOptions(unmarked).map((o) => o.label)).toEqual(['显示器 1', '显示器 2'])
  })
})

describe('layout', () => {
  it('computes the combined picture the Mac sends', () => {
    expect(combinedSize(pair)).toEqual({ width: 6720, height: 2160 })
  })

  it('fits the arrangement into the map keeping its proportions', () => {
    const [main, side] = layoutBoxes(pair, 168, 54, 0)
    expect(main).toEqual({ id: 1, left: 0, top: 0, width: 72, height: 45 })
    expect(side).toEqual({ id: 2, left: 72, top: 0, width: 96, height: 54 })
  })
})

describe('sanitizeDisplays', () => {
  it('keeps well-formed displays only', () => {
    expect(
      sanitizeDisplays([
        builtIn,
        { ...right4k, width: 0 },
        { ...right4k, id: Number.NaN },
        { ...builtIn },
        'x',
        right4k,
      ]),
    ).toEqual(pair)
    expect(sanitizeDisplays(null)).toEqual([])
  })
})
