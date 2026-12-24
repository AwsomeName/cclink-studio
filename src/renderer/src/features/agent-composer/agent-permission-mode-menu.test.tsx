// @vitest-environment jsdom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useSettingsStore } from '../../stores/settings-store'
import { useToastStore } from '../../components/common/Toast'
import { useStudioPermission } from './use-studio-permission'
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

it('locks both open menus during one write and allows retry after the initiating chat closes', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  const initial = useSettingsStore.getState()
  const toast = vi.spyOn(useToastStore.getState(), 'show').mockImplementation(() => {})
  let finish!: (success: boolean) => void
  const updateSettings = vi
    .fn()
    .mockResolvedValue(true)
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve
        }),
    )
  useSettingsStore.setState({
    loading: false,
    settings: { ...initial.settings, permissionMode: 'auto' },
    updateSettings,
  })
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  function ChatMenu() {
    const permission = useStudioPermission()
    return (
      <AgentPermissionModeMenu
        open
        mode={permission.permissionMode}
        disabled={Boolean(permission.permissionDisabledReason)}
        onChange={permission.onPermissionModeChange}
      />
    )
  }
  const render = (both: boolean) =>
    React.act(() =>
      root.render(
        <>
          {both && <ChatMenu />}
          <ChatMenu />
        </>,
      ),
    )
  const options = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('.agent-permission-options button'))
  const strict = () =>
    options().filter((button) => button.querySelector('strong')?.textContent === '严格')
  try {
    await render(true)
    expect(strict()).toHaveLength(2)
    await React.act(() => {
      // Both event handlers can see the previous render before React commits the new state.
      for (const button of strict()) button.click()
    })
    expect(updateSettings).toHaveBeenCalledTimes(1)
    expect(options().every((button) => button.disabled)).toBe(true)
    await render(false)
    expect(strict()[0].disabled).toBe(true)
    await React.act(async () => finish(false))
    expect(toast).toHaveBeenCalledTimes(1)
    expect(strict()[0].disabled).toBe(false)
    await React.act(async () => strict()[0].click())
    expect(updateSettings).toHaveBeenCalledTimes(2)
    expect(useSettingsStore.getState().permissionSaving).toBe(false)
  } finally {
    await React.act(() => root.unmount())
    container.remove()
    toast.mockRestore()
    useSettingsStore.setState(initial, true)
    vi.unstubAllGlobals()
  }
})
