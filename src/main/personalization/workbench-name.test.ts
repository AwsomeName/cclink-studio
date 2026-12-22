import { describe, expect, it, vi } from 'vitest'
import { aliasFileName, normalizeWorkbenchName } from '../../shared/workbench-name'
import { composeIconBitmap, cornersAreOpaque } from './icon-image'

vi.mock('electron', () => ({ nativeImage: {} }))

describe('workbench name', () => {
  it('removes control and direction characters and limits the length', () => {
    expect(normalizeWorkbenchName(' a\u0000\n‮b ')).toBe('a b')
    expect(Array.from(normalizeWorkbenchName('😀'.repeat(60)))).toHaveLength(40)
    expect(normalizeWorkbenchName(42)).toBe('')
  })

  it('makes a visible Finder file name', () => {
    expect(aliasFileName('../a:b/c.app', '默认')).toBe('-a-b-c')
    expect(aliasFileName('...', '默认')).toBe('默认')
  })

  it.each([
    ['. .开物', '开物'],
    ['. ..', '默认'],
    ['开物.app .APP', '开物'],
    ['开物.app 笔记', '开物.app 笔记'],
  ])('keeps the Finder name visible and extension-free at the edges of %s', (name, expected) => {
    expect(aliasFileName(normalizeWorkbenchName(name), '默认')).toBe(expected)
  })
})

describe('icon composition', () => {
  const solid = (width: number, height: number, alpha = 255): Buffer =>
    Buffer.alloc(width * height * 4, alpha)

  it('rounds the corners of a full picture and centres it', () => {
    const output = composeIconBitmap(solid(8, 8), 8, 8, true, 12, 4)
    const alpha = (x: number, y: number): number => output[(y * 12 + x) * 4 + 3]
    expect(alpha(0, 0)).toBe(0)
    expect(alpha(2, 2)).toBeLessThan(255)
    expect(alpha(6, 6)).toBe(255)
  })

  it('treats a transparent corner as artwork that already has its own shape', () => {
    const bitmap = solid(4, 4)
    expect(cornersAreOpaque(bitmap, 4, 4)).toBe(true)
    bitmap[3] = 0
    expect(cornersAreOpaque(bitmap, 4, 4)).toBe(false)
  })
})
