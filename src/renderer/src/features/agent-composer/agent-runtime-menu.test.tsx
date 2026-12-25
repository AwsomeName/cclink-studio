// @vitest-environment jsdom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../../../../shared/ipc/settings'
import { AgentComposerToolbarView } from './AgentComposerToolbar'

it('offers three runtime choices and selects own-login Claude', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      disconnect = vi.fn()
    },
  )
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const onRuntimeChange = vi.fn()
  try {
    await React.act(() =>
      root.render(
        <AgentComposerToolbarView
          runtime={{
            label: 'Codex',
            management: {
              settings: DEFAULT_SETTINGS,
              runtimeBinding: { kind: 'codex' },
              canChangeRuntime: true,
              onRuntimeChange,
              onOpenSettings: vi.fn(),
            },
          }}
          permissionMode="strict"
          menu={{ openMenu: 'runtime', setOpenMenu: vi.fn() }}
          loading={false}
          contextUsage={null}
          contextCompaction={{
            status: 'idle',
            trigger: null,
            preTokens: null,
            postTokens: null,
            error: null,
            updatedAt: null,
          }}
          canCompact={false}
          onPermissionModeChange={vi.fn()}
          onCompactContext={vi.fn()}
          onOpenResourceMenu={vi.fn()}
          onOpenSkillMenu={vi.fn()}
          onAddImages={vi.fn()}
          sendButton={null}
        />,
      ),
    )
    const buttons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.agent-runtime-menu button'),
    )
    for (const label of [
      'Codex（默认）',
      'Claude（Studio Key）',
      '本机 Claude（我的登录）',
      '本机 OpenCode',
    ]) {
      expect(buttons.some((button) => button.textContent?.includes(label))).toBe(true)
    }
    buttons.find((button) => button.textContent?.includes('本机 Claude（我的登录）'))!.click()
    expect(onRuntimeChange).toHaveBeenCalledWith({ kind: 'claude-local' })
  } finally {
    await React.act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})

it('hosts a runtime-provided menu in the shared surface and lets it close itself', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      disconnect = vi.fn()
    },
  )
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const setOpenMenu = vi.fn()
  try {
    await React.act(() =>
      root.render(
        <AgentComposerToolbarView
          runtime={{
            label: 'agy',
            renderMenu: (close) => (
              <div className="handoff">
                <button onClick={close}>关闭</button>
              </div>
            ),
          }}
          menu={{ openMenu: 'runtime', setOpenMenu }}
          loading={false}
          sendButton={null}
        />,
      ),
    )
    expect(container.querySelector('[data-agent-action="runtime"]')!.textContent).toBe('agy')
    const button = document.querySelector<HTMLButtonElement>(
      '.agent-runtime-menu > .handoff > button',
    )!
    button.click()
    expect(setOpenMenu).toHaveBeenCalledWith(null)
  } finally {
    await React.act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})
