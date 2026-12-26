/** Project an instant onto the Studio clock without changing the stored timestamp. */
export function studioClockParts(instant: Date, clockTimeZone: string) {
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone: clockTimeZone === 'system' ? undefined : clockTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const { year, month, day, weekday, hour, minute, second } = Object.fromEntries(
    formatter.formatToParts(instant).map(({ type, value }) => [type, value]),
  )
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

function resolveIsoOffset(instant: Date, timeZone: string): { isoOffset: string; label: string } {
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') {
    return { isoOffset: 'Z', label: 'UTC+00:00' }
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
    }).formatToParts(instant)
    const raw = parts.find((part) => part.type === 'timeZoneName')?.value ?? ''
    const match = /^GMT([+-]\d{2}:\d{2})$/.exec(raw)
    if (match) {
      return { isoOffset: match[1], label: `UTC${match[1]}` }
    }
    if (raw === 'GMT') {
      return { isoOffset: 'Z', label: 'UTC+00:00' }
    }
  } catch {
    // Fall back to local offset if longOffset is unavailable.
  }
  const offsetMin = -instant.getTimezoneOffset()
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
  const { isoOffset, label: utcOffset } = resolveIsoOffset(instant, parts.timeZone)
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
