import { describe, expect, it, vi } from 'vitest'
import {
  base64ToBlob,
  copyBase64ImageToClipboard,
  copyImageBlobToClipboard,
  type ImageClipboardEnvironment,
} from './image-clipboard'

describe('image clipboard', () => {
  it('decodes base64 image bytes without changing their MIME type', async () => {
    const blob = base64ToBlob('iVBORw==', 'image/png')

    expect(blob.type).toBe('image/png')
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47])
  })

  it('writes PNG content as an image/png clipboard item', async () => {
    const item = {} as ClipboardItem
    const environment: ImageClipboardEnvironment = {
      createClipboardItem: vi.fn().mockReturnValue(item),
      write: vi.fn().mockResolvedValue(undefined),
      convertToPng: vi.fn(),
    }

    await copyBase64ImageToClipboard('iVBORw==', 'image/png', environment)

    expect(environment.convertToPng).not.toHaveBeenCalled()
    const written = vi.mocked(environment.createClipboardItem).mock.calls[0]![0]['image/png']
    await expect(written).resolves.toMatchObject({ type: 'image/png' })
    expect(environment.write).toHaveBeenCalledWith([item])
  })

  it('normalizes non-PNG previews before writing to the clipboard', async () => {
    const png = new Blob(['png'], { type: 'image/png' })
    const item = {} as ClipboardItem
    const environment: ImageClipboardEnvironment = {
      createClipboardItem: vi.fn().mockReturnValue(item),
      write: vi.fn().mockResolvedValue(undefined),
      convertToPng: vi.fn().mockResolvedValue(png),
    }

    await copyBase64ImageToClipboard('/9g=', 'image/jpeg', environment)

    expect(environment.convertToPng).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'image/jpeg' }),
    )
    const written = vi.mocked(environment.createClipboardItem).mock.calls[0]![0]['image/png']
    await expect(written).resolves.toBe(png)
    expect(environment.write).toHaveBeenCalledWith([item])
  })

  it('starts the write before the image bytes arrive', async () => {
    let resolveBlob: (blob: Blob) => void = () => undefined
    const pending = new Promise<Blob>((resolve) => {
      resolveBlob = resolve
    })
    const item = {} as ClipboardItem
    const environment: ImageClipboardEnvironment = {
      createClipboardItem: vi.fn().mockReturnValue(item),
      write: vi.fn().mockResolvedValue(undefined),
      convertToPng: vi.fn(),
    }

    const copied = copyImageBlobToClipboard(pending, environment)

    expect(environment.write).toHaveBeenCalledWith([item])
    const written = vi.mocked(environment.createClipboardItem).mock.calls[0]![0]['image/png']
    const png = new Blob(['png'], { type: 'image/png' })
    resolveBlob(png)
    await copied
    await expect(written).resolves.toBe(png)
  })

  it('reports a failed image read', async () => {
    const environment: ImageClipboardEnvironment = {
      createClipboardItem: vi.fn().mockReturnValue({} as ClipboardItem),
      write: vi.fn().mockResolvedValue(undefined),
      convertToPng: vi.fn(),
    }

    await expect(
      copyImageBlobToClipboard(Promise.reject(new Error('读取失败')), environment),
    ).rejects.toThrow('读取失败')
  })
})
