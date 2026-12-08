import { expect, it, vi } from 'vitest'
const clipboard = vi.hoisted(() => ({ writeText: vi.fn() }))
vi.mock('electron', () => ({ clipboard }))
import { copyDocumentImage } from './browser-image-shortcuts'
it('preserves selection and rechecks the target before copying a bitmap or path', async () => {
  const wc = {
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue([12, 16]),
    copy: vi.fn(),
    copyImageAt: vi.fn(),
    isDestroyed: () => false,
    getZoomFactor: () => 1,
    getURL: () => 'https://example.test/image',
  }
  wc.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce('selection')
  await copyDocumentImage(wc as never, () => true)
  expect(wc.copy).toHaveBeenCalledOnce()
  await copyDocumentImage(wc as never, () => false)
  expect(wc.copyImageAt).not.toHaveBeenCalled()
  expect(await copyDocumentImage(wc as never, () => true)).toBe('image')
  expect(wc.copyImageAt).toHaveBeenCalledWith(12, 16)
  expect(
    await copyDocumentImage(
      wc as never,
      () => true,
      () => '/saved',
    ),
  ).toBe('path')
  expect(clipboard.writeText).toHaveBeenLastCalledWith('/saved')
  expect(await copyDocumentImage(wc as never, () => true, wc.getURL)).toBe('url')
})
