// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useSettingsStore } from '../../stores/settings-store'
import { StatusBarClock } from '../status-bar/StatusBarClock'
import { ConversationMessageRenderer } from './ConversationMessageRenderer'

it('keeps an open assistant message on the Studio clock across time zone changes', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const instant = new Date('2026-12-23T16:26:00Z')
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(instant)
  const { settings } = useSettingsStore.getState()
  const container = document.createElement('div')
  const root = createRoot(container)
  const render = (timestamp: number) => (
    <>
      <StatusBarClock />
      <ConversationMessageRenderer
        conversationId="history"
        workspaceKey={null}
        showAuthor
        message={{ id: 'reply', role: 'assistant', timestamp, rawText: '', content: [] }}
      />
    </>
  )
  try {
    await act(async () => root.render(render(instant.getTime())))
    const systemTime = [instant.getHours(), instant.getMinutes()]
      .map((value) => String(value).padStart(2, '0'))
      .join(':')
    for (const [clockTimeZone, expected] of [
      ['Asia/Shanghai', '00:26'],
      ['UTC', '16:26'],
      ['system', systemTime],
    ]) {
      await act(async () => useSettingsStore.setState({ settings: { ...settings, clockTimeZone } }))
      expect(container.querySelector('.agent-chat-author time')?.textContent).toBe(expected)
      expect(container.querySelector('.status-bar-clock-full')?.textContent).toContain(expected)
    }
    for (const missing of [0, NaN, Infinity]) {
      await act(async () => root.render(render(missing)))
      expect(container.querySelector('.agent-chat-author time')).toBeNull()
    }
  } finally {
    await act(async () => root.unmount())
    useSettingsStore.setState({ settings })
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
