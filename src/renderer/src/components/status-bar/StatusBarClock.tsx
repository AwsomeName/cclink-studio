import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { MonthCalendar } from '../../features/workspace-open/DiaryCalendar'
import { useSettingsStore } from '../../stores/settings-store'
import { copyTextToClipboard } from '../../utils/clipboard'
import { studioClockSnapshot } from '../../utils/studio-clock'
import { FloatingSurface } from '../common/FloatingSurface'
import { useToastStore } from '../common/Toast'
import './status-bar-clock.css'

const QUICK_TIME_ZONES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'system', label: '跟随本机时区' },
  { value: 'Asia/Shanghai', label: '上海 (UTC+8)' },
  { value: 'Asia/Tokyo', label: '东京 (UTC+9)' },
  { value: 'UTC', label: 'UTC (UTC+0)' },
  { value: 'America/New_York', label: '纽约 (America/New_York)' },
  { value: 'Europe/London', label: '伦敦 (Europe/London)' },
]

const DIAL_TICKS = Array.from({ length: 12 }, (_, index) => {
  const angle = (index * 30 * Math.PI) / 180
  const major = index % 3 === 0
  const rOuter = 32.5
  const rInner = major ? 27 : 29
  return {
    key: index,
    major,
    x1: Number((40 + Math.sin(angle) * rInner).toFixed(2)),
    y1: Number((40 - Math.cos(angle) * rInner).toFixed(2)),
    x2: Number((40 + Math.sin(angle) * rOuter).toFixed(2)),
    y2: Number((40 - Math.cos(angle) * rOuter).toFixed(2)),
  }
})

const CLOCK_GAP = 8
const VIEWPORT_PADDING = 8

type TimestampKey = 'unixSeconds' | 'unixMs' | 'iso' | 'standard'

type CopyFeedback = { key: TimestampKey | 'date'; value: string; ok: boolean }

// Reveal newly expanded dates even when the sticky controls are already in view.
function revealCalendar(calendar: HTMLDivElement | null): void {
  calendar?.scrollIntoView?.({ block: 'nearest' })
}

