import type { ReactNode } from 'react'
import { shiftMonth, useDiaryCalendar } from './diary-calendar-store'
import { useDiaryNavigation } from './personal-diary-navigation'
import { showWorkspaceHome } from './workspace-home-navigation'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTechDailyCalendar } from '../techdaily/techdaily-calendar-store'

/** Bottom-left month calendar for My Space: days with diaries are marked; a click opens the day. */
export function DiaryCalendar(): React.ReactElement | null {
  const diary = useDiaryCalendar()
  const techDaily = useTechDailyCalendar()
  const active = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const personal = useDiaryNavigation((s) =>
    active.kind === 'local' && s.personal?.path === active.path ? s.personal : undefined,
  )
  const page = useDiaryNavigation((state) => state.page)
  // On the 科技日报 page the same calendar marks days that have a report instead.
  const tech = page === '科技日报'
  const { today, month, selected, setMonth, select } = tech ? techDaily : diary
  const days: Record<string, unknown> = tech ? techDaily.days : (personal?.calendar ?? diary.days)
  const dayPage = tech ? '科技日报' : '日记'
  if (!month || (personal && !personal.layout.pages.some((p) => p.id === dayPage))) return null
  const open = (date: string): void => {
    select(date)
    useDiaryNavigation.getState().setPage(dayPage)
    showWorkspaceHome(useWorkspaceStore.getState().activeWorkspaceRef)
  }
  return (
    <MonthCalendar
      today={today}
      month={month}
      selected={page === dayPage ? selected : ''}
      setMonth={setMonth}
      days={days}
      open={open}
      label={tech ? '科技日报' : '日记'}
      unit={tech ? '份日报' : '篇'}
      entry={tech ? '日报' : '日记'}
    />
  )
}

export function MonthCalendar({
  today,
  month,
  selected,
  setMonth,
  days = {},
  open,
  label,
  unit,
  entry,
  dayTitle,
  footer,
  onResetToday,
}: {
  today: string
  month: string
  selected: string
  setMonth: (month: string) => void
  days?: Record<string, unknown>
  open: (date: string) => void
  label: string
  unit?: string
  entry?: string
  dayTitle?: (date: string) => string
  footer?: ReactNode
  onResetToday?: () => void
}) {
  const [year, monthNumber] = month.split('-').map(Number)
  const first = new Date(Date.UTC(year, monthNumber - 1, 1))
  const count = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  const lead = (first.getUTCDay() + 6) % 7 // Monday first
  const cells: Array<string | null> = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
  ]
  const monthCount = Object.keys(days).filter((key) => key.startsWith(month)).length
  return (
    <div className="diary-calendar" aria-label={label + '日历'}>
      <div className="diary-calendar-head">
        <button type="button" aria-label="上个月" onClick={() => setMonth(shiftMonth(month, -1))}>
          ‹
        </button>
        <button
          type="button"
          className="diary-calendar-title"
          onClick={() => (onResetToday ? onResetToday() : open(today))}
          title="回到今天"
        >
          {year} 年 {monthNumber} 月
        </button>
        <button type="button" aria-label="下个月" onClick={() => setMonth(shiftMonth(month, 1))}>
          ›
        </button>
      </div>
      <div className="diary-calendar-grid" role="grid">
        {['一', '二', '三', '四', '五', '六', '日'].map((name) => (
          <span key={name} className="diary-calendar-weekday">
            {name}
          </span>
        ))}
        {cells.map((date, index) =>
          date ? (
            <button
              key={date}
              type="button"
              role="gridcell"
              title={dayTitle ? dayTitle(date) : undefined}
              aria-label={`${date}${entry && days[date] ? ' 有' + entry : ''}`}
              aria-selected={date === selected}
              className={[
                'diary-calendar-day',
                days[date] ? 'has' : '',
                date === today ? 'today' : '',
                date === selected ? 'selected' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => open(date)}
            >
              {Number(date.slice(8))}
            </button>
          ) : (
            <span key={`blank-${index}`} />
          ),
        )}
      </div>
      {footer !== undefined ? (
        footer
      ) : unit ? (
        <div className="diary-calendar-foot">
          本月 {monthCount} {unit}
        </div>
      ) : null}
    </div>
  )
}
