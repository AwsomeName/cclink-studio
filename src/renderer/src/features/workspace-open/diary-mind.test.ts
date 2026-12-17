import { describe, expect, it } from 'vitest'
import { appendRecord, parseDiaryRows, parseRecordFile } from '../space-views/diary-ledger'
import {
  appendThought,
  composeMood,
  mindLedger,
  mindTemplate,
  parseEnergy,
  parseMood,
  parseThoughts,
  thoughtPrompt,
} from '../space-views/diary-mind'

describe('心理 values', () => {
  it('reads the user-written score, word and reason', () => {
    expect(parseMood('7 踏实，因为睡够了')).toEqual({ score: 7, word: '踏实', reason: '睡够了' })
    expect(parseMood('烦躁 6/10')).toEqual({ score: 6, word: '烦躁', reason: null })
    expect(parseMood('2 崩溃，打板报价又被退回')).toEqual({
      score: 2,
      word: '崩溃',
      reason: '打板报价又被退回',
    })
    expect(parseMood('还行')).toEqual({ score: null, word: '还行', reason: null })
    expect(parseMood('累，抱着孩子走了 2 个小时')).toEqual({
      score: null,
      word: '累',
      reason: '抱着孩子走了 2 个小时',
    })
    expect(parseMood('10分 开心').score).toBe(10)
    expect(parseMood('睡了 12 小时还是累').score).toBeNull()
  })

  it('reads energy only as a whole number from 1 to 5', () => {
    expect(parseEnergy('4')).toBe(4)
    expect(parseEnergy('3/5')).toBe(3)
    expect(parseEnergy('1，下午撑不住')).toBe(1)
    expect(parseEnergy('很差')).toBeNull()
    expect(parseEnergy('7')).toBeNull()
    expect(parseEnergy('2.5')).toBeNull()
  })

  it('writes the separate inputs back as one diary-style value', () => {
    expect(composeMood('7', '踏实', '睡够了')).toBe('7 踏实，因为睡够了')
    expect(composeMood('', '累', '')).toBe('累')
    expect(composeMood('5', '', '因为下雨')).toBe('5，因为下雨')
    expect(parseMood(composeMood('7', '踏实', '睡够了'))).toEqual({
      score: 7,
      word: '踏实',
      reason: '睡够了',
    })
  })

  it('reads 心情 / 精力 from the diary header like the other pages', () => {
    const rows = parseDiaryRows(
      '# 2026-11-27 周五\n\n昨日心情：2 崩溃\n昨日精力：1\n\n## 昨日总结\n昨日心情：不算\n',
      '2026-11-27',
      mindLedger.fields,
    )
    expect(rows).toEqual([
      {
        date: '2026-11-26',
        source: { kind: 'diary', diaryDate: '2026-11-27' },
        cells: { 心情: '2 崩溃', 精力: '1' },
      },
    ])
  })
})

describe('心理.md', () => {
  it('adds mood rows to the mood table, not the thought table after it', () => {
    let file = appendRecord(mindTemplate(), mindLedger, '2026-11-29', { 心情: '7 踏实', 精力: '4' })
    file = appendThought(file, '2026-11-26', {
      当时发生了什么: '报价被退回',
      冒出来的想法: '这周白干了',
      情绪: '崩溃 8',
    })
    file = appendRecord(file, mindLedger, '2026-11-30', { 心情: '5' })
    expect(parseRecordFile(file, mindLedger.fields).rows.map((row) => row.date)).toEqual([
      '2026-11-29',
      '2026-11-30',
    ])
    const thoughts = parseThoughts(file)
    expect(thoughts).toHaveLength(1)
    expect(thoughts[0].cells['冒出来的想法']).toBe('这周白干了')
    expect(thoughts[0].cells['换个角度看']).toBe('')
    expect(file.indexOf('2026-11-30')).toBeLessThan(file.indexOf('## 想法记录'))
  })

  it('starts the thought section when the file has none, and escapes table characters', () => {
    const file = appendThought('# 心理\n', '2026-11-26', { 冒出来的想法: 'A | B\n还有' })
    expect(file).toContain('## 想法记录')
    expect(parseThoughts(file)[0].cells['冒出来的想法']).toBe('A | B 还有')
  })

  it('prefills only that one record and the Agent role', () => {
    const [record] = parseThoughts(
      appendThought(mindTemplate(), '2026-11-26', { 冒出来的想法: '这周白干了' }),
    )
    const prompt = thoughtPrompt(record)
    expect(prompt).toContain('2026-11-26')
    expect(prompt).toContain('冒出来的想法：这周白干了')
    expect(prompt).toContain('换个角度看：（没写）')
    expect(prompt).toContain('不要下诊断')
  })
})
