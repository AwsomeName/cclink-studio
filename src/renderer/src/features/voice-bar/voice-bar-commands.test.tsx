// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { searchSettings } from '../../components/settings/settings-search'
import { useCommandStore } from '../../stores/command-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { VoiceBarTopbarEntry } from './VoiceBarTopbarEntry'
import { VoiceBarSettings } from './VoiceBarSettings'
import { createVoiceBarCommands, voiceBarContributions } from './voice-bar-commands'
import { VoiceBar } from '../../voice-bar/VoiceBar'
import type { VoiceBarSnapshot } from '@shared/voice-bar'

afterEach(() => {
  useContextMenuStore.getState().hide()
  useCommandStore.setState(useCommandStore.getInitialState())
  useSettingsStore.setState(useSettingsStore.getInitialState())
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})
it('registers the four local commands with macOS-only defaults and searchable settings', () => {
  for (const platform of ['MacIntel', 'Win32', 'Linux']) {
    vi.stubGlobal('navigator', { platform })
    const commands = createVoiceBarCommands()
    expect(commands.every((c) => c.risk === 'local-write')).toBe(true)
    expect(commands.map((c) => c.id).sort()).toEqual(
      voiceBarContributions.map((c) => c.commandId).sort(),
    )
    expect(commands.flatMap((c) => c.shortcutPolicy?.defaultBindings ?? [])).toEqual(
      platform === 'MacIntel'
        ? [
            { code: 'KeyV', modifiers: ['primary', 'alt'] },
            { code: 'KeyV', modifiers: ['primary', 'alt', 'shift'] },
          ]
        : [],
    )
  }
  expect(searchSettings('静音待命').map((hit) => hit.key)).toContain('voiceBarMode')
  expect(searchSettings('52px').map((hit) => hit.key)).toContain('voiceBarSize')
})
it('routes toolbar, status, settings, keyboard, context actions and isolated buttons through voice commands', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const command = vi.fn(async () => {})
  vi.stubGlobal('cclinkStudio', { voiceBar: { command } })
  useCommandStore.getState().registerCommands(createVoiceBarCommands())
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const state: VoiceBarSnapshot = {
    revision: 1,
    mode: 'quiet',
    size: 'compact',
    line: null,
    theme: 'dark',
    error: null,
    suppressed: false,
  }
  await act(async () =>
    root.render(
      <>
        <VoiceBarTopbarEntry />
        <VoiceBarTopbarEntry status />
        <VoiceBarSettings />
        <VoiceBar state={state} command={command} />
      </>,
    ),
  )
  try {
    const button = (selector: string) => container.querySelector<HTMLButtonElement>(selector)!
    const top = button('.app-topbar-voice')
    expect(top.getAttribute('aria-pressed')).toBe('false')
    top.click()
    button('.status-voice-bar').click()
    button('[aria-label="静音待命"]').click()
    expect(command.mock.calls).toEqual([
      [{ type: 'toggle' }],
      [{ type: 'toggle' }],
      [{ type: 'set-mode', mode: 'quiet' }],
    ])
    expect(top.getAttribute('aria-pressed')).toBe('false')
    await act(async () =>
      useSettingsStore.setState((s) => ({
        settings: { ...s.settings, voiceBarMode: 'quiet', voiceBarLastOnMode: 'quiet' },
      })),
    )
    expect(top.getAttribute('aria-pressed')).toBe('true')
    expect(button('.status-voice-bar').textContent).toBe('静音待命')
    for (const event of [
      new MouseEvent('contextmenu', { bubbles: true }),
      new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }),
      new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }),
    ]) {
      top.dispatchEvent(event)
      const menu = useContextMenuStore.getState()
      expect(menu.open).toBe(true)
      expect(menu.target).toEqual({ kind: 'voice-bar' })
      expect(menu.focusReturn).toBe(top)
      useContextMenuStore.getState().hide()
    }
    await useCommandStore
      .getState()
      .executeCommand('voiceBar.setMode', { source: 'context-menu', target: { kind: 'voice-bar' } })
    expect(command).toHaveBeenLastCalledWith({ type: 'set-mode', mode: 'announce' })
    button('.vb-mute').click()
    expect(command).toHaveBeenLastCalledWith({ type: 'set-mode', mode: 'announce' })
    button('.vb-mic').click()
    expect(command).toHaveBeenLastCalledWith({ type: 'talk' })
    button('.vb-close').click()
    expect(command).toHaveBeenLastCalledWith({ type: 'set-mode', mode: 'off' })
    await useCommandStore.getState().executeCommand('voiceBar.talk', { source: 'shortcut' })
    expect(command).toHaveBeenLastCalledWith({ type: 'talk' })
    expect(command).toHaveBeenCalledTimes(8)
    expect(container.textContent).not.toMatch(/实时对话|[12] 档|延迟|L[0-3]/)
  } finally {
    await act(async () => root.unmount())
  }
})
