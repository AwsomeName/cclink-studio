import { useEffect, useState } from 'react'
import { useDiaryCalendar } from './diary-calendar-store'
import {
  byDay,
  CHART_HEIGHT,
  ChartTip,
  dateTicks,
  dayLabel,
  lastDays,
  niceTicks,
  PAD,
  readRecordFile,
  short,
  sourceLabel,
  useWidth,
  type Tip,
} from './diary-ledger-chart'
import { useDiaryNavigation } from './personal-diary-navigation'
import { DietSections } from './DiaryDietView'
import { FoodPurchases } from './FoodPurchases'
import { useDiaryDietExtract, withExtracted } from './use-diary-diet-extract'
import { MindSections } from './DiaryMindView'
import { composeMood } from './diary-mind'
import { editorSessionState } from '../editor-save-target'
import { useEditorStore } from '../../stores/editor-store'
import {
  appendRecord,
  mergeRows,
  recordTemplate,
  parseAmount,
  parseBowel,
  parseDiaryRows,
  parseExercise,
  parseRecordFile,
  parseSleep,
  parseWeight,
  shiftDate,
  EXERCISE_DEFAULT_MINUTES,
  type DiaryLedgerKind,
  type DiaryLedgerRow,
} from './diary-ledger'

/** Most recent diaries read for the page; older days stay in the diaries themselves. */
const LEDGER_DIARY_LIMIT = 120
const WEIGHT_DAYS = 90
const MONEY_DAYS = 30
const CLOCK_DAYS = 30
/** About the 120 diaries the page reads. */
const BOWEL_WEEKS = 18

function WeightChart({
  rows,
  today,
}: {
  rows: DiaryLedgerRow[]
  today: string
}): React.ReactElement {
  const [ref, width] = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  const start = shiftDate(today, -(WEIGHT_DAYS - 1))
  // One point per day: the newest row with a readable weight (own records sort first).
  const byDay = new Map<string, { kg: number; row: DiaryLedgerRow }>()
  for (const row of rows) {
    if (row.date < start || row.date > today || byDay.has(row.date)) continue
    const kg = parseWeight(row.cells['体重'] ?? '')
    if (kg !== null) byDay.set(row.date, { kg, row })
  }
  const points = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => ({ date, ...value }))
  const plotWidth = Math.max(0, width - PAD.left - PAD.right)
  const plotHeight = CHART_HEIGHT - PAD.top - PAD.bottom
  const index = (date: string): number =>
    Math.round((Date.parse(date) - Date.parse(start)) / 86400000)
  const x = (date: string): number => PAD.left + (plotWidth * index(date)) / (WEIGHT_DAYS - 1)
  const values = points.map((point) => point.kg)
  const lo = Math.floor((Math.min(...values) - 0.5) * 2) / 2
  const hi = Math.ceil((Math.max(...values) + 0.5) * 2) / 2
  const ticks = points.length ? niceTicks(lo, hi).filter((v) => v >= lo && v <= hi) : []
  const y = (kg: number): number => PAD.top + (plotHeight * (hi - kg)) / (hi - lo || 1)
  const active = hover === null ? null : points[hover]
  const tip: Tip | null = active
    ? {
        x: x(active.date),
        y: y(active.kg),
        title: `${dayLabel(active.date)} · ${active.kg} kg`,
        detail: `${sourceLabel(active.row)}「${active.row.cells['体重']}」`,
      }
    : null
  return (
    <figure className="diary-ledger-chart" aria-label={`体重，近 ${WEIGHT_DAYS} 天`}>
      <figcaption>
        <b>体重</b>
        <span>近 {WEIGHT_DAYS} 天 · kg</span>
        <span className="gap" />
        <span>没称、没写的日子不画点，线直接连到下一次</span>
      </figcaption>
      <div ref={ref} className="diary-ledger-chart-plot">
        {!points.length ? (
          <p className="muted">近 {WEIGHT_DAYS} 天还没有能读出数字的体重记录。</p>
        ) : (
          width > 0 && (
            <svg
              width={width}
              height={CHART_HEIGHT}
              onMouseLeave={() => setHover(null)}
              onMouseMove={(event) => {
                const left = event.clientX - event.currentTarget.getBoundingClientRect().left
                let best = 0
                points.forEach((point, i) => {
                  if (Math.abs(x(point.date) - left) < Math.abs(x(points[best].date) - left))
                    best = i
                })
                setHover(best)
              }}
            >
              {ticks.map((v) => (
                <g key={v}>
                  <line className="grid" x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} />
                  <text className="axis" x={PAD.left - 8} y={y(v) + 4} textAnchor="end">
                    {v}
                  </text>
                </g>
              ))}
              <line
                className="baseline"
                x1={PAD.left}
                x2={width - PAD.right}
                y1={PAD.top + plotHeight}
                y2={PAD.top + plotHeight}
              />
              {dateTicks(WEIGHT_DAYS, 15).map((i) => {
                const date = shiftDate(start, i)
                return (
                  <text
                    key={i}
                    className="axis"
                    x={x(date)}
                    y={CHART_HEIGHT - 8}
                    textAnchor="middle"
                  >
                    {short(date)}
                  </text>
                )
              })}
              {active && (
                <line
                  className="crosshair"
                  x1={x(active.date)}
                  x2={x(active.date)}
                  y1={PAD.top}
                  y2={PAD.top + plotHeight}
                />
              )}
              <polyline
                className="series-1 line"
                points={points.map((point) => `${x(point.date)},${y(point.kg)}`).join(' ')}
              />
              {points.map((point, i) => (
                <circle
                  key={point.date}
                  className="series-1 dot"
                  cx={x(point.date)}
                  cy={y(point.kg)}
                  r={hover === i ? 5 : 3}
                />
              ))}
            </svg>
          )
        )}
        <ChartTip tip={tip} width={width} />
      </div>
    </figure>
  )
}

