// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { MessageImagePreview } from './message-image-preview'

describe('MessageImagePreview', () => {
  it('retries a failed read once the message is projected again, and not after success', async () => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const dataUrl = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
    const readMessageImage = vi
      .fn()
      .mockResolvedValueOnce({ success: false, error: 'evicted' })
      .mockResolvedValue({ success: true, dataUrl })
    vi.stubGlobal('cclinkStudio', { agent: { readMessageImage } })
    const resource = () => ({
      id: 'r',
      kind: 'image' as const,
      label: '图片 1',
      ref: { type: 'image' as const, imageAssetId: 'a.gif' },
    })
    const host = document.createElement('div')
    const root = createRoot(host)
    const render = (value: ReturnType<typeof resource>) =>
      act(async () => root.render(<MessageImagePreview resource={value} conversationId="s" />))
    try {
      const first = resource()
      await render(first)
      await render(first)
      expect(readMessageImage).toHaveBeenCalledTimes(1)
      expect(host.querySelector('img')).toBeNull()
      await render(resource())
      expect(host.querySelector('img')?.getAttribute('src')).toBe(dataUrl)
      await render(resource())
      expect(readMessageImage).toHaveBeenCalledTimes(2)
    } finally {
      act(() => root.unmount())
      vi.unstubAllGlobals()
    }
  })
})
