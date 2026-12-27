// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { SpaceAgentPanel, useSpacePanel } from './SpaceAgentPanel'
import { useToastStore } from '../../components/common/Toast'

it('keeps native text replacement, rejects attachment fallback paths and never truncates or sends a paste', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const control = vi.fn()
  vi.stubGlobal('cclinkStudio', { personalApp: { control } })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const original = useSpacePanel.getState()
  const panel = { workspacePath: '/space', instance: 'a', preview: vi.fn() }
  useSpacePanel.setState({ panel, session: { path: '/space', draft: 'abc', messages: [] } })
  try {
    await act(async () => root.render(<SpaceAgentPanel panel={panel} />))
    const field = host.querySelector('textarea')!
    field.setSelectionRange(1, 2)
    const paste = (text: string | null, files: File[] = []) => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: text === null ? null : { files, types: [], getData: () => text },
      })
      field.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(paste(null)).toBe(false)
    expect(paste('/plain/path')).toBe(false)
    expect(paste('中'.repeat(7998))).toBe(false)
    expect(paste('中'.repeat(7999))).toBe(true)
    expect(useToastStore.getState().message).toContain('8,000')
    expect(paste('/private/file.pdf', [new File([], 'file.pdf')])).toBe(true)
    expect(paste('', [new File([], 'image.png', { type: 'image/png' })])).toBe(true)
    expect(useToastStore.getState().message).toContain('文件或图片')
    expect(field.value).toBe('abc')
    expect([field.selectionStart, field.selectionEnd]).toEqual([1, 2])
    expect(control).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    useSpacePanel.setState(original, true)
    useToastStore.getState().dismiss()
    vi.unstubAllGlobals()
  }
})
