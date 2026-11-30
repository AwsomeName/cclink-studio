import { describe, expect, it } from 'vitest'
import { blankSelfReportedLines } from './personal-mind'

describe('心理 page privacy', () => {
  it('empties AI-written 心情 / 精力 header lines and keeps everything else', () => {
    const draft = [
      '# 2026-11-30 周一',
      '',
      '昨日心情：7 踏实，因为睡够了',
      '- 今日精力: 4',
      '昨日睡眠：12 点睡，7 点醒',
      '心情：',
      '',
      '## 昨日总结',
      '昨日心情：这一行在正文里，不动',
    ].join('\n')
    expect(blankSelfReportedLines(draft).split('\n')).toEqual([
      '# 2026-11-30 周一',
      '',
      '昨日心情：',
      '- 今日精力:',
      '昨日睡眠：12 点睡，7 点醒',
      '心情：',
      '',
      '## 昨日总结',
      '昨日心情：这一行在正文里，不动',
    ])
  })
})
