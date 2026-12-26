// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSettingsStore } from '../../stores/settings-store'
import { useToastStore } from '../common/Toast'
import { StatusBarClock } from './StatusBarClock'

describe('StatusBarClock popover', () => {
  const originalSettings = useSettingsStore.getState().settings
  const originalUpdateSettings = useSettingsStore.getState().updateSettings
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  let writeText: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    )
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-27T03:17:07.870Z'))

    writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    useToastStore.getState().dismiss()
    useSettingsStore.setState({
      settings: { ...originalSettings, clockTimeZone: 'UTC' },
      updateSettings: vi.fn(async (partial) => {
        useSettingsStore.setState((state) => ({
          settings: { ...state.settings, ...partial },
        }))
        return true
      }),
    })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    useToastStore.getState().dismiss()
    useSettingsStore.setState({
      settings: originalSettings,
      updateSettings: originalUpdateSettings,
    })
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('opens the mini clock + timestamp popover, copies timestamps, and freezes/resumes time', async () => {
    await act(async () => root.render(<StatusBarClock />))

    const trigger = container.querySelector<HTMLButtonElement>('button.status-bar-clock')
    expect(trigger).not.toBeNull()
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[role="dialog"][aria-label="小时钟与时间戳"]')).toBeNull()

    await act(async () => {
      trigger?.click()
    })

    const dialog = document.querySelector('[role="dialog"][aria-label="小时钟与时间戳"]')
    expect(dialog).not.toBeNull()
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
    expect(dialog?.querySelector('.status-clock-analog-svg')).not.toBeNull()
    expect(dialog?.querySelector('.status-clock-time')?.textContent).toBe('03:17:07')

    const isoRow = dialog?.querySelector<HTMLButtonElement>('[data-timestamp-key="iso"]')
    expect(isoRow?.textContent).toContain('2026-12-27T03:17:07Z')

    await act(async () => {
      isoRow?.click()
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledWith('2026-12-27T03:17:07Z')
    expect(isoRow?.textContent).toContain('✓ 已复制')

    // Freeze time and verify ticks do not advance the popover display.
    const freezeBtn = dialog?.querySelector<HTMLButtonElement>('.status-clock-freeze')
    await act(async () => {
      freezeBtn?.click()
    })
    expect(freezeBtn?.getAttribute('aria-pressed')).toBe('true')

    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    expect(dialog?.querySelector('.status-clock-time')?.textContent).toBe('03:17:07')

    // Unfreeze and verify display jumps to the current live time.
    await act(async () => {
      freezeBtn?.click()
    })
    expect(dialog?.querySelector('.status-clock-time')?.textContent).toBe('03:17:12')
  })

  it('toggles the reused mini calendar, copies clicked date, switches timezone, and closes on toast', async () => {
    await act(async () => root.render(<StatusBarClock />))

    const trigger = container.querySelector<HTMLButtonElement>('button.status-bar-clock')
    await act(async () => {
      trigger?.click()
    })

    const dialog = document.querySelector('[role="dialog"][aria-label="小时钟与时间戳"]')
    expect(dialog?.querySelector('.diary-calendar')).toBeNull()

    const calToggle = dialog?.querySelector<HTMLButtonElement>('.status-clock-cal-toggle')
    await act(async () => {
      calToggle?.click()
    })

    const calendar = dialog?.querySelector('.diary-calendar')
    expect(calendar).not.toBeNull()
    expect(calendar?.querySelector('.diary-calendar-title')?.textContent).toBe('2026 年 12 月')

    // Switch to next month and jump back to today via title click.
    await act(async () => {
      calendar?.querySelector<HTMLButtonElement>('button[aria-label="下个月"]')?.click()
    })
    expect(calendar?.querySelector('.diary-calendar-title')?.textContent).toBe('2027 年 1 月')

    await act(async () => {
      calendar?.querySelector<HTMLButtonElement>('.diary-calendar-title')?.click()
    })
    expect(calendar?.querySelector('.diary-calendar-title')?.textContent).toBe('2026 年 12 月')

    // Click a date cell to copy YYYY-MM-DD.
    const dayCell = calendar?.querySelector<HTMLButtonElement>('button[aria-label="2026-12-27"]')
    await act(async () => {
      dayCell?.click()
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledWith('2026-12-27')
    expect(dialog?.querySelector('.status-clock-calendar-foot')?.textContent).toContain(
      '✓ 已复制 2026-12-27',
    )

    // Switch timezone via the select control.
    const tzSelect = dialog?.querySelector<HTMLSelectElement>('.status-clock-tz-select')
    await act(async () => {
      if (tzSelect) {
        tzSelect.value = 'Asia/Shanghai'
        tzSelect.dispatchEvent(new Event('change', { bubbles: true }))
      }
    })
    expect(useSettingsStore.getState().settings.clockTimeZone).toBe('Asia/Shanghai')

    // Center toast auto-closes the open popover.
    await act(async () => {
      useToastStore.getState().show('已保存', 'success')
    })
    expect(document.querySelector('[role="dialog"][aria-label="小时钟与时间戳"]')).toBeNull()
  })
})
