import { describe, expect, it } from 'vitest'
import {
  appendRecord,
  financeLedger,
  healthLedger,
  mergeRows,
  parseAmount,
  parseBowel,
  parseDiaryRows,
  parseExercise,
  parseRecordFile,
  parseSleep,
  parseWeight,
  shiftDate,
} from './diary-ledger'

const diary = `# 2026-11-25 周三

今日体重：没称
昨日睡眠：12点睡的，7点醒的
昨日花销：记有喇叭 25 元
AI 剩余额度：codex还有13%
昨日运动：
昨日收入：

## 昨日总结

昨日花销：这行在正文里，不算
`

describe('diary rows', () => {
  it('shifts across month and year boundaries', () => {
    expect(shiftDate('2026-12-01', -1)).toBe('2026-11-30')
    expect(shiftDate('2026-01-01', -1)).toBe('2025-12-31')
  })

  it('groups header fields by the day they describe and skips blanks and body lines', () => {
    expect(parseDiaryRows(diary, '2026-11-25', healthLedger.fields)).toEqual([
      {
        date: '2026-11-25',
        source: { kind: 'diary', diaryDate: '2026-11-25' },
        cells: { 体重: '没称' },
      },
      {
        date: '2026-11-24',
        source: { kind: 'diary', diaryDate: '2026-11-25' },
        cells: { 睡眠: '12点睡的，7点醒的' },
      },
    ])
    expect(parseDiaryRows(diary, '2026-11-25', financeLedger.fields)).toEqual([
      {
        date: '2026-11-24',
        source: { kind: 'diary', diaryDate: '2026-11-25' },
        cells: { 花销: '记有喇叭 25 元' },
      },
    ])
  })

  it('reads header lines with bold markers or a bracketed note', () => {
    const written = `**今日体重**：95.5\n昨日体重（晚上）：96\n`
    expect(
      parseDiaryRows(written, '2026-12-01', healthLedger.fields).map((row) => row.cells),
    ).toEqual([{ 体重: '95.5' }, { 体重: '96' }])
  })

  it('takes a weight from the body when the header has none for that day', () => {
    const written = [
      '# 2026-12-01 周一',
      '',
      '今日体重：',
      '昨日睡眠：12点睡',
      '',
      '## 昨日总结',
      '',
      '晚上称了体重 191 斤，目标体重 90kg。',
      '',
      '## 今日打卡',
      '',
      '- 07:30 早上称体重：95.2kg，比昨天轻了 0.3',
    ].join('\n')
    const rows = parseDiaryRows(written, '2026-12-01', healthLedger.fields)
    const weight = Object.fromEntries(
      rows.filter((row) => row.cells['体重']).map((row) => [row.date, row.cells['体重']]),
    )
    expect(weight).toEqual({ '2026-11-30': '体重 191 斤', '2026-12-01': '体重：95.2kg' })
    expect(parseWeight(weight['2026-11-30'])).toBe(95.5)
    expect(parseWeight(weight['2026-12-01'])).toBe(95.2)
    // A weight written in the header wins; body lines never fill other fields.
    expect(
      parseDiaryRows('今日体重：95\n\n## 今日打卡\n\n今日体重 97\n花销：30 元', '2026-12-01', [
        ...healthLedger.fields,
        ...financeLedger.fields,
      ]).map((row) => row.cells),
    ).toEqual([{ 体重: '95' }])
  })

  it('reads 拉屎情况 / 排便 lines as 大便', () => {
    const written = `今日排便：早上一次\n昨日拉屎情况：两次，正常\n昨日大便：\n`
    expect(parseDiaryRows(written, '2026-11-27', healthLedger.fields)).toEqual([
      {
        date: '2026-11-27',
        source: { kind: 'diary', diaryDate: '2026-11-27' },
        cells: { 大便: '早上一次' },
      },
      {
        date: '2026-11-26',
        source: { kind: 'diary', diaryDate: '2026-11-27' },
        cells: { 大便: '两次，正常' },
      },
    ])
    expect(parseDiaryRows(written, '2026-11-27', financeLedger.fields)).toEqual([])
  })
})

