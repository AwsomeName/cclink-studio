// @vitest-environment jsdom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { AgentPermissionModeMenu } from './agent-permission-mode-menu'

it('shows and toggles full-machine access only where it applies', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      disconnect = vi.fn()
    },
  )
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"]')
  const onChange = vi.fn()
  const render = (machineAccess?: { enabled: boolean; onChange: (next: boolean) => void }) =>
    React.act(() =>
      root.render(
        <AgentPermissionModeMenu
          mode="auto"
          onChange={vi.fn()}
          open
          machineAccess={machineAccess}
        />,
      ),
    )
  try {
    await render()
    expect(toggle()).toBeNull()
    expect(container.textContent).not.toContain('全机')
    await render({ enabled: true, onChange })
    expect(toggle()?.getAttribute('aria-checked')).toBe('true')
    expect(container.textContent).toContain('全机')
    toggle()!.click()
    expect(onChange).toHaveBeenCalledWith(false)
  } finally {
    await React.act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})
