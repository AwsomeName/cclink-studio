import { useEffect, useState } from 'react'
import { editorSessionState } from '../editor-save-target'
import { useEditorStore } from '../../stores/editor-store'
import { askAi } from './diary-ai'
import {
  ChartTip,
  dayLabel,
  dateTicks,
  lastDays,
  PAD,
  readRecordFile,
  short,
  sourceLabel,
  useWidth,
  type Tip,
} from './diary-ledger-chart'
import {
  mergeRows,
  parseDiaryRows,
  parseRecordFile,
  parseSleep,
  shiftDate,
  healthLedger,
  type DiaryLedgerRow,
} from './diary-ledger'
import {
  appendThought,
  mindLedger,
  mindTemplate,
  parseEnergy,
  parseMood,
  parseThoughts,
  thoughtPrompt,
  THOUGHT_COLUMNS,
  type ThoughtColumn,
  type ThoughtRecord,
} from './diary-mind'

const DAYS = 30
/** About the 120 diaries the page reads, like 健康's heatmap. */
const MOOD_WEEKS = 18
const WORDS_SHOWN = 5

/** Rows by day for one field; rows arrive own records first, so [0] is the one drawn. */
function firstByDay(rows: DiaryLedgerRow[], field: string): Map<string, DiaryLedgerRow> {
  const days = new Map<string, DiaryLedgerRow>()
  for (const row of rows) if (row.cells[field] && !days.has(row.date)) days.set(row.date, row)
  return days
}

/** 睡眠 as the 健康 page reads it: the diary header lines plus 健康.md. */
function useSleepRows(
  workspacePath: string,
  diaries: Array<{ path: string; year: string; month: string; day: string }>,
  revision: number,
): DiaryLedgerRow[] | null {
  const [rows, setRows] = useState<DiaryLedgerRow[] | null>(null)
  const key = diaries.map((file) => file.path).join('\n')
  useEffect(() => {
    let alive = true
    void Promise.all([
      ...diaries.map(async (file) => {
        const result = await window.cclinkStudio.fs.readFile(file.path)
        return parseDiaryRows(
          result.encoding === 'utf-8' ? result.content : '',
          `${file.year}-${file.month}-${file.day}`,
          ['睡眠'],
        )
      }),
    ])
      .then(async (items) => {
        const own = parseRecordFile(await readRecordFile(workspacePath, healthLedger.file), [
          '睡眠',
        ])
        if (alive) setRows(mergeRows(items.flat(), own.rows))
      })
      .catch(() => {
        if (alive) setRows([])
      })
    return () => {
      alive = false
    }
    // `key` stands for the diary list.
  }, [key, workspacePath, revision])
  return rows
}

const HEIGHT = 250
const ENERGY = { top: 12, bottom: 92 }
const SLEEP = { top: 118, bottom: 210, max: 10 }

