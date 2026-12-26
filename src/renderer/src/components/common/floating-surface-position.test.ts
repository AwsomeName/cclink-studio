import { describe, expect, it } from 'vitest'
import { resolveFloatingSurfacePosition } from './floating-surface-position'

const viewport = { width: 800, height: 600 }
const surface = { width: 280, height: 220 }

describe('resolveFloatingSurfacePosition', () => {
  it('places a top-end surface above and aligned to the anchor end with bottom anchoring', () => {
    expect(
      resolveFloatingSurfacePosition({
        anchor: rect(650, 500, 30, 30),
        surface,
        viewport,
        placement: 'top-end',
        gap: 8,
        viewportPadding: 8,
      }),
    ).toEqual({ top: 272, bottom: 108, left: 400, placement: 'top-end' })
  })

  it('keeps bottom constant when a top-* surface changes content height', () => {
    const short = resolveFloatingSurfacePosition({
      anchor: rect(650, 500, 30, 30),
      surface: { width: 280, height: 140 },
      viewport,
      placement: 'top-end',
      gap: 8,
      viewportPadding: 8,
    })
    const tall = resolveFloatingSurfacePosition({
      anchor: rect(650, 500, 30, 30),
      surface: { width: 280, height: 380 },
      viewport,
      placement: 'top-end',
      gap: 8,
      viewportPadding: 8,
    })
    expect(short.bottom).toBe(108)
    expect(tall.bottom).toBe(108)
  })

  it('flips below when the preferred top side has insufficient room', () => {
    expect(
      resolveFloatingSurfacePosition({
        anchor: rect(300, 20, 30, 30),
        surface,
        viewport,
        placement: 'top-start',
        gap: 8,
        viewportPadding: 8,
      }),
    ).toEqual({ top: 58, bottom: null, left: 300, placement: 'bottom-start' })
  })

  it('keeps bottom null for bottom-* placements', () => {
    expect(
      resolveFloatingSurfacePosition({
        anchor: rect(120, 40, 60, 24),
        surface,
        viewport,
        placement: 'bottom-start',
        gap: 8,
        viewportPadding: 8,
      }),
    ).toEqual({ top: 72, bottom: null, left: 120, placement: 'bottom-start' })
  })

  it('clamps a wide end-aligned surface to the left viewport edge', () => {
    expect(
      resolveFloatingSurfacePosition({
        anchor: rect(4, 500, 30, 30),
        surface,
        viewport,
        placement: 'top-end',
        gap: 8,
        viewportPadding: 12,
      }).left,
    ).toBe(12)
  })

  it('centers a top-center surface above the anchor and clamps to viewport edges', () => {
    expect(
      resolveFloatingSurfacePosition({
        anchor: rect(340, 576, 120, 24),
        surface: { width: 356, height: 260 },
        viewport,
        placement: 'top-center',
        gap: 8,
        viewportPadding: 8,
      }),
    ).toEqual({ top: 308, bottom: 32, left: 222, placement: 'top-center' })

    expect(
      resolveFloatingSurfacePosition({
        anchor: rect(10, 576, 80, 24),
        surface: { width: 356, height: 260 },
        viewport,
        placement: 'top-center',
        gap: 8,
        viewportPadding: 8,
      }).left,
    ).toBe(8)
  })

  it('clamps a start-aligned surface to the right viewport edge', () => {
    expect(
      resolveFloatingSurfacePosition({
        anchor: rect(760, 500, 30, 30),
        surface,
        viewport,
        placement: 'top-start',
        gap: 8,
        viewportPadding: 12,
      }).left,
    ).toBe(508)
  })
})

function rect(
  left: number,
  top: number,
  width: number,
  height: number,
): { top: number; right: number; bottom: number; left: number; width: number; height: number } {
  return {
    top,
    right: left + width,
    bottom: top + height,
    left,
    width,
    height,
  }
}

describe('centered surfaces', () => {
  it.each([
    ['bottom-center', 250, 40, 'bottom-center', 132, 72, null],
    ['top-center', 750, 10, 'bottom-center', 436, 42, null],
    ['bottom-center', 250, 568, 'top-center', 132, 340, 40],
  ] as const)(
    'aligns %s at (%i, %i) after flipping or clamping',
    (placement, x, y, resolved, left, top, bottom) => {
      expect(
        resolveFloatingSurfacePosition({
          anchor: rect(x, y, 120, 24),
          surface: { width: 356, height: 220 },
          viewport,
          placement,
          gap: 8,
          viewportPadding: 8,
        }),
      ).toEqual({ placement: resolved, left, top, bottom })
    },
  )
})