interface MoneyDay {
  date: string
  spend: number
  income: number
  /** Written down, but no amount could be read. */
  unknown: boolean
  texts: string[]
}

function MoneyChart({
  rows,
  today,
}: {
  rows: DiaryLedgerRow[]
  today: string
}): React.ReactElement {
  const [ref, width] = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  const start = shiftDate(today, -(MONEY_DAYS - 1))
  const days: MoneyDay[] = Array.from({ length: MONEY_DAYS }, (_, i) => ({
    date: shiftDate(start, i),
    spend: 0,
    income: 0,
    unknown: false,
    texts: [],
  }))
  for (const row of rows) {
    const day = days.find((item) => item.date === row.date)
    if (!day) continue
    for (const [field, key] of [
      ['花销', 'spend'],
      ['收入', 'income'],
    ] as const) {
      const text = row.cells[field]
      if (!text) continue
      const amount = parseAmount(text)
      if (amount === null) day.unknown = true
      else day[key] += amount
      day.texts.push(`${sourceLabel(row)} ${field}「${text}」`)
    }
  }
  const plotWidth = Math.max(0, width - PAD.left - PAD.right)
  const plotHeight = CHART_HEIGHT - PAD.top - PAD.bottom
  const max = Math.max(0, ...days.map((day) => Math.max(day.spend, day.income)))
  const ticks = max ? niceTicks(0, max) : [0]
  const top = ticks[ticks.length - 1] || 1
  const y = (v: number): number => PAD.top + (plotHeight * (top - v)) / top
  const band = plotWidth / MONEY_DAYS
  const barWidth = Math.max(2, (band - 6) / 2 - 1)
  const bar = (left: number, value: number, className: string): React.ReactElement | null => {
    if (!value) return null
    const h = PAD.top + plotHeight - y(value)
    const r = Math.min(4, h, barWidth / 2)
    const base = PAD.top + plotHeight
    return (
      <path
        className={className}
        d={`M${left},${base} v${-(h - r)} q0,${-r} ${r},${-r} h${barWidth - 2 * r} q${r},0 ${r},${r} v${h - r} z`}
      />
    )
  }
  const active = hover === null ? null : days[hover]
  const tip: Tip | null =
    active && active.texts.length
      ? {
          x: PAD.left + band * (hover! + 0.5),
          y: 54,
          title: [
            dayLabel(active.date),
            active.spend ? `花销 ${active.spend} 元` : '',
            active.income ? `收入 ${active.income} 元` : '',
            active.unknown ? '有一条没认出金额' : '',
          ]
            .filter(Boolean)
            .join(' · '),
          detail: active.texts.join('；'),
        }
      : null
  const anything = days.some((day) => day.texts.length)
  return (
    <figure className="diary-ledger-chart" aria-label={`每天花销和收入，近 ${MONEY_DAYS} 天`}>
      <figcaption>
        <b>每天花销 / 收入</b>
        <span>近 {MONEY_DAYS} 天 · 元</span>
        <span className="gap" />
        <span className="key">
          <i className="series-1" />
          花销
        </span>
        <span className="key">
          <i className="series-2" />
          收入
        </span>
        <span>？= 写了但没认出金额</span>
      </figcaption>
      <div ref={ref} className="diary-ledger-chart-plot">
        {!anything ? (
          <p className="muted">近 {MONEY_DAYS} 天还没有花销或收入记录。</p>
        ) : (
          width > 0 && (
            <svg width={width} height={CHART_HEIGHT} onMouseLeave={() => setHover(null)}>
              {ticks.map((v) => (
                <g key={v}>
                  <line className="grid" x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} />
                  <text className="axis" x={PAD.left - 8} y={y(v) + 4} textAnchor="end">
                    {v}
                  </text>
                </g>
              ))}
              <line
                className="baseline"
                x1={PAD.left}
                x2={width - PAD.right}
                y1={PAD.top + plotHeight}
                y2={PAD.top + plotHeight}
              />
              {days.map((day, i) => {
                const left = PAD.left + band * i
                return (
                  <g key={day.date} onMouseEnter={() => setHover(i)}>
                    {hover === i && day.texts.length > 0 && (
                      <rect
                        className="hover-band"
                        x={left + 1}
                        y={PAD.top}
                        width={band - 2}
                        height={plotHeight}
                        rx={3}
                      />
                    )}
                    {bar(left + 3, day.spend, 'series-1')}
                    {bar(left + 3 + barWidth + 2, day.income, 'series-2')}
                    {day.unknown && (
                      <text
                        className="axis"
                        x={left + band / 2}
                        y={PAD.top + plotHeight - 5}
                        textAnchor="middle"
                      >
                        ?
                      </text>
                    )}
                    <rect className="hit" x={left} y={PAD.top} width={band} height={plotHeight} />
                  </g>
                )
              })}
              {dateTicks(MONEY_DAYS, 5).map((i) => (
                <text
                  key={i}
                  className="axis"
                  x={PAD.left + band * (i + 0.5)}
                  y={CHART_HEIGHT - 8}
                  textAnchor="middle"
                >
                  {short(shiftDate(start, i))}
                </text>
              ))}
            </svg>
          )
        )}
        <ChartTip tip={tip} width={width} />
      </div>
    </figure>
  )
}

