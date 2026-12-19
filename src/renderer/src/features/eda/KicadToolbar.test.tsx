// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { KicadToolbar } from './KicadToolbar'

it('keeps one copy of every tool and preserves the search and save controls across overflow', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let resize = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe(el: Element) {
        if (el.matches('.sch-tool-strip')) resize = this.callback
      }
      disconnect() {}
    },
  )
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const save = vi.fn(),
    command = vi.fn()
  const more = () => host.querySelector<HTMLButtonElement>('.sch-more')
  const click = async (el: HTMLElement) => act(async () => el.click())
  try {
    await act(async () =>
      root.render(
        <KicadToolbar
          fileName="demo"
          path="/demo"
          saving={false}
          dirty
          onSave={save}
          search={<input defaultValue="R1" />}
        >
          <select aria-label="布线模式" value="walk" onChange={() => {}}>
            <option value="walk">绕行</option>
          </select>
          <button type="button" onClick={command}>
            板框
          </button>
        </KicadToolbar>,
      ),
    )
    expect(more()).toBeNull()
    const search = host.querySelector('input')!
    const saveButton = host.querySelector<HTMLButtonElement>('button.primary')!
    const strip = host.querySelector('.sch-tool-strip')!
    let rows = 2
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.matches('.sch-tool-list') ? 30 * rows : 30
    })
    await act(async () => resize())
    await click(more()!)
    expect(strip.querySelector('select')).toBeNull()
    expect(document.querySelectorAll('[aria-label="布线模式"]')).toHaveLength(1)
    await click(document.querySelector<HTMLSelectElement>('.sch-tool-palette select')!)
    expect(more()?.getAttribute('aria-expanded')).toBe('true')
    await click(document.querySelector<HTMLButtonElement>('.sch-tool-palette button')!)
    expect(command).toHaveBeenCalledOnce()
    expect(strip.querySelector('select')).not.toBeNull()
    expect(document.querySelector('.sch-tool-palette')).toBeNull()
    expect(host.querySelector('input')).toBe(search)
    await click(saveButton)
    expect(save).toHaveBeenCalledOnce()
    await click(more()!)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(document.activeElement).toBe(more())
    rows = 1
    await act(async () => resize())
    expect(more()).toBeNull()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
