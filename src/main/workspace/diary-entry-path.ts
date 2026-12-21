/** Match the calendar layout for local history and remote previews, including merged months. */
export const diaryYearFolder = /^\d{4}$/
export const diaryMonthFolder = /^(0[1-9]|1[0-2])(-(0[1-9]|1[0-2]))?$/
export const diaryEntryName = /^\d{4}[_-].+\.md$/i

export function isDiaryEntryPath(relative: string): boolean {
  const parts = relative.split('/')
  return (
    parts.length === 3 &&
    diaryYearFolder.test(parts[0]) &&
    diaryMonthFolder.test(parts[1]) &&
    diaryEntryName.test(parts[2])
  )
}
