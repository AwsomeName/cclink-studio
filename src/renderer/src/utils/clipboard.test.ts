import { afterEach, expect, it, vi } from 'vitest'
import { copyTextToClipboard } from './clipboard'

afterEach(() => vi.unstubAllGlobals())

it('writes through the main process when the document is not focused', async () => {
  const writeText = vi.fn().mockRejectedValue(new Error('Document is not focused.'))
  const writeClipboardText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  vi.stubGlobal('window', { cclinkStudio: { fs: { writeClipboardText } } })
  await copyTextToClipboard('log')
  expect(writeClipboardText).toHaveBeenCalledWith('log')
  writeClipboardText.mockRejectedValue(new Error('main failed'))
  await expect(copyTextToClipboard('log')).rejects.toThrow('main failed')
})

it('does not write twice when the page clipboard succeeds', async () => {
  const writeClipboardText = vi.fn()
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
  vi.stubGlobal('window', { cclinkStudio: { fs: { writeClipboardText } } })
  await copyTextToClipboard('log')
  expect(writeClipboardText).not.toHaveBeenCalled()
})