const clock = (hours: number): string => {
  const total = Math.round((((hours % 24) + 24) % 24) * 60)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
const length = (hours: number): string => {
  const total = Math.round(hours * 60)
  const h = Math.floor(total / 60)
  const m = total % 60
  return h ? `${h} 小时${m ? ` ${m} 分` : ''}` : `${m} 分钟`
}

interface ClockBar {
  /** Positions on the chart's own vertical scale. */
  from: number
  to: number
  className: string
  /** That end is not in the record: drawn without an edge there. */
  open?: 'from' | 'to'
  /** Drawn a third as wide (lying awake after waking). */
  narrow?: boolean
}
interface ClockDay {
  date: string
  bars: ClockBar[]
  /** Something happened that day but its time is unknown: a dot on the bottom lane. */
  dot: boolean
  /** Written down, but no time could be read. */
  unknown: boolean
  title: string
  detail: string
}

/**
 * One column per day, time running down the vertical axis; each bar spans from–to on that scale
 * (睡眠: bed to wake; 运动: start to end).
 */
function ClockChart({
  label,
  caption,
  keys,
  days,
  lo,
  hi,
  ticks,
  tickLabel,
  lane,
  empty,
  plotHeight = 200,
}: {
  label: string
  caption: string
  keys: React.ReactNode
  days: ClockDay[]
  lo: number
  hi: number
  ticks: number[]
  tickLabel: (value: number) => string
  /** Label of the bottom lane for days with no time; omitted when the chart has none. */
  lane?: string
  empty: string
  /** Height of the chart without the bottom lane. */
  plotHeight?: number
}): React.ReactElement {
  const [ref, width] = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  const height = plotHeight + (lane ? 60 : 0)
  const plotBottom = height - PAD.bottom - (lane ? 26 : 0)
  const laneY = plotBottom + 16
  const plotWidth = Math.max(0, width - PAD.left - PAD.right)
  const band = plotWidth / days.length
  const barWidth = Math.max(3, Math.min(18, band - 8))
  const y = (v: number): number =>
    PAD.top + ((plotBottom - PAD.top) * (Math.min(hi, Math.max(lo, v)) - lo)) / (hi - lo)
  const active = hover === null ? null : days[hover]
  const tip: Tip | null =
    active && (active.bars.length || active.dot || active.unknown)
      ? { x: PAD.left + band * (hover! + 0.5), y: 54, title: active.title, detail: active.detail }
      : null
  const anything = days.some((day) => day.bars.length || day.dot || day.unknown)
  return (
    <figure className="diary-ledger-chart" aria-label={label}>
      <figcaption>
        <b>{label.split('，')[0]}</b>
        <span>{caption}</span>
        <span className="gap" />
        {keys}
      </figcaption>
      <div ref={ref} className="diary-ledger-chart-plot">
        {!anything ? (
          <p className="muted">{empty}</p>
        ) : (
          width > 0 && (
            <svg width={width} height={height} onMouseLeave={() => setHover(null)}>
              {ticks.map((v) => (
                <g key={v}>
                  <line className="grid" x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} />
                  <text className="axis" x={PAD.left - 8} y={y(v) + 4} textAnchor="end">
                    {tickLabel(v)}
                  </text>
                </g>
              ))}
              {lane && (
                <>
                  <line
                    className="grid lane"
                    x1={PAD.left}
                    x2={width - PAD.right}
                    y1={laneY}
                    y2={laneY}
                  />
                  <text className="axis" x={PAD.left - 8} y={laneY + 4} textAnchor="end">
                    {lane}
                  </text>
                </>
              )}
              {days.map((day, i) => {
                const left = PAD.left + band * i
                const center = left + band / 2
                return (
                  <g key={day.date} onMouseEnter={() => setHover(i)}>
                    {hover === i && (day.bars.length > 0 || day.dot || day.unknown) && (
                      <rect
                        className="hover-band"
                        x={left + 1}
                        y={PAD.top}
                        width={band - 2}
                        height={(lane ? laneY + 8 : plotBottom) - PAD.top}
                        rx={3}
                      />
                    )}
                    {day.bars.map((bar, index) => {
                      const w = bar.narrow ? Math.max(3, barWidth / 3) : barWidth
                      const x = center - w / 2
                      const top = y(bar.from)
                      const bottom = top + Math.max(3, y(bar.to) - top)
                      if (bar.open) {
                        // Three sides: the side with no time in the record stays open.
                        const [edge, far] = bar.open === 'from' ? [bottom, top] : [top, bottom]
                        return (
                          <path
                            key={index}
                            className={bar.className}
                            d={`M${x},${far} L${x},${edge} L${x + w},${edge} L${x + w},${far}`}
                          />
                        )
                      }
                      return (
                        <rect
                          key={index}
                          className={bar.className}
                          x={x}
                          y={top}
                          width={w}
                          height={bottom - top}
                          rx={2}
                        />
                      )
                    })}
                    {day.dot && lane && (
                      <circle className="series-1 dot" cx={center} cy={laneY} r={4} />
                    )}
                    {day.unknown && !day.bars.length && (
                      <text
                        className="axis"
                        x={center}
                        y={y((lo + hi) / 2) + 4}
                        textAnchor="middle"
                      >
                        ?
                      </text>
                    )}
                    <rect
                      className="hit"
                      x={left}
                      y={PAD.top}
                      width={band}
                      height={(lane ? laneY + 8 : plotBottom) - PAD.top}
                    />
                  </g>
                )
              })}
              {dateTicks(days.length, 5).map((i) => (
                <text
                  key={i}
                  className="axis"
                  x={PAD.left + band * (i + 0.5)}
                  y={height - 8}
                  textAnchor="middle"
                >
                  {short(days[i].date)}
                </text>
              ))}
            </svg>
          )
        )}
        <ChartTip tip={tip} width={width} />
      </div>
    </figure>
  )
}

