import { describe, expect, it, vi } from 'vitest'
import { ensureWindowsKnownFolders } from './windows-known-folders'

function fakeApp(missing: string[]) {
  return {
    getPath: vi.fn((name: string) => {
      if (missing.includes(name)) throw new Error(`Failed to get '${name}' path`)
      return `C:\\Users\\me\\${name}`
    }),
    setPath: vi.fn(),
  }
}

describe('ensureWindowsKnownFolders', () => {
  it('falls back to home only for the missing folder', () => {
    const app = fakeApp(['desktop'])
    ensureWindowsKnownFolders(app, 'win32')
    expect(app.setPath.mock.calls).toEqual([['desktop', 'C:\\Users\\me\\home']])
  })

  it('does nothing on macOS', () => {
    const app = fakeApp(['desktop'])
    ensureWindowsKnownFolders(app, 'darwin')
    expect(app.getPath).not.toHaveBeenCalled()
    expect(app.setPath).not.toHaveBeenCalled()
  })
})