/** 精力 per day over the sleep that ended that morning (the 健康 page's night of the day before). */
function EnergySleepChart({
  rows,
  sleepRows,
  today,
}: {
  rows: DiaryLedgerRow[]
  sleepRows: DiaryLedgerRow[]
  today: string
}): React.ReactElement {
  const [ref, width] = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  const energyRows = firstByDay(rows, '精力')
  const sleepByNight = firstByDay(sleepRows, '睡眠')
  const days = lastDays(today, DAYS).map((date) => {
    const energyRow = energyRows.get(date)
    const sleepRow = sleepByNight.get(shiftDate(date, -1))
    const night = sleepRow ? parseSleep(sleepRow.cells['睡眠']) : null
    return {
      date,
      energy: energyRow ? parseEnergy(energyRow.cells['精力']) : null,
      energyRow,
      hours: night?.hours ?? null,
      sleepRow,
    }
  })
  const left = PAD.left + 20
  const band = Math.max(0, width - left - PAD.right) / DAYS
  const cx = (i: number): number => left + band * (i + 0.5)
  const ey = (v: number): number => ENERGY.bottom - ((v - 1) * (ENERGY.bottom - ENERGY.top)) / 4
  const sy = (h: number): number =>
    SLEEP.bottom - (Math.min(h, SLEEP.max) * (SLEEP.bottom - SLEEP.top)) / SLEEP.max
  // Lines join consecutive days only; a day without a number breaks the line.
  const segments: Array<Array<[number, number]>> = []
  let current: Array<[number, number]> = []
  days.forEach((day, i) => {
    if (day.energy === null) {
      if (current.length) segments.push(current)
      current = []
    } else current.push([cx(i), ey(day.energy)])
  })
  if (current.length) segments.push(current)
  const active = hover === null ? null : days[hover]
  const tip: Tip | null =
    active && (active.energyRow || active.sleepRow)
      ? {
          x: cx(hover!),
          y: 60,
          title: [
            dayLabel(active.date),
            active.energy !== null
              ? `精力 ${active.energy}`
              : active.energyRow
                ? '精力没认出数字'
                : '精力没写',
            active.hours !== null
              ? `前一晚睡了 ${Math.round(active.hours * 10) / 10} 小时`
              : active.sleepRow
                ? '前一晚睡眠没认出时间'
                : '前一晚睡眠没写',
          ].join(' · '),
          detail: [
            active.energyRow &&
              `${sourceLabel(active.energyRow)}「${active.energyRow.cells['精力']}」`,
            active.sleepRow &&
              `${sourceLabel(active.sleepRow)} 睡眠「${active.sleepRow.cells['睡眠']}」`,
          ]
            .filter(Boolean)
            .join('；'),
        }
      : null
  const anything = days.some((day) => day.energyRow || day.sleepRow)
  return (
    <figure className="diary-ledger-chart" aria-label={`精力和前一晚睡眠，近 ${DAYS} 天`}>
      <figcaption>
        <b>精力 和 前一晚睡眠</b>
        <span>近 {DAYS} 天 · 同一列是同一天</span>
        <span className="gap" />
        <span className="key">
          <i className="series-mind" />
          精力（自己写的 1–5）
        </span>
        <span className="key">
          <i className="series-1" />
          前一晚睡了几小时（健康页读出来的）
        </span>
      </figcaption>
      <div ref={ref} className="diary-ledger-chart-plot">
        {!anything ? (
          <p className="muted">
            近 {DAYS} 天还没有精力或睡眠记录。在日记开头写「昨日精力：4」，或在上面记一条。
          </p>
        ) : (
          width > 0 && (
            <svg width={width} height={HEIGHT} onMouseLeave={() => setHover(null)}>
              {[1, 2, 3, 4, 5].map((v) => (
                <g key={`e${v}`}>
                  <line className="grid" x1={left} x2={width - PAD.right} y1={ey(v)} y2={ey(v)} />
                  <text className="axis" x={left - 8} y={ey(v) + 4} textAnchor="end">
                    {v}
                  </text>
                </g>
              ))}
              {[0, 4, 8].map((h) => (
                <g key={`s${h}`}>
                  <line className="grid" x1={left} x2={width - PAD.right} y1={sy(h)} y2={sy(h)} />
                  <text className="axis" x={left - 8} y={sy(h) + 4} textAnchor="end">
                    {h}h
                  </text>
                </g>
              ))}
              <text
                className="axis"
                x={14}
                y={(ENERGY.top + ENERGY.bottom) / 2}
                textAnchor="middle"
                transform={`rotate(-90 14 ${(ENERGY.top + ENERGY.bottom) / 2})`}
              >
                精力
              </text>
              <text
                className="axis"
                x={14}
                y={(SLEEP.top + SLEEP.bottom) / 2}
                textAnchor="middle"
                transform={`rotate(-90 14 ${(SLEEP.top + SLEEP.bottom) / 2})`}
              >
                睡眠
              </text>
              {days.map((day, i) => {
                const x = left + band * i
                return (
                  <g key={day.date} onMouseEnter={() => setHover(i)}>
                    {hover === i && (day.energyRow || day.sleepRow) && (
                      <rect
                        className="hover-band"
                        x={x + 1}
                        y={ENERGY.top - 6}
                        width={band - 2}
                        height={SLEEP.bottom - ENERGY.top + 6}
                        rx={3}
                      />
                    )}
                    {day.hours !== null && (
                      <rect
                        className="series-1"
                        x={cx(i) - Math.min(8, band / 2 - 2)}
                        y={sy(day.hours)}
                        width={Math.min(16, band - 4)}
                        height={SLEEP.bottom - sy(day.hours)}
                        rx={3}
                      />
                    )}
                    {day.hours === null && day.sleepRow && (
                      <text className="axis" x={cx(i)} y={SLEEP.bottom - 5} textAnchor="middle">
                        ?
                      </text>
                    )}
                    <rect
                      className="hit"
                      x={x}
                      y={ENERGY.top - 6}
                      width={band}
                      height={SLEEP.bottom - ENERGY.top + 6}
                    />
                  </g>
                )
              })}
              {segments.map((points, index) =>
                points.length > 1 ? (
                  <polyline
                    key={index}
                    className="series-mind line"
                    points={points.map(([x, y]) => `${x},${y}`).join(' ')}
                  />
                ) : null,
              )}
              {days.map((day, i) =>
                day.energy === null ? null : (
                  <circle
                    key={day.date}
                    className="series-mind dot"
                    cx={cx(i)}
                    cy={ey(day.energy)}
                    r={hover === i ? 5 : 3}
                  />
                ),
              )}
              {dateTicks(DAYS, 5).map((i) => (
                <text key={i} className="axis" x={cx(i)} y={HEIGHT - 8} textAnchor="middle">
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

const moodLevel = (score: number): number =>
  score <= 2 ? 0 : score <= 4 ? 1 : score <= 6 ? 2 : score <= 8 ? 3 : 4

/** Calendar of the user's own 心情 scores, one column per week, Monday on top. */
function MoodHeatmap({
  rows,
  today,
}: {
  rows: DiaryLedgerRow[]
  today: string
}): React.ReactElement {
  const [hover, setHover] = useState<{ date: string; x: number; y: number } | null>(null)
  const [ref, width] = useWidth()
  const written = firstByDay(rows, '心情')
  const todayIndex = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7
  const count = (MOOD_WEEKS - 1) * 7 + todayIndex + 1
  const first = shiftDate(today, -(count - 1))
  const cells = Array.from({ length: count }, (_, i) => {
    const date = shiftDate(first, i)
    const row = written.get(date)
    return { date, row, mood: row ? parseMood(row.cells['心情']) : null }
  })
  const recorded = cells.filter((cell) => cell.row).length
  const months = cells.flatMap((cell, i) =>
    cell.date.endsWith('-01') || (i === 0 && Number(cell.date.slice(8)) <= 7)
      ? [{ column: Math.floor(i / 7), label: `${Number(cell.date.slice(5, 7))}月` }]
      : [],
  )
  const label = (cell: (typeof cells)[number]): string =>
    !cell.mood
      ? '没写'
      : cell.mood.score === null
        ? `${cell.mood.word ?? ''}（没打分）`
        : `${cell.mood.score}/10${cell.mood.word ? ` ${cell.mood.word}` : ''}`
  const active = hover ? cells.find((cell) => cell.date === hover.date) : undefined
  const tip: Tip | null =
    active && hover
      ? {
          x: hover.x,
          y: hover.y + 30,
          title: `${dayLabel(active.date)} · ${label(active)}`,
          detail: active.row ? `${sourceLabel(active.row)}「${active.row.cells['心情']}」` : '',
        }
      : null
  return (
    <figure className="diary-ledger-chart" aria-label={`心情，近 ${MOOD_WEEKS} 周`}>
      <figcaption>
        <b>心情</b>
        <span>
          近 {MOOD_WEEKS} 周 · 自己打的分 · 记了 {recorded} 天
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
            style={{ gridTemplateColumns: `repeat(${MOOD_WEEKS}, 14px)` }}
          >
            {months.map((month) => (
              <span key={month.column} style={{ gridColumn: `${month.column + 1} / span 3` }}>
                {month.label}
              </span>
            ))}
          </div>
          <div
            className="cells"
            style={{ gridTemplateColumns: `repeat(${MOOD_WEEKS}, 14px)` }}
            onMouseLeave={() => setHover(null)}
          >
            {cells.map((cell, i) => (
              <i
                key={cell.date}
                role="img"
                aria-label={`${cell.date} ${label(cell)}`}
                className={`heat ${!cell.mood ? 'none' : cell.mood.score === null ? 'unscored' : `mood-${moodLevel(cell.mood.score)}`}${hover?.date === cell.date ? ' on' : ''}`}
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
        差 0
        {[0, 1, 2, 3, 4].map((level) => (
          <i key={level} className={`heat mood-${level}`} />
        ))}
        10 好
        <i className="heat unscored" />
        写了没打分
        <i className="heat none" />
        没写
      </div>
    </figure>
  )
}

/** Emotion words as written in the last 30 days; one word's days with their reasons. */
function EmotionWords({
  rows,
  today,
  openSource,
}: {
  rows: DiaryLedgerRow[]
  today: string
  openSource: (row: DiaryLedgerRow) => void
}): React.ReactElement {
  const start = shiftDate(today, -(DAYS - 1))
  const entries = rows
    .filter((row) => row.date >= start && row.date <= today && row.cells['心情'])
    .map((row) => ({ row, mood: parseMood(row.cells['心情']) }))
    .filter((entry) => entry.mood.word)
  const counts = new Map<string, number>()
  for (const entry of entries) counts.set(entry.mood.word!, (counts.get(entry.mood.word!) ?? 0) + 1)
  const words = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const [picked, setPicked] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  const word = picked && counts.has(picked) ? picked : (words[0]?.[0] ?? null)
  const days = entries.filter((entry) => entry.mood.word === word)
  const shown = all ? days : days.slice(0, WORDS_SHOWN)
  return (
    <figure className="diary-ledger-chart" aria-label="常写的情绪词">
      <figcaption>
        <b>常写的情绪词</b>
        <span>近 {DAYS} 天 · 按原词计数</span>
      </figcaption>
      {!words.length ? (
        <p className="muted">近 {DAYS} 天的心情里还没有写情绪词，比如「昨日心情：6 有点烦」。</p>
      ) : (
        <>
          <div className="diary-mind-chips" role="group" aria-label="情绪词">
            {words.map(([name, n]) => (
              <button
                key={name}
                type="button"
                aria-pressed={name === word}
                className={name === word ? 'on' : undefined}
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
          <ul className="diary-mind-quotes" aria-label={`写了「${word}」的日子`}>
            {shown.map(({ row, mood }, index) => (
              <li key={`${row.date}:${index}`}>
                <span className="date">{dayLabel(row.date)}</span>
                <span className="text">
                  {mood.score !== null ? `${mood.score} · ` : ''}
                  {mood.reason ? `「${mood.reason}」` : '（没写原因）'}
                </span>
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
          {days.length > WORDS_SHOWN && (
            <button type="button" className="diary-link" onClick={() => setAll(!all)}>
              {all ? '收起' : `再显示 ${days.length - WORDS_SHOWN} 条 ›`}
            </button>
          )}
        </>
      )}
    </figure>
  )
}

const emptyThought = (): Record<ThoughtColumn, string> =>
  Object.fromEntries(THOUGHT_COLUMNS.map((name) => [name, ''])) as Record<ThoughtColumn, string>

/** 心理.md's 「## 想法记录」: listed newest first; 新建一条 appends; 陪我梳理 prefills the Agent. */
function ThoughtRecords({
  content,
  workspacePath,
  today,
  onChanged,
}: {
  content: string
  workspacePath: string
  today: string
  onChanged: () => void
}): React.ReactElement {
  const records = parseThoughts(content)
  const [adding, setAdding] = useState(false)
  const [date, setDate] = useState(today)
  const [values, setValues] = useState(emptyThought)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const path = `${workspacePath}/${mindLedger.file}`
  const canSave = THOUGHT_COLUMNS.some((name) => values[name].trim())
  const save = async (): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      const session = editorSessionState(useEditorStore.getState().files, path)
      if (session.dirty || session.conflict)
        throw Error(`${mindLedger.file} 在编辑器里有未保存的修改，先保存再写入。`)
      const current = await readRecordFile(workspacePath, mindLedger.file)
      await window.cclinkStudio.fs.writeFile(
        path,
        appendThought(current.trim() ? current : mindTemplate(), date, values),
      )
      if (useEditorStore.getState().files[path])
        await useEditorStore.getState().checkExternalChange(path)
      setValues(emptyThought())
      setAdding(false)
      onChanged()
    } catch (e) {
      setError(`没记上：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSaving(false)
    }
  }
  const talk = (record: ThoughtRecord): void => askAi(thoughtPrompt(record))
  return (
    <section className="diary-mind-thoughts" aria-label="想法记录">
      <header>
        <h3>想法记录</h3>
        <span className="muted">
          卡住的时候写一条：当时发生了什么、冒出了什么想法，再换个角度看。共 {records.length} 条
        </span>
        <span className="gap" />
        {!adding && (
          <button type="button" onClick={() => setAdding(true)}>
            新建一条
          </button>
        )}
      </header>
      {adding && (
        <form
          className="diary-mind-thought-form"
          aria-label="新建想法记录"
          onSubmit={(event) => {
            event.preventDefault()
            if (canSave && !saving) void save()
          }}
        >
          <label>
            日期
            <input
              type="date"
              value={date}
              max={today}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          {THOUGHT_COLUMNS.map((name) => (
            <label key={name}>
              {name}
              <textarea
                rows={2}
                value={values[name]}
                placeholder={name === '情绪' ? '比如：崩溃 8' : undefined}
                onChange={(event) => setValues({ ...values, [name]: event.target.value })}
              />
            </label>
          ))}
          <div className="actions">
            <button type="submit" className="primary" disabled={!canSave || saving}>
              {saving ? '正在记…' : '记下来'}
            </button>
            <button type="button" className="quiet" onClick={() => setAdding(false)}>
              取消
            </button>
            <span className="muted">写进 {mindLedger.file}，只在这台电脑上</span>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {records.length > 0 && (
        <table className="diary-ledger-table diary-mind-thought-table">
          <thead>
            <tr>
              <th scope="col">日期</th>
              {THOUGHT_COLUMNS.map((name) => (
                <th key={name} scope="col">
                  {name}
                </th>
              ))}
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {records.map((record, index) => (
              <tr key={`${record.date}:${index}`}>
                <th scope="row">{dayLabel(record.date)}</th>
                {THOUGHT_COLUMNS.map((name) => (
                  <td key={name} className={record.cells[name] ? undefined : 'empty'}>
                    {record.cells[name] || '（还没写）'}
                  </td>
                ))}
                <td>
                  <button
                    type="button"
                    title="把这一条填进右侧对话框，由你决定发不发"
                    onClick={() => talk(record)}
                  >
                    陪我梳理
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {records.length > 0 ? (
        <p className="muted">
          「陪我梳理」只把这一条填进右侧对话框，你点发送才会交给
          AI；它只提问、帮你对照事实，不做诊断。
        </p>
      ) : (
        !adding && <p className="muted">还没有想法记录。</p>
      )}
    </section>
  )
}

/** Everything below 记一条 on the 心理 page. */
export function MindSections({
  rows,
  recordContent,
  workspacePath,
  diaries,
  today,
  revision,
  onRecordChanged,
  openSource,
}: {
  rows: DiaryLedgerRow[]
  recordContent: string
  workspacePath: string
  diaries: Array<{ path: string; year: string; month: string; day: string }>
  today: string
  revision: number
  onRecordChanged: () => void
  openSource: (row: DiaryLedgerRow) => void
}): React.ReactElement {
  const sleepRows = useSleepRows(workspacePath, diaries, revision)
  return (
    <>
      <EnergySleepChart rows={rows} sleepRows={sleepRows ?? []} today={today} />
      <div className="diary-mind-row">
        <MoodHeatmap rows={rows} today={today} />
        <EmotionWords rows={rows} today={today} openSource={openSource} />
      </div>
      <ThoughtRecords
        content={recordContent}
        workspacePath={workspacePath}
        today={today}
        onChanged={onRecordChanged}
      />
    </>
  )
}