/**
 * Each day's column runs from 20:00 the evening before to 20:00 that day, so a night sits at the
 * top and naps fall below it. Spans keep their order from the record: everything moves with the
 * first time written.
 */
const SLEEP_PIVOT = 20
/** How far an open-ended mark reaches when only one of its times is written. */
const MARK_HOURS = 1.5
/** Where a day's column ends (20:00 that day); sleep from then on is the next night's. */
const SLEEP_DAY_END = SLEEP_PIVOT + 24

function SleepChart({
  rows,
  today,
}: {
  rows: DiaryLedgerRow[]
  today: string
}): React.ReactElement {
  const written = byDay(rows, '睡眠')
  const about = (fuzzy: boolean, hours: number): string => `${fuzzy ? '约 ' : ''}${clock(hours)}`
  const days: ClockDay[] = lastDays(today, CLOCK_DAYS).map((date) => {
    const row = written.get(date)?.[0]
    const text = row?.cells['睡眠'] ?? ''
    const sleep = text ? parseSleep(text) : null
    const bars: ClockBar[] = []
    const parts: string[] = []
    if (sleep) {
      const first = Math.min(
        ...sleep.spans.map((span) => span.from),
        ...sleep.marks.map((mark) => mark.at),
      )
      const clockOfFirst = ((first % 24) + 24) % 24
      const shift = (clockOfFirst >= SLEEP_PIVOT ? clockOfFirst : clockOfFirst + 24) - first
      const events = [
        ...sleep.spans.map((span) => ({ at: span.from, span, mark: null })),
        ...sleep.marks.map((mark) => ({ at: mark.at, span: null, mark })),
      ].sort((a, b) => a.at - b.at)
      for (const { at: start, span, mark } of events) {
        const nextNight = start + shift >= SLEEP_DAY_END
        const note = nextNight ? '（算下一晚，没画在这天）' : ''
        if (span) {
          const kind = span.fuzzy ? 'series-1 vague' : 'series-1'
          if (!nextNight)
            bars.push({ from: span.from + shift, to: span.to + shift, className: kind })
          if (span.up !== null && !nextNight)
            bars.push({
              from: span.to + shift,
              to: span.up + shift,
              className: 'series-1 estimate',
              narrow: true,
            })
          parts.push(
            `${about(span.fuzzy, span.from)} 睡 → ${about(span.fuzzy, span.to)} 醒（${length(span.to - span.from)}）${span.up !== null ? `，${clock(span.up)} 起` : ''}${note}`,
          )
        } else if (mark) {
          const at = mark.at + shift
          if (!nextNight)
            bars.push(
              mark.kind === 'wake'
                ? { from: at - MARK_HOURS, to: at, className: 'series-1 vague', open: 'from' }
                : { from: at, to: at + MARK_HOURS, className: 'series-1 vague', open: 'to' },
            )
          parts.push(
            mark.kind === 'wake'
              ? `${about(mark.fuzzy, mark.at)} 醒，几点睡没写${note}`
              : `${about(mark.fuzzy, mark.at)} 睡，几点醒没写${note}`,
          )
        }
      }
    }
    return {
      date,
      bars,
      dot: false,
      unknown: Boolean(text) && !sleep,
      title: sleep
        ? `${dayLabel(date)} · ${sleep.hours ? `睡了 ${length(sleep.hours)}` : '睡了多久没法算'}`
        : `${dayLabel(date)} · 没认出几点睡、几点醒`,
      detail: [...parts, row ? `${sourceLabel(row)}「${text}」` : ''].filter(Boolean).join('\n'),
    }
  })
  // 22:00–10:00 unless the records reach further; a long day is labelled every 4 hours.
  const reach = days.flatMap((day) => day.bars.flatMap((bar) => [bar.from, bar.to]))
  const wide = Math.max(...reach, 34) - Math.min(...reach, 22) > 16
  const step = wide ? 4 : 2
  const lo = Math.floor(Math.min(...reach, 22) / step) * step
  const hi = Math.ceil(Math.max(...reach, 34) / step) * step
  const ticks: number[] = []
  for (let v = lo; v <= hi; v += step) ticks.push(v)
  return (
    <ClockChart
      label={`睡眠，近 ${CLOCK_DAYS} 天`}
      caption={`近 ${CLOCK_DAYS} 天 · 夜里和白天几点睡、几点醒`}
      keys={
        <>
          <span className="key">
            <i className="series-1" />
            睡着
          </span>
          <span className="key">
            <i className="series-1 vague" />
            时间是大概的 / 只记了一头
          </span>
          <span className="key">
            <i className="series-1 estimate narrow" />
            醒了还没起
          </span>
          <span>？= 写了但没认出时间</span>
        </>
      }
      days={days}
      lo={lo}
      hi={hi}
      ticks={ticks}
      tickLabel={(v) => clock(v)}
      empty={`近 ${CLOCK_DAYS} 天还没有睡眠记录。`}
      plotHeight={wide ? 260 : 200}
    />
  )
}

