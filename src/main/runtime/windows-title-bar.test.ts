import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: true } }))
import { titleBarOptions } from './windows-title-bar'

describe('titleBarOptions', () => {
  it('keeps the macOS title bar unchanged', () => {
    expect(titleBarOptions(49, 'darwin')).toEqual({ titleBarStyle: 'hiddenInset' })
  })
  it('uses native window buttons on Windows', () => {
    expect(titleBarOptions(49, 'win32')).toMatchObject({
      titleBarStyle: 'hidden',
      titleBarOverlay: { height: 49 },
    })
  })
})
