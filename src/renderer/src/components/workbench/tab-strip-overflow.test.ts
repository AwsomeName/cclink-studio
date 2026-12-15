import { describe, expect, it, vi } from 'vitest'
import { measureTabOverflow, scrollTabsOnWheel, shouldKeepActiveTab } from './tab-strip-overflow'

describe('tab overflow', () => {
  const tabs = [
    { left: -50, right: 50 },
    { left: 50, right: 150 },
    { left: 150, right: 250 },
  ]

  it('includes partial tabs on either edge and collapsed pins', () => {
    expect(measureTabOverflow(tabs, { left: 0, right: 176 }, 44, 2)).toEqual({
      count: 4,
      after: true,
    })
  })

  it('reclaims the external +N button width when deciding whether every ordinary tab fits', () => {
    expect(measureTabOverflow(tabs, { left: 0, right: 256 }, 44, 0)).toEqual({
      count: 0,
      after: false,
    })
  })

  it('keeps the list available at the right edge and for hidden pins alone', () => {
    expect(measureTabOverflow(tabs, { left: 10, right: 250 }, 44, 0)).toEqual({
      count: 1,
      after: false,
    })
    expect(measureTabOverflow([], { left: 0, right: 100 }, 44, 3).count).toBe(3)
  })
})

describe('vertical wheel on a tab strip', () => {
  it.each([
    [400, 0, 40, 0, 40],
    [400, 0, -2, 1, -32],
    [400, 0, 1, 2, 180],
    [400, 50, 10, 0, 0],
    [400, 10, -10, 0, 0],
    [180, 0, 40, 0, 0],
  ])(
    'scrollWidth=%s dx=%s dy=%s mode=%s moves %s pixels',
    (scrollWidth, deltaX, deltaY, deltaMode, expected) => {
      const strip = { scrollWidth, clientWidth: 180, scrollLeft: 100 }
      const event = { deltaX, deltaY, deltaMode, preventDefault: vi.fn() }
      scrollTabsOnWheel(strip as HTMLElement, event as unknown as WheelEvent)
      expect(strip.scrollLeft).toBe(100 + expected)
      expect(event.preventDefault).toHaveBeenCalledTimes(expected ? 1 : 0)
    },
  )
})

describe('active tab visibility during resize', () => {
  const narrow = { scrollWidth: 1472, clientWidth: 84, scrollLeft: 0 }

  it('respects scrolling to the start as the badge shrinks the strip from 128 to 84', () => {
    const afterScroll = shouldKeepActiveTab(true, 1344, narrow, false)
    expect(afterScroll).toBe(false)
    expect(shouldKeepActiveTab(afterScroll, 0, narrow, false)).toBe(false)
  })

  it('reveals a tab clipped by narrowing alone', () => {
    expect(shouldKeepActiveTab(true, 1344, { ...narrow, scrollLeft: 1344 }, false)).toBe(true)
  })

  it('preserves intent when widening clamps the offset, even if the tab becomes visible', () => {
    const wider = { ...narrow, clientWidth: 256, scrollLeft: 1216 }
    expect(shouldKeepActiveTab(false, 1344, wider, true)).toBe(false)
    expect(shouldKeepActiveTab(true, 1344, wider, false)).toBe(true)
    expect(shouldKeepActiveTab(true, 1344, { ...wider, scrollLeft: 1100 }, false)).toBe(false)
  })

  it('resumes tracking when the user scrolls back to the active tab', () => {
    expect(shouldKeepActiveTab(false, 0, { ...narrow, scrollLeft: 500 }, true)).toBe(true)
  })
})