function ExerciseChart({
  rows,
  today,
}: {
  rows: DiaryLedgerRow[]
  today: string
}): React.ReactElement {
  const written = byDay(rows, '运动')
  const days: ClockDay[] = lastDays(today, CLOCK_DAYS).map((date) => {
    const dayRows = written.get(date) ?? []
    const sessions = dayRows.flatMap((row) => parseExercise(row.cells['运动']))
    const bars = sessions.flatMap((session) =>
      session.start === null
        ? []
        : [
            {
              from: session.start,
              to: session.start + session.minutes / 60,
              className: session.exact ? 'series-1' : 'series-1 estimate',
            },
          ],
    )
    const described = sessions.map((session) =>
      session.start === null
        ? `没写几点${session.minutes ? `，${length(session.minutes / 60)}` : ''}`
        : session.exact
          ? `${clock(session.start)} 起 ${length(session.minutes / 60)}`
          : `约 ${clock(session.start)}${session.minutes === EXERCISE_DEFAULT_MINUTES && !/分|小时|钟头|min|h/i.test(session.text) ? '，时长没写，按 30 分钟画' : `，${length(session.minutes / 60)}`}`,
    )
    return {
      date,
      bars,
      dot: sessions.some((session) => session.start === null),
      unknown: false,
      title: `${dayLabel(date)} · ${described.join('；')}`,
      detail: dayRows.map((row) => `${sourceLabel(row)}「${row.cells['运动']}」`).join('；'),
    }
  })
  return (
    <ClockChart
      label={`运动，近 ${CLOCK_DAYS} 天`}
      caption={`近 ${CLOCK_DAYS} 天 · 几点开始、练了多久`}
      keys={
        <>
          <span className="key">
            <i className="series-1" />
            写了钟点和时长
          </span>
          <span className="key">
            <i className="series-1 estimate" />
            按「早上/晚上」估的
          </span>
          <span className="key">
            <i className="series-1 round" />
            没写几点
          </span>
        </>
      }
      days={days}
      lo={6}
      hi={24}
      ticks={[6, 9, 12, 15, 18, 21, 24]}
      tickLabel={(v) => `${v}:00`}
      lane="没写几点"
      empty={`近 ${CLOCK_DAYS} 天还没有运动记录。`}
    />
  )
}