export function StatusBarClock(): React.ReactElement {
  const clockTimeZone = useSettingsStore((state) => state.settings.clockTimeZone)
  const updateSettings = useSettingsStore((state) => state.updateSettings)
  const toastVisible = useToastStore((state) => state.visible)

  const anchorRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const freezeRef = useRef<HTMLButtonElement>(null)
  const copyRequest = useRef(0)

  const [now, setNow] = useState(() => new Date())
  const [open, setOpen] = useState(false)
  const [frozenAt, setFrozenAt] = useState<Date | null>(null)
  const [feedback, setFeedback] = useState<CopyFeedback | null>(null)
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [calendarMonth, setCalendarMonth] = useState<string | null>(null)

  const closePopover = useCallback(() => {
    setOpen(false)
    setFrozenAt(null)
    copyRequest.current++
    setFeedback(null)
  }, [])

  const dismissWithFocus = useCallback(() => {
    closePopover()
    anchorRef.current?.focus()
  }, [closePopover])

  // Keep closed-state refresh on minute boundaries; only tick every second while the popover is open.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const tickInterval = open && !frozenAt ? 1_000 : 60_000
    const refresh = (): void => {
      clearTimeout(timer)
      const current = new Date()
      setNow(current)
      // Read the wall clock on every tick, including a delayed tick after sleep.
      timer = setTimeout(refresh, tickInterval - (current.getTime() % tickInterval))
    }
    const handleVisibility = (): void => {
      if (document.visibilityState === 'visible') refresh()
    }

    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('pageshow', refresh)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('pageshow', refresh)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [open, frozenAt])

  // Auto-close when a center toast replaces the clock.
  useEffect(() => {
    if (toastVisible && open) closePopover()
  }, [toastVisible, open, closePopover])

  // Auto-close if responsive status-bar folding hides the clock button.
  useEffect(() => {
    if (!open || typeof ResizeObserver === 'undefined') return
    const button = anchorRef.current
    if (!button) return
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect
      if (box && (box.width === 0 || box.height === 0)) closePopover()
    })
    observer.observe(button)
    return () => observer.disconnect()
  }, [open, closePopover])

  useEffect(() => {
    return () => {
      copyRequest.current++
    }
  }, [])

  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(null), feedback.ok ? 1300 : 2500)
    return () => clearTimeout(timer)
  }, [feedback])

  const barSnapshot = studioClockSnapshot(now, clockTimeZone)
  const displayInstant = frozenAt ?? now
  const popoverSnapshot = frozenAt
    ? studioClockSnapshot(displayInstant, clockTimeZone)
    : barSnapshot

  const monthDay = `${barSnapshot.month}/${barSnapshot.day}`
  const full = `${barSnapshot.year}/${monthDay} ${barSnapshot.weekday} · ${barSnapshot.time}`
  const source = clockTimeZone === 'system' ? '本机时间' : '状态栏时间'
  const description = `${source}：${full}（${barSnapshot.timeZone}），点击查看小时钟与时间戳`

  const hourNum = Number(popoverSnapshot.hour) % 12
  const minuteNum = Number(popoverSnapshot.minute)
  const secondNum = Number(popoverSnapshot.second)
  const hourDeg = hourNum * 30 + minuteNum * 0.5
  const minuteDeg = minuteNum * 6 + secondNum * 0.1
  const secondDeg = secondNum * 6

  const timestampRows: ReadonlyArray<{ key: TimestampKey; label: string; value: string }> = [
    { key: 'unixSeconds', label: 'Unix 秒', value: popoverSnapshot.unixSeconds },
    { key: 'unixMs', label: 'Unix 毫秒', value: popoverSnapshot.unixMs },
    { key: 'iso', label: 'ISO 8601', value: popoverSnapshot.iso },
    { key: 'standard', label: '标准时间', value: popoverSnapshot.standard },
  ]

  const timeZoneOptions = useMemo(() => {
    if (QUICK_TIME_ZONES.some((item) => item.value === clockTimeZone)) return QUICK_TIME_ZONES
    return [...QUICK_TIME_ZONES, { value: clockTimeZone, label: clockTimeZone }]
  }, [clockTimeZone])

  // Only a manually browsed month overrides the clock. Follow confirmed changes, including
  // changes made in Settings and system zone changes picked up on focus.
  useEffect(() => {
    setCalendarMonth(null)
  }, [clockTimeZone, popoverSnapshot.timeZone])

  const activeCalendarMonth = calendarMonth ?? popoverSnapshot.monthKey
  const dateFeedback = feedback?.key === 'date' ? feedback : null
  const copiedDate = dateFeedback?.ok ? dateFeedback.value : null

  const handleCopy = async (key: CopyFeedback['key'], value: string): Promise<void> => {
    const request = ++copyRequest.current
    const previousFocus =
      document.activeElement instanceof HTMLElement &&
      dialogRef.current?.contains(document.activeElement)
        ? document.activeElement
        : null
    setFeedback(null)
    let ok = false
    try {
      if (
        typeof navigator.clipboard?.writeText === 'function' ||
        typeof document.execCommand === 'function'
      ) {
        await copyTextToClipboard(value)
        ok = true
      }
    } catch {
      // Keep the clock open so the user can retry the same value.
    } finally {
      // execCommand fallback focuses and removes a temporary textarea; keep keyboard focus in dialog.
      if (
        previousFocus &&
        previousFocus.isConnected &&
        dialogRef.current?.contains(previousFocus) &&
        !dialogRef.current.contains(document.activeElement)
      ) {
        previousFocus.focus()
      }
    }
    if (request === copyRequest.current) setFeedback({ key, value, ok })
  }

  const handleToggleOpen = (): void => {
    if (open) {
      closePopover()
      return
    }
    if (toastVisible) return
    const fresh = new Date()
    setNow(fresh)
    setFrozenAt(null)
    setCalendarOpen(false)
    setCalendarMonth(null)
    setOpen(true)
  }

  const handleToggleFreeze = (): void => {
    if (frozenAt) {
      setFrozenAt(null)
      setNow(new Date())
    } else {
      // Freeze the exact instant already shown so milliseconds/seconds do not jump on click.
      setFrozenAt(now)
    }
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="status-bar-clock"
        title={description}
        aria-label={description}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={handleToggleOpen}
      >
        <time dateTime={now.toISOString()}>
          <span className="status-bar-clock-full" aria-hidden="true">
            {full}
          </span>
          <span className="status-bar-clock-compact" aria-hidden="true">
            {monthDay} · {barSnapshot.time}
          </span>
        </time>
      </button>

      <FloatingSurface
        anchorRef={anchorRef}
        open={open}
        placement="top-center"
        initialFocusRef={freezeRef}
        gap={CLOCK_GAP}
        viewportPadding={VIEWPORT_PADDING}
        style={{
          maxHeight: `calc(100vh - var(--statusbar-height) - ${CLOCK_GAP + VIEWPORT_PADDING}px)`,
        }}
        className="status-clock-popover"
        onRequestClose={closePopover}
        onEscape={dismissWithFocus}
      >
        <div
          ref={dialogRef}
          className="status-clock-dialog"
          role="dialog"
          aria-label="小时钟与时间戳"
        >
          <div className="status-clock-hero">
            <div className="status-clock-analog" aria-hidden="true">
              <svg className="status-clock-analog-svg" viewBox="0 0 80 80">
                <circle className="status-clock-dial-bg" cx="40" cy="40" r="37" />
                {DIAL_TICKS.map((tick) => (
                  <line
                    key={tick.key}
                    x1={tick.x1}
                    y1={tick.y1}
                    x2={tick.x2}
                    y2={tick.y2}
                    className={
                      tick.major ? 'status-clock-tick status-clock-tick-major' : 'status-clock-tick'
                    }
                  />
                ))}
                <line
                  className="status-clock-hand-hour"
                  x1="40"
                  y1="40"
                  x2="40"
                  y2="21"
                  transform={`rotate(${hourDeg} 40 40)`}
                />
                <line
                  className="status-clock-hand-min"
                  x1="40"
                  y1="40"
                  x2="40"
                  y2="14"
                  transform={`rotate(${minuteDeg} 40 40)`}
                />
                <line
                  className="status-clock-hand-sec"
                  x1="40"
                  y1="46"
                  x2="40"
                  y2="12"
                  transform={`rotate(${secondDeg} 40 40)`}
                />
                <circle className="status-clock-pin-outer" cx="40" cy="40" r="2.8" />
                <circle className="status-clock-pin-inner" cx="40" cy="40" r="1.1" />
              </svg>
            </div>

            <div className="status-clock-digital">
              <div className="status-clock-digital-row">
                <div className="status-clock-time" aria-live="off">
                  {popoverSnapshot.time}
                  <span className="status-clock-sec">:{popoverSnapshot.second}</span>
                </div>
                <button
                  type="button"
                  ref={freezeRef}
                  className={`status-clock-freeze${frozenAt ? ' frozen' : ''}`}
                  aria-pressed={frozenAt !== null}
                  title={frozenAt ? '恢复实时走时' : '定格当前瞬间便于核对与复制'}
                  onClick={handleToggleFreeze}
                >
                  <span aria-hidden="true">{frozenAt ? '▶' : '❚❚'}</span>
                  <span>{frozenAt ? '恢复' : '定格'}</span>
                </button>
              </div>
              <div className="status-clock-date">
                {popoverSnapshot.year}/{popoverSnapshot.month}/{popoverSnapshot.day}{' '}
                {popoverSnapshot.weekday}
              </div>
              <div className="status-clock-meta">
                <span>
                  {popoverSnapshot.timeZone} ({popoverSnapshot.utcOffset})
                </span>
                {frozenAt && <span className="status-clock-frozen-tag">· 已定格</span>}
              </div>
            </div>
          </div>

          <div className="status-clock-divider" />

          <div className="status-clock-timestamps">
            <div className="status-clock-ts-header">
              <span>时间戳 · 点击复制</span>
              <span>{frozenAt ? '已暂停走时' : '实时同步'}</span>
            </div>
            {timestampRows.map((row) => {
              const result = feedback?.key === row.key ? feedback : null
              return (
                <button
                  key={row.key}
                  type="button"
                  className={`status-clock-ts-row${result ? (result.ok ? ' copied' : ' failed') : ''}`}
                  data-timestamp-key={row.key}
                  title={`点击复制 ${row.label}`}
                  onClick={() => void handleCopy(row.key, row.value)}
                >
                  <span className="status-clock-ts-label">{row.label}</span>
                  <span className="status-clock-ts-value">{row.value}</span>
                  <span className="status-clock-ts-action" role={result ? 'status' : undefined}>
                    {result ? (result.ok ? '✓ 已复制' : '复制失败') : '复制'}
                  </span>
                </button>
              )
            })}
          </div>

          {calendarOpen && (
            <div ref={revealCalendar} className="status-clock-calendar">
              <MonthCalendar
                today={popoverSnapshot.today}
                month={activeCalendarMonth}
                selected={copiedDate ?? ''}
                setMonth={(month) =>
                  setCalendarMonth(month === popoverSnapshot.monthKey ? null : month)
                }
                open={(date) => void handleCopy('date', date)}
                onResetToday={() => setCalendarMonth(null)}
                label="状态栏"
                dayTitle={(date) => `点击复制 ${date}`}
                footer={
                  <div className="status-clock-calendar-foot">
                    <span>点击日期复制 YYYY-MM-DD</span>
                    <span
                      role={dateFeedback ? 'status' : undefined}
                      className={dateFeedback ? (copiedDate ? 'copied' : 'failed') : undefined}
                    >
                      {copiedDate
                        ? `✓ 已复制 ${copiedDate}`
                        : dateFeedback
                          ? '复制失败，请重试'
                          : '点标题回今天'}
                    </span>
                  </div>
                }
              />
            </div>
          )}

          <div className="status-clock-footer">
            <select
              className="status-clock-tz-select"
              aria-label="状态栏时区"
              value={clockTimeZone}
              onChange={(event) => {
                const nextZone = event.target.value
                void updateSettings({ clockTimeZone: nextZone })
              }}
            >
              {timeZoneOptions.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="status-clock-cal-toggle"
              aria-expanded={calendarOpen}
              onClick={() => setCalendarOpen((prev) => !prev)}
            >
              {calendarOpen ? '收起月历 ▴' : '展开月历 ▾'}
            </button>
          </div>
        </div>
      </FloatingSurface>
    </>
  )
}
