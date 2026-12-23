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
    second,
    time: `${hour}:${minute}`,
    timeZone: formatter.resolvedOptions().timeZone,
  }
}
