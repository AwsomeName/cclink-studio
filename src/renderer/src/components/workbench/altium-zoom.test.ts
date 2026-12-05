import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadZoomSensitivity, saveZoomSensitivity, wheelZoomFactor } from './altium-zoom'

const store = new Map<string, string>()
vi.stubGlobal('window', {
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  },
})
afterEach(() => store.clear())

describe('altium wheel zoom', () => {
  it('zooms by how far the wheel moved, not one step per event', () => {
    expect(wheelZoomFactor(-100, 0, 1)).toBeCloseTo(Math.exp(0.2))
    expect(wheelZoomFactor(100, 0, 1)).toBeCloseTo(Math.exp(-0.2))
    // A trackpad's small deltas barely move per event.
    expect(wheelZoomFactor(-2, 0, 1)).toBeLessThan(1.005)
    // Lower sensitivity zooms less for the same movement.
    expect(wheelZoomFactor(-100, 0, 0.3)).toBeLessThan(wheelZoomFactor(-100, 0, 1))
    // Line-mode wheels and huge bursts stay bounded.
    expect(wheelZoomFactor(-3, 1, 1)).toBeCloseTo(Math.exp(0.096))
    expect(wheelZoomFactor(-10_000, 0, 2)).toBeCloseTo(Math.exp(0.96))
  })

  it('remembers schematic and PCB sensitivity separately', () => {
    expect(loadZoomSensitivity('schematic')).toBe(1)
    saveZoomSensitivity('schematic', 0.35)
    expect(loadZoomSensitivity('schematic')).toBe(0.35)
    expect(loadZoomSensitivity('pcb')).toBe(1)
    saveZoomSensitivity('pcb', 99)
    expect(loadZoomSensitivity('pcb')).toBe(2)
  })
})
