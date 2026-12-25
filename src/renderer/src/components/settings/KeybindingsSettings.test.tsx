// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import { useCommandStore, type Command } from '../../stores/command-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useBrowserFindStore } from '../../features/browser/browser-find-store'
import { consumeShortcutCaptureEvent } from '../../features/shortcuts/shortcut-capture'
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

  it('replaces only the clicked secondary binding slot, labels append mode, and stops recording on reset-all', async () => {
    const updateSettings = vi.fn(async () => true)
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        keybindingOverrides: [
          {
            commandId: 'settings.open',
            bindings: [
              { code: 'Comma', modifiers: ['primary'] },
              { code: 'KeyL', modifiers: ['primary', 'shift'] },
            ],
          },
          {
            commandId: 'locked.command',
            bindings: [{ code: 'KeyX', modifiers: ['primary'] }],
          },
        ],
      },
      updateSettings,
    })
    useCommandStore.setState({
      commands: [
        ...SAMPLE_COMMANDS,
        {
          id: 'locked.command',
          label: '不可配置命令',
          configurable: false,
          action: () => undefined,
          shortcutPolicy: {
            scope: 'global',
            inputPolicy: 'allow',
            defaultBindings: [{ code: 'KeyZ', modifiers: ['primary'] }],
          },
        },
      ],
    })

    await act(async () => {
      root!.render(<KeybindingsSettings />)
    })

    // 已自定义计数只统计可配置命令（应为 1 而非 2）
    const changedFilterBtn = Array.from(host!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('已自定义'),
    )!
    expect(changedFilterBtn.querySelector('.kb-seg-count')?.textContent).toBe('1')

    const settingsRow = Array.from(host!.querySelectorAll('.keybindings-row')).find((r) =>
      r.textContent?.includes('打开 Studio 设置'),
    )!

    // 点击“＋”进入备用键追加模式时提示明确
    const addBtn = settingsRow.querySelector<HTMLButtonElement>(
      'button[aria-label="添加备用键 打开 Studio 设置"]',
    )!
    await act(async () => {
      addBtn.click()
    })
    expect(settingsRow.textContent).toContain('按下备用组合键…')

    // 点击“全部恢复默认”会自动停止当前录制并释放 capture guard
    const resetAllBtn = Array.from(host!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '全部恢复默认',
    )!
    await act(async () => {
      resetAllBtn.click()
    })
    expect(setShortcutCaptureGuard).toHaveBeenLastCalledWith(
      expect.objectContaining({ active: false }),
    )
    expect(settingsRow.className).not.toContain('is-recording')
    updateSettings.mockClear()

    // 点击第二个按键胶囊后按组合键，仅替换第二个槽位，保留主键
    const kbdTriggers = settingsRow.querySelectorAll<HTMLButtonElement>('.keybindings-kbd-trigger')
    expect(kbdTriggers).toHaveLength(2)
    await act(async () => {
      kbdTriggers[1].click()
    })
    await act(async () => {
      consumeShortcutCaptureEvent(
        new KeyboardEvent('keydown', {
          key: 'j',
          code: 'KeyJ',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        keybindingOverrides: expect.arrayContaining([
          {
            commandId: 'settings.open',
            bindings: [
              { code: 'Comma', modifiers: ['primary'] },
              { code: 'KeyJ', modifiers: ['primary', 'shift'] },
            ],
          },
        ]),
      }),
    )

    // 点击第二个按键胶囊后按 Delete，仅移除该备用键而保留主键
    updateSettings.mockClear()
    const nextTriggers = settingsRow.querySelectorAll<HTMLButtonElement>('.keybindings-kbd-trigger')
    await act(async () => {
      nextTriggers[1].click()
    })
    await act(async () => {
      consumeShortcutCaptureEvent(
        new KeyboardEvent('keydown', {
          key: 'Delete',
          code: 'Delete',
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        keybindingOverrides: expect.arrayContaining([
          {
            commandId: 'settings.open',
            bindings: [{ code: 'Comma', modifiers: ['primary'] }],
          },
        ]),
      }),
    )
  })

  it('recovers from updateSettings rejection without locking the form', async () => {
    const updateSettings = vi.fn(async () => {
      throw new Error('disk full')
    })
    useSettingsStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      updateSettings,
    })

    await act(async () => {
      root!.render(<KeybindingsSettings />)
    })

    const settingsRow = Array.from(host!.querySelectorAll('.keybindings-row')).find((r) =>
      r.textContent?.includes('打开 Studio 设置'),
    )!
    const clearBtn = Array.from(settingsRow.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '清空',
    )!
    await act(async () => {
      clearBtn.click()
    })

    const fieldset = host!.querySelector<HTMLFieldSetElement>('fieldset.shortcut-settings')!
    expect(fieldset.disabled).toBe(false)
    expect(host!.textContent).toContain('保存失败，原快捷键没有改变')
  })
})
