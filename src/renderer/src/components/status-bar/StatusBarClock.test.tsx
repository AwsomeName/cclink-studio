// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MonthCalendar } from '../../features/workspace-open/DiaryCalendar'
import { studioClockSnapshot } from '../../utils/studio-clock'
import { registerEscapeDismissLayer } from '../common/dismissable-layer'
import { useSettingsStore } from '../../stores/settings-store'
import { useToastStore } from '../common/Toast'
import { StatusBarClock } from './StatusBarClock'

describe('StatusBarClock popover', () => {
  const originalSettings = useSettingsStore.getState().settings
  const originalUpdateSettings = useSettingsStore.getState().updateSettings
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  type ObserveSize = (entries: Pick<ResizeObserverEntry, 'contentRect'>[]) => void
  const observers = new Set<ObserveSize>()
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  let writeText: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: ObserveSize) {}
        observe(): void {
          observers.add(this.callback)
        }
        unobserve(): void {}
        disconnect(): void {
          observers.delete(this.callback)
        }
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
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
    vi.restoreAllMocks()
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

    // Freeze preserves the exact displayed instant even if wall time drifted before the next tick.
    const displayedMs = dialog?.querySelector(
      '[data-timestamp-key="unixMs"] .status-clock-ts-value',
    )?.textContent
    vi.setSystemTime(new Date('2026-12-27T03:17:08.120Z'))
    const freezeBtn = dialog?.querySelector<HTMLButtonElement>('.status-clock-freeze')
    await act(async () => {
      freezeBtn?.click()
    })
    expect(freezeBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(
      dialog?.querySelector('[data-timestamp-key="unixMs"] .status-clock-ts-value')?.textContent,
    ).toBe(displayedMs)

    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    expect(dialog?.querySelector('.status-clock-time')?.textContent).toBe('03:17:07')

    // Unfreeze and verify display jumps to the current live time.
    await act(async () => {
      freezeBtn?.click()
    })
    expect(dialog?.querySelector('.status-clock-time')?.textContent).toBe('03:17:13')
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

    // Center toast auto-closes the open popover and prevents reopening while visible.
    await act(async () => {
      useToastStore.getState().show('已保存', 'success')
    })
    expect(document.querySelector('[role="dialog"][aria-label="小时钟与时间戳"]')).toBeNull()
    await act(async () => {
      trigger?.click()
    })
    expect(document.querySelector('[role="dialog"][aria-label="小时钟与时间戳"]')).toBeNull()
  })

  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
  const click = async (selector: string) => act(async () => button(selector).click())
  const trigger = '.status-bar-clock'
  const freeze = '.status-clock-freeze'
  const toggle = '.status-clock-cal-toggle'
  const month = '.diary-calendar-title'
  const iso = '[data-timestamp-key="iso"]'
  const open = async () => {
    await act(async () =>
      root.render(
        <div className="status-bar">
          <StatusBarClock />
          <button className="peer" />
        </div>,
      ),
    )
    await click(trigger)
    await act(async () => {
      vi.advanceTimersToNextFrame()
    })
    // Flush jsdom's zero-delay selectionchange dispatched by initial focus.
    vi.advanceTimersByTime(0)
  }
  const zone = async (clockTimeZone: string) => {
    await act(async () =>
      useSettingsStore.setState({ settings: { ...originalSettings, clockTimeZone } }),
    )
  }

  it('follows midnight and resumed time, keeping deliberate browsing until reset', async () => {
    vi.setSystemTime(new Date('2026-12-31T23:59:59.850Z'))
    await open()
    await click(toggle)
    await act(async () => {
      vi.advanceTimersByTime(150)
    })
    expect(button(month).textContent).toBe('2027 年 1 月')
    expect(button('.today').getAttribute('aria-label')).toBe('2027-01-01')
    expect(button(iso).textContent).toContain('2027-01-01T00:00:00Z')
    await click('[aria-label="上个月"]')
    await act(async () => {
      vi.advanceTimersByTime(1000)
    })
    expect(button(month).textContent).toBe('2026 年 12 月')
    await click(month)
    await click(freeze)
    vi.setSystemTime(new Date('2027-02-01T01:03:10Z'))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(button(trigger).title).toContain('2027/02/01')
    expect(button(month).textContent).toBe('2027 年 1 月')
    await click(freeze)
    expect(button(month).textContent).toBe('2027 年 2 月')
    expect(button(iso).textContent).toContain('2027-02-01T01:03:10Z')
    expect(vi.getTimerCount()).toBe(1)
  })

  it('projects the same frozen instant into externally changed zones and reopens live', async () => {
    const displayedInstant = new Date('2026-12-31T18:15:00Z')
    vi.setSystemTime(displayedInstant)
    await open()
    await click(freeze)
    await click(toggle)
    await click('[aria-label="上个月"]')
    const frozenMs = displayedInstant.getTime()
    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    await zone('Asia/Kathmandu')
    expect(button(trigger).title).toContain('00:01')
    expect(button(iso).textContent).toContain('2027-01-01T00:00:00+05:45')
    expect(button(month).textContent).toBe('2027 年 1 月')
    expect(button('[data-timestamp-key="unixMs"]').textContent).toContain(String(frozenMs))
    await zone('system')
    expect(button(iso).textContent).toContain(studioClockSnapshot(new Date(frozenMs), 'system').iso)
    await click(trigger)
    await click(trigger)
    expect(button(freeze).getAttribute('aria-pressed')).toBe('false')
    expect(button(toggle).getAttribute('aria-expanded')).toBe('false')
    expect(button(iso).textContent).toContain(studioClockSnapshot(new Date(), 'system').iso)
  })

  it('does not move the calendar ahead of a confirmed time zone change', async () => {
    vi.setSystemTime(new Date('2026-12-31T17:00:00Z'))
    useSettingsStore.setState({ updateSettings: vi.fn(async () => false) })
    await open()
    await click(toggle)
    const select = document.querySelector('select')!
    await act(async () => {
      select.value = 'Asia/Shanghai'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(button(month).textContent).toBe('2026 年 12 月')
    expect(button(iso).textContent).toContain('2026-12-31T17:00:00Z')
  })

  it('reserves the bar, anchor gap and viewport padding when expanding a short window', async () => {
    await open()
    await click(toggle)
    const popover = document.querySelector<HTMLElement>('.status-clock-popover')!
    expect(popover.style.maxHeight).toBe('calc(100vh - var(--statusbar-height) - 16px)')
  })

  it('reports missing clipboard and rejected writes inline without selecting a failed date', async () => {
    await open()
    await click(toggle)
    writeText.mockRejectedValueOnce(new Error('denied'))
    await click('.today')
    expect(document.querySelector('.status-clock-calendar-foot')?.textContent).toContain('复制失败')
    expect(button('.today').getAttribute('aria-selected')).toBe('false')
    Reflect.deleteProperty(navigator, 'clipboard')
    await click(iso)
    expect(button(iso).textContent).toContain('复制失败')
    expect(document.querySelector('textarea')).toBeNull()
    await act(async () => {
      vi.advanceTimersByTime(3000)
    })
    expect(button(iso).textContent).not.toContain('复制失败')
  })

  it('uses the shared clipboard fallback and clears feedback after the last click', async () => {
    await open()
    Reflect.deleteProperty(navigator, 'clipboard')
    const copy = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', { value: copy, configurable: true })
    try {
      button(iso).focus()
      await click(iso)
      expect(copy).toHaveBeenCalledWith('copy')
      expect(document.querySelector('textarea')).toBeNull()
      expect(document.activeElement).toBe(button(iso))
      await act(async () => {
        vi.advanceTimersByTime(1000)
      })
      await click(iso)
      await act(async () => {
        vi.advanceTimersByTime(1000)
      })
      expect(button(iso).textContent).toContain('已复制')
      await act(async () => {
        vi.advanceTimersByTime(300)
      })
      expect(button(iso).textContent).not.toContain('已复制')
    } finally {
      Reflect.deleteProperty(document, 'execCommand')
    }
  })

  it('only reports the latest copy and ignores completions after close or unmount', async () => {
    await open()
    await click(toggle)
    let finish!: () => void
    const delay = () =>
      writeText.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve
          }),
      )
    delay()
    await click(iso)
    await click('.today')
    await act(async () => finish())
    expect(button(iso).textContent).not.toContain('已复制')
    expect(document.querySelector('.status-clock-calendar-foot')?.textContent).toContain('已复制')
    delay()
    await click(iso)
    await click(trigger)
    expect(vi.getTimerCount()).toBe(1)
    await click(trigger)
    await act(async () => finish())
    expect(button(iso).textContent).not.toContain('已复制')
    delay()
    await click(iso)
    await act(async () => root.render(null))
    await act(async () => finish())
    expect(vi.getTimerCount()).toBe(0)
    expect(observers.size).toBe(0)
  })

  it('focuses inside, respects nested Escape, and dismisses on outside or peer activation and folding', async () => {
    await open()
    expect(document.activeElement).toBe(button(freeze))
    const escape = () =>
      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
    const dismiss = vi.fn()
    const unregister = registerEscapeDismissLayer(dismiss)
    try {
      escape()
      expect(dismiss).toHaveBeenCalledOnce()
      expect(button(trigger).getAttribute('aria-expanded')).toBe('true')
    } finally {
      unregister()
    }
    escape()
    expect(document.activeElement).toBe(button(trigger))
    await click(trigger)
    await click('.peer')
    expect(document.querySelector('.status-clock-popover')).toBeNull()
    await click(trigger)
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { button: 2, bubbles: true }))
    })
    expect(document.querySelector('.status-clock-popover')).toBeNull()
    await click(trigger)
    await act(async () => {
      for (const callback of observers) callback([{ contentRect: new DOMRect(0, 0, 0, 24) }])
    })
    expect(document.querySelector('.status-clock-popover')).toBeNull()
    expect(observers.size).toBe(0)
  })

  it.each([
    ['日记', '日记', '篇'],
    ['项目', '记录', '天有记录'],
  ])('preserves %s calendar counts, markers and navigation', async (label, entry, unit) => {
    const onOpen = vi.fn()
    const setMonth = vi.fn()
    await act(async () =>
      root.render(
        <MonthCalendar
          label={label}
          entry={entry}
          unit={unit}
          today="2026-12-27"
          month="2026-12"
          selected="2026-12-01"
          days={{ '2026-12-01': true, '2027-01-01': true }}
          open={onOpen}
          setMonth={setMonth}
        />,
      ),
    )
    expect(document.querySelector('.diary-calendar-foot')?.textContent).toBe('本月 1 ' + unit)
    expect(button('.selected.has').getAttribute('aria-label')).toBe('2026-12-01 有' + entry)
    await click('.selected')
    expect(onOpen).toHaveBeenCalledWith('2026-12-01')
    await click(month)
    expect(onOpen).toHaveBeenLastCalledWith('2026-12-27')
    await click('[aria-label="下个月"]')
    expect(setMonth).toHaveBeenCalledWith('2027-01')
  })
})

