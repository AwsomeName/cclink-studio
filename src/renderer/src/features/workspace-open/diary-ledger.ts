/**
 * 财务 / 健康 / 心理 pages (docs/design/my-space-finance-health-2026-11-25/mockup-v3.html): the diary's
 * own header lines (今日体重：…, 昨日花销：…) read live, plus the page's own record file
 * (财务.md / 健康.md, a plain Markdown table). The diaries and that file are the only sources of
 * truth; nothing here is stored elsewhere.
 */
export interface DiaryLedgerKind {
  title: '财务' | '健康' | '心理'
  /** Record file in My Space's root. */
  file: string
  /** A new record file's text; defaults to a title and the table header. */
  template?: () => string
  /** Column labels; also the field names written after 今日/昨日 in the diary. */
  fields: string[]
}

export const healthLedger: DiaryLedgerKind = {
  title: '健康',
  file: '健康.md',
  fields: ['体重', '睡眠', '运动', '身体情况', '大便'],
}
export const financeLedger: DiaryLedgerKind = {
  title: '财务',
  file: '财务.md',
  fields: ['花销', '收入'],
}

export type DiaryLedgerSource = { kind: 'diary'; diaryDate: string } | { kind: 'own' }
export interface DiaryLedgerRow {
  /** YYYY-MM-DD the values describe. */
  date: string
  source: DiaryLedgerSource
  cells: Record<string, string>
}

/** YYYY-MM-DD shifted by whole days, calendar arithmetic only. */
export function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/** Other names a diary line may use for a field (昨日拉屎情况：… is a 大便 line). */
const fieldAliases: Record<string, string> = {
  大便情况: '大便',
  拉屎: '大便',
  拉屎情况: '大便',
  排便: '大便',
  排便情况: '大便',
}

/** 「今日体重（早）」→「体重」: 今日/昨日 and a bracketed note around the field name. */
const headerLine =
  /^\s*(?:[-*]\s+)?(今日|昨日)?\s*([^：:\s（(]+)\s*(?:[（(][^）)]*[）)])?\s*[：:]\s*(.*)$/
/** A 体重 mention in running text, up to the end of its clause; 目标/理想体重 is not a weighing. */
const bodyWeight = /(?<!目标|理想|标准)体重([^，。；;,\n]*)/g

/**
 * Header-line values of one diary, one row per day they describe: 今日 lines describe the diary's
 * own day, 昨日 lines the day before. Only lines before the first `##` section count, except 体重:
 * a weight written anywhere else in the diary fills a day the header left without one. In the
 * body, 昨日/昨天 on the line or a 昨日… section heading make it the day before.
 */
