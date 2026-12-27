function createStudioClockFormatter(clockTimeZone: string): Intl.DateTimeFormat {
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }
  if (clockTimeZone === 'system') return new Intl.DateTimeFormat('zh-CN', options)
  try {
    return new Intl.DateTimeFormat('zh-CN', { ...options, timeZone: clockTimeZone })
  } catch (error) {
    if (error instanceof RangeError) return new Intl.DateTimeFormat('zh-CN', options)
    throw error
  }
}

/** Project an instant onto the Studio clock without changing the stored timestamp. */
export function studioClockParts(instant: Date, clockTimeZone: string) {
  const formatter = createStudioClockFormatter(clockTimeZone)
  const {
    year,
    month,
    day,
    weekday,
    hour: rawHour,
    minute,
    second,
  } = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]))
  // If a formatter returns 24 despite h23, keep its local date and normalize only the hour.
  const hour = rawHour === '24' ? '00' : rawHour
  return {
    year,
    month,
    day,
    weekday,
    hour,
    minute,
    second,
    time: `${hour}:${minute}`,
    timeZone: formatter.resolvedOptions().timeZone,
  }
}

function resolveIsoOffset(instant: Date, parts: ReturnType<typeof studioClockParts>) {
  // Compare the projected wall time and the instant at equal precision. This also distinguishes
  // repeated DST hours without parsing localized GMT labels or falling back to the host zone.
  const wallMs = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
    instant.getUTCMilliseconds(),
  )
  const offsetMin = Math.round((wallMs - instant.getTime()) / 60_000)
  if (offsetMin === 0) return { isoOffset: 'Z', label: 'UTC+00:00' }
  const sign = offsetMin > 0 ? '+' : '-'
  const abs = Math.abs(offsetMin)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  return { isoOffset: `${sign}${hh}:${mm}`, label: `UTC${sign}${hh}:${mm}` }
}

/** Build formatted clock & timestamp snapshots aligned to the Studio clock time zone. */
export function studioClockSnapshot(instant: Date, clockTimeZone: string) {
  const parts = studioClockParts(instant, clockTimeZone)
  const { isoOffset, label: utcOffset } = resolveIsoOffset(instant, parts)
  const ms = instant.getTime()
  const today = `${parts.year}-${parts.month}-${parts.day}`
  const monthKey = `${parts.year}-${parts.month}`
  return {
    ...parts,
    today,
    monthKey,
    utcOffset,
    unixSeconds: String(Math.floor(ms / 1000)),
    unixMs: String(ms),
    iso: `${today}T${parts.hour}:${parts.minute}:${parts.second}${isoOffset}`,
    standard: `${today} ${parts.hour}:${parts.minute}:${parts.second}`,
  }
}
