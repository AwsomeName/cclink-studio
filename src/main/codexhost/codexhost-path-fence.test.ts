import { describe, expect, it } from 'vitest'
import {
  childPath,
  isInsideRealRoot,
  normalizeRoot,
  realRootFrom,
  relativeInsideRoot,
} from './codexhost-path-fence'

describe('CodexHost path fence', () => {
  it('maps paths inside the root to relative paths', () => {
    expect(relativeInsideRoot('/Users/a/proj/', '/Users/a/proj')).toEqual({
      ok: true,
      relative: '.',
    })
    expect(relativeInsideRoot('/Users/a/proj', '/Users/a/proj/src/app.ts')).toEqual({
      ok: true,
      relative: 'src/app.ts',
    })
  })

  it('refuses paths that leave the root', () => {
    expect(relativeInsideRoot('/Users/a/proj', '/Users/a/proj/../secret').ok).toBe(false)
    expect(relativeInsideRoot('/Users/a/proj', '/Users/a/project2/x').ok).toBe(false)
    expect(relativeInsideRoot('/Users/a/proj', '/etc/hosts').ok).toBe(false)
    expect(relativeInsideRoot('/Users/a/proj', 'src/app.ts').ok).toBe(false)
    expect(relativeInsideRoot('/Users/a/proj', '/Users/a/proj/a\u0000b').ok).toBe(false)
  })

  it('does not support Windows roots yet', () => {
    expect(normalizeRoot('C:\\work')).toBeNull()
    expect(relativeInsideRoot('C:\\work', 'C:\\work\\a').ok).toBe(false)
  })

  it('builds child paths only from plain names', () => {
    expect(childPath('/w', 'a.txt')).toBe('/w/a.txt')
    expect(childPath('/', 'a')).toBe('/a')
    expect(childPath('/w', '..')).toBeNull()
    expect(childPath('/w', 'a/b')).toBeNull()
  })

  it('checks Host-resolved paths against the real root', () => {
    expect(isInsideRealRoot('/private/tmp/w', '/private/tmp/w/in.txt')).toBe(true)
    // A folder symlink inside the workspace resolved outside of it (test item 21).
    expect(isInsideRealRoot('/private/tmp/w', '/private/tmp/outside/secret.txt')).toBe(false)
    expect(isInsideRealRoot('/private/tmp/w', '/private/tmp/w2/x')).toBe(false)
  })

  it('derives the real root from a resolved file', () => {
    expect(realRootFrom('/private/tmp/w/a/b.txt', 'a/b.txt')).toBe('/private/tmp/w')
    expect(realRootFrom('/private/tmp/w/b.txt', 'b.txt')).toBe('/private/tmp/w')
    expect(realRootFrom('/x', '.')).toBeNull()
  })
})