export function parseDiaryRows(
  content: string,
  diaryDate: string,
  fields: string[],
): DiaryLedgerRow[] {
  const rows = new Map<string, DiaryLedgerRow>()
  const put = (date: string, field: string, value: string): void => {
    const row = rows.get(date) ?? { date, source: { kind: 'diary', diaryDate }, cells: {} }
    row.cells[field] = value
    rows.set(date, row)
  }
  const bodyWeights: { date: string; value: string }[] = []
  const yesterday = shiftDate(diaryDate, -1)
  let inHeader = true
  let section = ''
  for (const raw of content.split('\n')) {
    const line = raw.replace(/\*\*/g, '')
    if (/^##\s/.test(line)) inHeader = false
    if (/^#{1,6}\s/.test(line)) section = line
    const match = inHeader ? headerLine.exec(line) : null
    const field = match ? (fieldAliases[match[2]] ?? match[2]) : ''
    if (match && fields.includes(field)) {
      const value = match[3].trim()
      if (value) put(match[1] === '昨日' ? yesterday : diaryDate, field, value)
      continue
    }
    if (!fields.includes('体重') || /^#{1,6}\s/.test(line)) continue
    for (const found of line.matchAll(bodyWeight)) {
      const value = `体重${found[1]}`.trim()
      if (parseWeight(value) === null) continue
      const before = line.slice(0, found.index)
      const date =
        /昨日|昨天/.test(before) || (!/今日|今天/.test(before) && /昨日|昨天/.test(section))
          ? yesterday
          : diaryDate
      bodyWeights.push({ date, value })
      break
    }
  }
  for (const { date, value } of bodyWeights) {
    const written = rows.get(date)?.cells['体重']
    if (written === undefined || parseWeight(written) === null) put(date, '体重', value)
  }
  return [...rows.values()]
}

const splitCells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'))

/** The record file's table. Lines that look like rows but cannot be read are counted, not shown. */
export function parseRecordFile(
  content: string,
  fields: string[],
): { rows: DiaryLedgerRow[]; unreadable: number } {
  const rows: DiaryLedgerRow[] = []
  let unreadable = 0
  let columns: string[] | null = null
  for (const line of content.split('\n')) {
    if (!line.trim().startsWith('|')) {
      columns = null
      continue
    }
    const cells = splitCells(line)
    if (!columns) {
      if (cells[0] === '日期') columns = cells
      else unreadable++
      continue
    }
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue
    const date = /^\d{4}-\d{2}-\d{2}$/.test(cells[0]) ? cells[0] : null
    if (!date) {
      unreadable++
      continue
    }
    const row: DiaryLedgerRow = { date, source: { kind: 'own' }, cells: {} }
    columns.forEach((name, index) => {
      if (index && fields.includes(name) && cells[index]) row.cells[name] = cells[index]
    })
    if (Object.keys(row.cells).length) rows.push(row)
  }
  return { rows, unreadable }
}

const cellText = (value: string): string => value.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|')

/** The record file with one more row: appended to its table, or a new table when it has none. */
export function appendRecord(
  content: string,
  kind: DiaryLedgerKind,
  date: string,
  values: Record<string, string>,
): string {
  const lines = content.replace(/\s+$/, '').split('\n')
  let header: string[] | null = null
  let headerRow = -1
  let lastRow = -1
  // Only the header's own table grows; a later table in the file (心理's 想法记录) is not it.
  let inTable = false
  for (let index = 0; index < lines.length; index++) {
    if (!lines[index].trim().startsWith('|')) {
      inTable = false
      continue
    }
    const cells = splitCells(lines[index])
    if (cells[0] === '日期' && cells.slice(1).every((name) => kind.fields.includes(name))) {
      header = cells
      headerRow = index
      inTable = true
    }
    if (inTable) lastRow = index
  }
  const row = (columns: string[]): string =>
    `| ${[date, ...columns.slice(1).map((name) => cellText(values[name]?.trim() ?? ''))].join(' | ')} |`
  if (header && lastRow >= 0) {
    // A field added to the page later (大便) gets its column at the table's end, so its value is
    // not dropped; the table's other cells stay as written.
    const columns = header
    const missing = kind.fields.filter((name) => !columns.includes(name) && values[name]?.trim())
    if (missing.length) {
      for (let index = headerRow; index <= lastRow; index++) {
        const line = lines[index].replace(/\s+$/, '')
        if (!line.trim().startsWith('|')) continue
        const separator = splitCells(line).every((cell) => /^:?-{3,}:?$/.test(cell))
        const added = missing
          .map((name) => ` ${index === headerRow ? name : separator ? '---' : ''} |`)
          .join('')
        lines[index] = (line.endsWith('|') ? line : `${line} |`) + added
      }
      header = [...header, ...missing]
    }
    lines.splice(lastRow + 1, 0, row(header))
    return lines.join('\n') + '\n'
  }
  const columns = ['日期', ...kind.fields]
  const table = [
    `| ${columns.join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    row(columns),
  ].join('\n')
  const head = content.trim() ? content.replace(/\s+$/, '') + '\n\n' : `# ${kind.title}\n\n`
  return head + table + '\n'
}

/** A new, empty record file for the page. */
export function recordTemplate(kind: DiaryLedgerKind): string {
  if (kind.template) return kind.template()
  const columns = ['日期', ...kind.fields]
  return `# ${kind.title}\n\n| ${columns.join(' | ')} |\n| ${columns.map(() => '---').join(' | ')} |\n`
}

/** Diary rows and record rows together, newest first; the same day keeps one row per source. */
export function mergeRows(
  diaryRows: DiaryLedgerRow[],
  ownRows: DiaryLedgerRow[],
): DiaryLedgerRow[] {
  return [...ownRows, ...diaryRows].sort((a, b) => b.date.localeCompare(a.date))
}

/** Kilograms from a 体重 value: its first number, 斤 halved; implausible values are dropped. */
export function parseWeight(value: string): number | null {
  // Dates and clock times before the weight (12/1 早上 7:30 95.4) are not it.
  const text = value
    .replace(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/g, ' ')
    .replace(/\d{1,2}\s*[:：]\s*\d{2}/g, ' ')
    .replace(/\d{1,2}\s*\/\s*\d{1,2}/g, ' ')
  const pattern = /(\d+(?:\.\d+)?)\s*(斤|kg|公斤|千克|点|时|号|日|月|岁|次|天|分钟|小时|公里|%)?/gi
  for (const match of text.matchAll(pattern)) {
    const unit = match[2]?.toLowerCase()
    if (unit && !['斤', 'kg', '公斤', '千克'].includes(unit)) continue
    const kg = unit === '斤' ? Number(match[1]) / 2 : Number(match[1])
    if (kg >= 30 && kg <= 200) return Math.round(kg * 10) / 10
  }
  return null
}

/**
 * Yuan in a free-text 花销 / 收入 value: the sum of its amounts. Dates, times, percentages and
 * numbers with other units (公里, 分钟, 次 …) are not money; text with no amount returns null.
 */
export function parseAmount(value: string): number | null {
  const text = value
    .replace(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/g, ' ')
    .replace(/\d{1,2}\s*[:：]\s*\d{2}/g, ' ')
    .replace(/\d{1,2}\s*\/\s*\d{1,2}/g, ' ')
  let total = 0
  let found = false
  const pattern =
    /(\d+(?:\.\d+)?)\s*(元|块钱|块|rmb|%|％|日|号|月|年|点|时|小时|分钟|分|秒|公里|km|米|斤|kg|公斤|次|个|天|周|岁|人|件|份|杯|瓶|张|本|期|楼|层|折)?/gi
  for (const match of text.matchAll(pattern)) {
    const unit = match[2]?.toLowerCase()
    const before = text[match.index - 1]
    if (unit && !['元', '块钱', '块', 'rmb'].includes(unit)) continue
    // Part of a name or version (iPhone15, A4), not an amount.
    if (before && /[A-Za-z]/.test(before)) continue
    total += Number(match[1])
    found = true
  }
  return found ? Math.round(total * 100) / 100 : null
}

const chineseNumbers: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  十一: 11,
  十二: 12,
}
const toNumber = (text: string): number =>
  /^\d/.test(text) ? Number(text) : (chineseNumbers[text] ?? NaN)

type Period = 'night' | 'morning' | 'noon' | 'afternoon' | 'evening' | null
const periodOf = (word: string | undefined): Period =>
  !word
    ? null
    : /凌晨|半夜|夜里/.test(word)
      ? 'night'
      : /早|上午|清晨/.test(word)
        ? 'morning'
        : /中午/.test(word)
          ? 'noon'
          : /下午/.test(word)
            ? 'afternoon'
            : 'evening'

interface ClockMention {
  /** Hour on the 12-hour face as written, plus minutes as a fraction. */
  hour: number
  minutes: number
  /** 24-hour form when the text says so (13:20, 下午 3 点); null when only the face is known. */
  fixed: number | null
  period: Period
  /** Where the mention starts and ends in the text. */
  start: number
  end: number
}

const HOUR = '(\\d{1,2}|十[一二]?|[零一二两三四五六七八九十])'
const clockPattern = new RegExp(
  `(凌晨|半夜|夜里|早上|早晨|清晨|上午|中午|下午|傍晚|晚上)?\\s*(?:${HOUR}\\s*[:：]\\s*(\\d{2})|${HOUR}\\s*点\\s*(半|\\d{1,2}\\s*分?|[一三]刻)?)`,
  'g',
)

/** Clock times written in the text: 23:30, 12点, 11点半, 凌晨1点, 下午3点20. */
function clockMentions(text: string): ClockMention[] {
  const found: ClockMention[] = []
  for (const match of text.matchAll(clockPattern)) {
    const hour = toNumber(match[2] ?? match[4])
    const extra = match[5] ?? ''
    const minutes = match[3]
      ? Number(match[3])
      : extra === '半'
        ? 30
        : extra === '一刻'
          ? 15
          : extra === '三刻'
            ? 45
            : extra
              ? parseInt(extra, 10)
              : 0
    if (!(hour >= 0 && hour <= 24) || !(minutes >= 0 && minutes < 60)) continue
    const period = periodOf(match[1])
    let fixed: number | null = hour > 12 ? hour : null
    if (fixed === null && period === 'night') fixed = hour === 12 ? 0 : hour
    if (fixed === null && (period === 'afternoon' || period === 'evening'))
      fixed = hour < 12 ? hour + 12 : hour
    if (fixed === null && period === 'noon') fixed = hour < 6 ? hour + 12 : hour
    if (fixed === null && period === 'morning') fixed = hour === 12 ? 0 : hour
    found.push({
      hour,
      minutes: minutes / 60,
      fixed: fixed === null ? null : fixed % 24,
      period,
      start: match.index,
      end: match.index + match[0].length,
    })
  }
  return found
}

/** Clock hour 0–24 of a time someone went to bed: 7–11 o'clock is evening, 12 is midnight. */
const bedHour = (time: ClockMention): number =>
  (time.fixed ?? (time.hour === 12 ? 0 : time.hour >= 7 ? time.hour + 12 : time.hour)) +
  time.minutes
/** Clock hour of a time someone woke or got up: the morning face unless the text says otherwise. */
const morningHour = (time: ClockMention): number =>
  (time.fixed ?? (time.hour === 12 ? 12 : time.hour)) + time.minutes

/** One stretch asleep. Hours run on one timeline for the whole record, so they can pass 24. */
export interface SleepSpan {
  from: number
  to: number
  /** Got up later than waking (醒了又躺着); null when the text does not say. */
  up: number | null
  /** The text says 约/左右/大概… about one of its times. */
  fuzzy: boolean
}
/** A single time the text gives without its other end: woke at 7 but no bedtime, or the reverse. */
export interface SleepMark {
  at: number
  kind: 'bed' | 'wake'
  fuzzy: boolean
}
export interface SleepDay {
  spans: SleepSpan[]
  marks: SleepMark[]
  /** Hours asleep over all spans. */
  hours: number
}

const fuzzyWords = /左右|约|大概|大约|差不多|估计|前后|多|记不清/
const napWords = /午睡|午觉|小睡|打盹|补觉|眯/
const sleepKeyword = /睡醒|醒|起|睡|躺|上床|入眠|眯/
/** Longest a single stretch asleep may be before it is taken as a misreading. */
const LONGEST_SLEEP = 16

/**
 * Every sleep in a 睡眠 value, night and day alike. Each time is read from the word after it: 醒
 * wakes, 起 gets up (起 alone means woke and got up), 睡/躺/上床 goes to sleep, and 睡到 7 点 wakes;
 * a time without a word goes to sleep when nothing is open and wakes otherwise. After the first
 * time, each time is the next one on the clock, so 7 点醒…10:50 入睡 is a nap that morning. A time
 * without its other end is kept as a mark; 约/左右/大概 make a time fuzzy. Returns null when the
 * text gives no time at all.
 */
export function parseSleep(value: string): SleepDay | null {
  const times = clockMentions(value)
  const spans: SleepSpan[] = []
  const marks: SleepMark[] = []
  let open: { at: number; fuzzy: boolean } | null = null
  let last: SleepSpan | null = null
  let cursor: number | null = null
  for (const [i, time] of times.entries()) {
    const before = value.slice(times[i - 1]?.end ?? 0, time.start)
    const after = value.slice(time.end, times[i + 1]?.start ?? value.length)
    const word = sleepKeyword.exec(after)?.[0]
    const kind: 'bed' | 'wake' | 'up' | null =
      /(睡|躺)[^，,。；;]*[到至]\s*$/.test(before) || word === '睡醒' || word === '醒'
        ? 'wake'
        : word === '起'
          ? 'up'
          : word
            ? 'bed'
            : null
    const fuzzy =
      fuzzyWords.test(before.slice(-3)) || fuzzyWords.test(after.slice(0, 4).split(/[，,。；;]/)[0])
    const nap = napWords.test(before.slice(-4) + after.slice(0, 6))
    let at: number
    if (cursor === null) {
      const asBed = kind === 'bed' || kind === null
      at =
        nap && time.fixed === null && time.hour < 7
          ? time.hour + 12 + time.minutes
          : asBed
            ? bedHour(time)
            : morningHour(time)
    } else {
      const faces =
        time.fixed !== null
          ? [time.fixed + time.minutes]
          : [(time.hour % 12) + time.minutes, (time.hour % 12) + 12 + time.minutes]
      const from = cursor
      at = Math.min(
        ...faces.map((face) => face + 24 * Math.max(0, Math.ceil((from - face) / 24))),
      )
    }
    const closes = kind === 'wake' || kind === 'up' || (kind === null && open)
    if (!closes) {
      if (!open) open = { at, fuzzy }
      last = null
    } else if (open) {
      const length = at - open.at
      if (length > 0 && length <= LONGEST_SLEEP) {
        last = { from: open.at, to: at, up: null, fuzzy: open.fuzzy || fuzzy }
        spans.push(last)
      }
      open = null
    } else if (kind === 'up' && last && last.up === null && at > last.to && at - last.to <= 6) {
      last.up = at
    } else {
      marks.push({ at, kind: 'wake', fuzzy })
      last = null
    }
    cursor = at
  }
  if (open) marks.push({ at: open.at, kind: 'bed', fuzzy: open.fuzzy })
  // 午睡半小时: a nap with a length but no clock time, placed at the next one o'clock as an estimate.
  const end = Math.max(0, ...spans.map((span) => span.to))
  const napAt = 13 + 24 * Math.max(0, Math.ceil((end - 13) / 24))
  for (const sentence of value.split(/[，,。；;\n]/)) {
    if (clockMentions(sentence).length || !/午睡|午觉/.test(sentence)) continue
    const duration = durationPattern.exec(sentence)
    if (!duration) continue
    const minutes =
      (duration[1] === '半' ? 0.5 : Number(duration[1])) * (/分|min/i.test(duration[3]) ? 1 : 60)
    if (minutes > 0 && minutes <= 240)
      spans.push({ from: napAt, to: napAt + minutes / 60, up: null, fuzzy: true })
  }
  if (!spans.length && !marks.length) return null
  const hours = Math.round(spans.reduce((sum, span) => sum + span.to - span.from, 0) * 100) / 100
  return { spans, marks, hours }
}

export interface ExerciseSession {
  /** Clock hour it started; null when the text gives no time of day. */
  start: number | null
  minutes: number
  /** Start and length both come from the text; otherwise drawn as an estimate. */
  exact: boolean
  /** The part of the text this session was read from. */
  text: string
}

const periodStart: Record<Exclude<Period, null>, number> = {
  night: 0,
  morning: 7,
  noon: 12,
  afternoon: 15,
  evening: 20,
}
const periodWord = /(凌晨|半夜|夜里|早上|早晨|清晨|上午|中午|下午|傍晚|晚上|晚饭后|夜跑)/
const durationPattern = /(\d+(?:\.\d+)?|半)\s*(个)?\s*(小时|钟头|h|分钟|分|min)/i
/** Exercise length assumed when the text does not say. */
export const EXERCISE_DEFAULT_MINUTES = 30

/**
 * Sessions in a 运动 value, one per clause (split at ，；。). A clause with a time range, a clock
 * time, a time-of-day word or a length is a session; 「5 公里」 is not converted to time. Text that
 * says something but none of that is one session at an unknown time. 没/无/休息 means none.
 */
export function parseExercise(value: string): ExerciseSession[] {
  const text = value.trim()
  if (!text || /^(没|无|未|休息|不运动|0$)/.test(text)) return []
  const sessions: ExerciseSession[] = []
  for (const clause of text.split(/[，,；;。\n]/)) {
    const part = clause.trim()
    if (!part) continue
    const times = clockMentions(part)
    const duration = durationPattern.exec(part)
    const minutes = duration
      ? (duration[1] === '半' ? 0.5 : Number(duration[1])) * (/分|min/i.test(duration[3]) ? 1 : 60)
      : null
    const hourOf = (time: ClockMention): number =>
      (time.fixed ?? (time.hour < 6 ? time.hour + 12 : time.hour)) + time.minutes
    if (times.length >= 2 && /[-~～到至]/.test(part.slice(times[0].end, times[1].start))) {
      const start = hourOf(times[0])
      const length = ((hourOf(times[1]) - start + 24) % 24) * 60
      if (length > 0 && length <= 600) {
        sessions.push({ start, minutes: length, exact: true, text: part })
        continue
      }
    }
    if (times.length) {
      sessions.push({
        start: hourOf(times[0]),
        minutes: minutes ?? EXERCISE_DEFAULT_MINUTES,
        exact: minutes !== null,
        text: part,
      })
      continue
    }
    const period = periodWord.exec(part)?.[1]
    if (period) {
      sessions.push({
        start: periodStart[periodOf(period) ?? 'evening'],
        minutes: minutes ?? EXERCISE_DEFAULT_MINUTES,
        exact: false,
        text: part,
      })
    } else if (minutes !== null) {
      sessions.push({ start: null, minutes, exact: false, text: part })
    }
  }
  if (!sessions.length) sessions.push({ start: null, minutes: 0, exact: false, text })
  return sessions
}

const countPattern = /(\d+|[一二两三四五六七八九十])\s*次/g
/**
 * Times in a 大便 value: the sum of its 「N 次」 (早上一次，下午一次 = 2); 没有/无/0 is 0; anything
 * else written down (正常, 偏稀) counts as once. Empty text returns null.
 */
export function parseBowel(value: string): number | null {
  const text = value.trim()
  if (!text) return null
  let total = 0
  let found = false
  for (const match of text.matchAll(countPattern)) {
    const n = toNumber(match[1])
    if (Number.isFinite(n)) {
      total += n
      found = true
    }
  }
  if (found) return total
  if (/^(没|无|未|0$|零)/.test(text) || /没(有|拉|大便)/.test(text)) return 0
  return 1
}