describe('studioClockSnapshot', () => {
  it('normalizes an ICU midnight hour of 24 on the projected date without relying on GMT text', () => {
    const instant = new Date('2026-12-31T18:31:02.456Z')
    const parts = Intl.DateTimeFormat.prototype.formatToParts
    const formatter = vi
      .spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
      .mockImplementation(function (this: Intl.DateTimeFormat, date) {
        return parts
          .call(this, date)
          .map((part) =>
            part.type === 'hour'
              ? { ...part, value: '24' }
              : part.type === 'timeZoneName'
                ? { ...part, value: 'IST' }
                : part,
          )
      })
    try {
      expect(studioClockSnapshot(instant, 'Asia/Kolkata')).toMatchObject({
        time: '00:01',
        today: '2027-01-01',
        iso: '2027-01-01T00:01:02+05:30',
      })
    } finally {
      formatter.mockRestore()
    }
  })

  it.each([
    ['UTC', '2026-12-31T00:00:00.999Z', '2026-12-31T00:00:00Z', 'UTC+00:00'],
    ['Etc/UTC', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z', 'UTC+00:00'],
    ['Asia/Kolkata', '2026-12-31T18:30:00Z', '2027-01-01T00:00:00+05:30', 'UTC+05:30'],
    ['Asia/Kathmandu', '2026-12-31T18:15:00Z', '2027-01-01T00:00:00+05:45', 'UTC+05:45'],
    ['America/St_Johns', '2027-01-01T00:00:00Z', '2026-12-31T20:30:00-03:30', 'UTC-03:30'],
    ['America/New_York', '2026-03-08T06:59:59Z', '2026-03-08T01:59:59-05:00', 'UTC-05:00'],
    ['America/New_York', '2026-03-08T07:00:00Z', '2026-03-08T03:00:00-04:00', 'UTC-04:00'],
    ['America/New_York', '2026-11-01T05:30:00Z', '2026-11-01T01:30:00-04:00', 'UTC-04:00'],
    ['America/New_York', '2026-11-01T06:30:00Z', '2026-11-01T01:30:00-05:00', 'UTC-05:00'],
  ])('formats %s at %s', (zone, utc, iso, utcOffset) => {
    const date = new Date(utc)
    const result = studioClockSnapshot(date, zone)
    expect(result).toMatchObject({
      iso,
      utcOffset,
      unixMs: String(+date),
      unixSeconds: String(Math.floor(+date / 1000)),
    })
    expect(Date.parse(result.iso)).toBe(Math.floor(+date / 1000) * 1000)
  })

  it('falls back to the system time zone when given an invalid IANA zone name', () => {
    const instant = new Date('2026-12-27T03:17:07.870Z')
    expect(studioClockSnapshot(instant, 'Invalid/Zone')).toEqual(
      studioClockSnapshot(instant, 'system'),
    )
  })
})
