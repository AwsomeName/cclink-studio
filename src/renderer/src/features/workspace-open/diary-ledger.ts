/**
 * 财务 / 健康 / 饮食 / 心理 pages (docs/design/my-space-finance-health-2026-11-25/mockup-v3.html):
 * the diary's own header lines (今日体重：…, 昨日花销：…) read live, plus the page's own record file
 * (财务.md / 健康.md / 饮食.md, a plain Markdown table). The diaries and that file are the only
 * sources of truth; nothing here is stored elsewhere.
 */
export interface DiaryLedgerKind {
  title: '财务' | '健康' | '饮食' | '心理'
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
export const dietLedger: DiaryLedgerKind = {
  title: '饮食',
  file: '饮食.md',
  fields: ['饮食'],
}
export const financeLedger: DiaryLedgerKind = {
  title: '财务',
  file: '财务.md',
  fields: ['花销', '收入'],
}

export type DiaryLedgerSource =
  | { kind: 'diary'; diaryDate: string; /** AI 从正文摘出的，不是开头字段行。 */ extracted?: true }
  | { kind: 'own' }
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
  饮食情况: '饮食',
  三餐: '饮食',
  吃了什么: '饮食',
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
  `(凌晨|半夜|夜里|早上|早晨|清晨|上午|中午|下午|傍晚|晚上)?\\s*(?:${HOUR}\\s*[:：]\\s*(\\d{2})|${HOUR}\\s*点\\s*(半|\\d{1,2}\\s*分?|[一三]刻)?)(?:\\s*([ap]m)(?![a-z]))?`,
  'gi',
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
    const period = match[6] ? (/^a/i.test(match[6]) ? 'morning' : 'afternoon') : periodOf(match[1])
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

const fuzzyWords = /左右|约|大概|大约|差不多|估计|前后|多|记不清|晚于|早于/
const napWords = /午睡|午觉|午休|小睡|打盹|补觉|眯/
/** What a time is about, read from the words after it. */
const sleepKeyword = /睡醒|醒|(?<!一)起(?!夜)|睡|躺|上床|入眠|眯|补觉|午觉|午休/
/** 睡到 7 点, 补觉至 10:46: the time after it ends a sleep. */
const sleepUntil = /(睡|躺|眯|觉|午休|迷糊)[^到至]*[到至][^到至]{0,6}$/
/** 入睡约凌晨 1 点, 起床时间 7:00: the word comes before its time. */
const bedBefore = /入睡|睡着|睡觉|上床|躺下|就寝|入眠/
const wakeBefore = /醒|起床|起身|晨起/
/** 21:22 记录“…”: when something was written down, not when anyone slept. */
const noteAfter = /^\s*时?\s*(?:记录|记下|补记|写下|写道|写了|打卡|提到|说)/
/** 23:40 仍准备…后睡觉, 12 点还没睡: a plan or a state, not falling asleep. */
const notYet = /准备|打算|计划|想要|想去|还要|仍|未|没/
const planned = /计划|目标|打算|准备|争取|预计|希望/
/** 此前 21:30 睡、前夜 4 点入睡: another night than the one the line is about. */
const otherNight = /前夜|前日|前天|此前|已恢复|醒节奏/
/** Between the two ends of 14:30—16:00, 2点到8点, 9:30 PM → 3:15 AM. */
const rangeJoin =
  /^\s*(?:[ap]m)?\s*(?:左右|多)?\s*(?:[-–—~～→]+|到|至)\s*(?:约|大约|次日|第二天)?\s*$/i
/** What may stand next to a time that is written on its own (昨晚 23:40，今早 7:00). */
const bareWords = /昨晚|昨夜|昨天|昨日|今天|今早|今晨|今日|左右|大约|大概|约|[ap]m|[\s:：]/gi
/** Longest a single stretch asleep may be before it is taken as a misreading. */
const LONGEST_SLEEP = 16
/** Longest 醒了还没起 may be; a later 起 is another sleep's end. */
const LONGEST_LIE_IN = 3

interface SleepEvent {
  kind: 'bed' | 'wake' | 'up'
  time: ClockMention
  fuzzy: boolean
  nap: boolean
  /** Said to be last night's, even when written after the morning (7 点起，昨晚 1 点睡). */
  lastNight: boolean
}

/** 2-8点半: the hour before the dash has no 点 of its own. */
function withRangeStarts(clause: string, times: ClockMention[]): ClockMention[] {
  return times.flatMap((time, i) => {
    const from = times[i - 1]?.end ?? 0
    const bare = /(?<![\d:：/.-])(\d{1,2})\s*[-–—~～到至]\s*$/.exec(clause.slice(from, time.start))
    if (!bare || Number(bare[1]) > 24) return [time]
    const hour = Number(bare[1])
    const start = from + bare.index
    const fixed = hour > 12 ? hour % 24 : null
    return [{ hour, minutes: 0, fixed, period: null, start, end: start + bare[1].length }, time]
  })
}

/**
 * The times in a 睡眠 value that say when someone fell asleep, woke or got up, in writing order.
 * Each time is read only with the words of its own clause. Times that say when a note was written,
 * what was planned, or how another night went are left out.
 */
function sleepEvents(value: string): SleepEvent[] {
  const events: SleepEvent[] = []
  for (const sentence of value.split(/[。；;！!？?（）()\n]/)) {
    if (otherNight.test(sentence)) continue
    for (const phrase of sentence.split(/[，,“”「」『』"｜|]/)) {
      let plan = false
      for (const clause of phrase.split('、')) {
        const times = withRangeStarts(clause, clockMentions(clause))
        for (let i = 0; i < times.length; i++) {
          const first = times[i]
          const before = clause.slice(times[i - 1]?.end ?? 0, first.start)
          const second = times[i + 1]
          const isRange =
            second !== undefined && rangeJoin.test(clause.slice(first.end, second.start))
          const time = isRange ? second : first
          if (isRange) i++
          let after = clause.slice(time.end, times[i + 1]?.start ?? clause.length)
          // 7:30 与 9:30 两次醒: both times share the word after the second.
          if (/^\s*[与和及]\s*$/.test(after) && times[i + 1])
            after = clause.slice(times[i + 1].end, times[i + 2]?.start ?? clause.length)
          plan ||= planned.test(before)
          if (plan || noteAfter.test(after)) continue
          const found = sleepKeyword.exec(after)
          if (found && notYet.test(after.slice(0, found.index))) continue
          const fuzzy =
            fuzzyWords.test(before.slice(-3)) ||
            fuzzyWords.test(after.slice(0, 4)) ||
            (isRange && fuzzyWords.test(clause.slice(first.end, time.start)))
          const nap = napWords.test(before.slice(-4) + after.slice(0, 6))
          const lastNight = /昨晚|昨夜/.test(before)
          const add = (kind: SleepEvent['kind'], at: ClockMention, vague = fuzzy): void => {
            events.push({ kind, time: at, fuzzy: vague, nap, lastNight })
          }
          const word = found?.[0]
          const wakes = word === '醒' || word === '睡醒'
          const bare = (before + after).replace(bareWords, '') === ''
          if (sleepUntil.test(before)) {
            const lyingIn = word === '起' && !/睡|觉/.test(before)
            add(lyingIn ? 'up' : 'wake', time, fuzzy || isRange)
          } else if (wakes || word === '起') {
            add(wakes ? 'wake' : 'up', time, fuzzy || isRange)
          } else if (isRange) {
            // 1-2 点入睡 is one vague time; 14:30—16:00 午休 is a whole sleep.
            const apart = (time.hour + time.minutes - first.hour - first.minutes + 12) % 12
            if (apart <= 1 && /^[左右多之间才就\s]*(入睡|睡着|睡的|睡$)/.test(after)) {
              add('bed', first, true)
            } else if (word || /睡|觉|午休|躺|眯/.test(before) || bare) {
              add('bed', first)
              add('wake', time)
            }
          } else if (word || bedBefore.test(before)) {
            add('bed', time)
          } else if (wakeBefore.test(before)) {
            add('wake', time)
          } else if (bare) {
            add(events.at(-1)?.kind === 'bed' ? 'wake' : 'bed', time)
          }
        }
      }
    }
  }
  return events
}

/**
 * Every sleep in a 睡眠 value, night and day alike. 醒 wakes, 起 gets up (起 alone means woke and
 * got up), 睡/躺/上床 goes to sleep, 睡到 7 点 wakes, and 14:30—16:00 午休 is both ends. After the
 * first time, each time is the next one on the clock, so 7 点醒…10:50 入睡 is a nap that morning. A
 * time without its other end is kept as a mark; 约/左右/大概 make a time fuzzy. Returns null when
 * the text gives no sleep time at all.
 */
export function parseSleep(value: string): SleepDay | null {
  const spans: SleepSpan[] = []
  const marks: SleepMark[] = []
  let open: { at: number; fuzzy: boolean } | null = null
  let last: SleepSpan | null = null
  let cursor: number | null = null
  for (const { kind, time, fuzzy, nap, lastNight } of sleepEvents(value)) {
    const alone: number =
      nap && time.fixed === null && time.hour < 7
        ? time.hour + 12 + time.minutes
        : kind === 'bed'
          ? bedHour(time)
          : morningHour(time)
    let at = alone
    if (cursor !== null) {
      const from: number = cursor
      const woke = marks.at(-1)
      // Written backwards (7 点起，昨晚 1 点睡): this bedtime belongs to the waking before it.
      if (kind === 'bed' && lastNight && !open && !spans.length && woke?.kind === 'wake') {
        const start = alone > woke.at ? alone - 24 : alone
        if (woke.at - start <= LONGEST_SLEEP) {
          marks.pop()
          last = { from: start, to: woke.at, up: null, fuzzy: fuzzy || woke.fuzzy }
          spans.push(last)
          continue
        }
      }
      const faces =
        time.fixed !== null
          ? [time.fixed + time.minutes]
          : [(time.hour % 12) + time.minutes, (time.hour % 12) + 12 + time.minutes]
      at = Math.min(...faces.map((face) => face + 24 * Math.max(0, Math.ceil((from - face) / 24))))
    }
    if (kind === 'bed') {
      // 23:40 上床，1 点才睡着: the later time is when sleep began. Hours apart, they are two sleeps.
      if (open && at - open.at > 6) marks.push({ ...open, kind: 'bed' })
      open = { at, fuzzy }
      last = null
    } else if (open) {
      if (at > open.at && at - open.at <= LONGEST_SLEEP) {
        last = { from: open.at, to: at, up: null, fuzzy: open.fuzzy || fuzzy }
        spans.push(last)
      } else {
        marks.push({ ...open, kind: 'bed' }, { at, kind: 'wake', fuzzy })
        last = null
      }
      open = null
    } else if (
      kind === 'up' &&
      last &&
      last.up === null &&
      at > last.to &&
      at - last.to <= LONGEST_LIE_IN
    ) {
      last.up = at
    } else if (
      kind !== 'up' ||
      marks.at(-1)?.kind !== 'wake' ||
      at - marks[marks.length - 1].at > LONGEST_LIE_IN
    ) {
      marks.push({ at, kind: 'wake', fuzzy })
      last = null
    }
    cursor = at
  }
  if (open) marks.push({ ...open, kind: 'bed' })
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
