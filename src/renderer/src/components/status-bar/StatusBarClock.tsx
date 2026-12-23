import { useEffect, useState } from 'react'

import { useSettingsStore } from '../../stores/settings-store'
import { studioClockParts } from '../../utils/studio-clock'

export function StatusBarClock(): React.ReactElement {
  const clockTimeZone = useSettingsStore((state) => state.settings.clockTimeZone)
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = (): void => {
      clearTimeout(timer)
      const current = new Date()
      setNow(current)
      // Read the wall clock on every tick, including a delayed tick after sleep.
      timer = setTimeout(refresh, 60_000 - (current.getTime() % 60_000))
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
  }, [])

  const { year, month, day, weekday, time, timeZone } = studioClockParts(now, clockTimeZone)
  const monthDay = `${month}/${day}`
  const full = `${year}/${monthDay} ${weekday} · ${time}`
  const source = clockTimeZone === 'system' ? '本机时间' : '状态栏时间'
  const description = `${source}：${full}（${timeZone}）`

  return (
    <time
      className="status-bar-clock"
      dateTime={now.toISOString()}
      title={description}
      aria-label={description}
      tabIndex={0}
    >
      <span className="status-bar-clock-full" aria-hidden="true">
        {full}
      </span>
      <span className="status-bar-clock-compact" aria-hidden="true">
        {monthDay} · {time}
      </span>
    </time>
  )
}
