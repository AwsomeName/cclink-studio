import { defaultDiaryTimezone, type DietToday } from '../space-host/records'
import { spaceServices } from '../space-host/services'
import { useEffect, useState } from 'react'
import {
  byDay,
  ChartTip,
  dateTicks,
  dayLabel,
  lastDays,
  short,
  sourceLabel,
  useWidth,
  type Tip,
} from './diary-ledger-chart'
import { shiftDate, type DiaryLedgerRow } from './diary-ledger'
import { parseDiet } from './diary-diet'

const DAYS = 30
const QUOTES_SHOWN = 5

const monthDay = (day: string): string => `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8))} 日`
const stripPickPrefix = (pick: string): string => pick.replace(/^怎么挑[：:\s]*/, '')

/** Section 2: seasonal fruit & vegetable recommendations for today (no web, no prices). */
function TodayBuyCard({
  workspacePath,
  timezone,
  today,
}: {
  workspacePath: string
  timezone: string
  today: string
}): React.ReactElement {
  const [state, setState] = useState<DietToday | null>(null)
  const [generating, setGenerating] = useState(false)

  useEffect(() => {
    let alive = true
    setGenerating(false)
    void (async () => {
      const current = await spaceServices.diet.getToday({ workspacePath })
      if (!alive) return
      if (!current.success) {
        setState({ day: today, timezone, recommendation: null, error: current.error })
        return
      }
      setState(current.data)
      if (!spaceServices.isolated && !current.data.recommendation && !current.data.error) {
        setGenerating(true)
        const next = await spaceServices.diet.recommend({ workspacePath, refresh: false })
        if (!alive) return
        setGenerating(false)
        setState(
          next.success
            ? next.data
            : {
                day: current.data.day,
                timezone: current.data.timezone,
                recommendation: null,
                error: next.error,
              },
        )
      }
    })().catch((e) => {
      if (alive) {
        setGenerating(false)
        setState((prev) => ({
          day: prev?.day ?? today,
          timezone: prev?.timezone ?? timezone,
          recommendation: prev?.recommendation ?? null,
          error: e instanceof Error ? e.message : String(e),
        }))
      }
    })
    return () => {
      alive = false
    }
  }, [workspacePath, today, timezone])

  const requestRecommend = async (refresh: boolean): Promise<void> => {
    setGenerating(true)
    try {
      const result = await spaceServices.diet.recommend({ workspacePath, refresh })
      setState((prev) =>
        result.success
          ? result.data
          : {
              day: prev?.day ?? today,
              timezone: prev?.timezone ?? timezone,
              recommendation: prev?.recommendation ?? null,
              error: result.error,
            },
      )
    } catch (e) {
      setState((prev) => ({
        day: prev?.day ?? today,
        timezone: prev?.timezone ?? timezone,
        recommendation: prev?.recommendation ?? null,
        error: e instanceof Error ? e.message : String(e),
      }))
    } finally {
      setGenerating(false)
    }
  }

  const day = state?.day ?? today
  const tz = state?.timezone ?? timezone
  const recommendation = state?.recommendation ?? null
  const error = state?.error

  return (
    <section className="diary-ledger-chart diary-diet-buy" aria-label="今天可以买">
      <header className="diary-diet-buy-head">
        <b>今天可以买</b>
        <span>
          AI 按 {tz} 和 {monthDay(day)} 的时令推荐，没有查价格
        </span>
        <span className="gap" />
        {spaceServices.isolated && !recommendation && !error && (
          <button type="button" disabled={generating} onClick={() => void requestRecommend(true)}>
            生成推荐
          </button>
        )}
        {recommendation && (
          <button type="button" disabled={generating} onClick={() => void requestRecommend(true)}>
            换一批
          </button>
        )}
      </header>
      {generating && (
        <p className="muted" role="status">
          正在想今天买什么…
        </p>
      )}
      {!generating && error && (
        <div className="diary-diet-error">
          <p role="alert">{error}</p>
          <button type="button" onClick={() => void requestRecommend(Boolean(recommendation))}>
            再试一次
          </button>
        </div>
      )}
      {recommendation && (
        <ul className="diary-diet-items">
          {recommendation.items.map((item) => (
            <li key={`${item.kind}:${item.name}`}>
              <span className={`diary-diet-kind ${item.kind === '水果' ? 'fruit' : 'veg'}`}>
                {item.kind}
              </span>
              <b className="name">{item.name}</b>
              <span className="reason">{item.reason}</span>
              <span className="pick">怎么挑：{stripPickPrefix(item.pick)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

type LaneId = 'fruits' | 'vegetables' | 'proteins' | 'eatenOut'
interface CellStatus {
  state: 'ate' | 'unmentioned' | 'none'
  text: '吃了' | '没提到' | '没写'
  items: string[]
}
const LANES: ReadonlyArray<{ id: LaneId; label: string }> = [
  { id: 'fruits', label: '水果' },
  { id: 'vegetables', label: '蔬菜' },
  { id: 'proteins', label: '肉蛋奶豆' },
  { id: 'eatenOut', label: '外卖外食' },
]

/** Section 3: 4 × 30 grid of what was eaten over the last 30 days. */
function DietMatrixChart({
  rows,
  today,
}: {
  rows: DiaryLedgerRow[]
  today: string
}): React.ReactElement {
  const [ref, width] = useWidth()
  const [activeCell, setActiveCell] = useState<{
    date: string
    lane: LaneId
    x: number
    y: number
  } | null>(null)
  const written = byDay(rows, '饮食')
  const days = lastDays(today, DAYS).map((date) => {
    const dayRows = (written.get(date) ?? []).filter((row) => row.cells['饮食']?.trim())
    const fruits = new Set<string>()
    const vegetables = new Set<string>()
    const proteins = new Set<string>()
    let eatenOut = false
    for (const row of dayRows) {
      const parsed = parseDiet(row.cells['饮食'])
      for (const name of parsed.fruits) fruits.add(name)
      for (const name of parsed.vegetables) vegetables.add(name)
      for (const name of parsed.proteins) proteins.add(name)
      if (parsed.eatenOut) eatenOut = true
    }
    return {
      date,
      hasRecord: dayRows.length > 0,
      fruits: [...fruits],
      vegetables: [...vegetables],
      proteins: [...proteins],
      eatenOut,
      quotes: dayRows.map((row) => `${sourceLabel(row)}「${row.cells['饮食']}」`),
    }
  })

  const recorded = days.filter((day) => day.hasRecord).length
  const fruitDays = days.filter((day) => day.fruits.length > 0).length
  const vegDays = days.filter((day) => day.vegetables.length > 0).length
  const proteinDays = days.filter((day) => day.proteins.length > 0).length
  const outDays = days.filter((day) => day.eatenOut).length

  const summary = [
    `水果 ${fruitDays} 天`,
    `蔬菜 ${vegDays} 天`,
    `肉蛋奶豆 ${proteinDays} 天`,
    `外卖外食 ${outDays} 天`,
  ].join(' · ')

  const cellStatus = (day: (typeof days)[number], lane: LaneId): CellStatus => {
    if (!day.hasRecord) return { state: 'none', text: '没写', items: [] }
    const items =
      lane === 'fruits'
        ? day.fruits
        : lane === 'vegetables'
          ? day.vegetables
          : lane === 'proteins'
            ? day.proteins
            : []
    const ate = lane === 'eatenOut' ? day.eatenOut : items.length > 0
    return ate
      ? { state: 'ate', text: '吃了', items }
      : { state: 'unmentioned', text: '没提到', items: [] }
  }

  const activeDay = activeCell ? days.find((day) => day.date === activeCell.date) : undefined
  const activeLane = activeCell ? LANES.find((lane) => lane.id === activeCell.lane) : undefined
  const activeInfo = activeDay && activeLane ? cellStatus(activeDay, activeLane.id) : null
  const tip: Tip | null =
    activeCell && activeDay && activeLane && activeInfo
      ? {
          x: activeCell.x,
          y: activeCell.y + 30,
          title: `${dayLabel(activeDay.date)} · ${activeLane.label} · ${activeInfo.text}${
            activeInfo.items.length ? `（${activeInfo.items.join('、')}）` : ''
          }`,
          detail: activeDay.hasRecord ? activeDay.quotes.join('；') : '这天没有写饮食记录',
        }
      : null

  const showAt = (target: HTMLElement, date: string, lane: LaneId): void => {
    const box = target.getBoundingClientRect()
    const plot = ref.current?.getBoundingClientRect()
    if (plot) {
      setActiveCell({
        date,
        lane,
        x: box.left - plot.left + box.width / 2,
        y: box.top - plot.top,
      })
    }
  }

  return (
    <figure className="diary-ledger-chart" aria-label={`近 ${DAYS} 天吃了什么`}>
      <figcaption>
        <b>近 {DAYS} 天吃了什么</b>
        <span>
          记了 {recorded} 天：{summary}
        </span>
      </figcaption>
      <div ref={ref} className="diary-ledger-chart-plot" onMouseLeave={() => setActiveCell(null)}>
        <div className="diary-diet-matrix">
          {LANES.map((lane) => (
            <div key={lane.id} className="diary-diet-row">
              <span className="diary-diet-lane">{lane.label}</span>
              {days.map((day) => {
                const info = cellStatus(day, lane.id)
                const isOn = activeCell?.date === day.date && activeCell?.lane === lane.id
                return (
                  <i
                    key={`${lane.id}:${day.date}`}
                    role="img"
                    aria-label={`${day.date} ${lane.label} ${info.text}`}
                    className={`diet-cell ${info.state}${isOn ? ' on' : ''}`}
                    onMouseEnter={(event) => showAt(event.currentTarget, day.date, lane.id)}
                  />
                )
              })}
            </div>
          ))}
        </div>
        <div className="diary-diet-dates" aria-hidden="true">
          {dateTicks(DAYS, 5).map((i) => (
            <span
              key={i}
              style={
                i === DAYS - 1
                  ? { gridColumn: `${DAYS - 1} / ${DAYS + 2}`, textAlign: 'right' }
                  : { gridColumn: `${Math.max(2, i + 1)} / span 3` }
              }
            >
              {short(days[i].date)}
            </span>
          ))}
        </div>
        <ChartTip tip={tip} width={width} />
      </div>
      <div className="diary-ledger-heat-legend diary-diet-legend">
        <span className="key">
          <i className="diet-cell ate" aria-hidden="true" />
          吃了
        </span>
        <span className="key">
          <i className="diet-cell unmentioned" aria-hidden="true" />
          写了饮食但没提到
        </span>
        <span className="key">
          <i className="diet-cell none" aria-hidden="true" />
          没写
        </span>
      </div>
    </figure>
  )
}

/** Section 4: recognized foods in the last 30 days counted by distinct days, with quotes. */
function FrequentFoods({
  rows,
  today,
  openSource,
}: {
  rows: DiaryLedgerRow[]
  today: string
  openSource: (row: DiaryLedgerRow) => void
}): React.ReactElement {
  const start = shiftDate(today, -(DAYS - 1))
  const inWindow = rows.filter(
    (row) => row.date >= start && row.date <= today && row.cells['饮食']?.trim(),
  )
  const parsedRows = inWindow.map((row) => {
    const parsed = parseDiet(row.cells['饮食'])
    return {
      row,
      foods: new Set([...parsed.fruits, ...parsed.vegetables, ...parsed.proteins]),
    }
  })

  const daysByFood = new Map<string, Set<string>>()
  for (const entry of parsedRows) {
    for (const food of entry.foods) {
      const set = daysByFood.get(food)
      if (set) set.add(entry.row.date)
      else daysByFood.set(food, new Set([entry.row.date]))
    }
  }
  const foods = [...daysByFood.entries()]
    .map(([name, set]) => [name, set.size] as const)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))

  const [picked, setPicked] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  const current = picked && daysByFood.has(picked) ? picked : (foods[0]?.[0] ?? null)
  const matching = current ? parsedRows.filter((entry) => entry.foods.has(current)) : []
  const shown = all ? matching : matching.slice(0, QUOTES_SHOWN)

  return (
    <figure className="diary-ledger-chart" aria-label="常吃的">
      <figcaption>
        <b>常吃的</b>
        <span>近 {DAYS} 天 · 按天数从多到少（同一天多次只算一天）</span>
      </figcaption>
      {!foods.length ? (
        <p className="muted">
          近 {DAYS} 天还没有认出具体食物，比如「早鸡蛋牛奶，午外卖，晚炒娃娃菜」。
        </p>
      ) : (
        <>
          <div className="diary-mind-chips" role="group" aria-label="常吃的食物">
            {foods.map(([name, n]) => (
              <button
                key={name}
                type="button"
                aria-pressed={name === current}
                className={name === current ? 'on' : undefined}
                onClick={() => {
                  setPicked(name)
                  setAll(false)
                }}
              >
                {name}
                <b>{n}</b>
              </button>
            ))}
          </div>
          <ul className="diary-mind-quotes" aria-label={`吃了「${current}」的日子`}>
            {shown.map(({ row }, index) => (
              <li key={`${row.date}:${sourceLabel(row)}:${index}`}>
                <span className="date">{dayLabel(row.date)}</span>
                <span className="text">「{row.cells['饮食']}」</span>
                <button
                  type="button"
                  className={`diary-ledger-tag ${row.source.kind}`}
                  onClick={() => openSource(row)}
                >
                  {sourceLabel(row)}
                </button>
              </li>
            ))}
          </ul>
          {matching.length > QUOTES_SHOWN && (
            <button type="button" className="diary-link" onClick={() => setAll(!all)}>
              {all ? '收起' : `再显示 ${matching.length - QUOTES_SHOWN} 条 ›`}
            </button>
          )}
        </>
      )}
    </figure>
  )
}

/** Everything between 记一条 and 明细 on the 饮食 page. */
export function DietSections({
  rows,
  workspacePath,
  timezone = defaultDiaryTimezone,
  today,
  openSource,
}: {
  rows: DiaryLedgerRow[]
  workspacePath: string
  timezone?: string
  today: string
  openSource: (row: DiaryLedgerRow) => void
}): React.ReactElement {
  return (
    <>
      <TodayBuyCard workspacePath={workspacePath} timezone={timezone} today={today} />
      <DietMatrixChart rows={rows} today={today} />
      <FrequentFoods rows={rows} today={today} openSource={openSource} />
    </>
  )
}
