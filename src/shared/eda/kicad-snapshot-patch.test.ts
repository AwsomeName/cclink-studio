import { describe, expect, it } from 'vitest'
import type { KicadDocumentSnapshot } from '../ipc/eda'
import { compactSnapshot, expandSnapshot } from './kicad-snapshot-patch'

const snapshot = (
  revision: number,
  text: string,
  review: KicadDocumentSnapshot['review'] = null,
): KicadDocumentSnapshot => ({
  path: '/p/a.kicad_pcb',
  fileName: 'a.kicad_pcb',
  text,
  revision,
  dirty: true,
  canUndo: true,
  canRedo: false,
  review,
  externalChange: false,
  lastSave: null,
})

describe('document snapshot patches', () => {
  it('sends only the changed range and rebuilds the same text', () => {
    const before = snapshot(3, '(kicad_pcb (a 1) (b 2) (c 3))')
    const after = snapshot(4, '(kicad_pcb (a 1) (b 25) (c 3))')
    const compact = compactSnapshot(after, before)
    expect(compact.text).toBe('')
    expect(compact.textPatch).toEqual({ baseRevision: 3, start: 21, end: 21, text: '5' })
    expect(expandSnapshot(before, compact)).toEqual(after)
  })

  it('leaves out an unchanged review baseline and keeps the view’s copy', () => {
    const review = { origin: 'agent' as const, baselineText: '(kicad_pcb (a 0))' }
    const before = snapshot(3, '(kicad_pcb (a 1))', review)
    const after = snapshot(4, '(kicad_pcb (a 2))', { ...review })
    const compact = compactSnapshot(after, before)
    expect(compact.reviewUnchanged).toBe(true)
    expect(compact.review?.baselineText).toBe('')
    expect(expandSnapshot(before, compact)).toEqual(after)
  })

  it('sends a new review baseline in full', () => {
    const before = snapshot(3, '(kicad_pcb (a 1))')
    const after = snapshot(4, '(kicad_pcb (a 2))', {
      origin: 'agent',
      baselineText: '(kicad_pcb (a 1))',
    })
    const compact = compactSnapshot(after, before)
    expect(compact.reviewUnchanged).toBeUndefined()
    expect(expandSnapshot(before, compact)).toEqual(after)
  })

  it('cannot apply a patch against another revision', () => {
    const base = snapshot(3, '(kicad_pcb (a 1))')
    const compact = compactSnapshot(snapshot(5, '(kicad_pcb (a 3))'), base)
    expect(expandSnapshot(snapshot(4, '(kicad_pcb (a 2))'), compact)).toBeNull()
    expect(expandSnapshot(null, compact)).toBeNull()
  })

  it('passes full snapshots through', () => {
    const full = snapshot(2, '(kicad_pcb)')
    expect(compactSnapshot(full, undefined)).toBe(full)
    expect(expandSnapshot(null, full)).toBe(full)
  })
})
