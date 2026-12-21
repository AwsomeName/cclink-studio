// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { BoardCanvas } from './BoardCanvas'

it('acknowledges a reused bitmap but never a partially hidden drawing', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const context = {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
  }
  const mock = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(context as unknown as CanvasRenderingContext2D)
  const host = document.createElement('div')
  const root = createRoot(host)
  const view = { x: 0, y: 0, scale: 1 }
  const visible = () => true
  const render = async (revision: number, hidden: Set<string> | null = null) => {
    await act(async () =>
      root.render(
        <BoardCanvas
          items={[]}
          visible={visible}
          view={view}
          width={200}
          height={150}
          revision={revision}
          hidden={hidden}
        />,
      ),
    )
    return host.querySelector('canvas')?.dataset.paintedRevision
  }
  try {
    expect(await render(1)).toBe('1')
    expect(await render(2)).toBe('2')
    expect(context.fillRect).toHaveBeenCalledTimes(1)
    expect(await render(3, new Set(['moving']))).not.toBe('3')
    expect(await render(3)).toBe('3')
  } finally {
    await act(async () => root.unmount())
    mock.mockRestore()
    vi.unstubAllGlobals()
  }
})
