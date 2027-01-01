// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
import { CloudStoragePage } from './CloudStoragePage'
import { ColabSnippet } from './ColabSnippet'
import { formatColab } from '@shared/cloud-storage'
import { useTabStore } from '../../stores/tab-store'

it('loads metadata, navigates, ignores stale pages after account changes and disposes the subscription', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div'),
    root = createRoot(container)
  const dispose = vi.fn()
  const tab = { id: 'drive', type: 'cloud-storage' as const, title: 'Drive', icon: '☁' }
  let changed!: () => void, finish!: () => void
  let revision = 1
  const status = () => ({
    authorized: true,
    connected: true,
    revision,
    alias: 'demo',
    rootName: 'Studio',
    usage: '10',
    limit: '100',
  })
  const query = vi.fn(async (input: { action: string }) => {
    if (input.action === 'status') return { ok: true, status: status() }
    if (revision === 1)
      return new Promise((resolve) => {
        finish = () =>
          resolve({
            ok: true,
            status: { ...status(), revision: 1 },
            files: [{ id: 'a', name: 'OLD' }],
          })
      })
    return { ok: true, status: status(), files: [{ id: 'b', name: 'current.step' }] }
  })
  vi.stubGlobal('cclinkStudio', {
    cloudStorage: {
      query,
      onChanged: (fn: () => void) => {
        changed = fn
        return dispose
      },
    },
  })
  const view = vi.spyOn(useTabStore.getState(), 'setDriveView')
  try {
    await act(async () => root.render(<CloudStoragePage tab={tab} root="/workspace" />))
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'list', scope: 'workspace' }),
    )
    revision++
    await act(async () => changed())
    await act(async () => finish())
    expect(container.textContent).toContain('current.step')
    expect(container.textContent).not.toContain('OLD')
    await act(async () => {
      container
        .querySelectorAll('nav button')[2]
        .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(view).toHaveBeenCalledWith('drive', { scope: 'drive' })
  } finally {
    act(() => root.unmount())
    view.mockRestore()
    vi.unstubAllGlobals()
  }
  expect(dispose).toHaveBeenCalledOnce()
})
it('copies exactly what is displayed and reports clipboard refusal', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const writeText = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const container = document.createElement('div'),
    root = createRoot(container)
  try {
    const path = '/content/drive/MyDrive/实验"室'
    await act(async () => root.render(<ColabSnippet path={path} />))
    const copy = container.querySelectorAll('button')[1]
    await act(async () => copy.click())
    expect(container.textContent).toContain('复制失败')
    expect(writeText).toHaveBeenCalledWith(formatColab(path))
    expect(container.querySelector('pre')?.textContent).toBe(formatColab(path))
    await act(async () => copy.click())
    expect(container.textContent).toContain('已复制')
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
