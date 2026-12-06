import { describe, expect, it } from 'vitest'
import type { AltiumDrawingPreview } from '@shared/altium-preview'
import {
  MAX_REMEMBERED_VIEWS,
  copyAltiumView,
  forgetClosedAltiumTab,
  recallAltiumView,
  rememberAltiumView,
  trackLiveAltiumView,
  type AltiumViewMemory,
} from './altium-view-memory'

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
    rememberAltiumView('sch', memory('/p/a.SchDoc', 3.5))
    expect(recallAltiumView('sch', '/p/a.SchDoc')?.view).toEqual({ scale: 3.5, x: 12, y: -30 })
  })

  it('does not hand one file’s view to another file in the same tab', () => {
    rememberAltiumView('tab', memory('/p/a.SchDoc', 2))
    expect(recallAltiumView('tab', '/p/b.PcbDoc')).toBeNull()
  })

  it('keeps views of tabs that are only out of sight (another project is open)', () => {
    rememberAltiumView('project-a-sch', memory('/a/a.SchDoc', 2))
    rememberAltiumView('project-a-pcb', memory('/a/b.PcbDoc', 5))
    // Project B's drawings come and go meanwhile.
    rememberAltiumView('project-b-sch', memory('/b/c.SchDoc', 1.5))
    rememberAltiumView('project-b-sch', memory('/b/c.SchDoc', 1.8))
    expect(recallAltiumView('project-a-sch', '/a/a.SchDoc')?.view.scale).toBe(2)
    expect(recallAltiumView('project-a-pcb', '/a/b.PcbDoc')?.view.scale).toBe(5)
  })

  it('forgets a closed tab, even when its drawing unmounts after the close', () => {
    rememberAltiumView('closing', memory('/p/a.SchDoc', 4))
    forgetClosedAltiumTab('closing')
    rememberAltiumView('closing', memory('/p/a.SchDoc', 4))
    expect(recallAltiumView('closing', '/p/a.SchDoc')).toBeNull()
  })

  it('drops a tab that left nothing worth restoring', () => {
    rememberAltiumView('pcb', memory('/p/b.PcbDoc', 4))
    rememberAltiumView('pcb', null)
    expect(recallAltiumView('pcb', '/p/b.PcbDoc')).toBeNull()
  })

  it('caps how many drawings it keeps, dropping the one left longest ago', () => {
    for (let i = 0; i <= MAX_REMEMBERED_VIEWS; i++)
      rememberAltiumView(`cap-${i}`, memory(`/c/${i}`, 1))
    expect(recallAltiumView('cap-0', '/c/0')).toBeNull()
    expect(
      recallAltiumView(`cap-${MAX_REMEMBERED_VIEWS}`, `/c/${MAX_REMEMBERED_VIEWS}`),
    ).not.toBeNull()
  })

  it('starts a copied tab at what the source shows right now', () => {
    const untrack = trackLiveAltiumView('source', () => memory('/p/a.SchDoc', 6))
    copyAltiumView('source', 'copy')
    untrack()
    expect(recallAltiumView('copy', '/p/a.SchDoc')?.view.scale).toBe(6)
  })
})
