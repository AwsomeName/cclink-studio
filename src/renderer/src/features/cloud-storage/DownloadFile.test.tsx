// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { DownloadFile } from './DownloadFile'
it('requires an explicit request, pins version and shows the exact shortfall', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const element = document.createElement('div')
  const view = createRoot(element)
  const command = vi.fn().mockResolvedValue({
    ok: false,
    safeMessage: '空间不足',
    space: { required: '2000000100', available: '2000000000', shortfall: '100' },
  })
  vi.stubGlobal('cclinkStudio', { cloudStorage: { command } })
  const file = {
    name: 'test.mp4',
    id: 'test',
    version: '2',
    mimeType: 'video/mp4',
    size: '100',
    capabilities: { canDownload: true },
  }
  try {
    await act(async () => view.render(<DownloadFile root="/root" file={file} revision={3} />))
    await act(async () => element.querySelector('button')!.click())
    expect(command).not.toHaveBeenCalled()
    await act(async () => {
      element
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(command).toHaveBeenCalledWith(
      expect.objectContaining({
        fileId: 'test',
        action: 'download',
        revision: 3,
        version: '2',
        destination: '.',
        saveAs: 'test.mp4',
      }),
    )
    expect(element.textContent).toContain('还差 100 B')
  } finally {
    await act(async () => view.unmount())
    vi.unstubAllGlobals()
  }
})
