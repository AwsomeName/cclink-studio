// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import { useCommandStore, type Command } from '../../stores/command-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useBrowserFindStore } from '../../features/browser/browser-find-store'
import { KeybindingsSettings } from './KeybindingsSettings'

const SAMPLE_COMMANDS: Command[] = [
  {
    id: 'settings.open',
    label: '打开 Studio 设置',
    action: () => undefined,
    shortcutPolicy: {
      scope: 'global',
      inputPolicy: 'allow',
      defaultBindings: [{ code: 'Comma', modifiers: ['primary'] }],
    },
  },
  {
    id: 'workspace.open',
    label: '打开项目',
    action: () => undefined,
    shortcutPolicy: {
      scope: 'global',
      inputPolicy: 'allow',
      defaultBindings: [],
    },
  },
]

let host: HTMLDivElement | null = null
let root: Root | null = null
const setShortcutCaptureGuard = vi.fn(async () => ({ success: true }))

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('React', React)
  setShortcutCaptureGuard.mockClear()
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      window: {
        setShortcutCaptureGuard,
        onShortcutCaptureInput: vi.fn(() => () => undefined),
      },
    },
  })
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loading: false })
  useCommandStore.setState({ commands: SAMPLE_COMMANDS })
  useBrowserFindStore.setState({
    shortcutSync: { status: 'synced', configVersion: 42, message: null },
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount()
    })
    root = null
  }
  host?.remove()
  host = null
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS } })
  useCommandStore.setState({ commands: [] })
  useBrowserFindStore.setState({
    shortcutSync: { status: 'pending', configVersion: null, message: null },
  })
  vi.unstubAllGlobals()
})

describe('KeybindingsSettings', () => {
  it('hides synced status visually, omits unavailable row actions, and starts recording on kbd click', async () => {
    await act(async () => {
      root!.render(<KeybindingsSettings />)
    })

    const syncEl = host!.querySelector('.keybindings-sync-status')
    expect(syncEl?.className).toContain('is-synced')
    expect(syncEl?.className).toContain('sr-only')
    expect(syncEl?.textContent).toContain('已同步')

    const rows = host!.querySelectorAll('.keybindings-row')
    expect(rows).toHaveLength(2)

    // 已绑定默认键的行：有 + / 清空 / 修改，没有多余的 恢复默认
    const boundRow = Array.from(rows).find((r) => r.textContent?.includes('打开 Studio 设置'))!
    expect(boundRow.textContent).toContain('清空')
    expect(boundRow.textContent).toContain('修改')
    expect(boundRow.textContent).not.toContain('恢复默认')

    // 未绑定的行：不展示 清空、＋、恢复默认
    const emptyRow = Array.from(rows).find((r) => r.textContent?.includes('打开项目'))!
    expect(emptyRow.textContent).not.toContain('清空')
    expect(emptyRow.textContent).not.toContain('＋')
    expect(emptyRow.textContent).not.toContain('恢复默认')

    // 直接点击按键胶囊进入录制态
    const kbdButton = emptyRow.querySelector<HTMLButtonElement>('.keybindings-kbd-trigger')!
    await act(async () => {
      kbdButton.click()
    })
    expect(setShortcutCaptureGuard).toHaveBeenCalledWith(expect.objectContaining({ active: true }))
    expect(emptyRow.className).toContain('is-recording')
    expect(emptyRow.textContent).toContain('请按下组合键…')
  })

  it('shows visible error banner when browser shortcut sync fails', async () => {
    useBrowserFindStore.setState({
      shortcutSync: { status: 'error', configVersion: 1, message: 'IPC timeout' },
    })

    await act(async () => {
      root!.render(<KeybindingsSettings />)
    })

    const syncEl = host!.querySelector('.keybindings-sync-status')
    expect(syncEl?.className).toContain('is-error')
    expect(syncEl?.className).not.toContain('sr-only')
    expect(syncEl?.textContent).toContain('IPC timeout')
    expect(syncEl?.textContent).toContain('重试')
  })

  it('shows restore button and modified badge only for customized commands', async () => {
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        keybindingOverrides: [
          { commandId: 'workspace.open', bindings: [{ code: 'KeyK', modifiers: ['primary'] }] },
        ],
      },
    })

    await act(async () => {
      root!.render(<KeybindingsSettings />)
    })

    const resetAllBtn = Array.from(host!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '全部恢复默认',
    )!
    expect(resetAllBtn.disabled).toBe(false)

    const modifiedRow = Array.from(host!.querySelectorAll('.keybindings-row')).find((r) =>
      r.textContent?.includes('打开项目'),
    )!
    expect(modifiedRow.querySelector('.kb-dot-modified')).not.toBeNull()
    expect(modifiedRow.textContent).toContain('已修改 · 默认 无')
    expect(modifiedRow.textContent).toContain('恢复默认')
  })
})
