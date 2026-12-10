// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FloatingSurface } from './FloatingSurface'

let resizeListeners: Set<() => void>
let container: HTMLDivElement
let root: Root | null = null
let surfaceHeight = 220

function mockRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('React', React)
  resizeListeners = new Set()
  surfaceHeight = 220

  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly callback: () => void
      constructor(callback: () => void) {
        this.callback = callback
      }
      observe(): void {
        resizeListeners.add(this.callback)
      }
      unobserve(): void {}
      disconnect(): void {
        resizeListeners.delete(this.callback)
      }
    },
  )
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    callback(0)
    return 1
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: 1200,
  })
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    value: 900,
  })

  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount()
    })
    root = null
  }
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Harness({
  placement,
  gap = 8,
}: {
  placement: 'top-end' | 'top-start' | 'bottom-start' | 'bottom-end'
  gap?: number
}): React.ReactElement {
  const anchorRef = React.useRef<HTMLButtonElement>(null)
  return (
    <div>
      <button ref={anchorRef} type="button" className="test-anchor">
        anchor
      </button>
      <FloatingSurface
        anchorRef={anchorRef}
        open
        placement={placement}
        gap={gap}
        onRequestClose={() => {}}
      >
        <div className="surface-child">content</div>
      </FloatingSurface>
    </div>
  )
}

describe('FloatingSurface positioning', () => {
  it('anchors top-* surfaces by CSS bottom so content height changes do not move the bottom edge', () => {
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList.contains('test-anchor')) {
        return mockRect(900, 878, 120, 22)
      }
      if (this.classList.contains('floating-surface')) {
        return mockRect(616, 900 - 30 - surfaceHeight, 404, surfaceHeight)
      }
      return origGetRect.call(this)
    })

    root = createRoot(container)
    act(() => {
      root?.render(<Harness placement="top-end" gap={8} />)
    })

    const surface = document.body.querySelector<HTMLDivElement>('.floating-surface')
    expect(surface).not.toBeNull()
    // bottom = viewportHeight (900) - anchor.top (878) + gap (8) = 30
    expect(surface?.style.bottom).toBe('30px')
    expect(surface?.style.top).toBe('auto')
    expect(surface?.dataset.placement).toBe('top-end')

    surfaceHeight = 420
    act(() => {
      for (const listener of resizeListeners) listener()
    })
    expect(surface?.style.bottom).toBe('30px')
    expect(surface?.style.top).toBe('auto')
  })

  it('keeps CSS top anchoring and bottom:auto for bottom-* surfaces', () => {
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList.contains('test-anchor')) {
        return mockRect(900, 32, 120, 22)
      }
      if (this.classList.contains('floating-surface')) {
        return mockRect(900, 62, 280, 180)
      }
      return origGetRect.call(this)
    })

    root = createRoot(container)
    act(() => {
      root?.render(<Harness placement="bottom-start" gap={8} />)
    })

    const surface = document.body.querySelector<HTMLDivElement>('.floating-surface')
    expect(surface).not.toBeNull()
    // top = anchor.bottom (32 + 22) + gap (8) = 62
    expect(surface?.style.top).toBe('62px')
    expect(surface?.style.bottom).toBe('auto')
    expect(surface?.dataset.placement).toBe('bottom-start')
  })
})