describe('record file', () => {
  it('creates the file’s table on the first record and appends after its last row', () => {
    const first = appendRecord('', financeLedger, '2026-11-25', { 花销: '午饭 28' })
    expect(first).toBe(
      '# 财务\n\n| 日期 | 花销 | 收入 |\n| --- | --- | --- |\n| 2026-11-25 | 午饭 28 |  |\n',
    )
    const second = appendRecord(first + '\n备注写在表格后面\n', financeLedger, '2026-11-22', {
      收入: '卖键盘 120 | 闲鱼',
    })
    expect(second).toBe(
      '# 财务\n\n| 日期 | 花销 | 收入 |\n| --- | --- | --- |\n| 2026-11-25 | 午饭 28 |  |\n' +
        '| 2026-11-22 |  | 卖键盘 120 \\| 闲鱼 |\n\n备注写在表格后面\n',
    )
    expect(parseRecordFile(second, financeLedger.fields)).toEqual({
      rows: [
        { date: '2026-11-25', source: { kind: 'own' }, cells: { 花销: '午饭 28' } },
        { date: '2026-11-22', source: { kind: 'own' }, cells: { 收入: '卖键盘 120 | 闲鱼' } },
      ],
      unreadable: 0,
    })
  })

  it('follows the file’s own column order and counts rows it cannot read', () => {
    const content =
      '| 日期 | 收入 | 花销 |\n|---|---|---|\n| 2026-11-20 | 300 | 50 |\n| 昨天 | | 8 |\n'
    expect(parseRecordFile(content, financeLedger.fields)).toEqual({
      rows: [{ date: '2026-11-20', source: { kind: 'own' }, cells: { 收入: '300', 花销: '50' } }],
      unreadable: 1,
    })
    expect(appendRecord(content, financeLedger, '2026-11-25', { 花销: '9', 收入: '1' })).toContain(
      '| 2026-11-25 | 1 | 9 |',
    )
  })

  it('adds a column the page gained later instead of dropping its value', () => {
    const old =
      '# 健康\n\n| 日期 | 体重 | 睡眠 |\n| --- | --- | --- |\n| 2026-11-20 | 70 |  |\n\n备注\n'
    const next = appendRecord(old, healthLedger, '2026-11-25', { 大便: '1 次' })
    expect(next).toBe(
      '# 健康\n\n| 日期 | 体重 | 睡眠 | 大便 |\n| --- | --- | --- | --- |\n| 2026-11-20 | 70 |  |  |\n' +
        '| 2026-11-25 |  |  | 1 次 |\n\n备注\n',
    )
    expect(parseRecordFile(next, healthLedger.fields).rows[1].cells).toEqual({ 大便: '1 次' })
    expect(appendRecord(old, healthLedger, '2026-11-25', { 体重: '70' })).not.toContain('大便')
  })

  it('keeps one row per source on the same day, newest first', () => {
    const own = { date: '2026-11-25', source: { kind: 'own' as const }, cells: { 运动: '跑步' } }
    const fromDiary = parseDiaryRows(diary, '2026-11-25', healthLedger.fields)
    expect(mergeRows(fromDiary, [own]).map((row) => [row.date, row.source.kind])).toEqual([
      ['2026-11-25', 'own'],
      ['2026-11-25', 'diary'],
      ['2026-11-24', 'diary'],
    ])
  })
})

describe('chart values', () => {
  it('reads weight in kg, halves 斤 and drops what is not a weight', () => {
    expect(parseWeight('70.6kg')).toBe(70.6)
    expect(parseWeight('141 斤')).toBe(70.5)
    expect(parseWeight('没称')).toBeNull()
    expect(parseWeight('早上 7 点称')).toBeNull()
    expect(parseWeight('早上7点 95.5kg')).toBe(95.5)
    expect(parseWeight('12/1 早上 7:30 95.4')).toBe(95.4)
    expect(parseWeight('减了 3 斤，现在 190 斤')).toBe(95)
  })

  it('sums money and ignores dates, times, percentages and other units', () => {
    expect(parseAmount('午饭 32，打车 46，晚上喇叭 25')).toBe(103)
    expect(parseAmount('记有喇叭 25 元，与 23 日晚记录是否为同一笔待确认。')).toBe(25)
    expect(parseAmount('8:10 打车 12.5块，跑了 5 公里')).toBe(12.5)
    expect(parseAmount('11/23 买 iPhone15 壳 39')).toBe(39)
    expect(parseAmount('没花钱')).toBeNull()
    expect(parseAmount('打了 9 折')).toBeNull()
  })
})

