import { describe, expect, it } from 'vitest'
import type { AltiumDrawingPreview } from '@shared/altium-preview'
import { recallAltiumView, rememberAltiumView, type AltiumViewMemory } from './altium-view-memory'

function memory(path: string, scale: number): AltiumViewMemory {
  return {
    path,
    drawing: { kind: 'altium-drawing', path } as AltiumDrawingPreview,
    selectedLayer: 'Top Layer',
    showHidden: false,
    view: { scale, x: 12, y: -30 },
  }
}

describe('altium view memory', () => {
  it('gives a tab back the zoom and position it was left at', () => {
    rememberAltiumView('sch', memory('/p/a.SchDoc', 3.5), new Set(['sch']))
    expect(recallAltiumView('sch', '/p/a.SchDoc')?.view).toEqual({ scale: 3.5, x: 12, y: -30 })
  })

  it('does not hand one file’s view to another file in the same tab', () => {
    rememberAltiumView('tab', memory('/p/a.SchDoc', 2), new Set(['tab']))
    expect(recallAltiumView('tab', '/p/b.PcbDoc')).toBeNull()
  })

  it('keeps each tab separate and forgets closed tabs', () => {
    rememberAltiumView('sch', memory('/p/a.SchDoc', 2), new Set(['sch', 'pcb']))
    rememberAltiumView('pcb', memory('/p/b.PcbDoc', 5), new Set(['sch', 'pcb']))
    expect(recallAltiumView('sch', '/p/a.SchDoc')?.view.scale).toBe(2)
    expect(recallAltiumView('pcb', '/p/b.PcbDoc')?.view.scale).toBe(5)

    // The schematic tab was closed; the PCB tab is saved again.
    rememberAltiumView('pcb', memory('/p/b.PcbDoc', 6), new Set(['pcb']))
    expect(recallAltiumView('sch', '/p/a.SchDoc')).toBeNull()
    expect(recallAltiumView('pcb', '/p/b.PcbDoc')?.view.scale).toBe(6)
  })

  it('drops a tab that left nothing worth restoring', () => {
    rememberAltiumView('pcb', memory('/p/b.PcbDoc', 4), new Set(['pcb']))
    rememberAltiumView('pcb', null, new Set(['pcb']))
    expect(recallAltiumView('pcb', '/p/b.PcbDoc')).toBeNull()
  })
})