/** Activity calendar of 大便 counts, one column per week, Monday on top. */
function BowelHeatmap({
  rows,
  today,
}: {
  rows: DiaryLedgerRow[]
  today: string
}): React.ReactElement {
  const [hover, setHover] = useState<{ date: string; x: number; y: number } | null>(null)
  const [ref, width] = useWidth()
  const written = byDay(rows, '大便')
  const todayIndex = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7
  const count = (BOWEL_WEEKS - 1) * 7 + todayIndex + 1
  const first = shiftDate(today, -(count - 1))
  const cells = Array.from({ length: count }, (_, i) => {
    const date = shiftDate(first, i)
    const dayRows = written.get(date) ?? []
    const counts = dayRows.map((row) => parseBowel(row.cells['大便']) ?? 0)
    return { date, rows: dayRows, count: dayRows.length ? Math.max(...counts) : null }
  })
  const recorded = cells.filter((cell) => cell.count !== null).length
  const months = cells.flatMap((cell, i) =>
    cell.date.endsWith('-01') || (i === 0 && Number(cell.date.slice(8)) <= 7)
      ? [{ column: Math.floor(i / 7), label: `${Number(cell.date.slice(5, 7))}月` }]
      : [],
  )
  const active = hover ? cells.find((cell) => cell.date === hover.date) : undefined
  const tip: Tip | null =
    active && hover
      ? {
          x: hover.x,
          y: hover.y + 30,
          title: `${dayLabel(active.date)} · ${active.count === null ? '没写' : `${active.count} 次`}`,
          detail: active.rows
            .map((row) => `${sourceLabel(row)}「${row.cells['大便']}」`)
            .join('；'),
        }
      : null
  return (
    <figure className="diary-ledger-chart" aria-label={`大便，近 ${BOWEL_WEEKS} 周`}>
      <figcaption>
        <b>大便</b>
        <span>
          近 {BOWEL_WEEKS} 周 · 每天几次 · 记了 {recorded} 天
        </span>
        <span className="gap" />
      </figcaption>
      <div ref={ref} className="diary-ledger-chart-plot diary-ledger-heat">
        <div className="weekday" aria-hidden="true">
          {['一', '', '三', '', '五', '', '日'].map((name, i) => (
            <span key={i}>{name}</span>
          ))}
        </div>
        <div>
          <div
            className="months"
            aria-hidden="true"
            style={{ gridTemplateColumns: `repeat(${BOWEL_WEEKS}, 14px)` }}
          >
            {months.map((month) => (
              <span key={month.column} style={{ gridColumn: `${month.column + 1} / span 3` }}>
                {month.label}
              </span>
            ))}
          </div>
          <div
            className="cells"
            style={{ gridTemplateColumns: `repeat(${BOWEL_WEEKS}, 14px)` }}
            onMouseLeave={() => setHover(null)}
          >
            {cells.map((cell, i) => (
              <i
                key={cell.date}
                role="img"
                aria-label={`${cell.date} ${cell.count === null ? '没写' : `${cell.count} 次`}`}
                className={`heat ${cell.count === null ? 'none' : `level-${Math.min(4, cell.count)}`}${hover?.date === cell.date ? ' on' : ''}`}
                style={{ gridColumn: Math.floor(i / 7) + 1, gridRow: (i % 7) + 1 }}
                onMouseEnter={(event) => {
                  const box = event.currentTarget.getBoundingClientRect()
                  const plot = ref.current?.getBoundingClientRect()
                  if (plot)
                    setHover({ date: cell.date, x: box.right - plot.left, y: box.top - plot.top })
                }}
              />
            ))}
          </div>
        </div>
        <ChartTip tip={tip} width={width} />
      </div>
      <div className="diary-ledger-heat-legend">
        0 次
        {[0, 1, 2, 3, 4].map((level) => (
          <i key={level} className={`heat level-${level}`} />
        ))}
        4 次及以上
        <i className="heat none" />
        没写
      </div>
    </figure>
  )
}

/**
 * 财务 / 健康 (mockup v3, v5 for the folded details and the 健康 charts): the diary's header lines for these fields read live, plus the page's own
 * record file in My Space's root. 记一条 only appends to that file; changing or removing a record
 * happens in the file, and changing a diary value happens in the diary.
 */