describe('health charts', () => {
  it('reads going to sleep, waking and getting up', () => {
    expect(parseSleep('12点睡的，7点醒的，又迷糊到8:10左右才起。')).toEqual({
      spans: [{ from: 0, to: 7, up: 8 + 10 / 60, fuzzy: false }],
      marks: [],
      hours: 7,
    })
    expect(parseSleep('11点半睡，7点起')?.spans).toEqual([
      { from: 23.5, to: 31, up: null, fuzzy: false },
    ])
    expect(parseSleep('23:40 上床，凌晨1点才睡着，6:30 醒')?.spans).toMatchObject([
      { from: 23 + 40 / 60, to: 30.5 },
    ])
    expect(parseSleep('十一点睡，六点半醒')).toMatchObject({ hours: 7.5 })
    expect(parseSleep('睡到7点')).toMatchObject({ marks: [{ at: 7, kind: 'wake' }] })
    expect(parseSleep('睡得不错')).toBeNull()
  })

  it('reads daytime sleep and keeps vague times', () => {
    const day = parseSleep(
      '7:00 左右醒来。上午 10:50 左右入睡，11:30 起床，补觉约 40 分钟。傍晚打算再睡一会儿，实际入睡时间和夜间睡眠未记。',
    )
    expect(day?.marks).toEqual([{ at: 7, kind: 'wake', fuzzy: true }])
    expect(day?.spans).toEqual([{ from: 10 + 50 / 60, to: 11.5, up: null, fuzzy: true }])
    expect(parseSleep('1点睡，8点醒，下午2点午睡到3点')?.spans).toEqual([
      { from: 1, to: 8, up: null, fuzzy: false },
      { from: 14, to: 15, up: null, fuzzy: false },
    ])
    expect(parseSleep('12点睡，7点起，午睡半小时')?.spans[1]).toEqual({
      from: 13,
      to: 13.5,
      up: null,
      fuzzy: true,
    })
    expect(parseSleep('7点睡')).toEqual({
      spans: [],
      marks: [{ at: 19, kind: 'bed', fuzzy: false }],
      hours: 0,
    })
  })

  it('places exercise by clock time, time of day, or nowhere', () => {
    expect(parseExercise('7点半快走 40 分钟')).toEqual([
      { start: 7.5, minutes: 40, exact: true, text: '7点半快走 40 分钟' },
    ])
    expect(parseExercise('19:00-20:00 羽毛球')).toEqual([
      { start: 19, minutes: 60, exact: true, text: '19:00-20:00 羽毛球' },
    ])
    expect(parseExercise('晚上跑步 5 公里')).toEqual([
      { start: 20, minutes: 30, exact: false, text: '晚上跑步 5 公里' },
    ])
    expect(parseExercise('下午3点游泳1小时')).toEqual([
      { start: 15, minutes: 60, exact: true, text: '下午3点游泳1小时' },
    ])
    expect(parseExercise('快走 30 分钟，强度不大')).toEqual([
      { start: null, minutes: 30, exact: false, text: '快走 30 分钟' },
    ])
    expect(parseExercise('早上拉伸，晚上跑步半小时').map((s) => [s.start, s.minutes])).toEqual([
      [7, 30],
      [20, 30],
    ])
    expect(parseExercise('爬山')).toEqual([{ start: null, minutes: 0, exact: false, text: '爬山' }])
    expect(parseExercise('没运动')).toEqual([])
  })

  it('counts bowel movements', () => {
    expect(parseBowel('早上一次，下午一次，偏稀')).toBe(2)
    expect(parseBowel('1 次')).toBe(1)
    expect(parseBowel('两次')).toBe(2)
    expect(parseBowel('没有')).toBe(0)
    expect(parseBowel('无')).toBe(0)
    expect(parseBowel('正常')).toBe(1)
    expect(parseBowel('')).toBeNull()
  })
})
