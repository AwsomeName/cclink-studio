import { describe, expect, it } from 'vitest'
import { personalizationIpcContracts as ipc } from './personalization-contract'

describe('desktop alias intent', () => {
  const input = { name: '开物', icon: { kind: 'keep' } }

  it('keeps ordinary saves separate from explicit creation and update', () => {
    expect(ipc.save.parseArgs([input])).toEqual([input])
    for (const aliasAction of ['create', 'update']) {
      const request = { ...input, aliasAction }
      expect(ipc.save.parseArgs([request])).toEqual([request])
      expect(ipc.createDesktopAlias.parseArgs([aliasAction])).toEqual([aliasAction])
    }
  })

  it('rejects ambiguous actions and caller-supplied file paths', () => {
    expect(() => ipc.save.parseArgs([{ ...input, aliasAction: true }])).toThrow()
    expect(() => ipc.save.parseArgs([{ ...input, aliasAction: 'create', path: '/tmp' }])).toThrow()
    expect(() => ipc.createDesktopAlias.parseArgs([])).toThrow()
    expect(() => ipc.createDesktopAlias.parseArgs(['update', '/tmp'])).toThrow()
  })

  it('only accepts nonnegative integer reset revisions', () => {
    const request = { ...input, resetRevision: 2 }
    expect(ipc.save.parseArgs([request])).toEqual([request])
    for (const resetRevision of [-1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => ipc.save.parseArgs([{ ...input, resetRevision }])).toThrow()
    }
  })
})