export function DiaryLedgerView({
  kind,
  workspacePath,
  timezone,
  diaries,
  today,
  revision,
  openFile,
}: {
  kind: DiaryLedgerKind
  workspacePath: string
  timezone?: string
  diaries: Array<{ path: string; year: string; month: string; day: string }>
  /** YYYY-MM-DD in the diary's timezone. */
  today: string
  revision: number
  openFile: (file: { path: string; name: string }) => void
}): React.ReactElement {
  const [diaryRows, setDiaryRows] = useState<DiaryLedgerRow[] | null>(null)
  const [own, setOwn] = useState<{
    rows: DiaryLedgerRow[]
    unreadable: number
    content: string
  } | null>(null)
  const mind = kind.title === '心理'
  const [error, setError] = useState('')
  const [ownRevision, setOwnRevision] = useState(0)
  const [date, setDate] = useState(today)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [fresh, setFresh] = useState('')
  /** Oldest day the details show; null while they are folded. Resets when the page is left. */
  const [shownFrom, setShownFrom] = useState<string | null>(null)
  const recordPath = `${workspacePath}/${kind.file}`
  const recent = diaries.slice(0, LEDGER_DIARY_LIMIT)
  const key = recent.map((file) => file.path).join('\n')
  const extracted = useDiaryDietExtract({
    enabled: kind.title === '饮食',
    workspacePath,
    diaries,
    today,
    revision,
  })
  useEffect(() => setDate(today), [today])
  useEffect(() => {
    let alive = true
    void Promise.all(
      recent.map(async (file) => {
        const result = await window.cclinkStudio.fs.readFile(file.path)
        return parseDiaryRows(
          result.encoding === 'utf-8' ? result.content : '',
          `${file.year}-${file.month}-${file.day}`,
          kind.fields,
        )
      }),
    )
      .then((items) => {
        if (alive) setDiaryRows(items.flat())
      })
      .catch((e) => {
        if (alive) setError(String(e))
      })
    return () => {
      alive = false
    }
    // `key` stands for the diary list.
  }, [key, revision, kind])
  useEffect(() => {
    let alive = true
    void readRecordFile(workspacePath, kind.file)
      .then((content) => {
        if (alive) setOwn({ ...parseRecordFile(content, kind.fields), content })
      })
      .catch((e) => {
        if (alive) setError(String(e))
      })
    return () => {
      alive = false
    }
  }, [workspacePath, revision, ownRevision, kind])
  useEffect(() => {
    if (!fresh) return
    const timer = window.setTimeout(() => setFresh(''), 2000)
    return () => window.clearTimeout(timer)
  }, [fresh])
  const add = async (): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      const session = editorSessionState(useEditorStore.getState().files, recordPath)
      if (session.dirty || session.conflict)
        throw Error(`${kind.file} 在编辑器里有未保存的修改，先保存再记`)
      // Read again right before writing: the file may have changed since the page loaded.
      const content = await readRecordFile(workspacePath, kind.file)
      // 心理's separate inputs (分 / 词 / 因为) are written back as one diary-style 心情 value.
      const values = mind
        ? {
            心情: composeMood(draft['心情分'] ?? '', draft['情绪词'] ?? '', draft['因为'] ?? ''),
            精力: draft['精力'] ?? '',
          }
        : draft
      await window.cclinkStudio.fs.writeFile(
        recordPath,
        appendRecord(content.trim() ? content : recordTemplate(kind), kind, date, values),
      )
      if (useEditorStore.getState().files[recordPath])
        await useEditorStore.getState().checkExternalChange(recordPath)
      setDraft({})
      setFresh(date)
      // Unfold far enough, in whole weeks back from today, to show the new row.
      if (!shownFrom || date < shownFrom) {
        const back = Math.max(0, Math.round((Date.parse(today) - Date.parse(date)) / 86400000))
        setShownFrom(shiftDate(today, -(Math.floor(back / 7) * 7 + 6)))
      }
      setOwnRevision((value) => value + 1)
    } catch (e) {
      setError(`没记上：${String(e)}`)
    } finally {
      setSaving(false)
    }
  }
  const openDay = (diaryDate: string): void => {
    useDiaryCalendar.getState().select(diaryDate)
    useDiaryNavigation.getState().setPage('日记')
  }
  const openRecords = (): void =>
    void (async () => {
      // Opening the record file before the first record creates it with an empty table.
      const entries = await window.cclinkStudio.fs.readDir(workspacePath)
      if (!entries.some((item) => item.name === kind.file && item.type === 'file')) {
        await window.cclinkStudio.fs.writeFile(recordPath, recordTemplate(kind))
        setOwnRevision((value) => value + 1)
      }
      openFile({ path: recordPath, name: kind.file })
    })().catch((e) => setError(String(e)))
  const rows =
    diaryRows && own ? mergeRows(withExtracted(diaryRows, extracted.rows), own.rows) : null
  /** One more week of details; weeks with nothing in them are skipped. */
  const nextWeek = (from: string | null): string => {
    let next = shiftDate(from ?? shiftDate(today, 1), -7)
    while (
      rows &&
      !rows.some((row) => row.date >= next && (!from || row.date < from)) &&
      rows.some((row) => row.date < next)
    )
      next = shiftDate(next, -7)
    return next
  }
  const shown = rows && shownFrom ? rows.filter((row) => row.date >= shownFrom) : []
  const more = Boolean(rows && shownFrom && rows.some((row) => row.date < shownFrom))
  const inputs: Array<{
    key: string
    label?: string
    placeholder: string
    className?: string
  }> = mind
    ? [
        { key: '心情分', placeholder: '心情 0–10', className: 'narrow' },
        { key: '情绪词', placeholder: '情绪词', className: 'narrow' },
        { key: '精力', placeholder: '精力 1–5', className: 'narrow' },
        { key: '因为', placeholder: '因为什么（可空）' },
      ]
    : kind.fields.map((field) => ({
        key: field,
        label: field,
        placeholder: field === '饮食' ? '早鸡蛋牛奶，午外卖，晚炒娃娃菜；柚子半个' : field,
        className: field === '体重' || field === '大便' ? 'narrow' : undefined,
      }))
  const canAdd =
    /^\d{4}-\d{2}-\d{2}$/.test(date) && inputs.some((input) => draft[input.key]?.trim())
  const openSource = (row: DiaryLedgerRow): void =>
    row.source.kind === 'diary' ? openDay(row.source.diaryDate) : openRecords()
  return (
    <div className="diary-ledger" aria-label={kind.title}>
      <header className="diary-ledger-head">
        <h2>{kind.title}</h2>
        <span className="muted">
          日记{kind.title === '饮食' ? '里' : '开头'}的{kind.fields.join('、')} + 自己记的
        </span>
        {mind && (
          <span
            className="diary-mind-private"
            title="我的空间同步只上传日记和计划目录；定时任务读取它会被拒绝。日记开头的心情、精力两行随日记同步。"
          >
            {kind.file} 只在本机 · 不同步 · 定时任务不读
          </span>
        )}
        <span className="gap" />
        <button type="button" className="diary-link" onClick={openRecords}>
          打开记录文件 {kind.file} ›
        </button>
      </header>
      <form
        className="diary-ledger-add"
        aria-label="记一条"
        onSubmit={(event) => {
          event.preventDefault()
          if (canAdd && !saving) void add()
        }}
      >
        <input
          type="date"
          aria-label="日期"
          value={date}
          max={today}
          onChange={(event) => setDate(event.target.value)}
        />
        {inputs.map((input) => (
          <input
            key={input.key}
            aria-label={input.label ?? input.placeholder}
            placeholder={input.placeholder}
            className={input.className}
            value={draft[input.key] ?? ''}
            onChange={(event) => setDraft({ ...draft, [input.key]: event.target.value })}
          />
        ))}
        <button type="submit" className="primary" disabled={!canAdd || saving}>
          {saving ? '正在记…' : '记一条'}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {own && own.unreadable > 0 && (
        <p role="status" className="muted">
          {kind.file} 有 {own.unreadable} 行没读出来，
          <button type="button" className="diary-link" onClick={openRecords}>
            打开文件查看
          </button>
        </p>
      )}
      {!rows && !error && (
        <p className="muted" role="status">
          正在读取…
        </p>
      )}
      {rows &&
        own &&
        (mind ? (
          <MindSections
            rows={rows}
            recordContent={own.content}
            workspacePath={workspacePath}
            diaries={recent}
            today={today}
            revision={revision}
            onRecordChanged={() => setOwnRevision((value) => value + 1)}
            openSource={openSource}
          />
        ) : kind.title === '健康' ? (
          <>
            <WeightChart rows={rows} today={today} />
            <SleepChart rows={rows} today={today} />
            <ExerciseChart rows={rows} today={today} />
            <BowelHeatmap rows={rows} today={today} />
          </>
        ) : kind.title === '饮食' ? (
          <DietSections
            rows={rows}
            workspacePath={workspacePath}
            timezone={timezone}
            today={today}
            openSource={openSource}
          />
        ) : (
          <MoneyChart rows={rows} today={today} />
        ))}
      {extracted.pending > 0 && (
        <p className="muted" role="status">
          AI 正在从日记正文里找饮食，还有 {extracted.pending} 篇…
        </p>
      )}
      {extracted.error && (
        <p className="muted">
          没能从日记正文提取饮食：{extracted.error}{' '}
          <button type="button" className="diary-link" onClick={extracted.retry}>
            再试提取
          </button>
        </p>
      )}
      {rows && !rows.length && !extracted.pending && (
        <p className="muted">
          还没有{kind.fields.join('、')}记录。在上面记一条，或在日记开头对应的行里填写。
        </p>
      )}
      {rows && rows.length > 0 && !shownFrom && (
        <div className="diary-ledger-fold">
          <button type="button" onClick={() => setShownFrom(nextWeek(null))}>
            ▸ 明细 · 共 {rows.length} 条，展开最近一周
          </button>
        </div>
      )}
      {rows && shownFrom && (
        <table className="diary-ledger-table" aria-label="明细">
          <thead>
            <tr>
              <th scope="col">日期</th>
              {kind.fields.map((field) => (
                <th key={field} scope="col">
                  {field}
                </th>
              ))}
              <th scope="col">来源</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row, index) => (
              <tr
                key={`${row.date}:${sourceLabel(row)}:${index}`}
                className={row.source.kind === 'own' && row.date === fresh ? 'fresh' : undefined}
              >
                <th scope="row">{dayLabel(row.date)}</th>
                {kind.fields.map((field) => (
                  <td key={field} className={row.cells[field] ? undefined : 'empty'}>
                    {row.cells[field] ?? '—'}
                  </td>
                ))}
                <td className="source">
                  <button
                    type="button"
                    className={`diary-ledger-tag ${row.source.kind}`}
                    title={row.source.kind === 'own' ? `打开 ${kind.file}` : '打开这篇日记'}
                    onClick={() => openSource(row)}
                  >
                    {sourceLabel(row)}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows && shownFrom && (
        <div className="diary-ledger-fold">
          {more && (
            <button type="button" onClick={() => setShownFrom(nextWeek(shownFrom))}>
              ▾ 再展开一周（到 {short(nextWeek(shownFrom))}）
            </button>
          )}
          <button type="button" className="quiet" onClick={() => setShownFrom(null)}>
            收起
          </button>
          <span className="muted">
            已显示 {short(shownFrom)} 以来 · {shown.length} 条 / 共 {rows.length} 条
          </span>
        </div>
      )}
      {kind.title === '饮食' && (
        <FoodPurchases
          workspacePath={workspacePath}
          today={today}
          revision={revision}
          openFile={openFile}
        />
      )}
    </div>
  )
}
